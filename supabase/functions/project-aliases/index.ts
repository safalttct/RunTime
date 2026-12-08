import { sha256Hex } from '../_shared/hash.ts';
import { bearerToken, handleCorsPreflight, jsonResponse } from '../_shared/http.ts';
import { finishPage, parseListParams } from '../_shared/pagination.ts';
import { createServiceClient } from '../_shared/supabase.ts';

Deno.serve(async (req) => {
  const preflight = handleCorsPreflight(req);
  if (preflight) return preflight;

  if (req.method !== 'GET') {
    return jsonResponse(405, { error: 'Method not allowed' });
  }

  const token = bearerToken(req);
  if (!token) {
    return jsonResponse(401, { error: 'Unauthorized' });
  }

  try {
    const admin = createServiceClient();
    const tokenHash = await sha256Hex(token);

    const { data: device, error: deviceError } = await admin
      .from('devices')
      .select('id, team_id, owner_user_id, revoked_at')
      .eq('token_hash', tokenHash)
      .maybeSingle();

    if (deviceError) {
      console.error(deviceError);
      return jsonResponse(500, { error: 'Could not load aliases.' });
    }
    if (!device || device.revoked_at) {
      return jsonResponse(401, { error: 'Invalid or revoked device token.' });
    }

    const params = parseListParams(new URL(req.url));
    if (!params.ok) {
      return jsonResponse(400, { error: params.error });
    }
    const { pageSize, after } = params.value;

    // Keyset on the alias row id. Only this device owner's projects (not the whole team).
    let query = admin
      .from('project_aliases')
      .select('id, alias, project_id, projects!inner(team_id, owner_user_id, archived_at)')
      .eq('projects.team_id', device.team_id)
      .eq('projects.owner_user_id', device.owner_user_id)
      .is('projects.archived_at', null)
      .order('id')
      .limit(pageSize + 1);
    if (after !== null) {
      query = query.gt('id', after);
    }

    const { data: rows, error: aliasError } = await query;

    if (aliasError) {
      console.error(aliasError);
      return jsonResponse(500, { error: 'Could not load aliases.' });
    }

    const page = finishPage(rows ?? [], pageSize, (row) => String(row.id));
    const aliases = page.items.map((row) => ({
      projectId: row.project_id as string,
      alias: row.alias as string,
    }));

    return jsonResponse(200, { aliases, nextCursor: page.nextCursor });
  } catch (err) {
    console.error(err);
    return jsonResponse(500, { error: 'Could not load aliases.' });
  }
});
