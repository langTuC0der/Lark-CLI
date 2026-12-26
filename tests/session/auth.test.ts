import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { Command } from 'commander';
import * as fs from 'node:fs/promises';
import * as os from 'node:os';
import * as path from 'node:path';
import { ConfigStore } from '../../src/core/config.js';
import { UsageError } from '../../src/core/errors.js';
import { DaemonManager, type BrowserLauncher } from '../../src/session/daemon.js';
import {
  AuthManager,
  isAuthenticatedLarkUrl,
  type LoginRunner,
} from '../../src/session/auth.js';
import { registerAuthCommands } from '../../src/commands/auth.js';

function makeMockLauncher(): BrowserLauncher {
  return {
    launch: vi.fn(async () => ({ pid: 4242, cdpUrl: 'http://127.0.0.1:9222' })),
    isProcessAlive: vi.fn(() => true),
    isCdpHealthy: vi.fn(async () => true),
    stop: vi.fn(async () => {}),
  };
}

describe('AuthManager', () => {
  let baseTmpDir: string;
  let rootDir: string;
  let configStore: ConfigStore;
  let launcher: BrowserLauncher;
  let daemonManager: DaemonManager;

  beforeEach(async () => {
    baseTmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'plark-auth-'));
    rootDir = path.join(baseTmpDir, '.plark');
    configStore = new ConfigStore(rootDir);
    launcher = makeMockLauncher();
    daemonManager = new DaemonManager(configStore, launcher);
  });

  afterEach(async () => {
    await fs.rm(baseTmpDir, { recursive: true, force: true });
  });

  it('status() returns authenticated: false when no config exists', async () => {
    const auth = new AuthManager(configStore, daemonManager);

    await expect(auth.status()).resolves.toEqual({
      authenticated: false,
      daemonRunning: false,
    });
  });

  it('login() stops running daemon, saves tenantOrigin and userName, and status() reflects it', async () => {
    await daemonManager.ensureRunning();

    const loginRunner: LoginRunner = vi.fn(async () => ({
      tenantOrigin: 'https://acme.larksuite.com',
      userName: 'Alice',
    }));
    const auth = new AuthManager(configStore, daemonManager, loginRunner);

    const cfg = await auth.login({ url: 'https://acme.larksuite.com', timeoutMs: 30000 });

    expect(launcher.stop).toHaveBeenCalledWith(4242);
    expect(loginRunner).toHaveBeenCalledWith({
      profileDir: configStore.getPaths().profileDir,
      url: 'https://acme.larksuite.com',
      timeoutMs: 30000,
    });
    expect(cfg.tenantOrigin).toBe('https://acme.larksuite.com');
    expect(cfg.userName).toBe('Alice');

    await expect(configStore.loadConfig()).resolves.toEqual(cfg);
    await expect(auth.status()).resolves.toEqual({
      authenticated: true,
      tenantOrigin: 'https://acme.larksuite.com',
      userName: 'Alice',
      daemonRunning: false,
    });
  });

  it('logout() stops running daemon and wipes config dir', async () => {
    await configStore.saveConfig({
      tenantOrigin: 'https://acme.larksuite.com',
      userName: 'Alice',
      updatedAt: '2026-12-26T00:00:00.000Z',
    });
    await daemonManager.ensureRunning();

    const auth = new AuthManager(configStore, daemonManager);
    await auth.logout();

    expect(launcher.stop).toHaveBeenCalledWith(4242);
    await expect(fs.stat(rootDir)).rejects.toThrow();
    await expect(auth.status()).resolves.toEqual({
      authenticated: false,
      daemonRunning: false,
    });
  });

  it('rejects invalid login URL with UsageError before launching browser', async () => {
    const loginRunner: LoginRunner = vi.fn(async () => ({ tenantOrigin: 'https://acme.larksuite.com' }));
    const auth = new AuthManager(configStore, daemonManager, loginRunner);

    await expect(auth.login({ url: 'not-a-valid-url' })).rejects.toThrow(UsageError);
    await expect(auth.login({ url: 'file:///etc/passwd' })).rejects.toThrow(UsageError);
    expect(loginRunner).not.toHaveBeenCalled();
  });

  it('isAuthenticatedLarkUrl distinguishes login/marketing pages from tenant workspaces', () => {
    expect(isAuthenticatedLarkUrl('https://www.larksuite.com/')).toBe(false);
    expect(isAuthenticatedLarkUrl('https://accounts.larksuite.com/accounts/page/login')).toBe(false);
    expect(isAuthenticatedLarkUrl('https://acme.larksuite.com/accounts/page/login')).toBe(false);
    expect(isAuthenticatedLarkUrl('https://passport.feishu.cn/suite/passport/page/login')).toBe(false);
    expect(isAuthenticatedLarkUrl('about:blank')).toBe(false);

    expect(isAuthenticatedLarkUrl('https://acme.larksuite.com/next/messenger')).toBe(true);
    expect(isAuthenticatedLarkUrl('https://acme.feishu.cn/drive/home/')).toBe(true);
    expect(isAuthenticatedLarkUrl('https://acme.larkoffice.com/base/bascn123')).toBe(true);
  });

  it('registers auth CLI subcommands and emits JSON output', async () => {
    const loginRunner: LoginRunner = vi.fn(async () => ({
      tenantOrigin: 'https://acme.larksuite.com',
      userName: 'Alice',
    }));
    const authManager = new AuthManager(configStore, daemonManager, loginRunner);
    const program = new Command().option('--format <format>', 'Output format', 'json');
    registerAuthCommands(program, { configStore, daemonManager, authManager });

    const writes: string[] = [];
    const spy = vi.spyOn(process.stdout, 'write').mockImplementation((chunk) => {
      writes.push(String(chunk));
      return true;
    });

    try {
      await program.parseAsync(['node', 'plark', 'auth', 'status']);
      await program.parseAsync(['node', 'plark', 'auth', 'login', '--timeout', '5000']);
      await program.parseAsync(['node', 'plark', 'auth', 'logout']);

      expect(JSON.parse(writes[0])).toEqual({ authenticated: false, daemonRunning: false });
      expect(JSON.parse(writes[1])).toMatchObject({
        authenticated: true,
        tenantOrigin: 'https://acme.larksuite.com',
        userName: 'Alice',
      });
      expect(JSON.parse(writes[2])).toEqual({ loggedOut: true });

      await expect(
        program.parseAsync(['node', 'plark', 'auth', 'login', '--timeout', 'abc']),
      ).rejects.toThrow(UsageError);
    } finally {
      spy.mockRestore();
    }
  });
});
