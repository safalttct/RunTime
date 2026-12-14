/**
 * Pure web-portal idle timeout policy.
 * Applies ONLY to the web portal session — paired IDE/browser plugins stay connected
 * independently of portal inactivity or portal sign-out.
 */

export const DEFAULT_PORTAL_IDLE_TIMEOUT_MINUTES = 30;
export const MIN_PORTAL_IDLE_TIMEOUT_MINUTES = 5;
export const MAX_PORTAL_IDLE_TIMEOUT_MINUTES = 480;

export function clampPortalIdleTimeoutMinutes(minutes: number): number {
  if (!Number.isFinite(minutes)) {
    return DEFAULT_PORTAL_IDLE_TIMEOUT_MINUTES;
  }
  return Math.min(
    MAX_PORTAL_IDLE_TIMEOUT_MINUTES,
    Math.max(MIN_PORTAL_IDLE_TIMEOUT_MINUTES, Math.round(minutes)),
  );
}

export function portalIdleTimeoutMs(minutes: number): number {
  return clampPortalIdleTimeoutMinutes(minutes) * 60 * 1000;
}

export function isPortalIdleExpired(
  lastActivityMs: number,
  nowMs: number,
  timeoutMs: number,
): boolean {
  if (!Number.isFinite(lastActivityMs) || !Number.isFinite(nowMs) || !Number.isFinite(timeoutMs)) {
    return false;
  }
  return nowMs - lastActivityMs >= timeoutMs;
}
