import { handleCorsPreflight, jsonResponse } from '../_shared/http.ts';
import { authorizeReportRequest, loadReportPayload } from '../_shared/report-request.ts';

Deno.serve(async (req) => {
  const preflight = handleCorsPreflight(req);
  if (preflight) return preflight;
  if (req.method !== 'POST') {
    return jsonResponse(405, { error: 'Method not allowed' });
  }

  const auth = await authorizeReportRequest(req);
  if (!auth.ok) return auth.response;

  const { payload, response } = await loadReportPayload(
    auth.body,
    auth.membership,
    auth.userId,
    auth.admin,
  );
  if (response) return response;

  return jsonResponse(200, payload);
});