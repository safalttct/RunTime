import type { BackgroundMessage } from './lib/messages';
import { removeProjectPicker, showProjectPicker } from './lib/project-picker';

const POLL_MS = 2_000;

let sessionId = '';
let inCall = false;
let primary = false;
let pollTimer: ReturnType<typeof setInterval> | undefined;
let observer: MutationObserver | undefined;

function meetCodeFromLocation(): string {
  const parts = location.pathname.split('/').filter(Boolean);
  const code = parts.find((p) => /^[a-z]{3}-[a-z]{4}-[a-z]{3}$/i.test(p));
  return (code ?? parts[parts.length - 1] ?? 'meet').toLowerCase();
}

function detectInCall(): boolean {
  const bodyText = document.body?.innerText ?? '';
  if (/you left the meeting|return to home screen|getting ready/i.test(bodyText)) {
    return false;
  }

  const leaveBtn = document.querySelector(
    '[aria-label*="Leave call" i], [data-tooltip*="Leave call" i], button[aria-label*="Leave" i]',
  );
  if (leaveBtn) {
    return true;
  }

  const joinish = Array.from(document.querySelectorAll('button, [role="button"]')).some((el) => {
    const label = `${el.getAttribute('aria-label') ?? ''} ${el.textContent ?? ''}`;
    return /join now|ask to join|ready to join|return to home/i.test(label);
  });
  if (joinish) {
    return false;
  }

  const participants = document.querySelectorAll(
    '[data-self-name], [data-participant-id], [data-requested-participant-id]',
  );
  return participants.length > 0;
}

function sendMessage<T>(message: BackgroundMessage): Promise<T> {
  return chrome.runtime.sendMessage(message);
}

async function syncState(detectedInCall: boolean): Promise<void> {
  sessionId = meetCodeFromLocation();
  const response = await sendMessage<{
    primary: boolean;
    showPicker: boolean;
    sessionId: string;
  }>({
    type: 'MEET_STATE',
    sessionId,
    inCall: detectedInCall,
    provider: 'google_meet',
  });

  primary = response.primary;
  sessionId = response.sessionId || sessionId;

  if (detectedInCall && primary && response.showPicker) {
    await showProjectPicker(sessionId);
  }
  if (!detectedInCall) {
    removeProjectPicker();
  }
}

function tick(): void {
  const next = detectInCall();
  if (next === inCall) {
    return;
  }
  inCall = next;
  void syncState(inCall);
}

function start(): void {
  sessionId = meetCodeFromLocation();
  inCall = detectInCall();
  if (inCall) {
    void syncState(true);
  }

  chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
    if (message && message.type === 'OPEN_PROJECT_PICKER') {
      const targetSession =
        typeof message.sessionId === 'string' && message.sessionId ? message.sessionId : sessionId;
      if (targetSession) {
        void showProjectPicker(targetSession).then(() => sendResponse({ ok: true }));
        return true;
      }
      sendResponse({ ok: false, error: 'No active Meet session.' });
      return false;
    }
    return false;
  });

  pollTimer = setInterval(tick, POLL_MS);
  let scheduled = false;
  observer = new MutationObserver(() => {
    if (scheduled) {
      return;
    }
    scheduled = true;
    window.setTimeout(() => {
      scheduled = false;
      tick();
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
