import type { ProjectRow } from './api';
import type { CallSessionState } from './storage';
import type { TodaySummaryView } from './today-format';

export type BackgroundMessage =
  | { type: 'GET_STATE'; refreshProjects?: boolean; refreshToday?: boolean; tabUrl?: string; focusedTabId?: number }
  | { type: 'PAIR'; supabaseUrl: string; code: string; label: string }
  | { type: 'DISCONNECT' }
  | { type: 'MEET_STATE'; sessionId: string; inCall: boolean; provider?: 'google_meet' | 'zoom' | 'microsoft_teams' }
  | { type: 'ZOOM_HANDOFF' }
  | { type: 'TEAMS_HANDOFF' }
  | { type: 'ENABLE_BROWSING' }
  | { type: 'DISABLE_BROWSING' }
  | { type: 'PAUSE_BROWSING' }
  | { type: 'RESUME_BROWSING' }
  | { type: 'IGNORE_SITE'; domain?: string }
  | { type: 'RESUME_SITE'; domain?: string }
  | { type: 'REMOVE_IGNORED_DOMAIN'; domain: string }
  | { type: 'ADD_IGNORED_DOMAIN'; domain: string }
  | { type: 'SET_CALL_PROJECT'; sessionId: string; projectId: string | null }
  | { type: 'CREATE_PROJECT'; sessionId: string; name: string }
  | { type: 'PICKER_DISMISSED'; sessionId: string }
  | { type: 'OPEN_PICKER'; sessionId?: string }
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
  onMeetingTab: boolean;
  supabaseUrl?: string;
  sessionExpiresAt?: string;
  projects: ProjectRow[];
  projectsError?: string;
  sessions: Record<string, CallSessionState>;
  sync: { state: string; depth: number; error?: string };
  activeSessionId?: string;
  elapsedSeconds: number;
  projectLabel: string;
  version: string;
  browsing: {
    enabled: boolean;
    paused: boolean;
    status: 'off' | 'tracking' | 'paused' | 'ignored' | 'in-meeting' | 'idle';
    todaySeconds: number;
    currentDomain?: string;
    currentSiteEligible: boolean;
    currentSiteIgnored: boolean;
    currentSiteReason?: 'internal' | 'incognito' | 'permission';
    ignoredDomains: string[];
  };
  todaySummary: TodaySummaryView;
  zoomHandoffNotice: boolean;
  teamsHandoffNotice: boolean;
  /** Provider for the active tab when it is a meeting host, even before a call starts. */
  meetingProvider?: 'google_meet' | 'zoom' | 'microsoft_teams';
}