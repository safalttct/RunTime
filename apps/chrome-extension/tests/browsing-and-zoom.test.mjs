import assert from 'node:assert/strict';
import { rmSync } from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import * as esbuild from 'esbuild';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const require = createRequire(import.meta.url);

async function bundle(entry, outfile) {
  await esbuild.build({
    entryPoints: [entry],
    outfile,
    bundle: true,
    platform: 'node',
    format: 'cjs',
    alias: {
      '@runtime/tracking-core': path.resolve(root, '../../packages/tracking-core/src/index.ts'),
    },
  });
  const mod = require(outfile);
  rmSync(outfile, { force: true });
  return mod;
}

const sanitizer = await bundle(
  path.join(root, 'src/lib/url-sanitizer.ts'),
  path.join(root, 'tests/.sanitizer.cjs'),
);
const zoom = await bundle(
  path.join(root, 'src/lib/zoom-detect.ts'),
  path.join(root, 'tests/.zoom.cjs'),
);
const teams = await bundle(
  path.join(root, 'src/lib/teams-detect.ts'),
  path.join(root, 'tests/.teams.cjs'),
);
const todayFmt = await bundle(
  path.join(root, 'src/lib/today-format.ts'),
  path.join(root, 'tests/.today-format.cjs'),
);

const data = {};
globalThis.chrome = {
  storage: {
    local: {
      get: async (keys) => {
        const list = Array.isArray(keys) ? keys : Object.keys(keys ?? data);
        const out = {};
        for (const key of list) if (data[key] !== undefined) out[key] = data[key];
        return out;
      },
      set: async (obj) => Object.assign(data, obj),
      remove: async (keys) => {
        for (const key of Array.isArray(keys) ? keys : [keys]) delete data[key];
      },
    },
  },
};

const tracker = await bundle(
  path.join(root, 'src/lib/browsing-tracker.ts'),
  path.join(root, 'tests/.tracker.cjs'),
);

function reset(extra = {}) {
  for (const key of Object.keys(data)) delete data[key];
  Object.assign(data, {
    browsingTrackingEnabled: true,
    browsingPaused: false,
    ignoredDomains: [],
    browsingQueue: [],
    sessions: {},
    ...extra,
  });
}

test('sanitizer strips credentials, query, fragment, and sensitive paths', () => {
  const page = sanitizer.sanitizeBrowsingPage(
    'https://user:pass@docs.example.com/reset/abc?token=secret#frag',
    'Reset password token',
  );
  assert.ok(page);
  assert.equal(page.domain, 'docs.example.com');
  assert.equal(page.sanitizedUrl.includes('user:pass'), false);
  assert.equal(page.sanitizedUrl.includes('?'), false);
  assert.equal(page.sanitizedUrl.includes('#'), false);
  assert.match(page.sanitizedUrl, /redacted/);
  assert.equal(page.pageTitle, 'Sensitive page');
});

test('sanitizer blocks incognito, chrome, file, and ignored domains', () => {
  assert.equal(sanitizer.sanitizeBrowsingPage('https://example.com/', 'Home', { incognito: true }), null);
  assert.equal(sanitizer.sanitizeBrowsingPage('chrome://settings', 'Settings'), null);
  assert.equal(sanitizer.sanitizeBrowsingPage('file:///tmp/a.txt', 'File'), null);
  assert.equal(
    sanitizer.sanitizeBrowsingPage('https://news.example.com/a', 'News', { ignoredDomains: ['example.com'] }),
    null,
  );
});

test('zoom detector ignores invite, waiting room, and native handoff', () => {
  assert.equal(
    zoom.classifyZoomPage({
      url: 'https://app.zoom.us/wc/join/123',
      bodyText: 'Open Zoom Workplace Launch Meeting',
      hasExitControl: false,
      hasLeaveControl: false,
      toolbarControlCount: 0,
      hasMeetingFooter: false,
      hasHandoffControl: true,
    }),
    'handoff',
  );
  assert.equal(
    zoom.classifyZoomPage({
      url: 'https://app.zoom.us/wc/123/join',
      bodyText: 'Please wait, the meeting host will let you in',
      hasExitControl: true,
      hasLeaveControl: true,
      toolbarControlCount: 0,
      hasMeetingFooter: false,
      hasHandoffControl: false,
    }),
    'ignored',
  );
  assert.equal(
    zoom.classifyZoomPage({
      url: 'https://app.zoom.us/wc/123/join',
      bodyText: 'Meeting',
      hasExitControl: true,
      hasLeaveControl: true,
      toolbarControlCount: 3,
      hasMeetingFooter: true,
      hasHandoffControl: false,
    }),
    'in-call',
  );
});

test('zoom detector handles solo host on /wc/<id>/start with End, Participants, and Host tools', () => {
  // URL match alone must NOT start tracking
  assert.equal(
    zoom.classifyZoomPage({
      url: 'https://app.zoom.us/wc/81234567890/start',
      bodyText: 'Connecting…',
      hasExitControl: false,
      hasLeaveControl: false,
      toolbarControlCount: 0,
      hasMeetingFooter: false,
      hasHandoffControl: false,
    }),
    'ignored',
  );

  // Solo host with End, Participants, Host tools (even with Join Audio modal or Waiting Room toggle in Host tools)
  assert.equal(
    zoom.classifyZoomPage({
      url: 'https://app.zoom.us/wc/81234567890/start',
      bodyText: 'Join Audio by Computer Waiting Room Participants 1 Host tools End',
      hasExitControl: true,
      hasLeaveControl: true,
      toolbarControlCount: 3,
      hasMeetingFooter: true,
      hasMeetingStage: true,
      hasHandoffControl: false,
    }),
    'in-call',
  );

  // Post-call ended screen transitions cleanly to ended
  assert.equal(
    zoom.classifyZoomPage({
      url: 'https://app.zoom.us/wc/81234567890/start',
      bodyText: 'This meeting has been ended by host',
      hasExitControl: false,
      hasLeaveControl: false,
      toolbarControlCount: 0,
      hasMeetingFooter: false,
      hasHandoffControl: false,
      hasEndedNotice: true,
    }),
    'ended',
  );

  // Query strings / passcodes are stripped from zoomMeetingKey
  assert.equal(
    zoom.zoomMeetingKey('https://app.zoom.us/wc/81234567890/start?pwd=redacted-test-value'),
    'zoom:81234567890',
  );
});

test('zoom snapshotFromDocument recognizes host End button and excludes false-positive labels', () => {
  function makeButton(text, ariaLabel = '', cls = '') {
    return {
      textContent: text,
      className: cls,
      getAttribute(name) {
        if (name === 'aria-label') return ariaLabel;
        return null;
      },
    };
  }

  const hostDoc = {
    body: { innerText: 'Participants 1 Host tools End' },
    querySelector(sel) {
      if (sel.includes('#wc-footer')) return {};
      if (sel.includes('#zmmtg-root')) return {};
      return null;
    },
    querySelectorAll(sel) {
      if (sel === 'button, [role="button"]') {
        return [
          makeButton('Mute', 'Mute my microphone'),
          makeButton('Participants 1', 'open the participants list'),
          makeButton('Host tools', 'Host tools'),
          makeButton('End', 'End'),
        ];
      }
      return [];
    },
  };

  const hostSnap = zoom.snapshotFromDocument(hostDoc, 'https://app.zoom.us/wc/81234567890/start');
  assert.equal(hostSnap.hasExitControl, true);
  assert.ok(hostSnap.toolbarControlCount >= 3);
  assert.equal(zoom.classifyZoomPage(hostSnap), 'in-call');

  const waitingDoc = {
    body: { innerText: 'Please wait, the meeting host will let you in soon.' },
    querySelector() {
      return null;
    },
    querySelectorAll(sel) {
      if (sel === 'button, [role="button"]') {
        return [makeButton('Leave Waiting Room', 'Leave Waiting Room')];
      }
      return [];
    },
  };
  const waitingSnap = zoom.snapshotFromDocument(waitingDoc, 'https://app.zoom.us/wc/81234567890/join');
  assert.equal(waitingSnap.hasExitControl, false);
  assert.equal(zoom.classifyZoomPage(waitingSnap), 'ignored');
});

test('single active visit across tab switches and SPA title changes', async () => {
  reset();
  const base = {
    windowId: 1,
    incognito: false,
    focused: true,
    idle: false,
    inMeeting: false,
  };
  await tracker.observeBrowsing({ ...base, tabId: 1, url: 'https://a.example/one', title: 'One' }, '2026-12-14T04:00:00.000Z');
  await tracker.observeBrowsing({ ...base, tabId: 1, url: 'https://a.example/one', title: 'One updated' }, '2026-12-14T04:01:00.000Z');
  assert.equal(data.activeBrowsingVisit.pageTitle, 'One updated');
  assert.equal(data.activeBrowsingVisit.startedAt, '2026-12-14T04:00:00.000Z');
  await tracker.observeBrowsing({ ...base, tabId: 2, url: 'https://b.example/two', title: 'Two' }, '2026-12-14T04:02:00.000Z');
  const ended = data.browsingQueue.filter((row) => row.ended);
  assert.equal(ended.length, 1);
  assert.equal(ended[0].endedAt, '2026-12-14T04:02:00.000Z');
  assert.equal(data.activeBrowsingVisit.tabId, 2);
});

test('blur, idle, pause, and meeting end the active visit', async () => {
  reset();
  const snap = {
    tabId: 1,
    windowId: 1,
    url: 'https://docs.example/page',
    title: 'Docs',
    incognito: false,
    focused: true,
    idle: false,
    inMeeting: false,
  };
  await tracker.observeBrowsing(snap, '2026-12-14T04:00:00.000Z');
  await tracker.observeBrowsing({ ...snap, focused: false }, '2026-12-14T04:03:00.000Z');
  assert.equal(data.activeBrowsingVisit, undefined);
  await tracker.observeBrowsing(snap, '2026-12-14T04:04:00.000Z');
  await tracker.observeBrowsing({ ...snap, idle: true }, '2026-12-14T04:05:00.000Z');
  assert.equal(data.activeBrowsingVisit, undefined);
  await tracker.observeBrowsing(snap, '2026-12-14T04:06:00.000Z');
  data.browsingPaused = true;
  await tracker.observeBrowsing(snap, '2026-12-14T04:07:00.000Z');
  assert.equal(data.activeBrowsingVisit, undefined);
  data.browsingPaused = false;
  await tracker.observeBrowsing(snap, '2026-12-14T04:08:00.000Z');
  await tracker.observeBrowsing({ ...snap, inMeeting: true }, '2026-12-14T04:09:00.000Z');
  assert.equal(data.activeBrowsingVisit, undefined);
});

test('restart finalizes leftover visit at last checkpoint', async () => {
  reset({
    activeBrowsingVisit: {
      visitId: 'visit-1',
      tabId: 1,
      windowId: 1,
      startedAt: '2026-12-14T04:00:00.000Z',
      lastCheckpointAt: '2026-12-14T04:00:30.000Z',
      domain: 'docs.example',
      sanitizedUrl: 'https://docs.example/page',
      pageTitle: 'Docs',
    },
  });
  await tracker.recoverInterruptedVisit();
  assert.equal(data.activeBrowsingVisit, undefined);
  assert.equal(data.browsingQueue[0].endedAt, '2026-12-14T04:00:30.000Z');
  assert.equal(data.browsingQueue[0].ended, true);
});

test('duplicate visit delivery keeps the later endedAt', async () => {
  reset();
  await tracker.observeBrowsing(
    {
      tabId: 1,
      windowId: 1,
      url: 'https://docs.example/page',
      title: 'Docs',
      incognito: false,
      focused: true,
      idle: false,
      inMeeting: false,
    },
    '2026-12-14T04:00:00.000Z',
  );
  await tracker.checkpointActiveVisit('2026-12-14T04:00:30.000Z');
  await tracker.checkpointActiveVisit('2026-12-14T04:00:20.000Z');
  const row = data.browsingQueue.find((item) => item.id === data.browsingQueue[0].id);
  assert.ok(row.endedAt >= '2026-12-14T04:00:30.000Z');
});

test('hostname exclusion rule matches exact and subdomains, rejects lookalikes', () => {
  const ignored = ['example.com'];
  assert.equal(sanitizer.domainIsIgnored('example.com', ignored), true);
  assert.equal(sanitizer.domainIsIgnored('www.example.com', ignored), true);
  assert.equal(sanitizer.domainIsIgnored('docs.example.com', ignored), true);
  assert.equal(sanitizer.domainIsIgnored('notexample.com', ignored), false);
  assert.equal(sanitizer.domainIsIgnored('evil-example.com', ignored), false);
  assert.equal(sanitizer.domainIsIgnored('example.com.evil.test', ignored), false);
  assert.deepEqual(sanitizer.matchingIgnoredDomains('docs.example.com', ignored), ['example.com']);
  assert.equal(sanitizer.normalizeDomain('https://www.GitHub.com/org/repo?x=1'), 'github.com');
});

test('eligibleDomainFromUrl accepts http/https and localhost, and rejects internal pages', () => {
  assert.equal(sanitizer.eligibleDomainFromUrl('https://www.angular.dev/docs'), 'angular.dev');
  assert.equal(sanitizer.eligibleDomainFromUrl('https://angular.dev/docs', true), null);
  assert.equal(sanitizer.eligibleDomainFromUrl('chrome://extensions'), null);
  assert.equal(sanitizer.eligibleDomainFromUrl('file:///C:/temp/a.html'), null);
  assert.equal(sanitizer.eligibleDomainFromUrl('http://localhost:4200/app'), 'localhost:4200');
  assert.equal(sanitizer.eligibleDomainFromUrl('http://127.0.0.1:4200/'), '127.0.0.1:4200');
  assert.equal(sanitizer.eligibleDomainFromUrl('http://localhost:4300/'), 'localhost:4300');
});

test('ignoring during an active visit stops at click and excludes subsequent visits while keeping meetings', async () => {
  reset({
    sessions: {
      'abc-defg-hij': {
        sessionId: 'opaque-meet-id',
        ownerTabId: 9,
        joinedAt: '2026-12-14T04:00:00.000Z',
        lastCheckpointAt: '2026-12-14T04:00:00.000Z',
        pickerShown: true,
        elapsedSeconds: 0,
        provider: 'google_meet',
      },
    },
  });
  const snap = {
    tabId: 1,
    windowId: 1,
    url: 'https://docs.example.com/guide',
    title: 'Guide',
    incognito: false,
    focused: true,
    idle: false,
    inMeeting: false,
  };
  await tracker.observeBrowsing(snap, '2026-12-14T04:00:00.000Z');
  // User clicks Ignore this site at 04:02
  data.ignoredDomains = ['docs.example.com'];
  await tracker.finalizeActiveVisit('2026-12-14T04:02:00.000Z');
  assert.equal(data.activeBrowsingVisit, undefined);
  assert.equal(data.browsingQueue.length, 1);
  assert.equal(data.browsingQueue[0].endedAt, '2026-12-14T04:02:00.000Z');
  assert.equal(data.browsingQueue[0].ended, true);

  // Subsequent navigation on ignored site does not enqueue anything
  await tracker.observeBrowsing({ ...snap, url: 'https://docs.example.com/api' }, '2026-12-14T04:03:00.000Z');
  assert.equal(data.activeBrowsingVisit, undefined);
  assert.equal(data.browsingQueue.length, 1);

  // Meeting session stays untouched
  assert.equal(Object.keys(data.sessions).length, 1);
  assert.equal(data.sessions['abc-defg-hij'].sessionId, 'opaque-meet-id');
});

test('pre-opt-in ignore keeps browsing off until explicitly enabled, then excludes ignored site', async () => {
  reset({
    browsingTrackingEnabled: false,
    ignoredDomains: ['private.example.com'],
  });
  const snap = {
    tabId: 1,
    windowId: 1,
    url: 'https://private.example.com/mail',
    title: 'Mail',
    incognito: false,
    focused: true,
    idle: false,
    inMeeting: false,
  };
  // Disabled state: nothing recorded
  await tracker.observeBrowsing(snap, '2026-12-14T04:00:00.000Z');
  assert.equal(data.browsingQueue.length, 0);

  // Enabled later: ignored site still excluded, other site tracked
  data.browsingTrackingEnabled = true;
  await tracker.observeBrowsing(snap, '2026-12-14T04:05:00.000Z');
  assert.equal(data.browsingQueue.length, 0);
  await tracker.observeBrowsing({ ...snap, url: 'https://public.example.com/docs', title: 'Docs' }, '2026-12-14T04:06:00.000Z');
  assert.equal(data.browsingQueue.length, 1);
  assert.equal(data.browsingQueue[0].domain, 'public.example.com');
});

test('formatTodayDuration formats all required ranges and reserves 0 mins for confirmed zero', () => {
  assert.equal(todayFmt.formatTodayDuration(null), '—');
  assert.equal(todayFmt.formatTodayDuration(undefined), '—');
  assert.equal(todayFmt.formatTodayDuration(-10), '—');
  assert.equal(todayFmt.formatTodayDuration(0), '0 mins');
  assert.equal(todayFmt.formatTodayDuration(59), '0 mins');
  assert.equal(todayFmt.formatTodayDuration(60), '1 min');
  assert.equal(todayFmt.formatTodayDuration(28 * 60), '28 mins');
  assert.equal(todayFmt.formatTodayDuration(60 * 60), '1 hr');
  assert.equal(todayFmt.formatTodayDuration(61 * 60), '1 hr 1 min');
  assert.equal(todayFmt.formatTodayDuration(88 * 60), '1 hr 28 mins');
  assert.equal(todayFmt.formatTodayDuration(120 * 60), '2 hrs');
  assert.equal(todayFmt.formatTodayDuration(125 * 60), '2 hrs 5 mins');
});

test('resolveCachedTodaySummary honors Asia/Kolkata day boundary and offline stale flag', () => {
  // 2026-12-14 00:15 IST is 2026-12-13T18:45:00Z
  const istMorning = new Date('2026-12-13T18:45:00.000Z');
  assert.equal(todayFmt.todayDateInTimeZone('Asia/Kolkata', istMorning), '2026-12-14');

  const sameDay = todayFmt.resolveCachedTodaySummary(
    {
      ownerUserId: 'user-1',
      date: '2026-12-14',
      timeZone: 'Asia/Kolkata',
      meetingSeconds: 5280,
      syncedAt: '2026-12-13T18:40:00.000Z',
    },
    true,
    istMorning,
  );
  assert.equal(sameDay.meetingSeconds, 5280);
  assert.equal(sameDay.stale, true);

  // Yesterday's cached summary must NOT be shown after midnight IST
  const yesterday = todayFmt.resolveCachedTodaySummary(
    {
      ownerUserId: 'user-1',
      date: '2026-12-13',
      timeZone: 'Asia/Kolkata',
      meetingSeconds: 5280,
      syncedAt: '2026-12-13T18:00:00.000Z',
    },
    true,
    istMorning,
  );
  assert.equal(yesterday.meetingSeconds, null);
  assert.equal(yesterday.stale, false);
});

test('teams detector ignores links, pre-join, lobby, and desktop handoff', () => {
  const base = 'https://teams.microsoft.com/l/meetup-join/19%3Ameeting/0';
  assert.equal(
    teams.classifyTeamsPage({
      url: base,
      bodyText: 'Join now',
      hasExitControl: false,
      toolbarControlCount: 0,
      hasMeetingStage: false,
      hasPreJoin: true,
      hasLobby: false,
      hasHandoffControl: false,
      hasEndedNotice: false,
    }),
    'ignored',
  );
  assert.equal(
    teams.classifyTeamsPage({
      url: base,
      bodyText: 'Someone in the meeting should let you in',
      hasExitControl: false,
      toolbarControlCount: 0,
      hasMeetingStage: false,
      hasPreJoin: false,
      hasLobby: true,
      hasHandoffControl: false,
      hasEndedNotice: false,
    }),
    'ignored',
  );
  assert.equal(
    teams.classifyTeamsPage({
      url: 'https://teams.microsoft.com/meet/123?p=secret',
      bodyText: 'Open Microsoft Teams',
      hasExitControl: false,
      toolbarControlCount: 0,
      hasMeetingStage: false,
      hasPreJoin: false,
      hasLobby: false,
      hasHandoffControl: true,
      hasEndedNotice: false,
    }),
    'handoff',
  );
  assert.equal(teams.teamsMeetingKey('https://teams.microsoft.com/meet/abc?p=secret#frag'), 'teams:abc');
});

test('teams detector starts for a solo organizer with Leave and ignores mic state', () => {
  assert.equal(
    teams.classifyTeamsPage({
      url: 'https://teams.microsoft.com/meet/abc',
      bodyText: 'Leave People Chat Share',
      hasExitControl: true,
      toolbarControlCount: 1,
      hasMeetingStage: true,
      hasPreJoin: false,
      hasLobby: false,
      hasHandoffControl: false,
      hasEndedNotice: false,
    }),
    'in-call',
  );
  assert.equal(
    teams.classifyTeamsPage({
      url: 'https://teams.live.com/v2/',
      bodyText: 'Camera Mic Share Leave waiting to be admitted',
      hasExitControl: true,
      toolbarControlCount: 1,
      hasMeetingStage: false,
      hasPreJoin: true,
      hasLobby: true,
      hasHandoffControl: false,
      hasEndedNotice: false,
    }),
    'in-call',
  );
  assert.equal(
    teams.classifyTeamsPage({
      url: 'https://teams.microsoft.com/v2/',
      bodyText: 'Chat',
      hasExitControl: false,
      toolbarControlCount: 1,
      hasMeetingStage: false,
      hasPreJoin: false,
      hasLobby: false,
      hasHandoffControl: false,
      hasEndedNotice: false,
    }),
    'ignored',
  );
});

test('duplicate navigation events create one visit', async () => {
  reset();
  const base = {
    tabId: 1,
    windowId: 1,
    url: 'http://localhost:4200/dashboard',
    title: 'Dashboard',
    incognito: false,
    focused: true,
    idle: false,
    inMeeting: false,
  };
  await tracker.observeBrowsing(base, '2026-12-15T04:00:00.000Z');
  await Promise.all([
    tracker.observeBrowsing({ ...base, url: 'http://localhost:4200/reports', title: 'Reports' }, '2026-12-15T04:02:00.000Z'),
    tracker.observeBrowsing({ ...base, url: 'http://localhost:4200/reports', title: 'Reports' }, '2026-12-15T04:02:00.000Z'),
    tracker.observeBrowsing({ ...base, url: 'http://localhost:4200/reports', title: 'Reports ready' }, '2026-12-15T04:02:01.000Z'),
  ]);
  const started = data.browsingQueue.filter((row) => row.sanitizedUrl === 'http://localhost:4200/reports');
  assert.equal(started.length, 1);
  assert.equal(data.activeBrowsingVisit.visitId, started[0].id);
  assert.equal(data.activeBrowsingVisit.startedAt, '2026-12-15T04:02:00.000Z');
  assert.equal(data.activeBrowsingVisit.pageTitle, 'Reports ready');
});

test('timed browsing acceptance attributes 360 seconds across 540 elapsed', async () => {
  reset();
  const base = {
    tabId: 1,
    windowId: 1,
    title: 'Page',
    incognito: false,
    focused: true,
    idle: false,
    inMeeting: false,
  };
  const at = (seconds) => new Date(Date.parse('2026-12-15T03:30:00.000Z') + seconds * 1000).toISOString();
  await tracker.observeBrowsing({ ...base, url: 'http://localhost:4200/dashboard', title: 'Dashboard' }, at(0));
  await tracker.observeBrowsing({ ...base, url: 'http://localhost:4200/dashboard', title: 'Dashboard updated' }, at(60));
  await tracker.observeBrowsing({ ...base, url: 'http://localhost:4200/reports', title: 'Reports' }, at(120));
  await tracker.observeBrowsing({ ...base, url: 'http://localhost:4300/', title: 'Other app' }, at(210));
  await tracker.observeBrowsing({ ...base, url: 'http://localhost:4300/', focused: false }, at(270));
  await tracker.observeBrowsing({ ...base, url: 'https://example.com/docs', title: 'Docs' }, at(390));
  data.ignoredDomains = ['example.com'];
  await tracker.observeBrowsing({ ...base, url: 'https://example.com/docs', title: 'Docs' }, at(480));
  await tracker.observeBrowsing({ ...base, url: 'https://example.com/docs', title: 'Docs' }, at(540));

  assert.equal(data.activeBrowsingVisit, undefined);
  const ended = data.browsingQueue.filter((row) => row.ended);
  const seconds = (row) => Math.floor((Date.parse(row.endedAt) - Date.parse(row.startedAt)) / 1000);
  const byUrl = Object.fromEntries(ended.map((row) => [row.sanitizedUrl, seconds(row)]));
  assert.deepEqual(byUrl, {
    'http://localhost:4200/dashboard': 120,
    'http://localhost:4200/reports': 90,
    'http://localhost:4300/': 60,
    'https://example.com/docs': 90,
  });
  assert.equal(ended.reduce((sum, row) => sum + seconds(row), 0), 360);
  assert.equal(data.browsingTodaySeconds, 360);
});

test('a visit crossing midnight credits only the Asia/Kolkata portion to that day', async () => {
  reset();
  const snap = {
    tabId: 1,
    windowId: 1,
    url: 'http://localhost:4200/dashboard',
    title: 'Dashboard',
    incognito: false,
    focused: true,
    idle: false,
    inMeeting: false,
  };
  await tracker.observeBrowsing(snap, '2026-12-14T18:20:00.000Z');
  await tracker.observeBrowsing({ ...snap, focused: false }, '2026-12-14T18:40:00.000Z');
  assert.equal(data.browsingTodayDate, '2026-12-15');
  assert.equal(data.browsingTodaySeconds, 600);
});

