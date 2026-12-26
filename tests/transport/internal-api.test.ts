import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import * as fs from 'node:fs/promises';
import * as os from 'node:os';
import * as path from 'node:path';
import { ConfigStore } from '../../src/core/config.js';
import { AuthExpiredError, ExitCode, NotFoundError, PlarkError, UsageError } from '../../src/core/errors.js';
import type { DaemonManager, DaemonMetadata } from '../../src/session/daemon.js';
import {
  InternalApiClient,
  isLoginRedirectUrl,
  type PageLike,
  type PageProvider,
} from '../../src/transport/internal-api.js';
import type { CdpBrowserLike, CdpConnector } from '../../src/transport/ui-fallback.js';

interface MockFetchCall {
  url: string;
  method: string;
  headers: Record<string, string>;
  body: unknown;
  credentials?: string;
}

interface MockFetchResponse {
  status: number;
  url?: string;
  redirected?: boolean;
  headers?: Record<string, string>;
  body?: string | Uint8Array;
}

function makeFakePage(opts: {
  initialUrl?: string;
  cookie?: string;
  responses: Array<MockFetchResponse | (() => MockFetchResponse)>;
}): {
  page: PageLike;
  calls: MockFetchCall[];
  gotoMock: ReturnType<typeof vi.fn>;
} {
  let currentUrl = opts.initialUrl ?? 'https://acme.larksuite.com/drive/home';
  const calls: MockFetchCall[] = [];
  let responseIndex = 0;

  const gotoMock = vi.fn(async (url: string) => {
    currentUrl = url;
  });

  const page: PageLike = {
    url: () => currentUrl,
    goto: gotoMock,
    evaluate: async <R, Arg>(fn: (arg: Arg) => R | Promise<R>, arg?: Arg): Promise<R> => {
      const prevDocument = (globalThis as { document?: unknown }).document;
      const prevFetch = globalThis.fetch;

      Object.defineProperty(globalThis, 'document', {
        configurable: true,
        writable: true,
        value: { cookie: opts.cookie ?? '' },
      });

      globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
        const urlStr = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
        const normalizedHeaders: Record<string, string> = {};
        if (init?.headers) {
          if (init.headers instanceof Headers) {
            init.headers.forEach((v, k) => {
              normalizedHeaders[k.toLowerCase()] = v;
            });
          } else if (Array.isArray(init.headers)) {
            for (const [k, v] of init.headers) {
              normalizedHeaders[k.toLowerCase()] = v;
            }
          } else {
            for (const [k, v] of Object.entries(init.headers)) {
              normalizedHeaders[k.toLowerCase()] = v;
            }
          }
        }

        calls.push({
          url: urlStr,
          method: init?.method ?? 'GET',
          headers: normalizedHeaders,
          body: init?.body,
          credentials: init?.credentials,
        });

        const next = opts.responses[Math.min(responseIndex, opts.responses.length - 1)];
        responseIndex += 1;
        const spec = typeof next === 'function' ? next() : next;

        const bodyValue = spec.body ?? '';
        const resp = new Response(bodyValue instanceof Uint8Array ? Buffer.from(bodyValue) : bodyValue, {
          status: spec.status,
          headers: spec.headers ?? { 'content-type': 'application/json' },
        });
        Object.defineProperty(resp, 'url', { value: spec.url ?? urlStr });
        Object.defineProperty(resp, 'redirected', { value: Boolean(spec.redirected) });
        return resp;
      }) as typeof fetch;

      try {
        return await fn(arg as Arg);
      } finally {
        if (prevDocument === undefined) {
          delete (globalThis as { document?: unknown }).document;
        } else {
          Object.defineProperty(globalThis, 'document', {
            configurable: true,
            writable: true,
            value: prevDocument,
          });
        }
        globalThis.fetch = prevFetch;
      }
    },
  };

  return { page, calls, gotoMock };
}

function makeFakeProvider(page: PageLike): {
  provider: PageProvider;
  withPageSpy: ReturnType<typeof vi.fn>;
} {
  const withPageSpy = vi.fn(async <T>(_targetUrl: string, fn: (p: PageLike) => Promise<T>): Promise<T> => {
    return fn(page);
  });
  return {
    provider: { withPage: withPageSpy },
    withPageSpy,
  };
}

describe('InternalApiClient', () => {
  let baseTmpDir: string;
  let configStore: ConfigStore;
  const dummyDaemonManager = {} as DaemonManager;

  beforeEach(async () => {
    baseTmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'plark-api-'));
    configStore = new ConfigStore(path.join(baseTmpDir, '.plark'));
    await configStore.saveConfig({
      tenantOrigin: 'https://acme.larksuite.com',
      userName: 'Alice',
      updatedAt: '2026-12-26T00:00:00.000Z',
    });
  });

  afterEach(async () => {
    await fs.rm(baseTmpDir, { recursive: true, force: true });
  });

  it('rejects immediately with AuthExpiredError when tenantOrigin is missing from config', async () => {
    const emptyConfig = new ConfigStore(path.join(baseTmpDir, '.plark-empty'));
    const { page } = makeFakePage({ responses: [{ status: 200, body: '{}' }] });
    const { provider, withPageSpy } = makeFakeProvider(page);

    const client = new InternalApiClient(emptyConfig, dummyDaemonManager, { pageProvider: provider });

    await expect(client.request({ method: 'GET', path: '/space/api/test' })).rejects.toMatchObject({
      name: 'AuthExpiredError',
      exitCode: ExitCode.AUTH_EXPIRED,
    });
    expect(withPageSpy).not.toHaveBeenCalled();
  });

  it('extracts _csrf_token from document.cookie and forwards it as x-csrftoken', async () => {
    const secretCsrf = 'csrf-secret-token-xyz-999';
    const { page, calls } = makeFakePage({
      cookie: `session=sess-secret-111; _csrf_token=${secretCsrf}; lang=en-US`,
      responses: [
        {
          status: 200,
          headers: { 'content-type': 'application/json', 'x-request-id': 'req-1' },
          body: JSON.stringify({ code: 0, data: { items: [1, 2] } }),
        },
      ],
    });
    const { provider } = makeFakeProvider(page);
    const client = new InternalApiClient(configStore, dummyDaemonManager, { pageProvider: provider });

    const res = await client.request<{ code: number; data: { items: number[] } }>({
      method: 'POST',
      path: '/space/api/bitable/records',
      query: { page_size: 20, view_id: undefined, active: true },
      body: { fields: { Title: 'Hello' } },
    });

    expect(calls).toHaveLength(1);
    expect(calls[0].url).toBe('https://acme.larksuite.com/space/api/bitable/records?page_size=20&active=true');
    expect(calls[0].method).toBe('POST');
    expect(calls[0].credentials).toBe('include');
    expect(calls[0].headers['x-csrftoken']).toBe(secretCsrf);
    expect(calls[0].headers['content-type']).toBe('application/json');
    expect(calls[0].body).toBe(JSON.stringify({ fields: { Title: 'Hello' } }));
    expect(res.status).toBe(200);
    expect(res.data).toEqual({ code: 0, data: { items: [1, 2] } });
    expect(res.headers['x-request-id']).toBe('req-1');
  });

  it('preserves caller-supplied x-csrftoken header instead of overwriting it', async () => {
    const { page, calls } = makeFakePage({
      cookie: '_csrf_token=cookie-csrf',
      responses: [{ status: 200, body: '{"ok":true}' }],
    });
    const { provider } = makeFakeProvider(page);
    const client = new InternalApiClient(configStore, dummyDaemonManager, { pageProvider: provider });

    await client.request({
      method: 'GET',
      path: '/space/api/test',
      headers: { 'X-CSRFToken': 'explicit-csrf' },
    });

    expect(calls[0].headers['x-csrftoken']).toBe('explicit-csrf');
  });

  it('throws AuthExpiredError (exitCode 3) on 401, 403, or login redirect without leaking cookie or token values', async () => {
    const secretSession = 'super-secret-session-cookie-value-777';
    const secretCsrf = 'super-secret-csrf-token-value-888';

    for (const scenario of [
      {
        label: 'HTTP 401',
        response: {
          status: 401,
          headers: {
            'content-type': 'application/json',
            'set-cookie': `session=${secretSession}; HttpOnly`,
          },
          body: JSON.stringify({ msg: 'unauthorized' }),
        },
      },
      {
        label: 'HTTP 403',
        response: {
          status: 403,
          headers: {
            'content-type': 'application/json',
            'set-cookie': `_csrf_token=${secretCsrf}`,
          },
          body: JSON.stringify({ msg: 'forbidden' }),
        },
      },
      {
        label: 'redirect to /accounts/page/login',
        response: {
          status: 200,
          url: `https://accounts.larksuite.com/accounts/page/login?redirect_uri=https://acme.larksuite.com&token=${secretSession}`,
          redirected: true,
          headers: { 'content-type': 'text/html' },
          body: '<html>Login</html>',
        },
      },
    ]) {
      const { page } = makeFakePage({
        cookie: `session=${secretSession}; _csrf_token=${secretCsrf}`,
        responses: [scenario.response],
      });
      const { provider } = makeFakeProvider(page);
      const client = new InternalApiClient(configStore, dummyDaemonManager, { pageProvider: provider });

      let caught: unknown;
      try {
        await client.request({ method: 'GET', path: '/space/api/me' });
      } catch (err) {
        caught = err;
      }

      expect(caught, scenario.label).toBeInstanceOf(AuthExpiredError);
      const authErr = caught as AuthExpiredError;
      expect(authErr.exitCode).toBe(3);
      expect(authErr.message).toContain('plark auth login');

      const serialized = JSON.stringify({
        message: authErr.message,
        details: authErr.details,
        stack: authErr.stack,
      });
      expect(serialized).not.toContain(secretSession);
      expect(serialized).not.toContain(secretCsrf);
      expect(serialized).not.toContain('set-cookie');
    }
  });

  it('throws NotFoundError (exitCode 4) on HTTP 404', async () => {
    const { page } = makeFakePage({
      responses: [{ status: 404, body: JSON.stringify({ code: 404, msg: 'not found' }) }],
    });
    const { provider } = makeFakeProvider(page);
    const client = new InternalApiClient(configStore, dummyDaemonManager, { pageProvider: provider });

    await expect(client.request({ method: 'GET', path: '/space/api/missing' })).rejects.toMatchObject({
      name: 'NotFoundError',
      exitCode: ExitCode.NOT_FOUND,
    });
    await expect(client.request({ method: 'GET', path: '/space/api/missing' })).rejects.toBeInstanceOf(
      NotFoundError,
    );
  });

  it('retries HTTP 429 and 5xx with exponential backoff up to 3 times and succeeds on 200', async () => {
    const sleepCalls: number[] = [];
    const { page, calls } = makeFakePage({
      cookie: '_csrf_token=tok',
      responses: [
        { status: 429, body: JSON.stringify({ msg: 'rate limited' }) },
        { status: 503, body: JSON.stringify({ msg: 'unavailable' }) },
        { status: 429, body: JSON.stringify({ msg: 'still limited' }) },
        { status: 200, body: JSON.stringify({ ok: true }) },
      ],
    });
    const { provider } = makeFakeProvider(page);
    const client = new InternalApiClient(configStore, dummyDaemonManager, {
      pageProvider: provider,
      retryBaseDelayMs: 10,
      sleep: async (ms) => {
        sleepCalls.push(ms);
      },
    });

    const res = await client.request<{ ok: boolean }>({ method: 'GET', path: '/space/api/records' });
    expect(res.status).toBe(200);
    expect(res.data).toEqual({ ok: true });
    expect(calls).toHaveLength(4);
    expect(sleepCalls).toEqual([10, 20, 40]);
  });

  it('throws PlarkError after exhausting 3 retries on persistent 429/5xx', async () => {
    const sleepCalls: number[] = [];
    const { page, calls } = makeFakePage({
      responses: [
        { status: 429, body: 'rate limit' },
        { status: 502, body: 'bad gateway' },
        { status: 500, body: 'server error' },
        { status: 503, body: 'still down' },
      ],
    });
    const { provider } = makeFakeProvider(page);
    const client = new InternalApiClient(configStore, dummyDaemonManager, {
      pageProvider: provider,
      retryBaseDelayMs: 5,
      sleep: async (ms) => {
        sleepCalls.push(ms);
      },
    });

    await expect(client.request({ method: 'GET', path: '/space/api/records' })).rejects.toBeInstanceOf(PlarkError);
    expect(calls).toHaveLength(4);
    expect(sleepCalls).toEqual([5, 10, 20]);
  });

  it('returns raw text when rawResponse is true', async () => {
    const { page } = makeFakePage({
      responses: [{ status: 200, headers: { 'content-type': 'text/plain' }, body: '# Markdown title' }],
    });
    const { provider } = makeFakeProvider(page);
    const client = new InternalApiClient(configStore, dummyDaemonManager, { pageProvider: provider });

    const res = await client.request<string>({
      method: 'GET',
      path: '/space/api/docx/export',
      rawResponse: true,
    });
    expect(res.data).toBe('# Markdown title');
  });

  it('uploadBinary uploads multipart FormData with CSRF header and returns parsed JSON', async () => {
    const localFile = path.join(baseTmpDir, 'sample.txt');
    await fs.writeFile(localFile, 'hello binary upload', 'utf8');

    const { page, calls } = makeFakePage({
      cookie: '_csrf_token=upload-csrf-123',
      responses: [
        {
          status: 200,
          body: JSON.stringify({ code: 0, data: { file_token: 'boxcn123' } }),
        },
      ],
    });
    const { provider } = makeFakeProvider(page);
    const client = new InternalApiClient(configStore, dummyDaemonManager, { pageProvider: provider });

    const res = await client.uploadBinary<{ code: number; data: { file_token: string } }>(
      '/space/api/box/upload',
      { parent_node: 'tbl123', size: '19' },
      { name: 'file', filePath: localFile, contentType: 'text/plain' },
    );

    expect(res.status).toBe(200);
    expect(res.data.data.file_token).toBe('boxcn123');
    expect(calls).toHaveLength(1);
    expect(calls[0].method).toBe('POST');
    expect(calls[0].headers['x-csrftoken']).toBe('upload-csrf-123');
    expect(calls[0].headers['content-type']).toBeUndefined();
    expect(calls[0].body).toBeInstanceOf(FormData);
    const sentForm = calls[0].body as FormData;
    expect(sentForm.get('parent_node')).toBe('tbl123');
    expect(sentForm.get('size')).toBe('19');
    const uploaded = sentForm.get('file') as File;
    expect(uploaded.name).toBe('sample.txt');
    expect(await uploaded.text()).toBe('hello binary upload');
  });

  it('uploadBinary throws UsageError when local file does not exist', async () => {
    const { page } = makeFakePage({ responses: [] });
    const { provider, withPageSpy } = makeFakeProvider(page);
    const client = new InternalApiClient(configStore, dummyDaemonManager, { pageProvider: provider });

    await expect(
      client.uploadBinary(
        '/space/api/box/upload',
        {},
        { name: 'file', filePath: path.join(baseTmpDir, 'nonexistent.bin') },
      ),
    ).rejects.toBeInstanceOf(UsageError);
    expect(withPageSpy).not.toHaveBeenCalled();
  });

  it('downloadBinary writes downloaded bytes to outPath and returns path + byte count', async () => {
    const payload = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
    const outPath = path.join(baseTmpDir, 'nested', 'image.png');

    const { page, calls } = makeFakePage({
      cookie: '_csrf_token=dl-csrf',
      responses: [
        {
          status: 200,
          headers: { 'content-type': 'image/png' },
          body: payload,
        },
      ],
    });
    const { provider } = makeFakeProvider(page);
    const client = new InternalApiClient(configStore, dummyDaemonManager, { pageProvider: provider });

    const result = await client.downloadBinary('/space/api/box/stream/download/all/boxcn123', outPath);

    expect(result).toEqual({ path: outPath, bytes: payload.byteLength });
    expect(calls[0].url).toBe('https://acme.larksuite.com/space/api/box/stream/download/all/boxcn123');
    const written = await fs.readFile(outPath);
    expect(written.equals(payload)).toBe(true);
  });

  it('default CDP PageProvider connects via DaemonManager, reuses/navigates page, and closes CDP handle without stopping daemon', async () => {
    const daemonMeta: DaemonMetadata = {
      pid: 4242,
      cdpUrl: 'http://127.0.0.1:9222',
      startedAt: '2026-12-26T00:00:00.000Z',
      lastUsedAt: '2026-12-26T00:00:00.000Z',
      idleTimeoutMs: 900_000,
    };
    const fakeDaemonManager = {
      ensureRunning: vi.fn(async () => daemonMeta),
      stop: vi.fn(async () => true),
    } as unknown as DaemonManager;

    const { page, gotoMock } = makeFakePage({
      initialUrl: 'about:blank',
      cookie: '_csrf_token=cdp-csrf',
      responses: [{ status: 200, body: JSON.stringify({ ok: true }) }],
    });

    const browserCloseMock = vi.fn(async () => {});
    const fakeBrowser: CdpBrowserLike = {
      contexts: () => [
        {
          pages: () => [page],
          newPage: async () => page,
        },
      ],
      newContext: async () => ({
        pages: () => [page],
        newPage: async () => page,
      }),
      close: browserCloseMock,
    };
    const connectOverCdp: CdpConnector = vi.fn(async () => fakeBrowser);

    const client = new InternalApiClient(configStore, fakeDaemonManager, { connectOverCdp });
    const res = await client.request<{ ok: boolean }>({ method: 'GET', path: '/space/api/ping' });

    expect(res.data).toEqual({ ok: true });
    expect(fakeDaemonManager.ensureRunning).toHaveBeenCalledTimes(1);
    expect(connectOverCdp).toHaveBeenCalledWith('http://127.0.0.1:9222');
    expect(gotoMock).toHaveBeenCalledWith('https://acme.larksuite.com', { waitUntil: 'domcontentloaded' });
    expect(browserCloseMock).toHaveBeenCalledTimes(1);
    expect(fakeDaemonManager.stop).not.toHaveBeenCalled();
  });

  it('isLoginRedirectUrl identifies Lark, Feishu, SSO, and OAuth login routes', () => {
    expect(isLoginRedirectUrl('https://acme.larksuite.com/accounts/page/login')).toBe(true);
    expect(isLoginRedirectUrl('https://accounts.larksuite.com/accounts/page/login?app_id=1')).toBe(true);
    expect(isLoginRedirectUrl('https://passport.feishu.cn/suite/passport/page/login')).toBe(true);
    expect(isLoginRedirectUrl('https://acme.larksuite.com/login')).toBe(true);
    expect(isLoginRedirectUrl('https://acme.larksuite.com/sso/saml')).toBe(true);
    expect(isLoginRedirectUrl('https://acme.larksuite.com/oauth/authorize')).toBe(true);
    expect(isLoginRedirectUrl('https://acme.larksuite.com/base/bascn123')).toBe(false);
    expect(isLoginRedirectUrl('https://acme.larksuite.com/docx/doxcn123')).toBe(false);
  });
});
