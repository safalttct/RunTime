export type ZoomPageState = 'in-call' | 'handoff' | 'ended' | 'ignored';

export interface ZoomPageSnapshot {
  url: string;
  bodyText: string;
  /** Host "End" / "End Meeting" or participant "Leave" / "Leave Meeting" control. */
  hasExitControl?: boolean;
  /** Legacy alias for participant/host exit control. */
  hasLeaveControl: boolean;
  /** Number of distinct in-call toolbar controls (Participants, Host tools, Mute, Video, Share, Chat, Reactions, Record). */
  toolbarControlCount?: number;
  hasMeetingFooter: boolean;
  /** Active meeting stage container (video/canvas/meeting client) that stays mounted during toolbar auto-hide. */
  hasMeetingStage?: boolean;
  hasHandoffControl: boolean;
  /** Explicit post-call / ended / left screen notice. */
  hasEndedNotice?: boolean;
}

const WAITING_ROOM =
  /waiting for the host|host will let you in|please wait, the meeting host|you are in the waiting room|the host will admit you|leave waiting room/i;
const PREVIEW = /enter meeting info|enter your name|your name\b|join from your browser/i;
const HOME = /sign in to start|schedule a meeting|join a meeting/i;
const ENDED =
  /this meeting has been ended|the host has ended this meeting|meeting has ended|you have left the meeting|you left the meeting|thank you for attending|rejoin meeting/i;
const HANDOFF_TEXT = /open zoom workplace|launch meeting/i;

const EXIT_BUTTON_RE = /^(end|end meeting|end call|leave|leave meeting|leave call)$/i;
const EXIT_PHRASE_RE = /\b(end meeting|end call|leave meeting|leave call)\b/i;
const EXIT_EXCLUDE_RE = /\b(waiting room|computer audio|leave audio|end-to-end|calendar|send|friend|attend|recommend|trend|extend|depend|append|legend|weekend|background|blend|defend|amend|ascend|descend|suspend|transcend|offend|pretend|contend|intend|spend|bend|lend|mend|rend|tend|vend|wend)\b/i;

const TOOLBAR_PATTERNS: Array<[string, RegExp]> = [
  ['participants', /\bparticipants?\b/i],
  ['host_tools', /\b(host tools|security)\b/i],
  ['audio', /\b(mute|unmute|join audio|audio settings|microphone)\b/i],
  ['video', /\b(start video|stop video)\b/i],
  ['share', /\b(share screen|new share|stop share|^share$)\b/i],
  ['chat', /(^chat$|\bopen the chat\b|\bmeeting chat\b)/i],
  ['reactions', /\breactions?\b/i],
  ['record', /\b(record|pause recording|stop recording)\b/i],
];

export function isZoomMeetingPath(pathname: string): boolean {
  const parts = pathname.split('/').filter(Boolean);
  const wc = parts.findIndex((part) => part.toLowerCase() === 'wc');
  if (wc >= 0) {
    const seg = (parts[wc + 1] ?? '').toLowerCase();
    if (!seg || seg === 'home' || seg === 'join' || seg === 'leave' || seg === 'signin' || seg === 'signup') {
      return false;
    }
    const action = (parts[wc + 2] ?? '').toLowerCase();
    return action === '' || action === 'start' || action === 'join';
  }
  const s = parts.findIndex((part) => part.toLowerCase() === 's');
  return s >= 0 && Boolean(parts[s + 1]);
}

export function zoomMeetingKey(url: string): string {
  try {
    const parsed = new URL(url);
    const parts = parsed.pathname.split('/').filter(Boolean);
    const wc = parts.findIndex((part) => part.toLowerCase() === 'wc');
    if (wc >= 0 && parts[wc + 1]) {
      const id = parts[wc + 1].replace(/\D/g, '') || parts[wc + 1];
      return `zoom:${id}`;
    }
    const j = parts.findIndex((part) => part.toLowerCase() === 'j' || part.toLowerCase() === 's');
    if (j >= 0 && parts[j + 1]) {
      return `zoom:${parts[j + 1].replace(/\D/g, '') || parts[j + 1]}`;
    }
    return `zoom:${parsed.hostname}${parsed.pathname}`;
  } catch {
    return 'zoom:unknown';
  }
}

export function classifyZoomPage(snapshot: ZoomPageSnapshot): ZoomPageState {
  const text = snapshot.bodyText ?? '';
  const hasExit = Boolean(snapshot.hasExitControl || snapshot.hasLeaveControl);
  const toolbarCount = snapshot.toolbarControlCount ?? (snapshot.hasMeetingFooter && hasExit ? 2 : 0);

  const path = (() => {
    try {
      return new URL(snapshot.url).pathname;
    } catch {
      return '';
    }
  })();

  const meetingPath = isZoomMeetingPath(path);
  const ended = Boolean(snapshot.hasEndedNotice) || ENDED.test(text);

  // Explicit post-call screen without active exit/toolbar controls.
  if (ended && !hasExit && toolbarCount < 2) {
    return 'ended';
  }

  // Waiting room: participant may have a "Leave" button, but never has in-call toolbar controls (Participants / Host tools / Share / Chat).
  if (WAITING_ROOM.test(text) && toolbarCount < 2) {
    return 'ignored';
  }

  // Confirmed in-call on a Zoom Web Client meeting route.
  // Never trigger on URL match alone: require real meeting controls (End/Leave or active meeting toolbar).
  if (meetingPath) {
    const strongToolbar = toolbarCount >= 3 || (snapshot.hasMeetingFooter && toolbarCount >= 2);
    if (hasExit || strongToolbar) {
      if (PREVIEW.test(text) && !hasExit && toolbarCount < 3) {
        return 'ignored';
      }
      return 'in-call';
    }
  }

  // Native Zoom Workplace app handoff on /j/ or /wc/join launcher pages.
  const launcher = /\/j\/|\/wc\/join/i.test(path) && !hasExit && !snapshot.hasMeetingFooter;
  if (snapshot.hasHandoffControl && !hasExit && (!meetingPath || launcher)) {
    return 'handoff';
  }
  if (launcher && HANDOFF_TEXT.test(text)) {
    return 'handoff';
  }

  if (HOME.test(text)) {
    return 'ignored';
  }

  return 'ignored';
}

function normalizeControlText(el: Element): string {
  const parts = [
    el.getAttribute('aria-label') ?? '',
    el.getAttribute('title') ?? '',
    el.textContent ?? '',
  ];
  return parts
    .map((p) => p.replace(/\s+/g, ' ').trim())
    .filter(Boolean)
    .join(' ');
}

function isExitButton(el: Element): boolean {
  const aria = (el.getAttribute('aria-label') ?? '').replace(/\s+/g, ' ').trim();
  const title = (el.getAttribute('title') ?? '').replace(/\s+/g, ' ').trim();
  const text = (el.textContent ?? '').replace(/\s+/g, ' ').trim();
  const combined = `${aria} ${title} ${text}`.trim();

  if (!combined || EXIT_EXCLUDE_RE.test(combined)) {
    return false;
  }

  if (
    EXIT_BUTTON_RE.test(text) ||
    EXIT_BUTTON_RE.test(aria) ||
    EXIT_BUTTON_RE.test(title) ||
    EXIT_PHRASE_RE.test(combined)
  ) {
    return true;
  }

  const cls = typeof el.className === 'string' ? el.className : '';
  const testId = el.getAttribute('data-testid') ?? '';
  if (
    /footer-button__leave-btn|leave-btn|end-meeting-btn|leave-meeting-btn/i.test(`${cls} ${testId}`) &&
    /\b(end|leave)\b/i.test(combined)
  ) {
    return true;
  }

  return false;
}

export function snapshotFromDocument(doc: Document, url: string): ZoomPageSnapshot {
  const bodyText = doc.body?.innerText ?? '';
  const controls = Array.from(doc.querySelectorAll('button, [role="button"]'));

  let hasExitControl = false;
  const matchedToolbar = new Set<string>();

  for (const el of controls) {
    if (!hasExitControl && isExitButton(el)) {
      hasExitControl = true;
    }
    const label = normalizeControlText(el);
    if (!label) {
      continue;
    }
    for (const [key, pattern] of TOOLBAR_PATTERNS) {
      if (!matchedToolbar.has(key) && pattern.test(label)) {
        matchedToolbar.add(key);
      }
    }
  }

  const footer = doc.querySelector(
    '#wc-footer, .footer__btns-container, [class*="meeting-client"] [class*="footer"], [class*="footer-button"], [data-testid*="footer" i]',
  );

  const stage = doc.querySelector(
    '#zmmtg-root, #meeting-client-inner, .meeting-client, .meeting-app, #wc-container-left, [class*="video-avatar"], [class*="main-layout"], video, canvas[class*="video" i]',
  );

  const handoff = Array.from(doc.querySelectorAll('a, button, [role="button"]')).some((el) => {
    const label = `${el.getAttribute('href') ?? ''} ${el.getAttribute('aria-label') ?? ''} ${el.textContent ?? ''}`;
    return /zoommtg:|open zoom workplace|launch meeting/i.test(label);
  });

  return {
    url,
    bodyText,
    hasExitControl,
    hasLeaveControl: hasExitControl,
    toolbarControlCount: matchedToolbar.size,
    hasMeetingFooter: Boolean(footer),
    hasMeetingStage: Boolean(stage),
    hasHandoffControl: handoff,
    hasEndedNotice: ENDED.test(bodyText),
  };
}
