const BLOCKED_PROTOCOLS = new Set([
  'chrome:',
  'chrome-extension:',
  'edge:',
  'about:',
  'file:',
  'view-source:',
  'devtools:',
  'data:',
  'blob:',
  'chrome-search:',
  'chrome-untrusted:',
]);

const SENSITIVE_SEGMENT =
  /^(token|access_token|refresh_token|id_token|auth|oauth|password|passwd|secret|api[_-]?key|session|code|reset|verify|invite)$/i;

const JWT_LIKE = /^[A-Za-z0-9_-]{20,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}$/;

export interface SanitizedPage {
  domain: string;
  sanitizedUrl: string;
  pageTitle: string;
}

/**
 * Normalize a hostname or pasted URL into a canonical lowercase domain without
 * leading `www.` or trailing dot. Returns empty string for invalid inputs.
 */
export function normalizeDomain(input: string): string {
  const trimmed = input.trim();
  if (!trimmed) {
    return '';
  }
  let host = trimmed;
  if (/^[a-z][a-z0-9+.-]*:\/\//i.test(host)) {
    try {
      host = new URL(host).hostname;
    } catch {
      return '';
    }
  } else {
    host = host.split(/[/?#]/)[0] ?? '';
  }
  host = host.toLowerCase().replace(/:\d+$/, '').replace(/\.+$/, '').replace(/^www\./, '');
  if (host.startsWith('[') && host.endsWith(']')) {
    host = host.slice(1, -1);
  }
  if (!host || /\s/.test(host)) {
    return '';
  }
  const port = explicitPort(trimmed);
  if (host === 'localhost' || host.endsWith('.localhost') || host === '127.0.0.1' || host === '::1') {
    return port ? `${host}:${port}` : host;
  }
  if (!/^[a-z0-9.-]+$/.test(host) || !host.includes('.')) {
    return '';
  }
  return port ? `${host}:${port}` : host;
}

function explicitPort(input: string): string {
  try {
    if (/^[a-z][a-z0-9+.-]*:\/\//i.test(input.trim())) {
      return new URL(input.trim()).port;
    }
  } catch {
    return '';
  }
  const host = input.trim().split(/[/?#]/)[0] ?? '';
  const match = host.match(/:(\d+)$/);
  return match?.[1] ?? '';
}

function pageOriginKey(parsed: URL): string {
  const host = parsed.hostname
    .toLowerCase()
    .replace(/\.$/, '')
    .replace(/^\[|\]$/g, '')
    .replace(/^www\./, '');
  const port = parsed.port;
  return port ? `${host}:${port}` : host;
}

/**
 * Hostname exclusion rule: exact normalized hostname match OR subdomain match
 * (preceded by `.`). Lookalike domains like `notexample.com` or
 * `example.com.evil.test` never match `example.com`.
 */
export function domainIsIgnored(domain: string, ignored: readonly string[]): boolean {
  const host = normalizeDomain(domain);
  if (!host) {
    return false;
  }
  return ignored.some((item) => originMatchesIgnored(host, normalizeDomain(item)));
}

function originMatchesIgnored(pageOrigin: string, ignoredOrigin: string): boolean {
  if (!ignoredOrigin) return false;
  const pageHost = pageOrigin.replace(/:\d+$/, '');
  const ignoredHost = ignoredOrigin.replace(/:\d+$/, '');
  const ignoredHasPort = ignoredOrigin !== ignoredHost;
  if (ignoredHasPort) return pageOrigin === ignoredOrigin;
  return pageHost === ignoredHost || pageHost.endsWith(`.${ignoredHost}`);
}

/** Returns all saved ignored-domain entries that match `domain`. */
export function matchingIgnoredDomains(domain: string, ignored: readonly string[]): string[] {
  const host = normalizeDomain(domain);
  if (!host) {
    return [];
  }
  return ignored.filter((item) => {
    const ignoredHost = normalizeDomain(item);
    if (!ignoredHost) {
      return false;
    }
    return originMatchesIgnored(host, ignoredHost);
  });
}

/**
 * Returns the normalized hostname if `rawUrl` is an eligible http/https page
 * (not incognito, not a browser-internal page), otherwise null.
 * Localhost and 127.0.0.1 are tracked.
 */
export function eligibleDomainFromUrl(rawUrl: string, incognito = false): string | null {
  if (incognito || !rawUrl) {
    return null;
  }
  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch {
    return null;
  }
  if (BLOCKED_PROTOCOLS.has(parsed.protocol)) {
    return null;
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    return null;
  }
  const host = parsed.hostname.toLowerCase().replace(/\.$/, '');
  if (!host || host === 'newtab') {
    return null;
  }
  return pageOriginKey(parsed) || null;
}

export function sanitizePageTitle(raw: string): string {
  const trimmed = raw.replace(/\s+/g, ' ').trim().slice(0, 300);
  if (!trimmed) return '';
  if (/(password|token|secret|api key|one[- ]time|otp)/i.test(trimmed)) {
    return 'Sensitive page';
  }
  return trimmed;
}

export function sanitizeBrowsingPage(
  rawUrl: string,
  rawTitle: string,
  options?: { incognito?: boolean; ignoredDomains?: readonly string[] },
): SanitizedPage | null {
  if (options?.incognito) {
    return null;
  }
  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch {
    return null;
  }
  if (BLOCKED_PROTOCOLS.has(parsed.protocol)) {
    return null;
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    return null;
  }
  const host = parsed.hostname.toLowerCase().replace(/\.$/, '').replace(/^\[|\]$/g, '').replace(/^www\./, '');
  if (!host || host === 'newtab') {
    return null;
  }
  const origin = pageOriginKey(parsed);
  if (options?.ignoredDomains && domainIsIgnored(origin, options.ignoredDomains)) {
    return null;
  }

  const segments = parsed.pathname.split('/').map((segment) => {
    if (!segment) return segment;
    let decoded = segment;
    try {
      decoded = decodeURIComponent(segment);
    } catch {
      decoded = segment;
    }
    if (JWT_LIKE.test(decoded) || SENSITIVE_SEGMENT.test(decoded) || decoded.length > 80) {
      return 'redacted';
    }
    if (/^[A-Fa-f0-9]{32,}$/.test(decoded) || /^[A-Za-z0-9_-]{40,}$/.test(decoded)) {
      return 'redacted';
    }
    return segment;
  });
  const path = segments.join('/') || '/';
  const sanitizedUrl = `${parsed.protocol}//${origin}${path === '/' ? '/' : path}`.slice(0, 2048);
  return {
    domain: origin.slice(0, 253),
    sanitizedUrl,
    pageTitle: sanitizePageTitle(rawTitle),
  };
}
