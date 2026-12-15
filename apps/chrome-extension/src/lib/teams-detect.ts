export type TeamsPageState = 'in-call' | 'handoff' | 'ended' | 'ignored';

export interface TeamsPageSnapshot {
  url: string;
  bodyText: string;
  hasExitControl: boolean;
  toolbarControlCount: number;
  hasMeetingStage: boolean;
  hasPreJoin: boolean;
  hasLobby: boolean;
  hasHandoffControl: boolean;
  hasEndedNotice: boolean;
}

const PREJOIN = /join now|choose your audio and video|computer audio|enter your name to join/i;
const LOBBY = /waiting to be admitted|we.?ll let people know you.?re waiting|someone in the meeting should let you in|you.?re in the lobby/i;
const ENDED = /you left the meeting|you.?ve left the meeting|the meeting has ended|call ended|rejoin/i;
const HANDOFF = /open microsoft teams|open the teams app|continue in the teams app/i;

const EXIT_RE = /^(leave|hang up|leave meeting|leave call)\b/i;
const EXIT_EXCLUDE = /leave a message|leave team|leave channel/i;

const TOOLBAR: Array<[string, RegExp]> = [
  ['people', /\b(people|participants|show participants)\b/i],
  ['chat', /(^chat$|\bmeeting chat\b)/i],
  ['share', /\b(share|share content|share screen)\b/i],
  ['react', /\b(react|reactions|raise)\b/i],
  ['more', /(^more$|\bmore actions\b)/i],
  ['camera', /\b(camera|turn camera|video)\b/i],
  ['mic', /\b(mic|microphone|mute|unmute)\b/i],
];

export function isTeamsMeetingPath(pathname: string): boolean {
  return /\/meet\/|\/meetup-join\/|\/light-meetings\/|\/calling\//i.test(pathname);
}

/** Stable call key with query strings, passcodes, and hashes removed. */
export function teamsMeetingKey(url: string): string {
  try {
    const parsed = new URL(url);
    const path = parsed.pathname;
    const meet = path.match(/\/meet\/([^/]+)/i);
    if (meet?.[1]) {
      return `teams:${meet[1].slice(0, 80)}`;
    }
    const join = path.match(/meetup-join\/([^/]+)/i);
    if (join?.[1]) {
      return `teams:${decodeURIComponent(join[1]).slice(0, 80)}`;
    }
    return `teams:${parsed.hostname}${path}`.slice(0, 160);
  } catch {
    return 'teams:unknown';
  }
}

export function classifyTeamsPage(snapshot: TeamsPageSnapshot): TeamsPageState {
  const text = snapshot.bodyText ?? '';
  const path = (() => {
    try {
      return new URL(snapshot.url).pathname;
    } catch {
      return '';
    }
  })();
  const meetingPath = isTeamsMeetingPath(path);
  const ended = snapshot.hasEndedNotice || ENDED.test(text);
  const prejoin = snapshot.hasPreJoin || (PREJOIN.test(text) && !snapshot.hasExitControl);
  const lobby = snapshot.hasLobby || LOBBY.test(text);
  const handoff = snapshot.hasHandoffControl || HANDOFF.test(text);

  // Leave / Hang up is the in-call signal. Teams keeps that call on /v2/, and chat or
  // lobby text can still be in the page while the call is up.
  if (snapshot.hasExitControl) {
    return 'in-call';
  }
  if (ended && snapshot.toolbarControlCount < 2) {
    return 'ended';
  }
  if (handoff && snapshot.toolbarControlCount < 3) {
    return 'handoff';
  }
  if (lobby && snapshot.toolbarControlCount < 3) {
    return 'ignored';
  }
  if (prejoin) {
    return 'ignored';
  }

  const strongCall = snapshot.hasMeetingStage && snapshot.toolbarControlCount >= 3;
  if (meetingPath && strongCall) {
    return 'in-call';
  }
  return 'ignored';
}

function labelOf(el: Element): string {
  return `${el.getAttribute('aria-label') ?? ''} ${el.getAttribute('data-tid') ?? ''} ${el.textContent ?? ''}`
    .replace(/\s+/g, ' ')
    .trim();
}

function collectDeep(root: ParentNode, selector: string, out: Element[], depth = 0): void {
  if (depth > 6) return;
  for (const el of root.querySelectorAll(selector)) out.push(el);
  for (const el of root.querySelectorAll('*')) {
    if (el.shadowRoot) collectDeep(el.shadowRoot, selector, out, depth + 1);
  }
}

function isExit(el: Element): boolean {
  const tid = el.getAttribute('data-tid') ?? '';
  const aria = (el.getAttribute('aria-label') ?? '').replace(/\s+/g, ' ').trim();
  const text = (el.textContent ?? '').replace(/\s+/g, ' ').trim();
  const combined = `${aria} ${text} ${tid}`;
  if (EXIT_EXCLUDE.test(combined)) return false;
  if (/hangup|call-end|leave-button/i.test(tid) && !/prejoin/i.test(tid)) return true;
  return EXIT_RE.test(aria) || EXIT_RE.test(text);
}

export function snapshotFromDocument(doc: Document, url: string): TeamsPageSnapshot {
  const bodyText = doc.body?.innerText ?? '';
  const controls: Element[] = [];
  collectDeep(doc, 'button, [role="button"]', controls);
  let hasExitControl = false;
  const toolbar = new Set<string>();
  for (const el of controls) {
    if (!hasExitControl && isExit(el)) hasExitControl = true;
    const label = labelOf(el);
    for (const [key, pattern] of TOOLBAR) {
      if (!toolbar.has(key) && pattern.test(label)) toolbar.add(key);
    }
  }
  const stageNodes: Element[] = [];
  collectDeep(
    doc,
    [
      '[data-tid="call-screen"]',
      '[data-tid="calling-screen"]',
      '[data-tid="stage"]',
      '[data-tid="stage-layout"]',
      '[data-tid="call-duration"]',
      '[data-tid*="hangup"]',
      '#calling-unified-bar',
      '[data-tid="calling-unified-bar"]',
      'video',
    ].join(', '),
    stageNodes,
  );
  const prejoinNodes: Element[] = [];
  collectDeep(doc, '[data-tid*="prejoin" i], [data-tid="prejoin-join-button"]', prejoinNodes);
  const lobbyNodes: Element[] = [];
  collectDeep(doc, '[data-tid*="lobby" i]', lobbyNodes);
  const links: Element[] = [];
  collectDeep(doc, 'a, button, [role="button"]', links);
  const handoff = links.some((el) => {
    const label = `${el.getAttribute('href') ?? ''} ${labelOf(el)}`;
    return /msteams:|ms-teams:|open microsoft teams/i.test(label);
  });
  return {
    url,
    bodyText,
    hasExitControl,
    toolbarControlCount: toolbar.size,
    hasMeetingStage: stageNodes.length > 0,
    hasPreJoin: prejoinNodes.length > 0,
    hasLobby: lobbyNodes.length > 0,
    hasHandoffControl: handoff,
    hasEndedNotice: ENDED.test(bodyText),
  };
}
