import { sha256Hex } from '../_shared/hash.ts';
import { bearerToken, handleCorsPreflight, jsonResponse } from '../_shared/http.ts';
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
      .select('id, team_id, revoked_at')
      .eq('token_hash', tokenHash)
      .maybeSingle();

    if (deviceError) {
      console.error(deviceError);
      return jsonResponse(500, { error: 'Could not load aliases.' });
    }
    if (!device || device.revoked_at) {
      return jsonResponse(401, { error: 'Invalid or revoked device token.' });
    }

    const { data: projects, error: projectsError } = await admin
      .from('projects')
      .select('id, project_aliases(alias)')
      .eq('team_id', device.team_id)
      .is('archived_at', null);

    if (projectsError) {
      console.error(projectsError);
      return jsonResponse(500, { error: 'Could not load aliases.' });
    }

    const aliases: { projectId: string; alias: string }[] = [];
    for (const project of projects ?? []) {
      const rows = (project.project_aliases as { alias: string }[] | null) ?? [];
      for (const row of rows) {
        aliases.push({ projectId: project.id as string, alias: row.alias });
      }
    }

    return jsonResponse(200, { aliases });
  } catch (err) {
    console.error(err);
    return jsonResponse(500, { error: 'Could not load aliases.' });
  }
});
