import { isTrustedPortalUrl, isTrustedSupabaseUrl } from '@runtime/tracking-core';
import * as vscode from 'vscode';
import { randomId } from './uuid';

export const DEVICE_TOKEN_KEY = 'runtime.deviceToken';
export const SESSION_ENROLLED_AT_KEY = 'runtime.sessionEnrolledAt';
export const SESSION_EXPIRES_AT_KEY = 'runtime.sessionExpiresAt';
export const PENDING_SIGNIN_STATE_KEY = 'runtime.pendingSignInState';
/** Last known extension install folder — changes when the VSIX is reinstalled. */
export const EXTENSION_PATH_KEY = 'runtime.extensionPath';
const INSTALL_MARKER_FILE = 'install-marker.json';

/** Absolute device-session lifetime after enroll/pair (matches Chrome: 12 hours). */
export const DEVICE_SESSION_TTL_MS = 12 * 60 * 60 * 1000;

const DEFAULT_PORTAL_URL = 'https://myruntime.vercel.app';

export function getPortalUrl(): string {
  const configured = vscode.workspace.getConfiguration('runtime').get<string>('portalUrl', '').trim();
  const candidate = (configured || DEFAULT_PORTAL_URL).replace(/\/+$/, '');
  // A workspace setting must not redirect sign-in to an arbitrary host.
  return isTrustedPortalUrl(candidate) ? candidate : DEFAULT_PORTAL_URL;
}

/** Empty string when unset or untrusted — the device token is never sent to other hosts. */
export function getSupabaseUrl(): string {
  const configured = vscode.workspace.getConfiguration('runtime').get<string>('supabaseUrl', '').trim();
  return isTrustedSupabaseUrl(configured) ? configured : '';
}

export function deviceLabel(): string {
  return (
    vscode.workspace.getConfiguration('runtime').get<string>('deviceLabel', '').trim() ||
    `${vscode.env.appName} @ ${vscode.env.machineId.slice(0, 8)}`
  );
}

export function sessionTimestamps(
  now = Date.now(),
  opts?: { expiresAt?: string; ttlHours?: number },
): {
  enrolledAt: string;
  expiresAt: string;
} {
  let expiresAt: string | undefined = opts?.expiresAt?.trim() || undefined;
  if (expiresAt) {
    const parsed = Date.parse(expiresAt);
    if (!Number.isFinite(parsed)) {
      expiresAt = undefined;
    }
  }
  if (!expiresAt) {
    const ttlHours = opts?.ttlHours;
    const ttlMs =
      typeof ttlHours === 'number' && Number.isFinite(ttlHours) && ttlHours > 0
        ? Math.round(ttlHours) * 60 * 60 * 1000
        : DEVICE_SESSION_TTL_MS;
    expiresAt = new Date(now + ttlMs).toISOString();
  }
  return {
    enrolledAt: new Date(now).toISOString(),
    expiresAt,
  };
}

export function isSessionExpired(
  enrolledAt: string | undefined,
  expiresAt: string | undefined,
  now = Date.now(),
): boolean {
  if (expiresAt) {
    const expires = Date.parse(expiresAt);
    if (Number.isFinite(expires)) {
      return now >= expires;
    }
  }
  if (enrolledAt) {
    const enrolled = Date.parse(enrolledAt);
    if (Number.isFinite(enrolled)) {
      return now >= enrolled + DEVICE_SESSION_TTL_MS;
    }
  }
  // No timestamps: treat as unsigned so Sign In is shown (re-auth required).
  return true;
}

/** Packaged VSIX uses name `runtime` → id `runtime.runtime` (see scripts/package.mjs). */
function uriSafeExtensionId(extensionId: string): string {
  if (extensionId.includes('@') || extensionId.includes('/')) {
    return 'runtime.runtime';
  }
  return extensionId;
}

export async function buildSignInUrl(
  extensionId: string,
  globalState: vscode.Memento,
): Promise<vscode.Uri> {
  const state = randomId();
  await globalState.update(PENDING_SIGNIN_STATE_KEY, state);

  const portal = getPortalUrl();
  const label = deviceLabel();
  const query = new URLSearchParams({
    source: 'editor',
    label,
    uriScheme: vscode.env.uriScheme,
    extensionId: uriSafeExtensionId(extensionId),
    state,
  });

  return vscode.Uri.parse(`${portal}/extension/connect?${query.toString()}`);
}

export interface EnrollPayload {
  token: string;
  supabaseUrl: string;
  state?: string;
  sessionExpiresAt?: string;
  sessionTtlHours?: number;
}

export function parseEnrollUri(uri: vscode.Uri): EnrollPayload | { error: string } {
  const path = (uri.path || '').replace(/^\//, '').toLowerCase();
  if (path && path !== 'enroll') {
    return { error: 'Unrecognized Runtime callback path.' };
  }

  const params = new URLSearchParams(uri.query);
  // Also accept fragment-style params if present.
  if (uri.fragment) {
    const fragmentParams = new URLSearchParams(uri.fragment);
    for (const [key, value] of fragmentParams.entries()) {
      if (!params.has(key)) {
        params.set(key, value);
      }
    }
  }

  const token = (params.get('token') ?? params.get('deviceToken') ?? '').trim();
  const supabaseUrl = (params.get('supabaseUrl') ?? '').trim();
  const state = (params.get('state') ?? '').trim() || undefined;
  if (!state) {
    return { error: 'Sign-in callback was missing the sign-in state. Click Sign In again.' };
  }
  const sessionExpiresAt = (params.get('sessionExpiresAt') ?? '').trim() || undefined;
  const ttlRaw = (params.get('sessionTtlHours') ?? '').trim();
  const sessionTtlHours = ttlRaw ? Number(ttlRaw) : undefined;

  if (!token) {
    return { error: 'Sign-in callback was missing a device token.' };
  }
  if (!supabaseUrl) {
    return { error: 'Sign-in callback was missing the Supabase URL.' };
  }
  if (!isTrustedSupabaseUrl(supabaseUrl)) {
    return { error: 'Sign-in callback pointed to an untrusted Supabase host. Sign-in was refused.' };
  }

  return {
    token,
    supabaseUrl,
    state,
    sessionExpiresAt,
    sessionTtlHours: Number.isFinite(sessionTtlHours) ? sessionTtlHours : undefined,
  };
}

export async function applyDeviceSession(
  secrets: vscode.SecretStorage,
  globalState: vscode.Memento,
  opts: {
    token: string;
    supabaseUrl?: string;
    sessionExpiresAt?: string;
    sessionTtlHours?: number;
  },
): Promise<void> {
  await secrets.store(DEVICE_TOKEN_KEY, opts.token);
  const stamps = sessionTimestamps(Date.now(), {
    expiresAt: opts.sessionExpiresAt,
    ttlHours: opts.sessionTtlHours,
  });
  await globalState.update(SESSION_ENROLLED_AT_KEY, stamps.enrolledAt);
  await globalState.update(SESSION_EXPIRES_AT_KEY, stamps.expiresAt);
  await globalState.update(PENDING_SIGNIN_STATE_KEY, undefined);

  if (opts.supabaseUrl) {
    await vscode.workspace
      .getConfiguration('runtime')
      .update('supabaseUrl', opts.supabaseUrl, vscode.ConfigurationTarget.Global);
  }
}

export async function clearDeviceSession(
  secrets: vscode.SecretStorage,
  globalState: vscode.Memento,
): Promise<void> {
  await secrets.delete(DEVICE_TOKEN_KEY);
  await globalState.update(SESSION_ENROLLED_AT_KEY, undefined);
  await globalState.update(SESSION_EXPIRES_AT_KEY, undefined);
  await globalState.update(PENDING_SIGNIN_STATE_KEY, undefined);
}

/**
 * VS Code keeps SecretStorage (and often globalState) across uninstall/reinstall
 * for the same extension id, so a device token can silently survive. Detect a
 * fresh install folder / wiped globalStorage and force Sign In again.
 */
export async function shouldForceResignIn(
  context: vscode.ExtensionContext,
  hasDeviceToken: boolean,
): Promise<boolean> {
  if (!hasDeviceToken) {
    await rememberInstall(context);
    return false;
  }

  let markerMissing = false;
  const markerUri = vscode.Uri.joinPath(context.globalStorageUri, INSTALL_MARKER_FILE);
  try {
    await vscode.workspace.fs.stat(markerUri);
  } catch {
    markerMissing = true;
  }

  await rememberInstall(context);

  // Only force Sign In when globalStorage was wiped (uninstall + reinstall).
  // Updating the VSIX changes extensionUri.fsPath (versioned folder) while keeping globalStorage.
  return markerMissing;
}

async function rememberInstall(context: vscode.ExtensionContext): Promise<void> {
  await context.globalState.update(EXTENSION_PATH_KEY, context.extensionUri.fsPath);
  try {
    await vscode.workspace.fs.createDirectory(context.globalStorageUri);
  } catch {
    // directory may already exist
  }
  const markerUri = vscode.Uri.joinPath(context.globalStorageUri, INSTALL_MARKER_FILE);
  const payload = new TextEncoder().encode(
    JSON.stringify({ installedAt: new Date().toISOString(), path: context.extensionUri.fsPath }),
  );
  await vscode.workspace.fs.writeFile(markerUri, payload);
}
