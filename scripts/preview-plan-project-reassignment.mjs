/**
 * Read-only historical preview for Cursor plan / document-filename projects.
 *
 * Scans `public.projects` + `public.activity_events` via Supabase service role
 * (when SUPABASE_URL + SUPABASE_SERVICE_ROLE_KEY are provided) and prints:
 *  - affected project IDs and names per owner
 *  - affected time intervals per owner
 *  - suggested `time_adjustments` rows (preserving original `activity_events`)
 *
 * Never mutates data. Owner confirmation is required before applying any
 * `time_adjustments` row in the portal or SQL editor.
 *
 * Usage:
 *   SUPABASE_URL=https://xxx.supabase.co SUPABASE_SERVICE_ROLE_KEY=... node scripts/preview-plan-project-reassignment.mjs
 */

const DOC_PROJECT_RE = /\.(plan\.md|md|markdown|txt|rst|adoc|pdf|log)$/i;

export function looksLikeDocumentProjectName(name) {
  return DOC_PROJECT_RE.test(String(name ?? '').trim());
}

async function fetchJson(url, key) {
  const res = await fetch(url, {
    headers: {
      apikey: key,
      Authorization: `Bearer ${key}`,
      Accept: 'application/json',
    },
  });
  if (!res.ok) {
    throw new Error(`Supabase REST ${res.status}: ${await res.text()}`);
  }
  return res.json();
}

async function main() {
  const baseUrl = (process.env.SUPABASE_URL ?? '').replace(/\/+$/, '');
  const serviceKey = process.env.SUPABASE_SERVICE_ROLE_KEY ?? '';
  if (!baseUrl || !serviceKey) {
    console.error('Set SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY to run the read-only preview.');
    process.exit(1);
  }

  const projects = await fetchJson(
    `${baseUrl}/rest/v1/projects?select=id,team_id,owner_user_id,name,archived_at&archived_at=is.null`,
    serviceKey,
  );
  const affected = projects.filter((p) => looksLikeDocumentProjectName(p.name));

  if (affected.length === 0) {
    console.log('No active document/plan-filename projects found.');
    return;
  }

  const report = [];
  for (const project of affected) {
    const events = await fetchJson(
      `${baseUrl}/rest/v1/activity_events?select=id,occurred_at,source,type,session_id&owner_user_id=eq.${project.owner_user_id}&project_id=eq.${project.id}&order=occurred_at.asc&limit=5000`,
      serviceKey,
    );
    const first = events[0]?.occurred_at ?? null;
    const last = events[events.length - 1]?.occurred_at ?? null;
    report.push({
      ownerUserId: project.owner_user_id,
      teamId: project.team_id,
      affectedProjectId: project.id,
      affectedProjectName: project.name,
      eventCount: events.length,
      firstOccurredAt: first,
      lastOccurredAt: last,
      suggestedAdjustment:
        first && last
          ? {
              owner_user_id: project.owner_user_id,
              team_id: project.team_id,
              from_project_id: project.id,
              to_project_id: '<CONFIRM_TARGET_PROJECT_UUID_WITH_OWNER>',
              starts_at: first,
              ends_at: last,
            }
          : null,
    });
  }

  console.log(JSON.stringify({ mode: 'dry-run-preview', affectedCount: report.length, report }, null, 2));
}

if (import.meta.url === `file://${process.argv[1]?.replace(/\\/g, '/')}`) {
  void main();
}
