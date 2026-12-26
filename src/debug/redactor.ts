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
    k.endsWith('_session') ||
    (k.startsWith('x_') && k.endsWith('_token'))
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

function redactSearchParams(params: URLSearchParams): boolean {
  let mutated = false;
  for (const key of Array.from(params.keys())) {
    if (isSensitiveKey(key)) {
      params.set(key, REDACTED_VALUE);
      mutated = true;
    }
  }
  return mutated;
}

function redactUrlHash(rawHash: string): string | null {
  if (!rawHash || rawHash === '#') {
    return null;
  }
  const body = rawHash.slice(1);
  const queryIdx = body.indexOf('?');
  if (queryIdx !== -1) {
    const prefix = body.slice(0, queryIdx + 1);
    const params = new URLSearchParams(body.slice(queryIdx + 1));
    if (redactSearchParams(params)) {
      return `#${prefix}${params.toString()}`;
    }
    return null;
  }
  if (body.includes('=')) {
    const params = new URLSearchParams(body);
    if (redactSearchParams(params)) {
      return `#${params.toString()}`;
    }
  }
  return null;
}

function redactUrl(rawUrl: string): string {
  try {
    const parsed = new URL(rawUrl);
    let mutated = false;
    if (parsed.username) {
      parsed.username = REDACTED_VALUE;
      mutated = true;
    }
    if (parsed.password) {
      parsed.password = REDACTED_VALUE;
      mutated = true;
    }
    if (redactSearchParams(parsed.searchParams)) {
      mutated = true;
    }
    const redactedHash = redactUrlHash(parsed.hash);
    if (redactedHash !== null) {
      parsed.hash = redactedHash;
      mutated = true;
    }
    return mutated ? parsed.toString() : rawUrl;
  } catch {
    return rawUrl;
  }
}

function redactInlineStringSecrets(text: string): string {
  // 1. Redact sensitive multipart/form-data part bodies.
  let out = text.replace(
    /(Content-Disposition:\s*form-data\b[^\r\n]*?\bname=["']?([^"';\r\n]+)["']?[^\r\n]*(?:\r?\n(?!\r?\n)[^\r\n]*)*\r?\n\r?\n)([\s\S]*?)(?=\r?\n--[^\r\n]+|$)/gi,
    (fullMatch, headerBlock: string, fieldName: string, partBody: string) => {
      if (isSensitiveKey(fieldName)) {
        return `${headerBlock}${REDACTED_VALUE}`;
      }
      const trimmedPart = partBody.trim();
      if (
        (trimmedPart.startsWith('{') && trimmedPart.endsWith('}')) ||
        (trimmedPart.startsWith('[') && trimmedPart.endsWith(']'))
      ) {
        try {
          const parsed = JSON.parse(trimmedPart) as unknown;
          if (typeof parsed === 'object' && parsed !== null) {
            return `${headerBlock}${JSON.stringify(redactValue(parsed))}`;
          }
        } catch {
          // Fall through to inline redaction below.
        }
      }
      return fullMatch;
    },
  );

  // 2. Redact inline HTTP header lines such as Cookie:, Authorization:, X-CSRF-Token:, etc.
  out = out.replace(
    /(^|[\r\n])\s*(cookie2?|set-cookie2?|authorization|proxy-authorization|x-csrf-?token|x-xsrf-?token|x-session(?:-[a-z0-9-]+)?|x-[a-z0-9-]*token)\s*:\s*([^\r\n]+)/gi,
    (_m, linePrefix: string, headerName: string) => `${linePrefix}${headerName}: ${REDACTED_VALUE}`,
  );

  // 3. Redact Bearer / Basic authorization tokens anywhere in raw text.
  out = out.replace(
    /\b(Bearer|Basic)\s+[A-Za-z0-9._~+/=-]{6,}/gi,
    (_m, scheme: string) => `${scheme} ${REDACTED_VALUE}`,
  );

  // 4. Redact JSON-like `"key": "value"` pairs (covers truncated/malformed/XSSI-prefixed JSON).
  out = out.replace(
    /"([A-Za-z0-9_.-]+)"(\s*:\s*)"((?:\\.|[^"\\])*)"/g,
    (fullMatch, key: string, sep: string, val: string) => {
      if (!isSensitiveKey(key) || val === REDACTED_VALUE) {
        return fullMatch;
      }
      return `"${key}"${sep}"${REDACTED_VALUE}"`;
    },
  );

  // 5. Redact `key="value"` and `key=value` pairs for sensitive keys.
  out = out.replace(
    /\b([A-Za-z0-9_.-]+)\s*=\s*"([^"]*)"/g,
    (fullMatch, key: string, val: string) => {
      if (!isSensitiveKey(key) || val === REDACTED_VALUE) {
        return fullMatch;
      }
      return `${key}="${REDACTED_VALUE}"`;
    },
  );
  out = out.replace(
    /\b([A-Za-z0-9_.-]+)=([^&\s;\r\n"']+)/g,
    (fullMatch, key: string, val: string) => {
      if (!isSensitiveKey(key) || val === REDACTED_VALUE) {
        return fullMatch;
      }
      return `${key}=${REDACTED_VALUE}`;
    },
  );

  return out;
}

/** Deep-redacts sensitive header/query/body secrets in strings, arrays, and plain objects. */
export function redactValue(value: unknown, seen = new WeakSet<object>()): unknown {
  if (value === null || value === undefined) {
    return value;
  }
  if (typeof value === 'string') {
    const trimmed = value.trim();
    const jsonCandidate = trimmed.startsWith(")]}',")
      ? trimmed.slice(5).trimStart()
      : trimmed;
    if (
      (jsonCandidate.startsWith('{') && jsonCandidate.endsWith('}')) ||
      (jsonCandidate.startsWith('[') && jsonCandidate.endsWith(']'))
    ) {
      try {
        const parsed = JSON.parse(jsonCandidate) as unknown;
        if (typeof parsed === 'object' && parsed !== null) {
          const serialized = JSON.stringify(redactValue(parsed, seen));
          return trimmed.startsWith(")]}',") ? `)]}',\n${serialized}` : serialized;
        }
      } catch {
        // Fall through to raw string redaction for malformed/truncated JSON.
      }
    }
    return redactInlineStringSecrets(value);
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
