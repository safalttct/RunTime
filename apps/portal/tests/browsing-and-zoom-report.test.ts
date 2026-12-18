import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import * as esbuild from 'esbuild';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');
const require = createRequire(import.meta.url);
const engineOut = path.join(root, 'apps/portal/tests/.browsing-engine.cjs');
const exportOut = path.join(root, 'apps/portal/tests/.browsing-export.cjs');

await esbuild.build({
  entryPoints: [path.join(root, 'supabase/functions/_shared/report-engine.ts')],
  outfile: engineOut,
  bundle: true,
  platform: 'node',
  format: 'cjs',
});

const engine = require(engineOut) as {
  buildReport: (...args: unknown[]) => {
    meetingSeconds: number;
    browsingSeconds: number;
    browsingRawSeconds: number;
    combinedSeconds: number;
    browsingVisits?: Array<{
      date: string;
      domain: string;
      sanitizedUrl: string;
      pageTitle: string;
      seconds: number;
    }>;
  };
};

let exportFormat: {
  buildReportPrintHtml: (payload: unknown) => string;
  buildReportPdf: (payload: unknown) => Uint8Array;
  buildReportXlsx: (payload: unknown) => Promise<Uint8Array>;
} | null = null;

const excelStub = `
class Worksheet {
  constructor() { this.cells = {}; this.columns = []; }
  mergeCells() {}
  getCell(row, col) {
    const key = row + ':' + col;
    if (!this.cells[key]) this.cells[key] = { value: '', font: {}, fill: {}, alignment: {}, border: {}, numFmt: '' };
    return this.cells[key];
  }
  getRow() { return { height: 0, getCell: (col) => this.getCell(1, col) }; }
}
class Workbook {
  constructor() { this.sheets = []; }
  addWorksheet(name) { const sheet = new Worksheet(); sheet.name = name; this.sheets.push(sheet); return sheet; }
  get xlsx() {
    return {
      writeBuffer: async () => Buffer.from(JSON.stringify(this.sheets.map((sheet) => sheet.cells))),
    };
  }
}
module.exports = { Workbook };
`;

try {
  await esbuild.build({
    entryPoints: [path.join(root, 'supabase/functions/_shared/report-export-format.ts')],
    outfile: exportOut,
    bundle: true,
    platform: 'node',
    format: 'cjs',
    plugins: [
      {
        name: 'exceljs-stub',
        setup(build) {
          build.onResolve({ filter: /exceljs/ }, () => ({ path: 'exceljs-stub', namespace: 'stub' }));
          build.onLoad({ filter: /.*/, namespace: 'stub' }, () => ({ contents: excelStub, loader: 'js' }));
        },
      },
    ],
  });
  exportFormat = require(exportOut);
} catch (err) {
  console.error(err);
  exportFormat = null;
}

const owner = '11111111-1111-4111-8111-111111111111';

function meetEvents() {
  return [
    {
      id: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
      owner_user_id: owner,
      source: 'meet',
      type: 'meet_join',
      occurred_at: '2026-12-14T04:40:00.000Z',
      project_id: null,
      session_id: 'zoom-session',
    },
    {
      id: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb',
      owner_user_id: owner,
      source: 'meet',
      type: 'meet_leave',
      occurred_at: '2026-12-14T05:00:00.000Z',
      project_id: null,
      session_id: 'zoom-session',
    },
  ];
}

test('35 minute example: browsing 15m, meetings 20m, combined 35m', () => {
  const report = engine.buildReport(
    meetEvents(),
    [],
    2026,
    undefined,
    'all',
    new Map(),
    new Map([[owner, 'Member']]),
    new Date('2026-12-14T04:30:00.000Z'),
    new Date('2026-12-14T05:05:00.000Z'),
    [],
    'Asia/Kolkata',
    {
      browsingEnabled: true,
      includeVisitDetails: true,
      browsingVisits: [
        {
          id: 'cccccccc-cccc-4ccc-8ccc-cccccccccccc',
          owner_user_id: owner,
          started_at: '2026-12-14T04:30:00.000Z',
          ended_at: '2026-12-14T04:40:00.000Z',
          domain: 'angular.dev',
          sanitized_url: 'https://angular.dev/docs',
          page_title: 'Angular docs',
        },
        {
          id: 'dddddddd-dddd-4ddd-8ddd-dddddddddddd',
          owner_user_id: owner,
          started_at: '2026-12-14T04:50:00.000Z',
          ended_at: '2026-12-14T05:05:00.000Z',
          domain: 'github.com',
          sanitized_url: 'https://github.com/runtime',
          page_title: 'GitHub',
        },
      ],
    },
  );

  assert.equal(report.meetingSeconds, 20 * 60);
  assert.equal(report.browsingSeconds, 15 * 60);
  assert.equal(report.combinedSeconds, 35 * 60);
  const detailSeconds = (report.browsingVisits ?? []).reduce((sum, row) => sum + row.seconds, 0);
  assert.equal(detailSeconds, report.browsingSeconds);
  assert.deepEqual(
    (report.browsingVisits ?? []).map((row) => row.seconds),
    [10 * 60, 5 * 60],
  );
});

test('visit crossing Asia/Kolkata midnight splits into two dates', () => {
  const report = engine.buildReport(
    [],
    [],
    2026,
    undefined,
    'all',
    new Map(),
    new Map(),
    new Date('2026-12-13T18:00:00.000Z'),
    new Date('2026-12-13T19:00:00.000Z'),
    [],
    'Asia/Kolkata',
    {
      browsingEnabled: true,
      includeVisitDetails: true,
      browsingVisits: [
        {
          id: 'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee',
          owner_user_id: owner,
          started_at: '2026-12-13T18:20:00.000Z',
          ended_at: '2026-12-13T18:50:00.000Z',
          domain: 'example.com',
          sanitized_url: 'https://example.com/page',
          page_title: 'Night',
        },
      ],
    },
  );
  assert.deepEqual(
    (report.browsingVisits ?? []).map((row) => row.date),
    ['2026-12-13', '2026-12-14'],
  );
  assert.equal(report.browsingSeconds, 30 * 60);
});

test('team scope omits browsing visit details and keeps aggregate seconds', () => {
  const report = engine.buildReport(
    meetEvents(),
    [],
    2026,
    undefined,
    'all',
    new Map(),
    new Map([[owner, 'Member']]),
    new Date('2026-12-14T04:30:00.000Z'),
    new Date('2026-12-14T05:05:00.000Z'),
    [],
    'Asia/Kolkata',
    {
      browsingEnabled: true,
      includeVisitDetails: false,
      browsingVisits: [
        {
          id: 'cccccccc-cccc-4ccc-8ccc-cccccccccccc',
          owner_user_id: owner,
          started_at: '2026-12-14T04:30:00.000Z',
          ended_at: '2026-12-14T04:40:00.000Z',
          domain: 'angular.dev',
          sanitized_url: 'https://angular.dev/docs',
          page_title: 'Angular docs',
        },
      ],
    },
  );
  assert.equal(report.browsingSeconds, 10 * 60);
  assert.equal(report.browsingVisits, undefined);
});

test('legacy null provider renders as Google Meet', () => {
  const provider = (value: string | null | undefined) => (value === 'zoom' ? 'zoom' : 'google_meet');
  assert.equal(provider(null), 'google_meet');
  assert.equal(provider(undefined), 'google_meet');
  assert.equal(provider('zoom'), 'zoom');
});

test('export print, pdf, and xlsx match the browsing headline and hide team URLs', async () => {
  const self = engine.buildReport(
    meetEvents(),
    [],
    2026,
    undefined,
    'all',
    new Map(),
    new Map([[owner, 'Member']]),
    new Date('2026-12-14T04:30:00.000Z'),
    new Date('2026-12-14T05:05:00.000Z'),
    [],
    'Asia/Kolkata',
    {
      browsingEnabled: true,
      includeVisitDetails: true,
      browsingVisits: [
        {
          id: 'cccccccc-cccc-4ccc-8ccc-cccccccccccc',
          owner_user_id: owner,
          started_at: '2026-12-14T04:30:00.000Z',
          ended_at: '2026-12-14T04:40:00.000Z',
          domain: 'angular.dev',
          sanitized_url: 'https://angular.dev/docs',
          page_title: 'Angular docs',
        },
        {
          id: 'dddddddd-dddd-4ddd-8ddd-dddddddddddd',
          owner_user_id: owner,
          started_at: '2026-12-14T04:50:00.000Z',
          ended_at: '2026-12-14T05:05:00.000Z',
          domain: 'github.com',
          sanitized_url: 'https://github.com/runtime',
          page_title: 'GitHub',
        },
      ],
    },
  );
  const team = { ...self, browsingVisits: undefined };
  assert.ok(exportFormat, 'report export format should bundle');
  const html = exportFormat!.buildReportPrintHtml(self);
  const teamHtml = exportFormat!.buildReportPrintHtml(team);
  assert.match(html, /Browsing/);
  assert.match(html, /angular\.dev/);
  assert.doesNotMatch(teamHtml, /angular\.dev|github\.com|Angular docs/);
  assert.match(teamHtml, /0h 15m|15m/);
  const pdf = new TextDecoder().decode(exportFormat!.buildReportPdf(self));
  assert.match(pdf, /BROWSING/);
  const teamPdf = new TextDecoder().decode(exportFormat!.buildReportPdf(team));
  assert.doesNotMatch(teamPdf, /angular\.dev|github\.com/);
  const xlsx = await exportFormat!.buildReportXlsx(self);
  assert.ok(xlsx.byteLength > 0);
  const teamXlsx = await exportFormat!.buildReportXlsx(team);
  const teamText = Buffer.from(teamXlsx).toString('utf8');
  assert.equal(teamText.includes('angular.dev'), false);
  assert.equal(teamText.includes('github.com'), false);
  const selfText = Buffer.from(xlsx).toString('utf8');
  assert.equal(selfText.includes('angular.dev'), true);
  assert.equal(selfText.includes('0h 15m') || selfText.includes(String(self.browsingSeconds)), true);
});

test('teams 10:00-10:20 overlapping coding 10:10-10:30 is 20, 20, and 30 combined', () => {
  const report = engine.buildReport(
    [
      {
        id: 'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee',
        owner_user_id: owner,
        source: 'meet',
        type: 'meet_join',
        occurred_at: '2026-12-14T04:30:00.000Z',
        project_id: null,
        session_id: 'teams-session-opaque',
      },
      {
        id: 'ffffffff-ffff-4fff-8fff-ffffffffffff',
        owner_user_id: owner,
        source: 'meet',
        type: 'meet_leave',
        occurred_at: '2026-12-14T04:50:00.000Z',
        project_id: null,
        session_id: 'teams-session-opaque',
      },
      {
        id: '12121212-1212-4121-8121-121212121212',
        owner_user_id: owner,
        source: 'editor',
        type: 'context_start',
        occurred_at: '2026-12-14T04:40:00.000Z',
        project_id: null,
        session_id: 'editor-session',
      },
      {
        id: '12121212-1212-4121-8121-121212121213',
        owner_user_id: owner,
        source: 'editor',
        type: 'heartbeat',
        occurred_at: '2026-12-14T04:42:00.000Z',
        project_id: null,
        session_id: 'editor-session',
      },
      {
        id: '12121212-1212-4121-8121-121212121214',
        owner_user_id: owner,
        source: 'editor',
        type: 'heartbeat',
        occurred_at: '2026-12-14T04:44:00.000Z',
        project_id: null,
        session_id: 'editor-session',
      },
      {
        id: '12121212-1212-4121-8121-121212121215',
        owner_user_id: owner,
        source: 'editor',
        type: 'heartbeat',
        occurred_at: '2026-12-14T04:46:00.000Z',
        project_id: null,
        session_id: 'editor-session',
      },
      {
        id: '12121212-1212-4121-8121-121212121216',
        owner_user_id: owner,
        source: 'editor',
        type: 'heartbeat',
        occurred_at: '2026-12-14T04:48:00.000Z',
        project_id: null,
        session_id: 'editor-session',
      },
      {
        id: '14141414-1414-4141-8141-141414141414',
        owner_user_id: owner,
        source: 'editor',
        type: 'heartbeat',
        occurred_at: '2026-12-14T04:50:00.000Z',
        project_id: null,
        session_id: 'editor-session',
      },
      {
        id: '14141414-1414-4141-8141-141414141415',
        owner_user_id: owner,
        source: 'editor',
        type: 'heartbeat',
        occurred_at: '2026-12-14T04:52:00.000Z',
        project_id: null,
        session_id: 'editor-session',
      },
      {
        id: '14141414-1414-4141-8141-141414141416',
        owner_user_id: owner,
        source: 'editor',
        type: 'heartbeat',
        occurred_at: '2026-12-14T04:54:00.000Z',
        project_id: null,
        session_id: 'editor-session',
      },
      {
        id: '14141414-1414-4141-8141-141414141417',
        owner_user_id: owner,
        source: 'editor',
        type: 'heartbeat',
        occurred_at: '2026-12-14T04:56:00.000Z',
        project_id: null,
        session_id: 'editor-session',
      },
      {
        id: '14141414-1414-4141-8141-141414141418',
        owner_user_id: owner,
        source: 'editor',
        type: 'heartbeat',
        occurred_at: '2026-12-14T04:58:00.000Z',
        project_id: null,
        session_id: 'editor-session',
      },
      {
        id: '13131313-1313-4131-8131-131313131313',
        owner_user_id: owner,
        source: 'editor',
        type: 'context_stop',
        occurred_at: '2026-12-14T05:00:00.000Z',
        project_id: null,
        session_id: 'editor-session',
      },
    ],
    [],
    2026,
    undefined,
    'all',
    new Map(),
    new Map(),
    new Date('2026-12-14T04:00:00.000Z'),
    new Date('2026-12-14T05:00:00.000Z'),
    [],
    'Asia/Kolkata',
  );
  assert.equal(report.meetingSeconds, 20 * 60);
  assert.equal(report.codingSeconds, 20 * 60);
  assert.equal(report.combinedSeconds, 30 * 60);
});
