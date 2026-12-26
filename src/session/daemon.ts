import { spawn } from 'node:child_process';
import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import { chromium } from 'playwright';
import type { ConfigStore } from '../core/config.js';
import { PlarkError } from '../core/errors.js';

export const DEFAULT_IDLE_TIMEOUT_MS = 15 * 60 * 1000;
const DAEMON_START_TIMEOUT_MS = 15_000;
const CDP_HEALTH_TIMEOUT_MS = 2_000;

/** Persisted daemon state stored in `~/.plark/daemon.json`. */
export interface DaemonMetadata {
  pid: number;
  cdpUrl: string;
  startedAt: string;
  lastUsedAt: string;
  idleTimeoutMs: number;
}

/** Injectable browser process lifecycle abstraction for `DaemonManager`. */
export interface BrowserLauncher {
  launch(profileDir: string, idleTimeoutMs: number): Promise<{ pid: number; cdpUrl: string }>;
  isProcessAlive(pid: number): boolean;
  isCdpHealthy(cdpUrl: string): Promise<boolean>;
  stop(pid: number): Promise<void>;
}

function isProcessAliveDefault(pid: number): boolean {
  if (!Number.isInteger(pid) || pid <= 0) {
    return false;
  }
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    return (err as NodeJS.ErrnoException).code === 'EPERM';
  }
}

async function isCdpHealthyDefault(cdpUrl: string): Promise<boolean> {
  const base = cdpUrl.replace(/\/+$/, '');
  try {
    const res = await fetch(`${base}/json/version`, {
      signal: AbortSignal.timeout(CDP_HEALTH_TIMEOUT_MS),
    });
    return res.ok;
  } catch {
    return false;
  }
}

async function stopProcessDefault(pid: number): Promise<void> {
  if (!isProcessAliveDefault(pid)) {
    return;
  }
  try {
    process.kill(pid, 'SIGTERM');
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ESRCH') {
      return;
    }
    throw err;
  }

  const deadline = Date.now() + 2_000;
  while (Date.now() < deadline) {
    if (!isProcessAliveDefault(pid)) {
      return;
    }
    await new Promise((r) => setTimeout(r, 100));
  }

  try {
    process.kill(pid, 'SIGKILL');
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code !== 'ESRCH') {
      throw err;
    }
  }
}

async function readDevToolsPortFile(profileDir: string): Promise<number | null> {
  try {
    const content = await fs.readFile(path.join(profileDir, 'DevToolsActivePort'), 'utf8');
    const firstLine = content.split(/\r?\n/)[0]?.trim();
    const port = Number(firstLine);
    return Number.isInteger(port) && port > 0 ? port : null;
  } catch {
    return null;
  }
}

/** Returns true when daemon metadata has exceeded its `idleTimeoutMs` window. */
export function isIdleExpired(meta: DaemonMetadata, nowMs = Date.now()): boolean {
  const lastUsedMs = Date.parse(meta.lastUsedAt);
  if (!Number.isFinite(lastUsedMs) || !Number.isFinite(meta.idleTimeoutMs) || meta.idleTimeoutMs <= 0) {
    return true;
  }
  return nowMs - lastUsedMs > meta.idleTimeoutMs;
}

const IDLE_WATCHDOG_SCRIPT = [
  "const fs = require('node:fs');",
  'const targetPid = Number(process.argv[1]);',
  'const daemonPath = process.argv[2];',
  'const defaultTimeout = Number(process.argv[3]);',
  'const startedAt = Date.now();',
  'const pollMs = Math.min(Math.max(Math.floor(defaultTimeout / 4), 50), 30000);',
  'let stopping = false;',
  'const isAlive = (p) => {',
  '  try { process.kill(p, 0); return true; }',
  "  catch (e) { return Boolean(e && e.code === 'EPERM'); }",
  '};',
  'const timer = setInterval(() => {',
  '  if (stopping) return;',
  '  if (!isAlive(targetPid)) { clearInterval(timer); process.exit(0); }',
  '  let meta = null;',
  '  try { meta = JSON.parse(fs.readFileSync(daemonPath, "utf8")); }',
  '  catch {',
  '    if (Date.now() - startedAt < 10000) return;',
  '    clearInterval(timer); process.exit(0);',
  '  }',
  '  if (!meta || meta.pid !== targetPid) { clearInterval(timer); process.exit(0); }',
  '  const timeout = typeof meta.idleTimeoutMs === "number" && meta.idleTimeoutMs > 0 ? meta.idleTimeoutMs : defaultTimeout;',
  '  const lastUsed = Date.parse(meta.lastUsedAt);',
  '  if (Number.isFinite(lastUsed) && Date.now() - lastUsed > timeout) {',
  '    stopping = true;',
  '    clearInterval(timer);',
  '    try { process.kill(targetPid, "SIGTERM"); } catch {}',
  '    const killAt = Date.now() + 500;',
  '    const waitExit = setInterval(() => {',
  '      if (isAlive(targetPid) && Date.now() < killAt) return;',
  '      clearInterval(waitExit);',
  '      if (isAlive(targetPid)) { try { process.kill(targetPid, "SIGKILL"); } catch {} }',
  '      try {',
  '        const cur = JSON.parse(fs.readFileSync(daemonPath, "utf8"));',
  '        if (cur && cur.pid === targetPid) fs.rmSync(daemonPath, { force: true });',
  '      } catch {}',
  '      process.exit(0);',
  '    }, 50);',
  '  }',
  '}, pollMs);',
].join('\n');

/** Spawns a detached watchdog process that terminates an idle Chromium daemon after `idleTimeoutMs`. */
export function spawnIdleWatchdog(pid: number, daemonPath: string, idleTimeoutMs: number): void {
  if (!Number.isInteger(pid) || pid <= 0 || !Number.isFinite(idleTimeoutMs) || idleTimeoutMs <= 0) {
    return;
  }
  const watchdog = spawn(
    process.execPath,
    ['-e', IDLE_WATCHDOG_SCRIPT, String(pid), daemonPath, String(idleTimeoutMs)],
    {
      detached: true,
      stdio: 'ignore',
    },
  );
  watchdog.unref();
}

async function launchChromiumDaemon(
  profileDir: string,
  idleTimeoutMs: number,
  daemonPath?: string,
): Promise<{ pid: number; cdpUrl: string }> {
  await fs.mkdir(profileDir, { recursive: true, mode: 0o700 });
  await fs.chmod(profileDir, 0o700);
  await fs.rm(path.join(profileDir, 'DevToolsActivePort'), { force: true });

  const executablePath = chromium.executablePath();
  const child = spawn(
    executablePath,
    [
      '--remote-debugging-address=127.0.0.1',
      '--remote-debugging-port=0',
      `--user-data-dir=${profileDir}`,
      '--headless=new',
      '--no-sandbox',
      '--disable-gpu',
      '--no-first-run',
      '--no-default-browser-check',
    ],
    {
      detached: true,
      stdio: ['ignore', 'ignore', 'pipe'],
    },
  );

  if (!child.pid) {
    throw new PlarkError('Failed to spawn headless Chromium daemon.', 'DAEMON_LAUNCH_FAILED');
  }
  const pid = child.pid;

  try {
    const port = await new Promise<number>((resolve, reject) => {
      let settled = false;
      let stderrBuf = '';

      const cleanup = () => {
        clearTimeout(timer);
        clearInterval(poller);
        child.off('error', onError);
        child.off('exit', onExit);
        child.stderr?.off('data', onStderr);
      };

      const finish = (fn: () => void) => {
        if (settled) return;
        settled = true;
        cleanup();
        fn();
      };

      const onError = (err: Error) => {
        finish(() => reject(new PlarkError(`Daemon process error: ${err.message}`, 'DAEMON_LAUNCH_FAILED')));
      };

      const onExit = (code: number | null, signal: NodeJS.Signals | null) => {
        finish(() =>
          reject(
            new PlarkError(
              `Chromium daemon exited during startup (code=${String(code)}, signal=${String(signal)}).`,
              'DAEMON_LAUNCH_FAILED',
            ),
          ),
        );
      };

      const onStderr = (chunk: Buffer | string) => {
        stderrBuf += chunk.toString();
        const match = stderrBuf.match(/DevTools listening on ws:\/\/127\.0\.0\.1:(\d+)/);
        if (match) {
          const parsed = Number(match[1]);
          if (Number.isInteger(parsed) && parsed > 0) {
            finish(() => resolve(parsed));
          }
        }
      };

      const poller = setInterval(async () => {
        const filePort = await readDevToolsPortFile(profileDir);
        if (filePort !== null) {
          finish(() => resolve(filePort));
        }
      }, 50);

      const timer = setTimeout(() => {
        finish(() =>
          reject(new PlarkError('Timed out waiting for Chromium daemon CDP port.', 'DAEMON_LAUNCH_TIMEOUT')),
        );
      }, DAEMON_START_TIMEOUT_MS);

      child.on('error', onError);
      child.on('exit', onExit);
      child.stderr?.on('data', onStderr);
    });

    const cdpUrl = `http://127.0.0.1:${port}`;
    let healthy = false;
    for (let i = 0; i < 10; i++) {
      if (await isCdpHealthyDefault(cdpUrl)) {
        healthy = true;
        break;
      }
      await new Promise((r) => setTimeout(r, 100));
    }

    if (!healthy) {
      throw new PlarkError(`Chromium daemon CDP endpoint ${cdpUrl} failed health check.`, 'DAEMON_UNHEALTHY');
    }

    child.stderr?.destroy();
    child.unref();
    if (daemonPath) {
      spawnIdleWatchdog(pid, daemonPath, idleTimeoutMs);
    }
    return { pid, cdpUrl };
  } catch (err) {
    child.stderr?.destroy();
    await stopProcessDefault(pid);
    throw err;
  }
}

/** Creates the default Playwright Chromium detached daemon launcher. */
export function createDefaultBrowserLauncher(daemonPath?: string): BrowserLauncher {
  return {
    launch: (profileDir: string, idleTimeoutMs: number) =>
      launchChromiumDaemon(profileDir, idleTimeoutMs, daemonPath),
    isProcessAlive: isProcessAliveDefault,
    isCdpHealthy: isCdpHealthyDefault,
    stop: stopProcessDefault,
  };
}

/** Manages the warm headless Chromium CDP daemon and self-healing metadata. */
export class DaemonManager {
  private readonly launcher: BrowserLauncher;

  constructor(
    private readonly configStore: ConfigStore,
    launcher?: BrowserLauncher,
  ) {
    this.launcher = launcher ?? createDefaultBrowserLauncher(configStore.getPaths().daemonPath);
  }

  private async loadMetadata(): Promise<DaemonMetadata | null> {
    const { daemonPath } = this.configStore.getPaths();
    try {
      const raw = await fs.readFile(daemonPath, 'utf8');
      const parsed = JSON.parse(raw) as Partial<DaemonMetadata>;
      if (
        typeof parsed.pid === 'number' &&
        typeof parsed.cdpUrl === 'string' &&
        typeof parsed.startedAt === 'string' &&
        typeof parsed.lastUsedAt === 'string' &&
        typeof parsed.idleTimeoutMs === 'number'
      ) {
        return parsed as DaemonMetadata;
      }
      return null;
    } catch {
      return null;
    }
  }

  private async saveMetadata(metadata: DaemonMetadata): Promise<void> {
    await this.configStore.ensureDir();
    const { daemonPath } = this.configStore.getPaths();
    await fs.writeFile(daemonPath, JSON.stringify(metadata, null, 2) + '\n', {
      encoding: 'utf8',
      mode: 0o600,
    });
    await fs.chmod(daemonPath, 0o600);
  }

  private async removeMetadata(): Promise<void> {
    const { daemonPath } = this.configStore.getPaths();
    await fs.rm(daemonPath, { force: true });
  }

  private async isHealthy(meta: DaemonMetadata): Promise<boolean> {
    if (!this.launcher.isProcessAlive(meta.pid)) {
      return false;
    }
    return this.launcher.isCdpHealthy(meta.cdpUrl);
  }

  /** Returns healthy daemon metadata, self-healing stale or idle-expired state or launching if needed. */
  async ensureRunning(idleTimeoutMs = DEFAULT_IDLE_TIMEOUT_MS): Promise<DaemonMetadata> {
    const existing = await this.loadMetadata();
    if (existing) {
      if (!isIdleExpired(existing) && (await this.isHealthy(existing))) {
        const refreshed: DaemonMetadata = {
          ...existing,
          lastUsedAt: new Date().toISOString(),
        };
        await this.saveMetadata(refreshed);
        return refreshed;
      }
      if (this.launcher.isProcessAlive(existing.pid)) {
        await this.launcher.stop(existing.pid);
      }
      await this.removeMetadata();
    } else {
      await this.removeMetadata();
    }

    await this.configStore.ensureDir();
    const { profileDir } = this.configStore.getPaths();
    const { pid, cdpUrl } = await this.launcher.launch(profileDir, idleTimeoutMs);
    const now = new Date().toISOString();
    const metadata: DaemonMetadata = {
      pid,
      cdpUrl,
      startedAt: now,
      lastUsedAt: now,
      idleTimeoutMs,
    };
    await this.saveMetadata(metadata);
    return metadata;
  }

  /** Reports whether the daemon is currently alive, not idle-expired, and responding over CDP. */
  async getStatus(): Promise<{ running: boolean; metadata?: DaemonMetadata }> {
    const existing = await this.loadMetadata();
    if (!existing || isIdleExpired(existing)) {
      return { running: false };
    }
    if (!(await this.isHealthy(existing))) {
      return { running: false };
    }
    return { running: true, metadata: existing };
  }

  /** Terminates a running daemon (if any) and removes `daemon.json`. */
  async stop(): Promise<boolean> {
    const existing = await this.loadMetadata();
    if (!existing) {
      await this.removeMetadata();
      return false;
    }
    const alive = this.launcher.isProcessAlive(existing.pid);
    if (alive) {
      await this.launcher.stop(existing.pid);
    }
    await this.removeMetadata();
    return alive;
  }
}
