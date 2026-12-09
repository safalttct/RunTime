import type { ProjectRow } from './api';
import type { CallSessionState } from './storage';

export type BackgroundMessage =
  | { type: 'GET_STATE'; refreshProjects?: boolean }
  | { type: 'PAIR'; supabaseUrl: string; code: string; label: string }
  | { type: 'DISCONNECT' }
  | { type: 'MEET_STATE'; sessionId: string; inCall: boolean }
  | { type: 'SET_CALL_PROJECT'; sessionId: string; projectId: string | null }
  | { type: 'CREATE_PROJECT'; sessionId: string; name: string }
  | { type: 'PICKER_DISMISSED'; sessionId: string }
  | { type: 'MANUAL_START'; sessionId?: string }
  | { type: 'MANUAL_STOP'; sessionId?: string }
  | { type: 'FLUSH' };

/** chrome.storage.local key holding the one-time sign-in nonce for the open portal tab. */
export const PENDING_ENROLL_STATE_KEY = 'pendingEnrollState';

export type ExternalEnrollMessage = {
  type: 'RUNTIME_ENROLL';
  /** Must equal the nonce the popup stored when sign-in started. */
  state?: string;
  supabaseUrl: string;
  deviceToken: string;
  projects?: { id: string; name: string }[];
  sessionExpiresAt?: string;
  sessionTtlHours?: number;
};

export interface BackgroundStateResponse {
  paired: boolean;
  /** True when a previous device session was cleared because it expired. */
  sessionExpired?: boolean;
  /** True when the active browser tab is on meet.google.com. */
  onMeetTab: boolean;
  supabaseUrl?: string;
  sessionExpiresAt?: string;
  projects: ProjectRow[];
  sessions: Record<string, CallSessionState>;
  sync: { state: string; depth: number; error?: string };
  activeSessionId?: string;
  elapsedSeconds: number;
  projectLabel: string;
  version: string;
}