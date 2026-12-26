import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import * as fs from 'node:fs/promises';
import * as os from 'node:os';
import * as path from 'node:path';
import { ConfigStore } from '../../src/core/config.js';
import { AuthExpiredError, ExitCode, UsageError } from '../../src/core/errors.js';
import type { DaemonManager, DaemonMetadata } from '../../src/session/daemon.js';
import {
  UiFallbackRunner,
  type CdpBrowserLike,
  type CdpConnector,
} from '../../src/transport/ui-fallback.js';
import type { PageLike } from '../../src/transport/internal-api.js';

describe('UiFallbackRunner', () => {
  let baseTmpDir: string;
  let configStore: ConfigStore;
  const daemonMeta: DaemonMetadata = {
    pid: 5151,
    cdpUrl: 'http://127.0.0.1:9333',
    startedAt: '2026-12-26T00:00:00.000Z',
    lastUsedAt: '2026-12-26T00:00:00.000Z',
    idleTimeoutMs: 900_000,
  };

  beforeEach(async () => {
    baseTmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'plark-ui-'));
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

  it('opens a page at the resolved URL, runs callback, closes temporary page and CDP handle without stopping daemon', async () => {
    const fakeDaemonManager = {
      ensureRunning: vi.fn(async () => daemonMeta),
      stop: vi.fn(async () => true),
    } as unknown as DaemonManager;

    let currentUrl = 'about:blank';
    const pageClose = vi.fn(async () => {});
    const pageGoto = vi.fn(async (url: string) => {
      currentUrl = url;
    });
    const fakePage: PageLike & { close: () => Promise<void> } = {
      url: () => currentUrl,
      goto: pageGoto,
      evaluate: async (fn, arg) => fn(arg),
      close: pageClose,
    };

    const browserClose = vi.fn(async () => {});
    const fakeBrowser: CdpBrowserLike = {
      contexts: () => [
        {
          pages: () => [],
          newPage: async () => fakePage,
        },
      ],
      newContext: async () => ({
        pages: () => [],
        newPage: async () => fakePage,
      }),
      close: browserClose,
    };
    const connectOverCdp: CdpConnector = vi.fn(async () => fakeBrowser);

    const runner = new UiFallbackRunner(fakeDaemonManager, configStore, connectOverCdp);
    const result = await runner.withPage('/docx/doxcn123', async (page) => {
      expect(page.url()).toBe('https://acme.larksuite.com/docx/doxcn123');
      return 'exported-markdown';
    });

    expect(result).toBe('exported-markdown');
    expect(pageGoto).toHaveBeenCalledWith('https://acme.larksuite.com/docx/doxcn123', {
      waitUntil: 'domcontentloaded',
    });
    expect(pageClose).toHaveBeenCalledTimes(1);
    expect(browserClose).toHaveBeenCalledTimes(1);
    expect(fakeDaemonManager.stop).not.toHaveBeenCalled();
  });

  it('throws AuthExpiredError when relative URL is passed without tenantOrigin in config', async () => {
    const emptyConfig = new ConfigStore(path.join(baseTmpDir, '.plark-empty'));
    const fakeDaemonManager = {
      ensureRunning: vi.fn(async () => daemonMeta),
    } as unknown as DaemonManager;

    const runner = new UiFallbackRunner(fakeDaemonManager, emptyConfig);
    await expect(runner.withPage('/docx/doxcn123', async () => 'ok')).rejects.toMatchObject({
      name: 'AuthExpiredError',
      exitCode: ExitCode.AUTH_EXPIRED,
    });
    expect(fakeDaemonManager.ensureRunning).not.toHaveBeenCalled();
  });

  it('throws AuthExpiredError and cleans up page/CDP handle when navigation redirects to login', async () => {
    const fakeDaemonManager = {
      ensureRunning: vi.fn(async () => daemonMeta),
    } as unknown as DaemonManager;

    let currentUrl = 'about:blank';
    const pageClose = vi.fn(async () => {});
    const fakePage: PageLike & { close: () => Promise<void> } = {
      url: () => currentUrl,
      goto: async () => {
        currentUrl = 'https://accounts.larksuite.com/accounts/page/login?token=secret-tok';
      },
      evaluate: async (fn, arg) => fn(arg),
      close: pageClose,
    };
    const browserClose = vi.fn(async () => {});
    const fakeBrowser: CdpBrowserLike = {
      contexts: () => [{ pages: () => [], newPage: async () => fakePage }],
      newContext: async () => ({ pages: () => [], newPage: async () => fakePage }),
      close: browserClose,
    };

    const runner = new UiFallbackRunner(fakeDaemonManager, configStore, async () => fakeBrowser);
    const fnSpy = vi.fn(async () => 'never');

    await expect(runner.withPage('https://acme.larksuite.com/docx/doxcn123', fnSpy)).rejects.toBeInstanceOf(
      AuthExpiredError,
    );
    expect(fnSpy).not.toHaveBeenCalled();
    expect(pageClose).toHaveBeenCalledTimes(1);
    expect(browserClose).toHaveBeenCalledTimes(1);
  });

  it('throws UsageError on invalid URL scheme', async () => {
    const fakeDaemonManager = {
      ensureRunning: vi.fn(async () => daemonMeta),
    } as unknown as DaemonManager;

    const runner = new UiFallbackRunner(fakeDaemonManager, configStore);
    await expect(runner.withPage('file:///etc/passwd', async () => 'no')).rejects.toBeInstanceOf(UsageError);
    expect(fakeDaemonManager.ensureRunning).not.toHaveBeenCalled();
  });
});
