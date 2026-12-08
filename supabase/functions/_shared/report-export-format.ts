import ExcelJS from 'https://esm.sh/exceljs@4.4.0?target=deno';
import {
  formatDurationLabel,
  secondsToExcelDayFraction,
  type ReportPayload,
} from './report-engine.ts';

const DURATION_NUM_FMT = '[h]:mm:ss';

function applyDurationColumns(
  sheet: ExcelJS.Worksheet,
  secondsCol: number,
  fractionCol: number,
  row: number,
  seconds: number,
) {
  const secCell = sheet.getCell(row, secondsCol);
  secCell.value = seconds;
  secCell.numFmt = '0';
  const fracCell = sheet.getCell(row, fractionCol);
  fracCell.value = secondsToExcelDayFraction(seconds);
  fracCell.numFmt = DURATION_NUM_FMT;
}

export async function buildReportXlsx(payload: ReportPayload): Promise<Uint8Array> {
  const workbook = new ExcelJS.Workbook();
  workbook.creator = 'RunTime';
  workbook.created = new Date();

  const summary = workbook.addWorksheet('Summary');
  summary.columns = [
    { header: 'Metric', key: 'metric', width: 28 },
    { header: 'Value', key: 'value', width: 40 },
  ];
  summary.addRows([
    ['Time zone', payload.timeZone],
    ['From (UTC)', payload.from],
    ['To (UTC)', payload.to],
    ['Coding', formatDurationLabel(payload.codingSeconds)],
    ['Meetings', formatDurationLabel(payload.meetingSeconds)],
    ['Combined', formatDurationLabel(payload.combinedSeconds)],
    ['Unassigned (combined)', formatDurationLabel(payload.unassignedSeconds)],
    ['Coding seconds', payload.codingSeconds],
    ['Meeting seconds', payload.meetingSeconds],
    ['Combined seconds', payload.combinedSeconds],
  ]);

  const projects = workbook.addWorksheet('Projects');
  projects.columns = [
    { header: 'Project', key: 'name', width: 32 },
    { header: 'Coding (seconds)', key: 'codingSec', width: 18 },
    { header: 'Coding (day fraction)', key: 'codingFrac', width: 22 },
    { header: 'Meeting (seconds)', key: 'meetingSec', width: 18 },
    { header: 'Meeting (day fraction)', key: 'meetingFrac', width: 22 },
    { header: 'Combined (seconds)', key: 'combinedSec', width: 20 },
    { header: 'Combined (day fraction)', key: 'combinedFrac', width: 22 },
  ];
  let row = 2;
  for (const p of payload.projects) {
    projects.getCell(row, 1).value = p.projectName;
    applyDurationColumns(projects, 2, 3, row, p.codingSeconds);
    applyDurationColumns(projects, 4, 5, row, p.meetingSeconds);
    applyDurationColumns(projects, 6, 7, row, p.combinedSeconds);
    row++;
  }
  projects.getRow(1).font = { bold: true };

  const timeline = workbook.addWorksheet('Timeline');
  timeline.columns = [
    { header: 'Date', key: 'date', width: 14 },
    { header: 'Project', key: 'project', width: 28 },
    { header: 'Coding (seconds)', key: 'codingSec', width: 18 },
    { header: 'Meeting (seconds)', key: 'meetingSec', width: 18 },
    { header: 'Combined (seconds)', key: 'combinedSec', width: 18 },
  ];
  row = 2;
  for (const t of payload.timeline) {
    timeline.getCell(row, 1).value = t.date;
    timeline.getCell(row, 2).value = t.projectName;
    timeline.getCell(row, 3).value = t.codingSeconds;
    timeline.getCell(row, 4).value = t.meetingSeconds;
    timeline.getCell(row, 5).value = t.combinedSeconds;
    row++;
  }
  timeline.getRow(1).font = { bold: true };

  if (payload.contributors.length > 0) {
    const people = workbook.addWorksheet('Contributors');
    people.columns = [
      { header: 'Member', key: 'name', width: 28 },
      { header: 'Coding (seconds)', key: 'codingSec', width: 18 },
      { header: 'Meeting (seconds)', key: 'meetingSec', width: 18 },
      { header: 'Combined (seconds)', key: 'combinedSec', width: 18 },
    ];
    row = 2;
    for (const c of payload.contributors) {
      people.getCell(row, 1).value = c.displayName;
      people.getCell(row, 2).value = c.codingSeconds;
      people.getCell(row, 3).value = c.meetingSeconds;
      people.getCell(row, 4).value = c.combinedSeconds;
      row++;
    }
    people.getRow(1).font = { bold: true };
  }

  const buffer = await workbook.xlsx.writeBuffer();
  return new Uint8Array(buffer as ArrayBuffer);
}

export function buildReportPrintHtml(payload: ReportPayload): string {
  const esc = (s: string) =>
    s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

  const rowHtml = (cells: string[]) =>
    `<tr>${cells.map((c) => `<td>${c}</td>`).join('')}</tr>`;

  const projects = payload.projects
    .map((p) =>
      rowHtml([
        esc(p.projectName),
        formatDurationLabel(p.codingSeconds),
        formatDurationLabel(p.meetingSeconds),
        formatDurationLabel(p.combinedSeconds),
        String(Math.round(p.codingSeconds)),
        String(Math.round(p.meetingSeconds)),
        String(Math.round(p.combinedSeconds)),
      ])
    )
    .join('');

  const contributors =
    payload.contributors.length > 0
      ? `<h2>Contributors</h2><table><thead><tr><th>Member</th><th>Coding</th><th>Meetings</th><th>Combined</th><th>Coding s</th><th>Meeting s</th><th>Combined s</th></tr></thead><tbody>${
        payload.contributors
          .map((c) =>
            rowHtml([
              esc(c.displayName),
              formatDurationLabel(c.codingSeconds),
              formatDurationLabel(c.meetingSeconds),
              formatDurationLabel(c.combinedSeconds),
              String(Math.round(c.codingSeconds)),
              String(Math.round(c.meetingSeconds)),
              String(Math.round(c.combinedSeconds)),
            ])
          )
          .join('')
      }</tbody></table>`
      : '';

  return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <title>RunTime report</title>
  <style>
    body { font-family: system-ui, sans-serif; margin: 2rem; color: #111; }
    h1 { font-size: 1.5rem; margin-bottom: 0.25rem; }
    .meta { color: #444; margin-bottom: 1.5rem; font-size: 0.9rem; }
    .totals { display: flex; gap: 1.5rem; margin-bottom: 1.5rem; }
    .totals div { padding: 0.75rem 1rem; border: 1px solid #ccc; border-radius: 6px; }
    table { width: 100%; border-collapse: collapse; margin-bottom: 1.5rem; font-size: 0.9rem; }
    th, td { border: 1px solid #ddd; padding: 0.4rem 0.6rem; text-align: left; }
    th { background: #f4f4f4; }
    td:nth-child(n+5) { font-variant-numeric: tabular-nums; }
    @media print {
      body { margin: 0.75in; }
      h1 { page-break-after: avoid; }
      table { page-break-inside: auto; }
      tr { page-break-inside: avoid; }
    }
  </style>
</head>
<body>
  <h1>RunTime report</h1>
  <p class="meta">${esc(payload.timeZone)} · UTC ${esc(payload.from)} → ${esc(payload.to)}</p>
  <div class="totals">
    <div><strong>Coding</strong><br>${formatDurationLabel(payload.codingSeconds)}<br><small>${Math.round(payload.codingSeconds)} s</small></div>
    <div><strong>Meetings</strong><br>${formatDurationLabel(payload.meetingSeconds)}<br><small>${Math.round(payload.meetingSeconds)} s</small></div>
    <div><strong>Combined</strong><br>${formatDurationLabel(payload.combinedSeconds)}<br><small>${Math.round(payload.combinedSeconds)} s</small></div>
  </div>
  <h2>Projects</h2>
  <table>
    <thead>
      <tr><th>Project</th><th>Coding</th><th>Meetings</th><th>Combined</th><th>Coding s</th><th>Meeting s</th><th>Combined s</th></tr>
    </thead>
    <tbody>${projects}</tbody>
  </table>
  ${contributors}
</body>
</html>`;
}

/** Minimal single-page PDF (print or save from browser). */
export function buildReportPdf(payload: ReportPayload): Uint8Array {
  const lines = [
    'RunTime report',
    `${payload.timeZone}  ${payload.from}  to  ${payload.to}`,
    '',
    `Coding: ${formatDurationLabel(payload.codingSeconds)} (${Math.round(payload.codingSeconds)} s)`,
    `Meetings: ${formatDurationLabel(payload.meetingSeconds)} (${Math.round(payload.meetingSeconds)} s)`,
    `Combined: ${formatDurationLabel(payload.combinedSeconds)} (${Math.round(payload.combinedSeconds)} s)`,
    '',
    'Projects:',
    ...payload.projects.map(
      (p) =>
        `  ${p.projectName}: code ${Math.round(p.codingSeconds)}s, meet ${Math.round(p.meetingSeconds)}s, combined ${Math.round(p.combinedSeconds)}s`,
    ),
  ];
  if (payload.contributors.length > 0) {
    lines.push('', 'Contributors:');
    for (const c of payload.contributors) {
      lines.push(
        `  ${c.displayName}: code ${Math.round(c.codingSeconds)}s, meet ${Math.round(c.meetingSeconds)}s, combined ${Math.round(c.combinedSeconds)}s`,
      );
    }
  }

  const escPdf = (s: string) => s.replace(/\\/g, '\\\\').replace(/\(/g, '\\(').replace(/\)/g, '\\)');
  const textOps = lines
    .map((line, i) => (i === 0 ? `(${escPdf(line)}) Tj` : `T* (${escPdf(line)}) Tj`))
    .join('\n');
  const content = `BT /F1 10 Tf 48 750 Td 12 TL\n${textOps}\nET`;
  const objects = [
    '1 0 obj<< /Type /Catalog /Pages 2 0 R >>endobj',
    '2 0 obj<< /Type /Pages /Kids [3 0 R] /Count 1 >>endobj',
    '3 0 obj<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Contents 4 0 R /Resources << /Font << /F1 5 0 R >> >> >>endobj',
    `4 0 obj<< /Length ${content.length} >>stream\n${content}\nendstream endobj`,
    '5 0 obj<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>endobj',
  ];

  let pdf = '%PDF-1.4\n';
  const offsets: number[] = [0];
  for (const obj of objects) {
    offsets.push(pdf.length);
    pdf += obj + '\n';
  }
  const xrefStart = pdf.length;
  pdf += `xref\n0 ${objects.length + 1}\n`;
  pdf += '0000000000 65535 f \n';
  for (let i = 1; i < offsets.length; i++) {
    pdf += `${String(offsets[i]).padStart(10, '0')} 00000 n \n`;
  }
  pdf += `trailer<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xrefStart}\n%%EOF`;
  return new TextEncoder().encode(pdf);
}