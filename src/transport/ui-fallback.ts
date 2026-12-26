import { chromium, type Page } from 'playwright';
import type { ConfigStore } from '../core/config.js';
import { AuthExpiredError, UsageError } from '../core/errors.js';
import type { DaemonManager } from '../session/daemon.js';

const LOGIN_HOST_PREFIXES = ['accounts.', 'login.', 'passport.', 'sso.', 'id.', 'auth.'];
const LOGIN_PATH_MARKERS = ['/accounts/page/login', '/login', '/passport/', '/sso/', '/oauth', '/saml'];

/** Minimal Playwright `Page` surface needed by transport runners and unit test fakes. */
export interface PageLike {
  url(): string;
  goto(
    url: string,
    options?: { waitUntil?: 'load' | 'domcontentloaded' | 'networkidle' | 'commit'; timeout?: number },
  ): Promise<unknown>;
  evaluate<R, Arg = unknown>(pageFunction: (arg: Arg) => R | Promise<R>, arg?: Arg): Promise<R>;
  close?: () => Promise<void>;
}

/** Minimal Playwright `BrowserContext` surface used over CDP. */
export interface BrowserContextLike<P extends PageLike = PageLike> {
  pages(): P[];
  newPage(): Promise<P>;
}

/** Minimal Playwright `Browser` surface used over CDP. */
export interface CdpBrowserLike<P extends PageLike = PageLike> {
  contexts(): Array<BrowserContextLike<P>>;
  newContext(): Promise<BrowserContextLike<P>>;
  close(): Promise<void>;
}

/** Injectable CDP connector abstraction (defaults to `chromium.connectOverCDP`). */
export type CdpConnector<P extends PageLike = PageLike> = (cdpUrl: string) => Promise<CdpBrowserLike<P>>;

/** Returns true when a URL indicates a Lark/Feishu/IdP login or SSO redirect. */
export function isLoginRedirectUrl(rawUrl: string): boolean {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch {
    const lower = rawUrl.toLowerCase();
    return LOGIN_PATH_MARKERS.some((marker) => lower.includes(marker));
  }

  const host = parsed.hostname.toLowerCase();
  if (LOGIN_HOST_PREFIXES.some((prefix) => host.startsWith(prefix))) {
    return true;
  }

  const pathname = parsed.pathname.toLowerCase();
  return LOGIN_PATH_MARKERS.some((marker) => {
    if (marker.endsWith('/')) {
      return pathname.includes(marker);
    }
    return pathname === marker || pathname.startsWith(`${marker}/`) || pathname.includes(`${marker}/`);
  });
}

/** Default CDP connector backed by Playwright Chromium. */
export const defaultCdpConnector: CdpConnector<Page> = (cdpUrl: string) =>
  chromium.connectOverCDP(cdpUrl) as Promise<CdpBrowserLike<Page>>;

async function resolveTargetUrl(rawUrl: string, configStore?: ConfigStore): Promise<string> {
  if (!rawUrl || !rawUrl.trim()) {
    throw new UsageError('Target URL must not be empty.');
  }

  const hasScheme = /^[a-zA-Z][a-zA-Z0-9+.-]*:/.test(rawUrl);
  if (!hasScheme) {
    const cfg = await configStore?.loadConfig();
    if (!cfg?.tenantOrigin?.trim()) {
      throw new AuthExpiredError();
    }
    return new URL(rawUrl, cfg.tenantOrigin).toString();
  }

  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch {
    throw new UsageError(`Invalid URL: "${rawUrl}".`);
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new UsageError(`URL must use http or https: "${rawUrl}".`);
  }
  return parsed.toString();
}

/** Executes targeted Playwright UI flows inside an isolated tab on the warm Chromium daemon. */
export class UiFallbackRunner<P extends PageLike = Page> {
  private readonly connectOverCdp: CdpConnector<P>;

  constructor(
    private readonly daemonManager: DaemonManager,
    private readonly configStore?: ConfigStore,
    connectOverCdp?: CdpConnector<P>,
  ) {
    this.connectOverCdp =
      connectOverCdp ?? (defaultCdpConnector as unknown as CdpConnector<P>);
  }

  /** Opens a dedicated tab at `url`, verifies the session is authenticated, runs `fn`, and cleans up the tab and CDP handle. */
  async withPage<T>(url: string, fn: (page: P) => Promise<T>): Promise<T> {
    const targetUrl = await resolveTargetUrl(url, this.configStore);
    const meta = await this.daemonManager.ensureRunning();
    const browser = await this.connectOverCdp(meta.cdpUrl);

    let page: P | undefined;
    try {
      const context = browser.contexts()[0] ?? (await browser.newContext());
      page = await context.newPage();
      await page.goto(targetUrl, { waitUntil: 'domcontentloaded' });

      if (isLoginRedirectUrl(page.url())) {
        throw new AuthExpiredError(undefined, { redirectedToLogin: true });
      }

      return await fn(page);
    } finally {
      if (page?.close) {
        await page.close().catch(() => {});
      }
      await browser.close().catch(() => {});
    }
  }
}
