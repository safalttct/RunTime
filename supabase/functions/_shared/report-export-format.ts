import ExcelJS from 'https://esm.sh/exceljs@4.4.0?target=deno';
import {
  formatDurationLabel,
  secondsToExcelDayFraction,
  type ReportPayload,
} from './report-engine.ts';

const DURATION_NUM_FMT = '[h]:mm:ss';

/** RunTime UI brand palette (matches packages/brand/tokens.css). */
const BRAND = {
  ink: 'FF111111',
  cream: 'FFF3EEE3',
  creamSoft: 'FFFAF7F2',
  surface: 'FFFFFFFF',
  border: 'FFD8D2C7',
  accent: 'FFD9541E',
  accentStrong: 'FFC24713',
  accentText: 'FFA53C12',
  muted: 'FF6B6560',
} as const;

const THIN_BORDER: Partial<ExcelJS.Borders> = {
  top: { style: 'thin', color: { argb: BRAND.border } },
  bottom: { style: 'thin', color: { argb: BRAND.border } },
  left: { style: 'thin', color: { argb: BRAND.border } },
  right: { style: 'thin', color: { argb: BRAND.border } },
};

function applyDurationColumns(
  sheet: ExcelJS.Worksheet,
  secondsCol: number,
  fractionCol: number,
  row: number,
  seconds: number,
) {
  const secCell = sheet.getCell(row, secondsCol);
  secCell.value = seconds;
  secCell.numFmt = '#,##0';
  secCell.alignment = { horizontal: 'right', vertical: 'middle' };

  const fracCell = sheet.getCell(row, fractionCol);
  fracCell.value = secondsToExcelDayFraction(seconds);
  fracCell.numFmt = DURATION_NUM_FMT;
  fracCell.alignment = { horizontal: 'right', vertical: 'middle' };
}

function addSheetBanner(
  sheet: ExcelJS.Worksheet,
  colCount: number,
  title: string,
  subtitle: string,
) {
  sheet.mergeCells(1, 1, 1, colCount);
  const titleCell = sheet.getCell(1, 1);
  titleCell.value = title;
  titleCell.font = { name: 'Calibri', size: 14, bold: true, color: { argb: BRAND.cream } };
  titleCell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: BRAND.ink } };
  titleCell.alignment = { horizontal: 'left', vertical: 'middle', indent: 1 };
  titleCell.border = { bottom: { style: 'medium', color: { argb: BRAND.accent } } };
  sheet.getRow(1).height = 30;

  sheet.mergeCells(2, 1, 2, colCount);
  const subCell = sheet.getCell(2, 1);
  subCell.value = subtitle;
  subCell.font = { name: 'Calibri', size: 10, italic: true, color: { argb: BRAND.muted } };
  subCell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: BRAND.cream } };
  subCell.alignment = { horizontal: 'left', vertical: 'middle', indent: 1 };
  subCell.border = { bottom: { style: 'thin', color: { argb: BRAND.border } } };
  sheet.getRow(2).height = 20;

  sheet.getRow(3).height = 8;
}

function styleTableHeader(sheet: ExcelJS.Worksheet, rowIndex: number, headers: string[]) {
  const row = sheet.getRow(rowIndex);
  row.height = 24;
  headers.forEach((label, idx) => {
    const cell = row.getCell(idx + 1);
    cell.value = label;
    cell.font = { name: 'Calibri', size: 10, bold: true, color: { argb: BRAND.surface } };
    cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: BRAND.accent } };
    cell.alignment = { horizontal: idx === 0 ? 'left' : 'right', vertical: 'middle' };
    cell.border = {
      top: { style: 'thin', color: { argb: BRAND.accentStrong } },
      bottom: { style: 'medium', color: { argb: BRAND.ink } },
      left: { style: 'thin', color: { argb: BRAND.accentStrong } },
      right: { style: 'thin', color: { argb: BRAND.accentStrong } },
    };
  });
}

function styleDataRow(
  sheet: ExcelJS.Worksheet,
  rowIndex: number,
  colCount: number,
  isAlt: boolean,
  accentCol?: number,
) {
  const row = sheet.getRow(rowIndex);
  row.height = 20;
  const fillArgb = isAlt ? BRAND.creamSoft : BRAND.surface;
  for (let c = 1; c <= colCount; c++) {
    const cell = row.getCell(c);
    cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: fillArgb } };
    cell.border = THIN_BORDER;
    const isAccent = accentCol === c;
    cell.font = {
      name: 'Calibri',
      size: 10,
      bold: isAccent,
      color: { argb: isAccent ? BRAND.accentText : BRAND.ink },
    };
    if (!cell.alignment) {
      cell.alignment = { horizontal: c === 1 ? 'left' : 'right', vertical: 'middle' };
    }
  }
}

export async function buildReportXlsx(payload: ReportPayload): Promise<Uint8Array> {
  const workbook = new ExcelJS.Workbook();
  workbook.creator = 'RunTime';
  workbook.created = new Date();

  const subtitle = `${payload.timeZone}  |  UTC ${payload.from} to ${payload.to}`;

  // 1. Summary sheet
  const summary = workbook.addWorksheet('Summary', {
    properties: { tabColor: { argb: BRAND.accent } },
    views: [{ state: 'frozen', ySplit: 4 }],
  });
  summary.columns = [
    { key: 'metric', width: 28 },
    { key: 'value', width: 42 },
  ];
  addSheetBanner(summary, 2, 'RunTime — Time Report Summary', subtitle);
  styleTableHeader(summary, 4, ['Metric', 'Value']);

  const summaryRows: Array<[string, string | number, boolean]> = [
    ['Time zone', payload.timeZone, false],
    ['From (UTC)', payload.from, false],
    ['To (UTC)', payload.to, false],
    ['Coding', formatDurationLabel(payload.codingSeconds), true],
    ['Meetings', formatDurationLabel(payload.meetingSeconds), true],
    ['Manual', formatDurationLabel(payload.manualSeconds), true],
    ['Browsing activities', formatDurationLabel(payload.browsingSeconds ?? 0), true],
    ['Combined (overlap removed)', formatDurationLabel(payload.combinedSeconds), true],
    ['Unassigned (combined)', formatDurationLabel(payload.unassignedSeconds), false],
    ['Coding seconds', payload.codingSeconds, false],
    ['Meeting seconds', payload.meetingSeconds, false],
    ['Manual seconds', payload.manualSeconds, false],
    ['Browsing seconds', payload.browsingSeconds ?? 0, false],
    ['Combined seconds', payload.combinedSeconds, false],
  ];
  summaryRows.forEach(([metric, value, highlight], idx) => {
    const r = 5 + idx;
    summary.getCell(r, 1).value = metric;
    const valCell = summary.getCell(r, 2);
    valCell.value = value;
    if (typeof value === 'number') {
      valCell.numFmt = '#,##0';
      valCell.alignment = { horizontal: 'right', vertical: 'middle' };
    } else {
      valCell.alignment = { horizontal: 'left', vertical: 'middle' };
    }
    styleDataRow(summary, r, 2, idx % 2 === 1, highlight ? 2 : undefined);
  });

  // 2. Projects sheet
  const projects = workbook.addWorksheet('Projects', {
    properties: { tabColor: { argb: BRAND.ink } },
    views: [{ state: 'frozen', ySplit: 4 }],
  });
  projects.columns = [
    { key: 'name', width: 32 },
    { key: 'codingSec', width: 16 },
    { key: 'codingFrac', width: 18 },
    { key: 'commits', width: 12 },
    { key: 'pushes', width: 12 },
    { key: 'meetingSec', width: 16 },
    { key: 'meetingFrac', width: 18 },
    { key: 'manualSec', width: 16 },
    { key: 'manualFrac', width: 18 },
    { key: 'combinedSec', width: 18 },
    { key: 'combinedFrac', width: 18 },
  ];
  addSheetBanner(projects, 11, 'RunTime — Projects Breakdown', subtitle);
  styleTableHeader(projects, 4, [
    'Project',
    'Coding (s)',
    'Coding (h:mm:ss)',
    'Commits',
    'Pushes',
    'Meetings (s)',
    'Meetings (h:mm:ss)',
    'Manual (s)',
    'Manual (h:mm:ss)',
    'Combined (s)',
    'Combined (h:mm:ss)',
  ]);

  let row = 5;
  payload.projects.forEach((p, idx) => {
    projects.getCell(row, 1).value = p.projectName;
    applyDurationColumns(projects, 2, 3, row, p.codingSeconds);
    const commitCell = projects.getCell(row, 4);
    commitCell.value = p.commitCount ?? 0;
    commitCell.alignment = { horizontal: 'right', vertical: 'middle' };
    const pushCell = projects.getCell(row, 5);
    pushCell.value = p.pushCount ?? 0;
    pushCell.alignment = { horizontal: 'right', vertical: 'middle' };
    applyDurationColumns(projects, 6, 7, row, p.meetingSeconds);
    applyDurationColumns(projects, 8, 9, row, p.manualSeconds);
    applyDurationColumns(projects, 10, 11, row, p.combinedSeconds);
    styleDataRow(projects, row, 11, idx % 2 === 1, 11);
    row++;
  });

  // 3. Timeline sheet
  const timeline = workbook.addWorksheet('Timeline', {
    properties: { tabColor: { argb: BRAND.ink } },
    views: [{ state: 'frozen', ySplit: 4 }],
  });
  timeline.columns = [
    { key: 'date', width: 14 },
    { key: 'project', width: 30 },
    { key: 'codingSec', width: 16 },
    { key: 'meetingSec', width: 16 },
    { key: 'manualSec', width: 16 },
    { key: 'combinedSec', width: 18 },
  ];
  addSheetBanner(timeline, 6, 'RunTime — Daily Timeline', subtitle);
  styleTableHeader(timeline, 4, [
    'Date',
    'Project',
    'Coding (s)',
    'Meetings (s)',
    'Manual (s)',
    'Combined (s)',
  ]);
  timeline.getRow(4).getCell(2).alignment = { horizontal: 'left', vertical: 'middle' };

  row = 5;
  payload.timeline.forEach((t, idx) => {
    timeline.getCell(row, 1).value = t.date;
    timeline.getCell(row, 2).value = t.projectName;
    timeline.getCell(row, 2).alignment = { horizontal: 'left', vertical: 'middle' };
    timeline.getCell(row, 3).value = t.codingSeconds;
    timeline.getCell(row, 3).numFmt = '#,##0';
    timeline.getCell(row, 4).value = t.meetingSeconds;
    timeline.getCell(row, 4).numFmt = '#,##0';
    timeline.getCell(row, 5).value = t.manualSeconds;
    timeline.getCell(row, 5).numFmt = '#,##0';
    timeline.getCell(row, 6).value = t.combinedSeconds;
    timeline.getCell(row, 6).numFmt = '#,##0';
    styleDataRow(timeline, row, 6, idx % 2 === 1, 6);
    row++;
  });

  // 4. Contributors sheet
  if (payload.contributors.length > 0) {
    const people = workbook.addWorksheet('Contributors', {
      properties: { tabColor: { argb: BRAND.ink } },
      views: [{ state: 'frozen', ySplit: 4 }],
    });
    people.columns = [
      { key: 'name', width: 30 },
      { key: 'codingSec', width: 16 },
      { key: 'meetingSec', width: 16 },
      { key: 'manualSec', width: 16 },
      { key: 'combinedSec', width: 18 },
    ];
    addSheetBanner(people, 5, 'RunTime — Team Contributors', subtitle);
    styleTableHeader(people, 4, ['Member', 'Coding (s)', 'Meetings (s)', 'Manual (s)', 'Combined (s)']);

    row = 5;
    payload.contributors.forEach((c, idx) => {
      people.getCell(row, 1).value = c.displayName;
      people.getCell(row, 2).value = c.codingSeconds;
      people.getCell(row, 2).numFmt = '#,##0';
      people.getCell(row, 3).value = c.meetingSeconds;
      people.getCell(row, 3).numFmt = '#,##0';
      people.getCell(row, 4).value = c.manualSeconds;
      people.getCell(row, 4).numFmt = '#,##0';
      people.getCell(row, 5).value = c.combinedSeconds;
      people.getCell(row, 5).numFmt = '#,##0';
      styleDataRow(people, row, 5, idx % 2 === 1, 5);
      row++;
    });
  }

  if (payload.browsingVisits && payload.browsingVisits.length > 0) {
    const visits = workbook.addWorksheet('Browsing', {
      properties: { tabColor: { argb: BRAND.ink } },
      views: [{ state: 'frozen', ySplit: 4 }],
    });
    visits.columns = [
      { key: 'date', width: 14 },
      { key: 'start', width: 24 },
      { key: 'end', width: 24 },
      { key: 'title', width: 36 },
      { key: 'domain', width: 24 },
      { key: 'url', width: 48 },
      { key: 'seconds', width: 14 },
    ];
    addSheetBanner(visits, 7, 'RunTime — Browsing activities', subtitle);
    styleTableHeader(visits, 4, ['Date', 'Start (UTC)', 'End (UTC)', 'Page title', 'Domain', 'URL', 'Seconds']);
    row = 5;
    payload.browsingVisits.forEach((visit, idx) => {
      visits.getCell(row, 1).value = visit.date;
      visits.getCell(row, 2).value = visit.startedAt;
      visits.getCell(row, 3).value = visit.endedAt;
      visits.getCell(row, 4).value = visit.pageTitle;
      visits.getCell(row, 5).value = visit.domain;
      visits.getCell(row, 6).value = visit.sanitizedUrl;
      visits.getCell(row, 7).value = visit.seconds;
      visits.getCell(row, 7).numFmt = '#,##0';
      styleDataRow(visits, row, 7, idx % 2 === 1, 7);
      row++;
    });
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
        String(p.commitCount ?? 0),
        String(p.pushCount ?? 0),
        formatDurationLabel(p.meetingSeconds),
        formatDurationLabel(p.manualSeconds),
        formatDurationLabel(p.combinedSeconds),
        String(Math.round(p.codingSeconds)),
        String(Math.round(p.meetingSeconds)),
        String(Math.round(p.manualSeconds)),
        String(Math.round(p.combinedSeconds)),
      ]),
    )
    .join('');

  const browsingRows = payload.browsingVisits
    ? payload.browsingVisits
        .map((visit) =>
          rowHtml([
            esc(visit.date),
            esc(visit.startedAt),
            esc(visit.endedAt),
            esc(visit.pageTitle),
            esc(visit.domain),
            esc(visit.sanitizedUrl),
            String(Math.round(visit.seconds)),
          ]),
        )
        .join('')
    : '';
  const browsingTable = payload.browsingVisits
    ? `<h2>Browsing activities · ${formatDurationLabel(payload.browsingSeconds ?? 0)}</h2><table><thead><tr><th>Date</th><th>Start</th><th>End</th><th>Page title</th><th>Domain</th><th>URL</th><th>Seconds</th></tr></thead><tbody>${browsingRows}</tbody></table>`
    : `<h2>Browsing activities · ${formatDurationLabel(payload.browsingSeconds ?? 0)}</h2>`;

  const contributors =
    payload.contributors.length > 0
      ? `<h2>Contributors</h2><table><thead><tr><th>Member</th><th>Coding</th><th>Meetings</th><th>Manual</th><th>Combined</th><th>Coding s</th><th>Meeting s</th><th>Manual s</th><th>Combined s</th></tr></thead><tbody>${
        payload.contributors
          .map((c) =>
            rowHtml([
              esc(c.displayName),
              formatDurationLabel(c.codingSeconds),
              formatDurationLabel(c.meetingSeconds),
              formatDurationLabel(c.manualSeconds),
              formatDurationLabel(c.combinedSeconds),
              String(Math.round(c.codingSeconds)),
              String(Math.round(c.meetingSeconds)),
              String(Math.round(c.manualSeconds)),
              String(Math.round(c.combinedSeconds)),
            ]),
          )
          .join('')
      }</tbody></table>`
      : '';

  return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <title>RunTime Report</title>
  <style>
    * { box-sizing: border-box; }
    body {
      font-family: Inter, system-ui, -apple-system, sans-serif;
      margin: 0;
      padding: 2rem;
      background: #f3eee3;
      color: #111111;
      -webkit-print-color-adjust: exact;
      print-color-adjust: exact;
    }
    .banner {
      background: #111111;
      color: #f3eee3;
      padding: 1.5rem 1.75rem;
      border-radius: 14px;
      border-bottom: 4px solid #d9541e;
      margin-bottom: 1.5rem;
    }
    .banner h1 { font-size: 1.5rem; margin: 0 0 0.35rem; letter-spacing: -0.02em; }
    .banner .meta { color: #a39e96; margin: 0; font-size: 0.85rem; }
    .totals { display: grid; grid-template-columns: repeat(3, 1fr); gap: 1rem; margin-bottom: 1.75rem; }
    .totals div {
      background: #ffffff;
      padding: 1rem 1.25rem;
      border: 1px solid #d8d2c7;
      border-top: 3px solid #d9541e;
      border-radius: 12px;
    }
    .totals strong { font-size: 0.75rem; text-transform: uppercase; letter-spacing: 0.08em; color: #6b6560; }
    .totals .val { display: block; margin-top: 0.35rem; font-size: 1.35rem; font-weight: 600; color: #111111; font-variant-numeric: tabular-nums; }
    .totals small { color: #a53c12; font-variant-numeric: tabular-nums; }
    h2 {
      font-size: 1.05rem;
      margin: 1.5rem 0 0.75rem;
      padding-bottom: 0.35rem;
      border-bottom: 2px solid #d9541e;
      color: #111111;
    }
    table { width: 100%; border-collapse: collapse; margin-bottom: 1.5rem; font-size: 0.88rem; background: #ffffff; border-radius: 10px; overflow: hidden; }
    th, td { border: 1px solid #d8d2c7; padding: 0.5rem 0.75rem; text-align: left; }
    th { background: #111111; color: #f3eee3; font-weight: 600; }
    tbody tr:nth-child(even) { background: #faf7f2; }
    td:nth-child(n+2), th:nth-child(n+2) { text-align: right; font-variant-numeric: tabular-nums; }
    @media print {
      body { margin: 0; padding: 0.5in; background: #ffffff; }
      h1, h2 { page-break-after: avoid; }
      table { page-break-inside: auto; }
      tr { page-break-inside: avoid; }
    }
  </style>
</head>
<body>
  <header class="banner">
    <h1>RunTime Report</h1>
    <p class="meta">${esc(payload.timeZone)} · UTC ${esc(payload.from)} → ${esc(payload.to)}</p>
  </header>
  <div class="totals" style="grid-template-columns: repeat(5, 1fr);">
    <div><strong>Coding</strong><span class="val">${formatDurationLabel(payload.codingSeconds)}</span><small>${Math.round(payload.codingSeconds)} s</small></div>
    <div><strong>Meetings</strong><span class="val">${formatDurationLabel(payload.meetingSeconds)}</span><small>${Math.round(payload.meetingSeconds)} s</small></div>
    <div><strong>Manual</strong><span class="val">${formatDurationLabel(payload.manualSeconds)}</span><small>${Math.round(payload.manualSeconds)} s</small></div>
    <div><strong>Browsing</strong><span class="val">${formatDurationLabel(payload.browsingSeconds ?? 0)}</span><small>${Math.round(payload.browsingSeconds ?? 0)} s</small></div>
    <div><strong>Combined</strong><span class="val">${formatDurationLabel(payload.combinedSeconds)}</span><small>${Math.round(payload.combinedSeconds)} s</small></div>
  </div>
  <h2>Projects</h2>
  <table>
    <thead>
      <tr><th>Project</th><th>Coding</th><th>Commits</th><th>Pushes</th><th>Meetings</th><th>Manual</th><th>Combined</th><th>Coding s</th><th>Meeting s</th><th>Manual s</th><th>Combined s</th></tr>
    </thead>
    <tbody>${projects}</tbody>
  </table>
  ${browsingTable}
  ${contributors}
</body>
</html>`;
}

/** Brand-styled PDF 1.4 report matching the RunTime Ink Black / Cream / Burnt Orange UI standard. */
export function buildReportPdf(payload: ReportPayload): Uint8Array {
  // RGB tuples in 0..1 matching packages/brand/tokens.css
  const C = {
    ink: '0.067 0.067 0.067',        // #111111
    cream: '0.953 0.933 0.890',      // #F3EEE3
    creamSoft: '0.980 0.969 0.949',  // #FAF7F2
    white: '1 1 1',                  // #FFFFFF
    border: '0.847 0.824 0.780',     // #D8D2C7
    accent: '0.851 0.329 0.118',     // #D9541E
    accentText: '0.647 0.235 0.071', // #A53C12
    muted: '0.420 0.396 0.376',      // #6B6560
  };

  const escPdf = (s: string) =>
    s
      .replace(/[^\x20-\x7E]/g, ' ')
      .replace(/\\/g, '\\\\')
      .replace(/\(/g, '\\(')
      .replace(/\)/g, '\\)');

  const truncate = (s: string, max: number) => (s.length > max ? `${s.slice(0, max - 1)}...` : s);

  const ops: string[] = [];
  const rect = (x: number, y: number, w: number, h: number, fill: string, stroke?: string) => {
    ops.push(`${fill} rg ${x} ${y} ${w} ${h} re f`);
    if (stroke) {
      ops.push(`0.75 w ${stroke} RG ${x} ${y} ${w} ${h} re S`);
    }
  };
  const text = (
    x: number,
    y: number,
    str: string,
    size: number,
    color: string,
    bold = false,
  ) => {
    ops.push(`BT /${bold ? 'F2' : 'F1'} ${size} Tf ${color} rg 1 0 0 1 ${x} ${y} Tm (${escPdf(str)}) Tj ET`);
  };

  // Page size: Letter 612 x 792
  const margin = 40;
  const pageW = 612;
  const contentW = pageW - margin * 2; // 532

  // Subtle cream page background
  rect(0, 0, pageW, 792, C.cream);

  // Header banner (Ink Black + Burnt Orange bottom stripe)
  rect(margin, 700, contentW, 56, C.ink);
  rect(margin, 696, contentW, 4, C.accent);
  text(margin + 18, 732, 'RunTime', 18, C.cream, true);
  text(margin + 98, 733, 'Time Report', 12, C.accent, true);
  text(
    margin + 18,
    712,
    `${payload.timeZone}  |  UTC ${payload.from}  to  ${payload.to}`,
    8.5,
    C.border,
  );

  // KPI cards row
  const cardGap = 10;
  const cardW = (contentW - cardGap * 4) / 5;
  const cardY = 618;
  const cardH = 62;
  const kpis = [
    { label: 'CODING', value: formatDurationLabel(payload.codingSeconds), sub: `${Math.round(payload.codingSeconds)} s` },
    { label: 'MEETINGS', value: formatDurationLabel(payload.meetingSeconds), sub: `${Math.round(payload.meetingSeconds)} s` },
    { label: 'MANUAL', value: formatDurationLabel(payload.manualSeconds), sub: `${Math.round(payload.manualSeconds)} s` },
    { label: 'BROWSING', value: formatDurationLabel(payload.browsingSeconds ?? 0), sub: `${Math.round(payload.browsingSeconds ?? 0)} s` },
    { label: 'COMBINED', value: formatDurationLabel(payload.combinedSeconds), sub: `${Math.round(payload.combinedSeconds)} s` },
  ];
  kpis.forEach((kpi, i) => {
    const cx = margin + i * (cardW + cardGap);
    rect(cx, cardY, cardW, cardH, C.white, C.border);
    rect(cx, cardY + cardH - 3, cardW, 3, C.accent);
    text(cx + 12, cardY + 44, kpi.label, 8, C.muted, true);
    text(cx + 12, cardY + 23, kpi.value, 14, C.ink, true);
    text(cx + 12, cardY + 9, kpi.sub, 8, C.accentText);
  });

  let y = 594;

  const drawTable = (
    heading: string,
    col1Label: string,
    rows: Array<{
      name: string;
      coding: number;
      commits: number;
      pushes: number;
      meeting: number;
      manual: number;
      combined: number;
    }>,
  ) => {
    if (y < 110) return;
    text(margin, y, heading, 11, C.ink, true);
    rect(margin, y - 5, contentW, 1.5, C.accent);
    y -= 24;

    // Table header
    const rowH = 19;
    rect(margin, y, contentW, rowH, C.ink);
    text(margin + 10, y + 6, col1Label, 8.5, C.cream, true);
    text(margin + 170, y + 6, 'Coding', 8.5, C.cream, true);
    text(margin + 230, y + 6, 'Commits', 8.5, C.cream, true);
    text(margin + 280, y + 6, 'Pushes', 8.5, C.cream, true);
    text(margin + 330, y + 6, 'Meetings', 8.5, C.cream, true);
    text(margin + 400, y + 6, 'Manual', 8.5, C.cream, true);
    text(margin + 460, y + 6, 'Combined', 8.5, C.cream, true);
    y -= rowH;

    if (rows.length === 0) {
      rect(margin, y, contentW, rowH, C.white, C.border);
      text(margin + 10, y + 6, 'No entries for this period.', 8.5, C.muted);
      y -= rowH + 18;
      return;
    }

    for (let i = 0; i < rows.length; i++) {
      if (y < 60) {
        text(margin + 10, y + 6, `...and ${rows.length - i} more rows (export Excel for full dataset).`, 8, C.muted);
        y -= 18;
        break;
      }
      const r = rows[i];
      rect(margin, y, contentW, rowH, i % 2 === 1 ? C.creamSoft : C.white, C.border);
      text(margin + 10, y + 6, truncate(r.name, 26), 8.5, C.ink);
      text(margin + 170, y + 6, formatDurationLabel(r.coding), 8.5, C.muted);
      text(margin + 230, y + 6, String(r.commits), 8.5, C.muted);
      text(margin + 280, y + 6, String(r.pushes), 8.5, C.muted);
      text(margin + 330, y + 6, formatDurationLabel(r.meeting), 8.5, C.muted);
      text(margin + 400, y + 6, formatDurationLabel(r.manual), 8.5, C.muted);
      text(margin + 460, y + 6, formatDurationLabel(r.combined), 8.5, C.accentText, true);
      y -= rowH;
    }
    y -= 18;
  };

  drawTable(
    'Projects Breakdown',
    'Project',
    payload.projects.map((p) => ({
      name: p.projectName,
      coding: p.codingSeconds,
      commits: p.commitCount ?? 0,
      pushes: p.pushCount ?? 0,
      meeting: p.meetingSeconds,
      manual: p.manualSeconds,
      combined: p.combinedSeconds,
    })),
  );

  if (payload.browsingVisits && payload.browsingVisits.length > 0 && y > 140) {
    text(margin, y, `Browsing activities ${formatDurationLabel(payload.browsingSeconds ?? 0)}`, 11, C.ink, true);
    rect(margin, y - 5, contentW, 1.5, C.accent);
    y -= 22;
    for (const visit of payload.browsingVisits.slice(0, 12)) {
      if (y < 70) break;
      text(margin, y, truncate(`${visit.date} ${visit.domain} ${visit.pageTitle}`, 78), 8, C.ink);
      text(margin + 430, y, `${Math.round(visit.seconds)} s`, 8, C.accentText);
      y -= 14;
    }
    y -= 10;
  } else if (y > 80) {
    text(margin, y, `Browsing activities ${formatDurationLabel(payload.browsingSeconds ?? 0)}`, 11, C.ink, true);
    y -= 22;
  }

  if (payload.contributors.length > 0) {
    drawTable(
      'Team Contributors',
      'Member',
      payload.contributors.map((c) => ({
        name: c.displayName,
        coding: c.codingSeconds,
        commits: 0,
        pushes: 0,
        meeting: c.meetingSeconds,
        manual: c.manualSeconds,
        combined: c.combinedSeconds,
      })),
    );
  }

  // Footer
  rect(margin, 36, contentW, 0.75, C.border);
  text(margin, 24, 'Generated by RunTime — Automatic time tracking for developers', 7.5, C.muted);

  const content = ops.join('\n');
  const objects = [
    '1 0 obj<< /Type /Catalog /Pages 2 0 R >>endobj',
    '2 0 obj<< /Type /Pages /Kids [3 0 R] /Count 1 >>endobj',
    '3 0 obj<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Contents 4 0 R /Resources << /Font << /F1 5 0 R /F2 6 0 R >> >> >>endobj',
    `4 0 obj<< /Length ${content.length} >>stream\n${content}\nendstream endobj`,
    '5 0 obj<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>endobj',
    '6 0 obj<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica-Bold >>endobj',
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
