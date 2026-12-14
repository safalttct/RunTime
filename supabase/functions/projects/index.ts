import { sha256Hex } from '../_shared/hash.ts';
import { bearerToken, handleCorsPreflight, jsonResponse } from '../_shared/http.ts';
import { finishPage, parseListParams } from '../_shared/pagination.ts';
import { createServiceClient } from '../_shared/supabase.ts';

async function resolveDevice(admin: ReturnType<typeof createServiceClient>, token: string) {
  const tokenHash = await sha256Hex(token);
  const { data: device, error: deviceError } = await admin
    .from('devices')
    .select('id, team_id, owner_user_id, revoked_at')
    .eq('token_hash', tokenHash)
    .maybeSingle();

  if (deviceError) {
    console.error(deviceError);
    return { error: jsonResponse(500, { error: 'Could not load projects.' }) } as const;
  }
  if (!device || device.revoked_at) {
    return { error: jsonResponse(401, { error: 'Invalid or revoked device token.' }) } as const;
  }
  return { device } as const;
}

Deno.serve(async (req) => {
  const preflight = handleCorsPreflight(req);
  if (preflight) return preflight;

  const token = bearerToken(req);
  if (!token) {
    return jsonResponse(401, { error: 'Unauthorized' });
  }

  try {
    const admin = createServiceClient();
    const resolved = await resolveDevice(admin, token);
    if ('error' in resolved && resolved.error) {
      return resolved.error;
    }
    const device = resolved.device!;

    if (req.method === 'GET') {
      const params = parseListParams(new URL(req.url));
      if (!params.ok) {
        return jsonResponse(400, { error: params.error });
      }
      const { pageSize, after } = params.value;

      let query = admin
        .from('projects')
        .select('id, name')
        .eq('team_id', device.team_id)
        .eq('owner_user_id', device.owner_user_id)
        .is('archived_at', null)
        .order('name')
        .limit(pageSize + 1);
      if (after !== null) {
        query = query.gt('name', after);
      }

      const { data: rows, error } = await query;

      if (error) {
        console.error(error);
        return jsonResponse(500, { error: 'Could not load projects.' });
      }

      const page = finishPage(rows ?? [], pageSize, (row) => String(row.name));
      return jsonResponse(200, { projects: page.items, nextCursor: page.nextCursor });
    }

    if (req.method === 'POST') {
      let body: { name?: unknown };
      try {
        body = await req.json();
      } catch {
        return jsonResponse(400, { error: 'Invalid JSON body.' });
      }

      const name = typeof body.name === 'string' ? body.name.trim() : '';
      if (!name || name.length > 120) {
        return jsonResponse(400, { error: 'Project name is required.' });
      }

      const { data: existingRows, error: findError } = await admin
        .from('projects')
        .select('id, name')
        .eq('team_id', device.team_id)
        .eq('owner_user_id', device.owner_user_id)
        .is('archived_at', null);

      if (findError) {
        console.error(findError);
        return jsonResponse(500, { error: 'Could not resolve project.' });
      }

      const existing = (existingRows ?? []).find(
        (row) => String(row.name).localeCompare(name, undefined, { sensitivity: 'base' }) === 0,
      );
      if (existing) {
        return jsonResponse(200, { project: existing, created: false });
      }

      const aliased = await activeProjectForAlias(admin, device.team_id, device.owner_user_id, name);
      if (aliased) {
        return jsonResponse(200, { project: aliased, created: false });
      }

      const { data: created, error: createError } = await admin
        .from('projects')
        .insert({
          team_id: device.team_id,
          owner_user_id: device.owner_user_id,
          name,
        })
        .select('id, name')
        .single();

      if (createError) {
        // Race on unique (team_id, owner_user_id, name) — re-read.
        const { data: racedRows } = await admin
          .from('projects')
          .select('id, name, archived_at')
          .eq('team_id', device.team_id)
          .eq('owner_user_id', device.owner_user_id);
        const raced = (racedRows ?? []).find(
          (row) =>
            row.archived_at == null &&
            String(row.name).localeCompare(name, undefined, { sensitivity: 'base' }) === 0,
        );
        if (raced) {
          return jsonResponse(200, { project: { id: raced.id, name: raced.name }, created: false });
        }
        const aliasedAfterRace = await activeProjectForAlias(
          admin,
          device.team_id,
          device.owner_user_id,
          name,
        );
        if (aliasedAfterRace) {
          return jsonResponse(200, { project: aliasedAfterRace, created: false });
        }
        console.error(createError);
        return jsonResponse(500, { error: 'Could not create project.' });
      }

      return jsonResponse(200, { project: created, created: true });
    }

    return jsonResponse(405, { error: 'Method not allowed' });
  } catch (err) {
    console.error(err);
    return jsonResponse(500, { error: 'Could not load projects.' });
  }
});

/** Active project that already owns this name as an alias (merged or renamed repos). */
async function activeProjectForAlias(
  admin: ReturnType<typeof createServiceClient>,
  teamId: string,
  ownerUserId: string,
  name: string,
): Promise<{ id: string; name: string } | null> {
  const { data: projects, error: projectError } = await admin
    .from('projects')
    .select('id, name')
    .eq('team_id', teamId)
    .eq('owner_user_id', ownerUserId)
    .is('archived_at', null);
  if (projectError || !projects?.length) return null;

  const byId = new Map(projects.map((row) => [row.id as string, row.name as string]));
  const { data: aliases, error } = await admin
    .from('project_aliases')
    .select('alias, project_id')
    .in('project_id', [...byId.keys()]);
  if (error || !aliases) return null;

  const match = aliases.find(
    (row) => String(row.alias).localeCompare(name, undefined, { sensitivity: 'base' }) === 0,
  );
  if (!match) return null;
  const projectName = byId.get(match.project_id as string);
  if (!projectName) return null;
  return { id: match.project_id as string, name: projectName };
}
