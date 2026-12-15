"use strict";
var __defProp = Object.defineProperty;
var __getOwnPropDesc = Object.getOwnPropertyDescriptor;
var __getOwnPropNames = Object.getOwnPropertyNames;
var __hasOwnProp = Object.prototype.hasOwnProperty;
var __export = (target, all) => {
  for (var name in all)
    __defProp(target, name, { get: all[name], enumerable: true });
};
var __copyProps = (to, from, except, desc) => {
  if (from && typeof from === "object" || typeof from === "function") {
    for (let key of __getOwnPropNames(from))
      if (!__hasOwnProp.call(to, key) && key !== except)
        __defProp(to, key, { get: () => from[key], enumerable: !(desc = __getOwnPropDesc(from, key)) || desc.enumerable });
  }
  return to;
};
var __toCommonJS = (mod) => __copyProps(__defProp({}, "__esModule", { value: true }), mod);

// src/codingTimer.ts
var codingTimer_exports = {};
__export(codingTimer_exports, {
  CodingTimer: () => CodingTimer,
  REPORT_TIME_ZONE: () => REPORT_TIME_ZONE,
  TODAY_DATE_KEY: () => TODAY_DATE_KEY,
  TODAY_SECONDS_KEY: () => TODAY_SECONDS_KEY,
  formatTimerLabel: () => formatTimerLabel,
  kolkataDateKey: () => kolkataDateKey
});
module.exports = __toCommonJS(codingTimer_exports);
var TODAY_SECONDS_KEY = "runtime.todayCodingSeconds";
var TODAY_DATE_KEY = "runtime.todayCodingDate";
var REPORT_TIME_ZONE = "Asia/Kolkata";
function formatTimerLabel(totalSeconds, opts) {
  let seconds = Math.max(0, Math.floor(totalSeconds));
  if (opts?.active) {
    seconds = Math.max(60, Math.ceil(seconds / 60) * 60);
  }
  const h = Math.floor(seconds / 3600);
  const m = Math.floor(seconds % 3600 / 60);
  if (h === 0 && m === 0) {
    return "0 mins";
  }
  const hours = h === 1 ? "1 hr" : `${h} hrs`;
  const mins = m === 1 ? "1 min" : `${m} mins`;
  if (h === 0) {
    return mins;
  }
  if (m === 0) {
    return hours;
  }
  return `${hours} ${mins}`;
}
function kolkataDateKey(now = /* @__PURE__ */ new Date()) {
  return new Intl.DateTimeFormat("en-CA", {
    timeZone: REPORT_TIME_ZONE,
    year: "numeric",
    month: "2-digit",
    day: "2-digit"
  }).format(now);
}
var CodingTimer = class {
  constructor(globalState) {
    this.globalState = globalState;
    this.loadTodayFromStore();
  }
  settledSeconds = 0;
  sessionStartedAt = null;
  tickTimer;
  onChange;
  loadedDay;
  reportTimeZone = REPORT_TIME_ZONE;
  setOnChange(handler) {
    this.onChange = handler;
  }
  /** Day boundary from today-summary. Unknown zones stay on Asia/Kolkata. */
  setReportTimeZone(timeZone) {
    try {
      Intl.DateTimeFormat("en-CA", { timeZone });
    } catch {
      return;
    }
    if (this.reportTimeZone === timeZone) {
      return;
    }
    this.reportTimeZone = timeZone;
    this.rollDayIfNeeded(/* @__PURE__ */ new Date());
  }
  get active() {
    return this.sessionStartedAt !== null;
  }
  /** Seconds in the open live session only (0 when idle). */
  liveElapsedSeconds(now = Date.now()) {
    if (this.sessionStartedAt === null) {
      return 0;
    }
    return Math.max(0, Math.floor((now - this.sessionStartedAt) / 1e3));
  }
  get dayKey() {
    return this.loadedDay;
  }
  /** Total seconds for today including the live session. */
  currentSeconds(now = Date.now()) {
    this.rollDayIfNeeded(new Date(now));
    if (this.sessionStartedAt === null) {
      return this.settledSeconds;
    }
    return this.settledSeconds + Math.max(0, Math.floor((now - this.sessionStartedAt) / 1e3));
  }
  /**
   * Apply server “today” total. Same Kolkata day → take max(local, api).
   * Different day → replace with API (day already rolled).
   */
  applyServerToday(codingSeconds, date, now = Date.now()) {
    const today = this.dateKey(new Date(now));
    const seconds = Math.max(0, Math.floor(codingSeconds));
    if (date !== today) {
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
    if (seconds > this.settledSeconds) {
      this.settledSeconds = seconds;
      this.persistSync();
      this.emit(now);
    }
  }
  startSession(now = Date.now()) {
    this.rollDayIfNeeded(new Date(now));
    if (this.sessionStartedAt !== null) {
      return;
    }
    this.sessionStartedAt = now;
    this.ensureTick();
    this.emit(now);
  }
  stopSession(now = Date.now()) {
    if (this.sessionStartedAt === null) {
      return;
    }
    this.rollDayIfNeeded(new Date(now));
    const elapsed = Math.max(0, Math.floor((now - this.sessionStartedAt) / 1e3));
    this.settledSeconds += elapsed;
    this.sessionStartedAt = null;
    this.persistSync();
    this.clearTick();
    this.emit(now);
  }
  dispose() {
    this.stopSession();
    this.clearTick();
  }
  ensureTick() {
    if (this.tickTimer) {
      return;
    }
    this.tickTimer = setInterval(() => {
      this.emit();
    }, 1e3);
  }
  clearTick() {
    if (this.tickTimer) {
      clearInterval(this.tickTimer);
      this.tickTimer = void 0;
    }
  }
  emit(now = Date.now()) {
    this.onChange?.(this.currentSeconds(now), this.active);
  }
  dateKey(now = /* @__PURE__ */ new Date()) {
    return new Intl.DateTimeFormat("en-CA", {
      timeZone: this.reportTimeZone,
      year: "numeric",
      month: "2-digit",
      day: "2-digit"
    }).format(now);
  }
  loadTodayFromStore() {
    const today = this.dateKey();
    const storedDate = this.globalState.get(TODAY_DATE_KEY);
    if (storedDate === today) {
      this.settledSeconds = Math.max(0, this.globalState.get(TODAY_SECONDS_KEY) ?? 0);
      this.loadedDay = today;
      return;
    }
    this.settledSeconds = 0;
    this.sessionStartedAt = null;
    this.loadedDay = today;
    void this.globalState.update(TODAY_DATE_KEY, today);
    void this.globalState.update(TODAY_SECONDS_KEY, 0);
  }
  rollDayIfNeeded(now) {
    const today = this.dateKey(now);
    if (this.loadedDay === today) {
      return;
    }
    this.settledSeconds = 0;
    this.sessionStartedAt = null;
    this.loadedDay = today;
    this.clearTick();
    void this.globalState.update(TODAY_DATE_KEY, today);
    void this.globalState.update(TODAY_SECONDS_KEY, 0);
  }
  persistSync() {
    void this.globalState.update(TODAY_DATE_KEY, this.loadedDay ?? this.dateKey());
    void this.globalState.update(TODAY_SECONDS_KEY, this.settledSeconds);
  }
};
// Annotate the CommonJS export names for ESM import in node:
0 && (module.exports = {
  CodingTimer,
  REPORT_TIME_ZONE,
  TODAY_DATE_KEY,
  TODAY_SECONDS_KEY,
  formatTimerLabel,
  kolkataDateKey
});
