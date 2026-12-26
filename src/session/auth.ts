import { chromium } from 'playwright';
import type { ConfigStore, PlarkConfig } from '../core/config.js';
import { PlarkError, UsageError } from '../core/errors.js';
import type { DaemonManager } from './daemon.js';

export const DEFAULT_LARK_LOGIN_URL = 'https://www.larksuite.com';
export const DEFAULT_LOGIN_TIMEOUT_MS = 5 * 60 * 1000;

const NON_WORKSPACE_HOSTS = new Set([
  'www.larksuite.com',
  'larksuite.com',
  'accounts.larksuite.com',
  'login.larksuite.com',
  'passport.larksuite.com',
  'open.larksuite.com',
  'www.feishu.cn',
  'feishu.cn',
  'accounts.feishu.cn',
  'passport.feishu.cn',
  'open.feishu.cn',
  'www.larkoffice.com',
  'larkoffice.com',
  'accounts.larkoffice.com',
  'passport.larkoffice.com',
  'open.larkoffice.com',
]);

const LARK_WORKSPACE_DOMAIN_SUFFIXES = ['.larksuite.com', '.feishu.cn', '.larkoffice.com'];
const LOGIN_HOST_PREFIXES = ['accounts.', 'login.', 'passport.', 'sso.', 'id.', 'auth.'];
const LOGIN_PATH_PREFIXES = ['/accounts', '/login', '/passport', '/sso', '/oauth', '/saml'];
const AUTH_SESSION_COOKIE_NAMES = new Set([
  'session',
  'bear-session',
  '_csrf_token',
  'lark_oapi_csrf_token',
]);

function isNonWorkspaceHostOrPath(parsed: URL): boolean {
  const host = parsed.hostname.toLowerCase();
  if (!host || NON_WORKSPACE_HOSTS.has(host)) {
    return true;
  }
  if (LOGIN_HOST_PREFIXES.some((prefix) => host.startsWith(prefix))) {
    return true;
  }
  const pathname = parsed.pathname.toLowerCase();
  return LOGIN_PATH_PREFIXES.some(
    (prefix) => pathname === prefix || pathname.startsWith(`${prefix}/`),
  );
}

/** Returns true when a URL belongs to a recognized Lark/Feishu workspace domain (or explicit custom tenant host) and is not a login/SSO route. */
export function isAuthenticatedLarkUrl(rawUrl: string, customTenantHost?: string): boolean {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch {
    return false;
  }

  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    return false;
  }

  if (isNonWorkspaceHostOrPath(parsed)) {
    return false;
  }

  const host = parsed.hostname.toLowerCase();
  if (LARK_WORKSPACE_DOMAIN_SUFFIXES.some((suffix) => host.endsWith(suffix))) {
    return true;
  }

  return customTenantHost !== undefined && host === customTenantHost.toLowerCase();
}

/** Returns true when both the URL and browser cookies indicate an authenticated Lark workspace session. */
export function hasAuthenticatedLarkSession(opts: {
  url: string;
  cookieNames: readonly string[];
  customTenantHost?: string;
}): boolean {
  if (!isAuthenticatedLarkUrl(opts.url, opts.customTenantHost)) {
    return false;
  }
  return opts.cookieNames.some((name) => AUTH_SESSION_COOKIE_NAMES.has(name));
}

function resolveCustomTenantHost(inputUrl: string): string | undefined {
  try {
    const parsed = new URL(inputUrl);
    if (isNonWorkspaceHostOrPath(parsed)) {
      return undefined;
    }
    const host = parsed.hostname.toLowerCase();
    if (LARK_WORKSPACE_DOMAIN_SUFFIXES.some((suffix) => host.endsWith(suffix))) {
      return undefined;
    }
    return host;
  } catch {
    return undefined;
  }
}

/** Injectable interactive browser login runner. */
export type LoginRunner = (opts: {
  profileDir: string;
  url: string;
  timeoutMs: number;
}) => Promise<{ tenantOrigin: string; userName?: string }>;

async function runPlaywrightLogin(opts: {
  profileDir: string;
  url: string;
  timeoutMs: number;
}): Promise<{ tenantOrigin: string; userName?: string }> {
  const customTenantHost = resolveCustomTenantHost(opts.url);
  const context = await chromium.launchPersistentContext(opts.profileDir, {
    headless: false,
  });

  let closed = false;
  context.on('close', () => {
    closed = true;
  });

  try {
    const page = context.pages()[0] ?? (await context.newPage());
    await page.goto(opts.url, { waitUntil: 'domcontentloaded' });

    const deadline = Date.now() + opts.timeoutMs;
    while (Date.now() < deadline) {
      if (closed || page.isClosed()) {
        throw new PlarkError('Login window was closed before authentication completed.', 'LOGIN_CANCELLED');
      }
      const currentUrl = page.url();
      if (isAuthenticatedLarkUrl(currentUrl, customTenantHost)) {
        const cookies = await context.cookies(currentUrl).catch(() => []);
        const cookieNames = cookies.map((c) => c.name);
        if (hasAuthenticatedLarkSession({ url: currentUrl, cookieNames, customTenantHost })) {
          await page.waitForLoadState('domcontentloaded').catch(() => {});
          const finalUrl = page.url();
          if (isAuthenticatedLarkUrl(finalUrl, customTenantHost)) {
            const tenantOrigin = new URL(finalUrl).origin;
            const userName = await page
              .evaluate(() => {
                const win = globalThis as unknown as {
                  User?: { name?: string };
                  __INITIAL_STATE__?: { user?: { name?: string; en_name?: string } };
                };
                const fromGlobal =
                  win.User?.name ?? win.__INITIAL_STATE__?.user?.name ?? win.__INITIAL_STATE__?.user?.en_name;
                if (typeof fromGlobal === 'string' && fromGlobal.trim()) {
                  return fromGlobal.trim();
                }
                const metaName = document
                  .querySelector('meta[name="user-name"], meta[name="lark-user-name"]')
                  ?.getAttribute('content');
                return metaName?.trim() || undefined;
              })
              .catch(() => undefined);

            return { tenantOrigin, userName };
          }
        }
      }
      await new Promise((r) => setTimeout(r, 500));
    }

    throw new PlarkError(`Timed out after ${opts.timeoutMs}ms waiting for Lark login.`, 'LOGIN_TIMEOUT');
  } finally {
    if (!closed) {
      await context.close().catch(() => {});
    }
  }
}

/** Manages interactive authentication, local session status, and logout cleanup. */
export class AuthManager {
  private readonly loginRunner: LoginRunner;

  constructor(
    private readonly configStore: ConfigStore,
    private readonly daemonManager: DaemonManager,
    loginRunner?: LoginRunner,
  ) {
    this.loginRunner = loginRunner ?? runPlaywrightLogin;
  }

  /** Opens a visible Chromium window to authenticate and persists tenant metadata. */
  async login(opts?: { url?: string; timeoutMs?: number }): Promise<PlarkConfig> {
    const url = opts?.url ?? DEFAULT_LARK_LOGIN_URL;
    let parsedUrl: URL;
    try {
      parsedUrl = new URL(url);
    } catch {
      throw new UsageError(`Invalid login URL: "${url}".`);
    }
    if (parsedUrl.protocol !== 'http:' && parsedUrl.protocol !== 'https:') {
      throw new UsageError(`Login URL must use http or https: "${url}".`);
    }
    const timeoutMs = opts?.timeoutMs ?? DEFAULT_LOGIN_TIMEOUT_MS;

    await this.configStore.ensureDir();
    await this.daemonManager.stop();

    const { profileDir } = this.configStore.getPaths();
    const result = await this.loginRunner({ profileDir, url, timeoutMs });
    const config: PlarkConfig = {
      tenantOrigin: result.tenantOrigin,
      userName: result.userName,
      updatedAt: new Date().toISOString(),
    };
    await this.configStore.saveConfig(config);
    return config;
  }

  /** Returns local authentication state and daemon liveness. */
  async status(): Promise<{
    authenticated: boolean;
    tenantOrigin?: string;
    userName?: string;
    daemonRunning: boolean;
  }> {
    const [config, daemon] = await Promise.all([
      this.configStore.loadConfig(),
      this.daemonManager.getStatus(),
    ]);

    if (!config) {
      return {
        authenticated: false,
        daemonRunning: daemon.running,
      };
    }

    return {
      authenticated: true,
      tenantOrigin: config.tenantOrigin,
      userName: config.userName,
      daemonRunning: daemon.running,
    };
  }

  /** Stops any running daemon and deletes all persisted `~/.plark/` state. */
  async logout(): Promise<void> {
    await this.daemonManager.stop();
    await this.configStore.clearAll();
  }
}
