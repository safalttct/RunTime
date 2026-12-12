import type * as vscode from 'vscode';

export const TODAY_SECONDS_KEY = 'runtime.todayCodingSeconds';
export const TODAY_DATE_KEY = 'runtime.todayCodingDate';
export const REPORT_TIME_ZONE = 'Asia/Kolkata';

/**
 * Status-bar style: "2 hrs 44 mins".
 * While coding (`active`), minutes round up and never show below 1 min.
 */
export function formatTimerLabel(totalSeconds: number, opts?: { active?: boolean }): string {
  let seconds = Math.max(0, Math.floor(totalSeconds));
  if (opts?.active) {
    seconds = Math.max(60, Math.ceil(seconds / 60) * 60);
  }

  const h = Math.floor(seconds / 3600);
  const m = Math.floor((seconds % 3600) / 60);

  if (h === 0 && m === 0) {
    return '0 mins';
  }

  const hours = h === 1 ? '1 hr' : `${h} hrs`;
  const mins = m === 1 ? '1 min' : `${m} mins`;
  if (h === 0) {
    return mins;
  }
  if (m === 0) {
    return hours;
  }
  return `${hours} ${mins}`;
}

/** Calendar day in Asia/Kolkata (YYYY-MM-DD). Resets only at 12:00 AM IST. */
export function kolkataDateKey(now = new Date()): string {
  return new Intl.DateTimeFormat('en-CA', {
    timeZone: REPORT_TIME_ZONE,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(now);
}

/** Minimal memento used by tests and VS Code globalState. */
export type TimerStore = Pick<vscode.Memento, 'get' | 'update'>;

/**
 * Today’s coding timer.
 * - Hydrates from API (authoritative) after restart
 * - Keeps a local cache for offline
 * - Only resets when the Asia/Kolkata calendar day rolls (12 AM IST)
 */
export class CodingTimer {
  private settledSeconds = 0;
  private sessionStartedAt: number | null = null;
  private tickTimer: ReturnType<typeof setInterval> | undefined;
  private onChange: ((seconds: number, active: boolean) => void) | undefined;
  private loadedDay: string | undefined;
  private reportTimeZone = REPORT_TIME_ZONE;

  constructor(private readonly globalState: TimerStore) {
    this.loadTodayFromStore();
  }

  setOnChange(handler: (seconds: number, active: boolean) => void): void {
    this.onChange = handler;
  }

  /** Day boundary from today-summary. Unknown zones stay on Asia/Kolkata. */
  setReportTimeZone(timeZone: string): void {
    try {
      Intl.DateTimeFormat('en-CA', { timeZone });
    } catch {
      return;
    }
    if (this.reportTimeZone === timeZone) {
      return;
    }
    this.reportTimeZone = timeZone;
    this.rollDayIfNeeded(new Date());
  }

  get active(): boolean {
    return this.sessionStartedAt !== null;
  }

  /** Seconds in the open live session only (0 when idle). */
  liveElapsedSeconds(now = Date.now()): number {
    if (this.sessionStartedAt === null) {
      return 0;
    }
    return Math.max(0, Math.floor((now - this.sessionStartedAt) / 1000));
  }

  get dayKey(): string | undefined {
    return this.loadedDay;
  }

  /** Total seconds for today including the live session. */
  currentSeconds(now = Date.now()): number {
    this.rollDayIfNeeded(new Date(now));
    if (this.sessionStartedAt === null) {
      return this.settledSeconds;
    }
    return this.settledSeconds + Math.max(0, Math.floor((now - this.sessionStartedAt) / 1000));
  }

  /**
   * Apply server “today” total. Same Kolkata day → take max(local, api).
   * Different day → replace with API (day already rolled).
   */
  applyServerToday(codingSeconds: number, date: string, now = Date.now()): void {
    const today = this.dateKey(new Date(now));
    const seconds = Math.max(0, Math.floor(codingSeconds));

    if (date !== today) {
      // Stale payload from a previous IST day — ignore.
      return;
    }

    if (this.loadedDay !== today) {
      this.settledSeconds = seconds;
      this.sessionStartedAt = null;
      this.loadedDay = today;
      this.clearTick();
      this.persistSync();
      this.emit(now);
      return;
    }

    // Never shrink below what we already know for this IST day (covers offline gaps).
    if (seconds > this.settledSeconds) {
      this.settledSeconds = seconds;
      this.persistSync();
      this.emit(now);
    }
  }

  startSession(now = Date.now()): void {
    this.rollDayIfNeeded(new Date(now));
    if (this.sessionStartedAt !== null) {
      return;
    }
    this.sessionStartedAt = now;
    this.ensureTick();
    this.emit(now);
  }

  stopSession(now = Date.now()): void {
    if (this.sessionStartedAt === null) {
      return;
    }
    this.rollDayIfNeeded(new Date(now));
    const elapsed = Math.max(0, Math.floor((now - this.sessionStartedAt) / 1000));
    this.settledSeconds += elapsed;
    this.sessionStartedAt = null;
    this.persistSync();
    this.clearTick();
    this.emit(now);
  }

  dispose(): void {
    this.stopSession();
    this.clearTick();
  }

  private ensureTick(): void {
    if (this.tickTimer) {
      return;
    }
    this.tickTimer = setInterval(() => {
      this.emit();
    }, 1_000);
  }

  private clearTick(): void {
    if (this.tickTimer) {
      clearInterval(this.tickTimer);
      this.tickTimer = undefined;
    }
  }

  private emit(now = Date.now()): void {
    this.onChange?.(this.currentSeconds(now), this.active);
  }

  private dateKey(now = new Date()): string {
    return new Intl.DateTimeFormat('en-CA', {
      timeZone: this.reportTimeZone,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
    }).format(now);
  }

  private loadTodayFromStore(): void {
    const today = this.dateKey();
    const storedDate = this.globalState.get<string>(TODAY_DATE_KEY);
    if (storedDate === today) {
      this.settledSeconds = Math.max(0, this.globalState.get<number>(TODAY_SECONDS_KEY) ?? 0);
      this.loadedDay = today;
      return;
    }
    this.settledSeconds = 0;
    this.sessionStartedAt = null;
    this.loadedDay = today;
    void this.globalState.update(TODAY_DATE_KEY, today);
    void this.globalState.update(TODAY_SECONDS_KEY, 0);
  }

  private rollDayIfNeeded(now: Date): void {
    const today = this.dateKey(now);
    if (this.loadedDay === today) {
      return;
    }
    // 12:00 AM Asia/Kolkata — reset for the new day.
    this.settledSeconds = 0;
    this.sessionStartedAt = null;
    this.loadedDay = today;
    this.clearTick();
    void this.globalState.update(TODAY_DATE_KEY, today);
    void this.globalState.update(TODAY_SECONDS_KEY, 0);
  }

  private persistSync(): void {
    void this.globalState.update(TODAY_DATE_KEY, this.loadedDay ?? this.dateKey());
    void this.globalState.update(TODAY_SECONDS_KEY, this.settledSeconds);
  }
}
