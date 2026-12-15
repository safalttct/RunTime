const UUID_RE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

const BLOCKED_SCHEMES = new Set([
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

export interface RawBrowsingVisit {
  id?: unknown;
  startedAt?: unknown;
  endedAt?: unknown;
  domain?: unknown;
  sanitizedUrl?: unknown;
  pageTitle?: unknown;
  ended?: unknown;
}

export interface ParsedBrowsingVisit {
  id: string;
  startedAt: string;
  endedAt: string;
  domain: string;
  sanitizedUrl: string;
  pageTitle: string;
  ended: boolean;
}

export function sanitizePageTitle(raw: string): string {
  const trimmed = raw.replace(/\s+/g, ' ').trim().slice(0, 300);
  if (!trimmed) return '';
  if (/(password|token|secret|api key|one[- ]time|otp)/i.test(trimmed)) {
    return 'Sensitive page';
  }
  return trimmed;
}

export function sanitizeBrowsingUrl(raw: string): { domain: string; sanitizedUrl: string } | null {
  let parsed: URL;
  try {
    parsed = new URL(raw);
  } catch {
    return null;
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    return null;
  }
  if (BLOCKED_SCHEMES.has(parsed.protocol)) {
    return null;
  }
  const hostname = parsed.hostname.toLowerCase().replace(/\.$/, '').replace(/^www\./, '').replace(/^\[|\]$/g, '');
  if (!hostname) {
    return null;
  }
  const host = parsed.port
    ? hostname.includes(':')
      ? `[${hostname}]:${parsed.port}`
      : `${hostname}:${parsed.port}`
    : hostname;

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
  const sanitizedUrl = `${parsed.protocol}//${host}${path === '/' ? '/' : path}`.slice(0, 2048);
  return { domain: host.slice(0, 253), sanitizedUrl };
}

export function parseBrowsingVisit(raw: RawBrowsingVisit): ParsedBrowsingVisit | null {
  const id = typeof raw.id === 'string' ? raw.id : '';
  if (!UUID_RE.test(id)) return null;

  const startedAt = typeof raw.startedAt === 'string' ? raw.startedAt : '';
  const endedAt = typeof raw.endedAt === 'string' ? raw.endedAt : '';
  const startMs = Date.parse(startedAt);
  const endMs = Date.parse(endedAt);
  if (!Number.isFinite(startMs) || !Number.isFinite(endMs) || endMs < startMs) return null;
  if (endMs - startMs > 12 * 60 * 60 * 1000) return null;

  const urlRaw = typeof raw.sanitizedUrl === 'string' ? raw.sanitizedUrl : '';
  const cleaned = sanitizeBrowsingUrl(urlRaw);
  if (!cleaned) return null;

  const domainRaw = typeof raw.domain === 'string' ? raw.domain.trim().toLowerCase() : '';
  const domain = domainRaw && domainRaw === cleaned.domain ? domainRaw : cleaned.domain;
  const title = sanitizePageTitle(typeof raw.pageTitle === 'string' ? raw.pageTitle : '');

  return {
    id,
    startedAt: new Date(startMs).toISOString(),
    endedAt: new Date(endMs).toISOString(),
    domain,
    sanitizedUrl: cleaned.sanitizedUrl,
    pageTitle: title,
    ended: raw.ended === true,
  };
}

export const BROWSING_VISIT_BATCH_MAX = 100;
