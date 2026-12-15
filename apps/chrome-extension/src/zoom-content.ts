import type { BackgroundMessage } from './lib/messages';
import { removeProjectPicker, showProjectPicker } from './lib/project-picker';
import {
  classifyZoomPage,
  isZoomMeetingPath,
  snapshotFromDocument,
  zoomMeetingKey,
} from './lib/zoom-detect';

const POLL_MS = 2_000;
const AUTO_HIDE_GRACE_POLLS = 3;

let sessionId = '';
let inCall = false;
let handoff = false;
let missingPolls = 0;
let pollTimer: ReturnType<typeof setInterval> | undefined;
let observer: MutationObserver | undefined;

function sendMessage<T>(message: BackgroundMessage): Promise<T> {
  return chrome.runtime.sendMessage(message);
}

async function emitLeave(leavingSessionId: string): Promise<void> {
  if (!leavingSessionId) {
    return;
  }
  await sendMessage({
    type: 'MEET_STATE',
    sessionId: leavingSessionId,
    inCall: false,
    provider: 'zoom',
  });
  removeProjectPicker();
}

async function syncState(): Promise<void> {
  const href = location.href;
  const snapshot = snapshotFromDocument(document, href);
  const state = classifyZoomPage(snapshot);
  const nextSessionId = zoomMeetingKey(href);
  const onMeetingPath = isZoomMeetingPath(location.pathname);

  const nextHandoff = state === 'handoff';
  if (nextHandoff && !handoff) {
    handoff = true;
    await sendMessage({ type: 'ZOOM_HANDOFF' });
  }
  if (!nextHandoff) {
    handoff = false;
  }

  // SPA navigation from one Zoom meeting to another (or back to Zoom Workplace home).
  if (inCall && sessionId && nextSessionId !== sessionId) {
    const previous = sessionId;
    inCall = false;
    missingPolls = 0;
    await emitLeave(previous);
  }

  if (state === 'in-call') {
    missingPolls = 0;
    if (inCall && sessionId === nextSessionId) {
      return;
    }
    sessionId = nextSessionId;
    inCall = true;
    const response = await sendMessage<{
      primary: boolean;
      showPicker: boolean;
      sessionId: string;
    }>({
      type: 'MEET_STATE',
      sessionId,
      inCall: true,
      provider: 'zoom',
    });
    sessionId = response.sessionId || sessionId;
    if (response.primary && response.showPicker) {
      await showProjectPicker(sessionId);
    }
    return;
  }

  // Not currently detecting in-call controls.
  if (!inCall) {
    // Never emit MEET_STATE(inCall: false) before this frame has confirmed a call —
    // prevents clobbering a sibling frame's session or ending a session during tab reload.
    sessionId = nextSessionId;
    return;
  }

  // Explicit post-call screen or navigated away from the meeting path -> leave immediately.
  if (state === 'ended' || !onMeetingPath) {
    const previous = sessionId;
    inCall = false;
    missingPolls = 0;
    sessionId = nextSessionId;
    await emitLeave(previous);
    return;
  }

  // Toolbar auto-hide resilience: if the meeting stage is still mounted on the same /wc/<id> route,
  // hold the active session instead of dropping it when Zoom hides the bottom toolbar.
  if (snapshot.hasMeetingStage) {
    missingPolls = 0;
    return;
  }

  missingPolls += 1;
  if (missingPolls < AUTO_HIDE_GRACE_POLLS) {
    return;
  }

  const previous = sessionId;
  inCall = false;
  missingPolls = 0;
  sessionId = nextSessionId;
  await emitLeave(previous);
}

chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
  if (message && message.type === 'OPEN_PROJECT_PICKER') {
    const targetSession =
      typeof message.sessionId === 'string' && message.sessionId ? message.sessionId : sessionId;
    if (targetSession) {
      void showProjectPicker(targetSession).then(() => sendResponse({ ok: true }));
      return true;
    }
    sendResponse({ ok: false, error: 'No active Zoom session in this frame.' });
    return false;
  }
  return false;
});

function start(): void {
  void syncState();
  pollTimer = setInterval(() => {
    void syncState();
  }, POLL_MS);

  window.addEventListener('popstate', () => {
    void syncState();
  });
  window.addEventListener('hashchange', () => {
    void syncState();
  });

  let scheduled = false;
  observer = new MutationObserver(() => {
    if (scheduled) {
      return;
    }
    scheduled = true;
    window.setTimeout(() => {
      scheduled = false;
      void syncState();
    }, 250);
  });
  observer.observe(document.documentElement, { childList: true, subtree: true });
}

if (document.readyState === 'loading') {
  document.addEventListener('DOMContentLoaded', start);
} else {
  start();
}

void pollTimer;
void observer;
