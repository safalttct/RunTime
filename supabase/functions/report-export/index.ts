import { corsHeaders, handleCorsPreflight, jsonResponse } from '../_shared/http.ts';
import {
  buildReportPdf,
  buildReportPrintHtml,
  buildReportXlsx,
} from '../_shared/report-export-format.ts';
import { authorizeReportRequest, loadReportPayload } from '../_shared/report-request.ts';

Deno.serve(async (req) => {
  const preflight = handleCorsPreflight(req);
  if (preflight) return preflight;
  if (req.method !== 'POST') {
    return jsonResponse(405, { error: 'Method not allowed' });
  }

  const auth = await authorizeReportRequest(req);
  if (!auth.ok) return auth.response;

  const format = auth.body.format ? String(auth.body.format) : '';
  if (format !== 'xlsx' && format !== 'pdf' && format !== 'html') {
    return jsonResponse(400, { error: 'format must be xlsx, pdf, or html' });
  }

  const { payload, response } = await loadReportPayload(
    auth.body,
    auth.membership,
    auth.userId,
    auth.admin,
  );
  if (response || !payload) return response ?? jsonResponse(500, { error: 'Report failed' });

  if (format === 'xlsx') {
    const bytes = await buildReportXlsx(payload);
    return new Response(bytes, {
      headers: {
        ...corsHeaders,
        'Content-Type': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
        'Content-Disposition': 'attachment; filename="runtime-report.xlsx"',
      },
    });
  }

  if (format === 'html') {
    const html = buildReportPrintHtml(payload);
    return new Response(html, {
      headers: {
        ...corsHeaders,
        'Content-Type': 'text/html; charset=utf-8',
        'Content-Disposition': 'attachment; filename="runtime-report.html"',
      },
    });
  }

  const pdf = buildReportPdf(payload);
  return new Response(pdf, {
    headers: {
      ...corsHeaders,
      'Content-Type': 'application/pdf',
      'Content-Disposition': 'attachment; filename="runtime-report.pdf"',
    },
  });
});