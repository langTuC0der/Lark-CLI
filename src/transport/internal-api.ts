import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import type { ConfigStore } from '../core/config.js';
import { AuthExpiredError, ExitCode, NotFoundError, PlarkError, UsageError } from '../core/errors.js';
import type { DaemonManager } from '../session/daemon.js';
import {
  defaultCdpConnector,
  isLoginRedirectUrl,
  type CdpConnector,
  type PageLike,
} from './ui-fallback.js';

export { isLoginRedirectUrl, type PageLike } from './ui-fallback.js';

const DEFAULT_MAX_RETRIES = 3;
const DEFAULT_RETRY_BASE_DELAY_MS = 500;

/** Structured HTTP request executed inside the authenticated Lark Web context. */
export interface ApiRequest {
  method: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE';
  path: string;
  query?: Record<string, string | number | boolean | undefined>;
  body?: unknown;
  headers?: Record<string, string>;
  rawResponse?: boolean;
}

/** Structured HTTP response returned by `InternalApiClient`. */
export interface ApiResponse<T = unknown> {
  status: number;
  data: T;
  headers: Record<string, string>;
}

/** Provides an authenticated browser `PageLike` positioned at `targetOrigin`. */
export interface PageProvider {
  withPage<T>(targetOrigin: string, fn: (page: PageLike) => Promise<T>): Promise<T>;
}

/** Configuration options for `InternalApiClient`. */
export interface InternalApiClientOptions {
  pageProvider?: PageProvider;
  connectOverCdp?: CdpConnector;
  maxRetries?: number;
  retryBaseDelayMs?: number;
  sleep?: (ms: number) => Promise<void>;
}

interface EvaluatedResponse {
  status: number;
  url: string;
  headers: Record<string, string>;
  bodyText?: string;
  bodyBase64?: string;
  isJson?: boolean;
}

function defaultSleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function getOriginSafe(rawUrl: string): string | null {
  try {
    return new URL(rawUrl).origin;
  } catch {
    return null;
  }
}

function createCdpPageProvider(
  daemonManager: DaemonManager,
  connectOverCdp: CdpConnector,
): PageProvider {
  return {
    async withPage<T>(targetOrigin: string, fn: (page: PageLike) => Promise<T>): Promise<T> {
      const meta = await daemonManager.ensureRunning();
      const browser = await connectOverCdp(meta.cdpUrl);

      try {
        const context = browser.contexts()[0] ?? (await browser.newContext());
        const pages = context.pages();
        const desiredOrigin = new URL(targetOrigin).origin;

        let page = pages.find((p) => {
          const current = p.url();
          return getOriginSafe(current) === desiredOrigin && !isLoginRedirectUrl(current);
        });

        if (!page) {
          page = pages.find((p) => p.url() === 'about:blank') ?? (await context.newPage());
          await page.goto(desiredOrigin, { waitUntil: 'domcontentloaded' });
        }

        if (isLoginRedirectUrl(page.url())) {
          throw new AuthExpiredError(undefined, { redirectedToLogin: true });
        }

        return await fn(page);
      } finally {
        await browser.close().catch(() => {});
      }
    },
  };
}

function hasHeaderCaseInsensitive(headers: Record<string, string>, name: string): boolean {
  const target = name.toLowerCase();
  return Object.keys(headers).some((k) => k.toLowerCase() === target);
}

function isRetryableStatus(status: number): boolean {
  return status === 429 || (status >= 500 && status <= 599);
}

function parseJsonOrText(text: string, contentType: string | undefined, rawResponse?: boolean): unknown {
  if (rawResponse) {
    return text;
  }
  if (text === '') {
    return null;
  }
  const looksJson =
    Boolean(contentType?.toLowerCase().includes('application/json')) ||
    text.startsWith('{') ||
    text.startsWith('[');
  if (looksJson) {
    try {
      return JSON.parse(text) as unknown;
    } catch {
      return text;
    }
  }
  return text;
}

/** Browser-context `fetch` evaluator for JSON/text API requests (must stay self-contained for `page.evaluate`). */
async function evaluateFetchInPage(arg: {
  url: string;
  method: string;
  headers: Record<string, string>;
  bodyString?: string;
  hasExplicitCsrf: boolean;
}): Promise<EvaluatedResponse> {
  const cookieStr = typeof document !== 'undefined' && typeof document.cookie === 'string' ? document.cookie : '';
  const match = cookieStr.match(/(?:^|;\s*)_csrf_token=([^;]*)/);
  let csrfToken = '';
  if (match && match[1]) {
    try {
      csrfToken = decodeURIComponent(match[1]);
    } catch {
      csrfToken = match[1];
    }
  }

  const reqHeaders: Record<string, string> = { ...arg.headers };
  if (!arg.hasExplicitCsrf && csrfToken) {
    reqHeaders['x-csrftoken'] = csrfToken;
  }

  const res = await fetch(arg.url, {
    method: arg.method,
    headers: reqHeaders,
    body: arg.bodyString,
    credentials: 'include',
    redirect: 'follow',
  });

  const respHeaders: Record<string, string> = {};
  res.headers.forEach((value, key) => {
    if (key.toLowerCase() !== 'set-cookie') {
      respHeaders[key.toLowerCase()] = value;
    }
  });

  const bodyText = await res.text();
  return {
    status: res.status,
    url: res.url || arg.url,
    headers: respHeaders,
    bodyText,
  };
}

/** Browser-context `fetch` evaluator for multipart binary uploads (must stay self-contained for `page.evaluate`). */
async function evaluateUploadInPage(arg: {
  url: string;
  formFields: Record<string, string>;
  fieldName: string;
  fileName: string;
  contentType: string;
  fileBase64: string;
}): Promise<EvaluatedResponse> {
  const cookieStr = typeof document !== 'undefined' && typeof document.cookie === 'string' ? document.cookie : '';
  const match = cookieStr.match(/(?:^|;\s*)_csrf_token=([^;]*)/);
  let csrfToken = '';
  if (match && match[1]) {
    try {
      csrfToken = decodeURIComponent(match[1]);
    } catch {
      csrfToken = match[1];
    }
  }

  const binary = atob(arg.fileBase64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) {
    bytes[i] = binary.charCodeAt(i);
  }
  const blob = new Blob([bytes], { type: arg.contentType });

  const formData = new FormData();
  for (const [key, val] of Object.entries(arg.formFields)) {
    formData.append(key, val);
  }
  formData.append(arg.fieldName, blob, arg.fileName);

  const reqHeaders: Record<string, string> = {};
  if (csrfToken) {
    reqHeaders['x-csrftoken'] = csrfToken;
  }

  const res = await fetch(arg.url, {
    method: 'POST',
    headers: reqHeaders,
    body: formData,
    credentials: 'include',
    redirect: 'follow',
  });

  const respHeaders: Record<string, string> = {};
  res.headers.forEach((value, key) => {
    if (key.toLowerCase() !== 'set-cookie') {
      respHeaders[key.toLowerCase()] = value;
    }
  });

  const bodyText = await res.text();
  return {
    status: res.status,
    url: res.url || arg.url,
    headers: respHeaders,
    bodyText,
  };
}

/** Browser-context `fetch` evaluator for binary downloads (must stay self-contained for `page.evaluate`). */
async function evaluateDownloadInPage(arg: { url: string }): Promise<EvaluatedResponse> {
  const cookieStr = typeof document !== 'undefined' && typeof document.cookie === 'string' ? document.cookie : '';
  const match = cookieStr.match(/(?:^|;\s*)_csrf_token=([^;]*)/);
  let csrfToken = '';
  if (match && match[1]) {
    try {
      csrfToken = decodeURIComponent(match[1]);
    } catch {
      csrfToken = match[1];
    }
  }

  const reqHeaders: Record<string, string> = {};
  if (csrfToken) {
    reqHeaders['x-csrftoken'] = csrfToken;
  }

  const res = await fetch(arg.url, {
    method: 'GET',
    headers: reqHeaders,
    credentials: 'include',
    redirect: 'follow',
  });

  const respHeaders: Record<string, string> = {};
  res.headers.forEach((value, key) => {
    if (key.toLowerCase() !== 'set-cookie') {
      respHeaders[key.toLowerCase()] = value;
    }
  });

  const bytes = new Uint8Array(await res.arrayBuffer());
  let binary = '';
  const chunkSize = 0x8000;
  for (let i = 0; i < bytes.length; i += chunkSize) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunkSize));
  }

  return {
    status: res.status,
    url: res.url || arg.url,
    headers: respHeaders,
    bodyBase64: btoa(binary),
  };
}

/** Executes Lark Web internal API calls inside the authenticated Playwright browser session. */
export class InternalApiClient {
  private readonly pageProvider: PageProvider;
  private readonly maxRetries: number;
  private readonly retryBaseDelayMs: number;
  private readonly sleep: (ms: number) => Promise<void>;

  constructor(
    private readonly configStore: ConfigStore,
    daemonManager: DaemonManager,
    options?: InternalApiClientOptions,
  ) {
    const connector = options?.connectOverCdp ?? (defaultCdpConnector as unknown as CdpConnector);
    this.pageProvider = options?.pageProvider ?? createCdpPageProvider(daemonManager, connector);
    this.maxRetries = options?.maxRetries ?? DEFAULT_MAX_RETRIES;
    this.retryBaseDelayMs = options?.retryBaseDelayMs ?? DEFAULT_RETRY_BASE_DELAY_MS;
    this.sleep = options?.sleep ?? defaultSleep;
  }

  private async requireTenantOrigin(): Promise<string> {
    const cfg = await this.configStore.loadConfig();
    if (!cfg?.tenantOrigin?.trim()) {
      throw new AuthExpiredError();
    }
    return new URL(cfg.tenantOrigin).origin;
  }

  private buildUrl(tenantOrigin: string, reqPath: string, query?: ApiRequest['query']): string {
    const targetUrl = new URL(reqPath, tenantOrigin);
    if (query) {
      for (const [key, value] of Object.entries(query)) {
        if (value !== undefined) {
          targetUrl.searchParams.set(key, String(value));
        }
      }
    }
    return targetUrl.toString();
  }

  private assertSuccessStatus(reqPath: string, res: EvaluatedResponse): void {
    if (isLoginRedirectUrl(res.url)) {
      throw new AuthExpiredError(undefined, { path: reqPath, redirectedToLogin: true });
    }
    if (res.status === 401 || res.status === 403) {
      throw new AuthExpiredError(undefined, { path: reqPath, status: res.status });
    }
    if (res.status === 404) {
      throw new NotFoundError(`Resource not found: ${reqPath}`, { path: reqPath, status: 404 });
    }
    if (res.status < 200 || res.status >= 300) {
      throw new PlarkError(
        `Lark API request failed with HTTP ${res.status} for ${reqPath}`,
        'API_HTTP_ERROR',
        ExitCode.ERROR,
        { path: reqPath, status: res.status },
      );
    }
  }

  private async executeWithRetry(
    tenantOrigin: string,
    reqPath: string,
    runAttempt: (page: PageLike) => Promise<EvaluatedResponse>,
  ): Promise<EvaluatedResponse> {
    return this.pageProvider.withPage(tenantOrigin, async (page) => {
      let attempt = 0;
      while (true) {
        const res = await runAttempt(page);
        if (isLoginRedirectUrl(res.url)) {
          throw new AuthExpiredError(undefined, { path: reqPath, redirectedToLogin: true });
        }
        if (res.status === 401 || res.status === 403) {
          throw new AuthExpiredError(undefined, { path: reqPath, status: res.status });
        }
        if (res.status === 404) {
          throw new NotFoundError(`Resource not found: ${reqPath}`, { path: reqPath, status: 404 });
        }
        if (isRetryableStatus(res.status)) {
          if (attempt >= this.maxRetries) {
            throw new PlarkError(
              `Lark API request failed with HTTP ${res.status} after ${this.maxRetries} retries for ${reqPath}`,
              'API_HTTP_ERROR',
              ExitCode.ERROR,
              { path: reqPath, status: res.status },
            );
          }
          const delayMs = this.retryBaseDelayMs * 2 ** attempt;
          await this.sleep(delayMs);
          attempt += 1;
          continue;
        }
        this.assertSuccessStatus(reqPath, res);
        return res;
      }
    });
  }

  /** Sends an internal Lark Web HTTP request inside the authenticated browser context. */
  async request<T = unknown>(req: ApiRequest): Promise<ApiResponse<T>> {
    const tenantOrigin = await this.requireTenantOrigin();
    const url = this.buildUrl(tenantOrigin, req.path, req.query);

    const headers: Record<string, string> = { ...(req.headers ?? {}) };
    const hasExplicitCsrf = hasHeaderCaseInsensitive(headers, 'x-csrftoken');

    let bodyString: string | undefined;
    if (req.body !== undefined && req.method !== 'GET') {
      if (typeof req.body === 'string') {
        bodyString = req.body;
      } else {
        bodyString = JSON.stringify(req.body);
        if (!hasHeaderCaseInsensitive(headers, 'content-type')) {
          headers['content-type'] = 'application/json';
        }
      }
    }

    const res = await this.executeWithRetry(tenantOrigin, req.path, (page) =>
      page.evaluate(evaluateFetchInPage, {
        url,
        method: req.method,
        headers,
        bodyString,
        hasExplicitCsrf,
      }),
    );

    const data = parseJsonOrText(
      res.bodyText ?? '',
      res.headers['content-type'],
      req.rawResponse,
    ) as T;

    return {
      status: res.status,
      data,
      headers: res.headers,
    };
  }

  /** Uploads a local file as `multipart/form-data` inside the authenticated browser context. */
  async uploadBinary<T = unknown>(
    reqPath: string,
    formFields: Record<string, string>,
    fileField: { name: string; filePath: string; contentType?: string },
  ): Promise<ApiResponse<T>> {
    const tenantOrigin = await this.requireTenantOrigin();

    let fileBuffer: Buffer;
    try {
      fileBuffer = await fs.readFile(fileField.filePath);
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      throw new UsageError(`Failed to read file "${fileField.filePath}": ${msg}`);
    }

    const url = this.buildUrl(tenantOrigin, reqPath);
    const fileBase64 = fileBuffer.toString('base64');
    const fileName = path.basename(fileField.filePath);
    const contentType = fileField.contentType ?? 'application/octet-stream';

    const res = await this.executeWithRetry(tenantOrigin, reqPath, (page) =>
      page.evaluate(evaluateUploadInPage, {
        url,
        formFields,
        fieldName: fileField.name,
        fileName,
        contentType,
        fileBase64,
      }),
    );

    const data = parseJsonOrText(res.bodyText ?? '', res.headers['content-type']) as T;

    return {
      status: res.status,
      data,
      headers: res.headers,
    };
  }

  /** Downloads a binary resource through the authenticated browser context and writes it to `outPath`. */
  async downloadBinary(
    urlOrPath: string,
    outPath: string,
  ): Promise<{ path: string; bytes: number }> {
    const tenantOrigin = await this.requireTenantOrigin();
    const url = this.buildUrl(tenantOrigin, urlOrPath);

    const res = await this.executeWithRetry(tenantOrigin, urlOrPath, (page) =>
      page.evaluate(evaluateDownloadInPage, { url }),
    );

    const buffer = Buffer.from(res.bodyBase64 ?? '', 'base64');
    await fs.mkdir(path.dirname(outPath), { recursive: true });
    await fs.writeFile(outPath, buffer);

    return {
      path: outPath,
      bytes: buffer.byteLength,
    };
  }
}
