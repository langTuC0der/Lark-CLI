export const REDACTED_VALUE = '[REDACTED]';

/** Captured HTTP request/response entry produced by `plark debug probe`. */
export interface ProbeEntry {
  timestamp: string;
  method: string;
  url: string;
  status: number;
  requestHeaders: Record<string, string>;
  responseHeaders?: Record<string, string>;
  requestBody?: unknown;
  responseBody?: unknown;
}

const SAFE_ENTITY_KEYS = new Set([
  'table_id',
  'record_id',
  'fields',
  'base_token',
  'doc_token',
  'file_token',
  'page_token',
  'next_page_token',
  'wiki_token',
  'media_token',
  'folder_token',
  'obj_token',
  'node_token',
  'app_token',
  'sheet_token',
  'block_token',
  'space_token',
  'bitable_token',
  'token_type',
]);

const SENSITIVE_CONTAINER_OR_PRIMITIVE_KEYS = new Set(['auth', 'session']);

const SENSITIVE_EXACT_KEYS = new Set([
  'cookie',
  'cookies',
  'cookie2',
  'set_cookie',
  'set_cookie2',
  'authorization',
  'proxy_authorization',
  'auth_header',
  'session_id',
  'session_key',
  'session_token',
  'bear_session',
  'sid',
  'x_session',
  'x_token',
  'token',
  'jwt',
  'password',
  'passwd',
  'pwd',
  'secret',
  'api_key',
  'x_api_key',
]);

function normalizeKey(rawKey: string): string {
  return rawKey
    .replace(/([a-z0-9])([A-Z])/g, '$1_$2')
    .replace(/-/g, '_')
    .toLowerCase()
    .trim();
}

/** Returns true when a header, query param, or object key holds auth/session secrets. */
export function isSensitiveKey(rawKey: string): boolean {
  const k = normalizeKey(rawKey);
  if (!k || SAFE_ENTITY_KEYS.has(k)) {
    return false;
  }
  if (SENSITIVE_EXACT_KEYS.has(k) || SENSITIVE_CONTAINER_OR_PRIMITIVE_KEYS.has(k)) {
    return true;
  }
  if (
    k.includes('cookie') ||
    k.includes('csrf') ||
    k.includes('xsrf') ||
    k.includes('authorization') ||
    k.includes('password') ||
    k.includes('passwd') ||
    k.includes('secret') ||
    k.includes('private_key')
  ) {
    return true;
  }
  return (
    k.endsWith('session_token') ||
    k.endsWith('access_token') ||
    k.endsWith('refresh_token') ||
    k.endsWith('auth_token') ||
    k.endsWith('id_token') ||
    k.endsWith('bearer_token') ||
    k.endsWith('oauth_token') ||
    k.endsWith('session_id') ||
    k.endsWith('session_key') ||
    (k.startsWith('x_') && k.endsWith('_token')) ||
    (k.startsWith('x_') && k.endsWith('_session'))
  );
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    return false;
  }
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

function redactHeaders(headers: Record<string, string>): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [key, val] of Object.entries(headers)) {
    out[key] = isSensitiveKey(key) ? REDACTED_VALUE : val;
  }
  return out;
}

function redactUrl(rawUrl: string): string {
  try {
    const parsed = new URL(rawUrl);
    let mutated = false;
    for (const key of Array.from(parsed.searchParams.keys())) {
      if (isSensitiveKey(key)) {
        parsed.searchParams.set(key, REDACTED_VALUE);
        mutated = true;
      }
    }
    return mutated ? parsed.toString() : rawUrl;
  } catch {
    return rawUrl;
  }
}

function redactValue(value: unknown, seen = new WeakSet<object>()): unknown {
  if (value === null || value === undefined) {
    return value;
  }
  if (typeof value === 'string') {
    const trimmed = value.trim();
    if (
      (trimmed.startsWith('{') && trimmed.endsWith('}')) ||
      (trimmed.startsWith('[') && trimmed.endsWith(']'))
    ) {
      try {
        const parsed = JSON.parse(trimmed) as unknown;
        if (typeof parsed === 'object' && parsed !== null) {
          return JSON.stringify(redactValue(parsed, seen));
        }
      } catch {
        return value;
      }
    }
    return value;
  }
  if (typeof value !== 'object') {
    return value;
  }
  if (seen.has(value)) {
    return '[Circular]';
  }
  seen.add(value);

  if (Array.isArray(value)) {
    return value.map((item) => redactValue(item, seen));
  }
  if (!isPlainObject(value)) {
    return value;
  }

  const out: Record<string, unknown> = {};
  for (const [key, val] of Object.entries(value)) {
    const normalized = normalizeKey(key);
    if (SENSITIVE_CONTAINER_OR_PRIMITIVE_KEYS.has(normalized)) {
      if (val === undefined) {
        out[key] = undefined;
      } else {
        out[key] =
          typeof val === 'object' && val !== null ? redactValue(val, seen) : REDACTED_VALUE;
      }
      continue;
    }
    out[key] = isSensitiveKey(key) ? REDACTED_VALUE : redactValue(val, seen);
  }
  return out;
}

/** Returns a deep-redacted copy of a `ProbeEntry`, replacing auth/session secrets with `"[REDACTED]"`. */
export function redactProbeEntry(entry: ProbeEntry): ProbeEntry {
  const redacted: ProbeEntry = {
    timestamp: entry.timestamp,
    method: entry.method,
    url: redactUrl(entry.url),
    status: entry.status,
    requestHeaders: redactHeaders(entry.requestHeaders),
  };

  if (entry.responseHeaders !== undefined) {
    redacted.responseHeaders = redactHeaders(entry.responseHeaders);
  }
  if (entry.requestBody !== undefined) {
    redacted.requestBody = redactValue(entry.requestBody);
  }
  if (entry.responseBody !== undefined) {
    redacted.responseBody = redactValue(entry.responseBody);
  }

  return redacted;
}
