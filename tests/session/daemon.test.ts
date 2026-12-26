import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { spawn } from 'node:child_process';
import { Command } from 'commander';
import * as fs from 'node:fs/promises';
import * as os from 'node:os';
import * as path from 'node:path';
import { ConfigStore } from '../../src/core/config.js';
import { UsageError } from '../../src/core/errors.js';
import {
  DaemonManager,
  DEFAULT_IDLE_TIMEOUT_MS,
  isIdleExpired,
  spawnIdleWatchdog,
  type BrowserLauncher,
  type DaemonMetadata,
} from '../../src/session/daemon.js';
import { AuthManager } from '../../src/session/auth.js';
import { registerDaemonCommands } from '../../src/commands/daemon.js';

function makeMockLauncher(overrides: Partial<BrowserLauncher> = {}): BrowserLauncher & {
  launch: ReturnType<typeof vi.fn>;
  isProcessAlive: ReturnType<typeof vi.fn>;
  isCdpHealthy: ReturnType<typeof vi.fn>;
  stop: ReturnType<typeof vi.fn>;
} {
  return {
    launch: vi.fn(async () => ({ pid: 4242, cdpUrl: 'http://127.0.0.1:9222' })),
    isProcessAlive: vi.fn(() => true),
    isCdpHealthy: vi.fn(async () => true),
    stop: vi.fn(async () => {}),
    ...overrides,
  } as BrowserLauncher & {
    launch: ReturnType<typeof vi.fn>;
    isProcessAlive: ReturnType<typeof vi.fn>;
    isCdpHealthy: ReturnType<typeof vi.fn>;
    stop: ReturnType<typeof vi.fn>;
  };
}

describe('DaemonManager', () => {
  let baseTmpDir: string;
  let rootDir: string;
  let configStore: ConfigStore;

  beforeEach(async () => {
    baseTmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'plark-daemon-'));
    rootDir = path.join(baseTmpDir, '.plark');
    configStore = new ConfigStore(rootDir);
  });

  afterEach(async () => {
    await fs.rm(baseTmpDir, { recursive: true, force: true });
  });

  it('launches a new daemon when daemon.json does not exist and writes 0600 metadata', async () => {
    const launcher = makeMockLauncher();
    const manager = new DaemonManager(configStore, launcher);

    const meta = await manager.ensureRunning();

    expect(launcher.launch).toHaveBeenCalledTimes(1);
    expect(meta.pid).toBe(4242);
    expect(meta.cdpUrl).toBe('http://127.0.0.1:9222');
    expect(meta.idleTimeoutMs).toBe(DEFAULT_IDLE_TIMEOUT_MS);
    expect(DEFAULT_IDLE_TIMEOUT_MS).toBe(15 * 60 * 1000);

    const { daemonPath } = configStore.getPaths();
    const stat = await fs.stat(daemonPath);
    expect(stat.mode & 0o777).toBe(0o600);

    const persisted = JSON.parse(await fs.readFile(daemonPath, 'utf8')) as DaemonMetadata;
    expect(persisted.pid).toBe(4242);
    expect(persisted.cdpUrl).toBe('http://127.0.0.1:9222');
  });

  it('reuses an active healthy daemon without relaunching', async () => {
    const launcher = makeMockLauncher();
    const manager = new DaemonManager(configStore, launcher);

    const first = await manager.ensureRunning();
    const second = await manager.ensureRunning();

    expect(launcher.launch).toHaveBeenCalledTimes(1);
    expect(launcher.isProcessAlive).toHaveBeenCalledWith(4242);
    expect(launcher.isCdpHealthy).toHaveBeenCalledWith('http://127.0.0.1:9222');
    expect(second.pid).toBe(first.pid);
    expect(second.cdpUrl).toBe(first.cdpUrl);
    expect(second.startedAt).toBe(first.startedAt);
  });

  it('self-heals stale daemon.json with dead PID (999999) and launches a fresh daemon', async () => {
    await configStore.ensureDir();
    const { daemonPath } = configStore.getPaths();
    const stale: DaemonMetadata = {
      pid: 999999,
      cdpUrl: 'http://127.0.0.1:55555',
      startedAt: '2026-12-26T00:00:00.000Z',
      lastUsedAt: '2026-12-26T00:00:00.000Z',
      idleTimeoutMs: DEFAULT_IDLE_TIMEOUT_MS,
    };
    await fs.writeFile(daemonPath, JSON.stringify(stale), 'utf8');

    const launcher = makeMockLauncher({
      launch: vi.fn(async () => ({ pid: 7777, cdpUrl: 'http://127.0.0.1:43210' })),
      isProcessAlive: vi.fn((pid: number) => pid !== 999999),
    });
    const manager = new DaemonManager(configStore, launcher);

    const meta = await manager.ensureRunning();

    expect(launcher.launch).toHaveBeenCalledTimes(1);
    expect(meta.pid).toBe(7777);
    expect(meta.cdpUrl).toBe('http://127.0.0.1:43210');

    const persisted = JSON.parse(await fs.readFile(daemonPath, 'utf8')) as DaemonMetadata;
    expect(persisted.pid).toBe(7777);
    expect(persisted.cdpUrl).toBe('http://127.0.0.1:43210');
  });

  it('self-heals stale daemon.json when CDP health check fails even if PID is alive', async () => {
    await configStore.ensureDir();
    const { daemonPath } = configStore.getPaths();
    const stale: DaemonMetadata = {
      pid: 1111,
      cdpUrl: 'http://127.0.0.1:55556',
      startedAt: '2026-12-26T00:00:00.000Z',
      lastUsedAt: '2026-12-26T00:00:00.000Z',
      idleTimeoutMs: DEFAULT_IDLE_TIMEOUT_MS,
    };
    await fs.writeFile(daemonPath, JSON.stringify(stale), 'utf8');

    const launcher = makeMockLauncher({
      launch: vi.fn(async () => ({ pid: 8888, cdpUrl: 'http://127.0.0.1:44444' })),
      isProcessAlive: vi.fn(() => true),
      isCdpHealthy: vi.fn(async (url: string) => url !== 'http://127.0.0.1:55556'),
    });
    const manager = new DaemonManager(configStore, launcher);

    const meta = await manager.ensureRunning();

    expect(launcher.stop).toHaveBeenCalledWith(1111);
    expect(launcher.launch).toHaveBeenCalledTimes(1);
    expect(meta.pid).toBe(8888);
    expect(meta.cdpUrl).toBe('http://127.0.0.1:44444');
  });

  it('self-heals corrupt daemon.json by launching a fresh daemon', async () => {
    await configStore.ensureDir();
    const { daemonPath } = configStore.getPaths();
    await fs.writeFile(daemonPath, '{corrupt json', 'utf8');

    const launcher = makeMockLauncher();
    const manager = new DaemonManager(configStore, launcher);

    const meta = await manager.ensureRunning();
    expect(launcher.launch).toHaveBeenCalledTimes(1);
    expect(meta.pid).toBe(4242);
  });

  it('getStatus() reports running state accurately', async () => {
    const launcher = makeMockLauncher();
    const manager = new DaemonManager(configStore, launcher);

    await expect(manager.getStatus()).resolves.toEqual({ running: false });

    const meta = await manager.ensureRunning();
    await expect(manager.getStatus()).resolves.toEqual({
      running: true,
      metadata: meta,
    });

    launcher.isCdpHealthy.mockResolvedValueOnce(false);
    await expect(manager.getStatus()).resolves.toEqual({ running: false });
  });

  it('stop() terminates the running daemon and removes daemon.json', async () => {
    const launcher = makeMockLauncher();
    const manager = new DaemonManager(configStore, launcher);

    await expect(manager.stop()).resolves.toBe(false);

    await manager.ensureRunning();
    await expect(manager.stop()).resolves.toBe(true);

    expect(launcher.stop).toHaveBeenCalledWith(4242);
    const { daemonPath } = configStore.getPaths();
    await expect(fs.stat(daemonPath)).rejects.toThrow();
    await expect(manager.getStatus()).resolves.toEqual({ running: false });
  });

  it('registers daemon CLI subcommands and validates --idle-timeout', async () => {
    const launcher = makeMockLauncher();
    const daemonManager = new DaemonManager(configStore, launcher);
    const authManager = new AuthManager(configStore, daemonManager);
    const program = new Command().option('--format <format>', 'Output format', 'json');
    registerDaemonCommands(program, { configStore, daemonManager, authManager });

    const writes: string[] = [];
    const spy = vi.spyOn(process.stdout, 'write').mockImplementation((chunk) => {
      writes.push(String(chunk));
      return true;
    });

    try {
      await program.parseAsync(['node', 'plark', 'daemon', 'start', '--idle-timeout', '60000']);
      await program.parseAsync(['node', 'plark', 'daemon', 'status']);
      await program.parseAsync(['node', 'plark', 'daemon', 'stop']);

      expect(JSON.parse(writes[0])).toMatchObject({
        running: true,
        pid: 4242,
        cdpUrl: 'http://127.0.0.1:9222',
        idleTimeoutMs: 60000,
      });
      expect(JSON.parse(writes[1])).toMatchObject({
        running: true,
        metadata: { pid: 4242 },
      });
      expect(JSON.parse(writes[2])).toEqual({ stopped: true });

      await expect(
        program.parseAsync(['node', 'plark', 'daemon', 'start', '--idle-timeout', '-5']),
      ).rejects.toThrow(UsageError);
    } finally {
      spy.mockRestore();
    }
  });

  it('enforces idle expiry in getStatus() and ensureRunning()', async () => {
    await configStore.ensureDir();
    const { daemonPath } = configStore.getPaths();
    const expired: DaemonMetadata = {
      pid: 2222,
      cdpUrl: 'http://127.0.0.1:55557',
      startedAt: new Date(Date.now() - 20 * 60 * 1000).toISOString(),
      lastUsedAt: new Date(Date.now() - 16 * 60 * 1000).toISOString(),
      idleTimeoutMs: DEFAULT_IDLE_TIMEOUT_MS,
    };
    await fs.writeFile(daemonPath, JSON.stringify(expired), 'utf8');

    expect(isIdleExpired(expired)).toBe(true);

    const launcher = makeMockLauncher({
      launch: vi.fn(async () => ({ pid: 9990, cdpUrl: 'http://127.0.0.1:45555' })),
      isProcessAlive: vi.fn(() => true),
      isCdpHealthy: vi.fn(async () => true),
    });
    const manager = new DaemonManager(configStore, launcher);

    await expect(manager.getStatus()).resolves.toEqual({ running: false });

    const fresh = await manager.ensureRunning();
    expect(launcher.stop).toHaveBeenCalledWith(2222);
    expect(launcher.launch).toHaveBeenCalledTimes(1);
    expect(fresh.pid).toBe(9990);
    expect(fresh.cdpUrl).toBe('http://127.0.0.1:45555');
  });

  it('spawnIdleWatchdog terminates an idle process and removes daemon.json after idleTimeoutMs', async () => {
    await configStore.ensureDir();
    const { daemonPath } = configStore.getPaths();

    const dummy = spawn(process.execPath, ['-e', 'setInterval(() => {}, 10000)'], {
      stdio: 'ignore',
    });
    expect(dummy.pid).toBeDefined();
    const targetPid = dummy.pid!;

    try {
      const meta: DaemonMetadata = {
        pid: targetPid,
        cdpUrl: 'http://127.0.0.1:55558',
        startedAt: new Date(Date.now() - 1000).toISOString(),
        lastUsedAt: new Date(Date.now() - 500).toISOString(),
        idleTimeoutMs: 100,
      };
      await fs.writeFile(daemonPath, JSON.stringify(meta), 'utf8');

      spawnIdleWatchdog(targetPid, daemonPath, 100);

      await new Promise<void>((resolve, reject) => {
        const timer = setTimeout(() => reject(new Error('Watchdog did not terminate idle process')), 4000);
        dummy.once('exit', () => {
          clearTimeout(timer);
          resolve();
        });
      });

      // Poll briefly for watchdog to unlink daemon.json after process exit
      const deadline = Date.now() + 1500;
      let exists = true;
      while (Date.now() < deadline) {
        try {
          await fs.stat(daemonPath);
          await new Promise((r) => setTimeout(r, 50));
        } catch {
          exists = false;
          break;
        }
      }
      expect(exists).toBe(false);
    } finally {
      try {
        process.kill(targetPid, 'SIGKILL');
      } catch {
        // already exited
      }
    }
  });
});
