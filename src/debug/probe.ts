import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import { chromium, type BrowserContext, type Page, type Response } from 'playwright';
import type { ConfigStore } from '../core/config.js';
import { UsageError } from '../core/errors.js';
import { DaemonManager } from '../session/daemon.js';
import { DEFAULT_LARK_LOGIN_URL } from '../session/auth.js';
import { redactProbeEntry, type ProbeEntry } from './redactor.js';

const MAX_TEXT_BODY_BYTES = 64 * 1024;
const MAX_MULTIPART_BODY_BYTES = 8 * 1024;
const LARK_API_PATH_MARKERS = ['/space/api/', '/suite/api/'];

/** Injectable probe browser runner for testing `runDebugProbe` without launching Chromium. */
export type ProbeRunner = (opts: { profileDir: string; url: string }) => Promise<ProbeEntry[]>;

export interface RunDebugProbeOptions {
  url?: string;
  outPath: string;
  configStore: ConfigStore;
  daemonManager?: DaemonManager;
  probeRunner?: ProbeRunner;
}

function isJsonContentType(contentType: string | undefined): boolean {
  if (!contentType) {
    return false;
  }
  const lower = contentType.toLowerCase();
  return lower.includes('application/json') || lower.includes('+json') || lower.includes('text/json');
}

function isMultipartContentType(contentType: string | undefined): boolean {
  return Boolean(contentType && contentType.toLowerCase().includes('multipart/'));
}

/** Returns true for `/space/api/` or `/suite/api/` endpoints carrying JSON or multipart payloads. */
export function shouldCaptureNetworkEvent(opts: {
  url: string;
  requestContentType?: string;
  responseContentType?: string;
}): boolean {
  let pathname = opts.url;
  try {
    pathname = new URL(opts.url).pathname;
  } catch {
    // Fall back to substring check on raw URL.
  }
  if (!LARK_API_PATH_MARKERS.some((marker) => pathname.includes(marker))) {
    return false;
  }
  return (
    isJsonContentType(opts.requestContentType) ||
    isMultipartContentType(opts.requestContentType) ||
    isJsonContentType(opts.responseContentType) ||
    isMultipartContentType(opts.responseContentType)
  );
}

function truncateText(text: string, limit: number): string {
  if (text.length <= limit) {
    return text;
  }
  return `${text.slice(0, limit)}...[truncated ${text.length - limit} chars]`;
}

function parseBody(raw: string | null | undefined, contentType: string | undefined, isMultipart: boolean): unknown {
  if (raw === null || raw === undefined || raw === '') {
    return undefined;
  }

  const trimmed = raw.trim();
  if (isJsonContentType(contentType) || trimmed.startsWith('{') || trimmed.startsWith('[')) {
    try {
      return JSON.parse(trimmed) as unknown;
    } catch {
      // Keep raw text when payload is not valid JSON.
    }
  }

  if (contentType?.toLowerCase().includes('application/x-www-form-urlencoded')) {
    const params = new URLSearchParams(raw);
    const out: Record<string, string | string[]> = {};
    for (const key of params.keys()) {
      const values = params.getAll(key);
      out[key] = values.length > 1 ? values : values[0];
    }
    return out;
  }

  if (isMultipart) {
    return truncateText(raw, MAX_MULTIPART_BODY_BYTES);
  }

  return truncateText(raw, MAX_TEXT_BODY_BYTES);
}

function validateHttpUrl(rawUrl: string): string {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch {
    throw new UsageError(`Invalid probe URL: "${rawUrl}".`);
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new UsageError(`Probe URL must use http or https: "${rawUrl}".`);
  }
  return rawUrl;
}

/** Injectable Playwright context launcher for testing `runPlaywrightProbe`. */
export type ProbeContextLauncher = (profileDir: string) => Promise<BrowserContext>;

export async function runPlaywrightProbe(opts: {
  profileDir: string;
  url: string;
  launchContext?: ProbeContextLauncher;
}): Promise<ProbeEntry[]> {
  const launch =
    opts.launchContext ??
    ((profileDir: string) =>
      chromium.launchPersistentContext(profileDir, {
        headless: false,
      }));
  const context = await launch(opts.profileDir);

  const entries: ProbeEntry[] = [];
  const pendingCaptures = new Set<Promise<void>>();
  const attachedPages = new WeakSet<Page>();

  let contextClosed = false;
  let done = false;
  let resolveDone!: () => void;
  const donePromise = new Promise<void>((resolve) => {
    resolveDone = resolve;
  });

  const markDone = (): void => {
    if (done) {
      return;
    }
    done = true;
    resolveDone();
  };

  const handleResponse = (response: Response): void => {
    const task = (async () => {
      const req = response.request();
      const url = response.url();
      const requestHeaders = await req.allHeaders().catch(() => req.headers());
      const responseHeaders = await response.allHeaders().catch(() => response.headers());
      const requestContentType = requestHeaders['content-type'];
      const responseContentType = responseHeaders['content-type'];

      if (
        !shouldCaptureNetworkEvent({
          url,
          requestContentType,
          responseContentType,
        })
      ) {
        return;
      }

      const reqMultipart = isMultipartContentType(requestContentType);
      const rawPostData = req.postData();
      const requestBody =
        rawPostData !== null
          ? parseBody(rawPostData, requestContentType, reqMultipart)
          : reqMultipart
            ? '[BINARY_MULTIPART_BODY]'
            : undefined;

      const rawResponseText = await response.text().catch(() => undefined);
      const responseBody = parseBody(
        rawResponseText,
        responseContentType,
        isMultipartContentType(responseContentType),
      );

      entries.push(
        redactProbeEntry({
          timestamp: new Date().toISOString(),
          method: req.method(),
          url,
          status: response.status(),
          requestHeaders,
          ...(requestBody !== undefined ? { requestBody } : {}),
          ...(responseBody !== undefined ? { responseBody } : {}),
        }),
      );
    })()
      .catch(() => {
        // Ignore individual response capture errors (e.g. target closed mid-flight).
      })
      .finally(() => {
        pendingCaptures.delete(task);
      });

    pendingCaptures.add(task);
  };

  const attachToPage = (page: Page): void => {
    if (attachedPages.has(page)) {
      return;
    }
    attachedPages.add(page);
    page.on('response', handleResponse);
    page.on('close', () => {
      if (context.pages().length === 0) {
        markDone();
      }
    });
  };

  context.on('close', () => {
    contextClosed = true;
    markDone();
  });
  context.on('page', attachToPage);

  const onSigInt = (): void => {
    markDone();
  };
  process.once('SIGINT', onSigInt);

  try {
    for (const existingPage of context.pages()) {
      attachToPage(existingPage);
    }
    const initialPage = context.pages()[0] ?? (await context.newPage());
    attachToPage(initialPage);

    const gotoPromise = initialPage.goto(opts.url, { waitUntil: 'domcontentloaded' });
    // Prevent an unhandled rejection if donePromise wins the race and context.close() aborts goto later.
    gotoPromise.catch(() => {});

    await Promise.race([
      donePromise,
      gotoPromise.catch((err: unknown) => {
        if (!done && !contextClosed && !initialPage.isClosed() && context.pages().length > 0) {
          throw err;
        }
      }),
    ]);

    if (!done) {
      await donePromise;
    }
  } finally {
    process.removeListener('SIGINT', onSigInt);
    await Promise.allSettled([...pendingCaptures]);
    if (!contextClosed) {
      await context.close().catch(() => {});
    }
  }

  return entries;
}

/**
 * Stops any running warm daemon, opens visible Chromium on the persisted profile,
 * records redacted `/space/api/` and `/suite/api/` network traffic until the user
 * closes the browser or presses Ctrl+C, and writes the JSON array to `opts.outPath`.
 */
export async function runDebugProbe(
  opts: RunDebugProbeOptions,
): Promise<{ count: number; outPath: string }> {
  if (!opts.outPath || !opts.outPath.trim()) {
    throw new UsageError('--out path must be a non-empty file path.');
  }

  const config = await opts.configStore.loadConfig();
  const targetUrl = validateHttpUrl(opts.url ?? config?.tenantOrigin ?? DEFAULT_LARK_LOGIN_URL);

  await opts.configStore.ensureDir();
  const daemonManager = opts.daemonManager ?? new DaemonManager(opts.configStore);
  await daemonManager.stop();

  const runner = opts.probeRunner ?? runPlaywrightProbe;
  const rawEntries = await runner({
    profileDir: opts.configStore.getPaths().profileDir,
    url: targetUrl,
  });

  const redactedEntries = rawEntries.map((entry) => redactProbeEntry(entry));
  const resolvedOut = path.resolve(opts.outPath);
  await fs.mkdir(path.dirname(resolvedOut), { recursive: true });
  await fs.writeFile(resolvedOut, JSON.stringify(redactedEntries, null, 2) + '\n', {
    encoding: 'utf8',
    mode: 0o600,
  });
  await fs.chmod(resolvedOut, 0o600);

  return {
    count: redactedEntries.length,
    outPath: opts.outPath,
  };
}
