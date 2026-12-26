import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { EventEmitter } from 'node:events';
import { Command } from 'commander';
import * as fs from 'node:fs/promises';
import * as os from 'node:os';
import * as path from 'node:path';
import type { BrowserContext } from 'playwright';
import { ConfigStore } from '../../src/core/config.js';
import { UsageError } from '../../src/core/errors.js';
import { DaemonManager, type BrowserLauncher } from '../../src/session/daemon.js';
import { AuthManager } from '../../src/session/auth.js';
import {
  runDebugProbe,
  runPlaywrightProbe,
  shouldCaptureNetworkEvent,
  type ProbeRunner,
} from '../../src/debug/probe.js';
import { REDACTED_VALUE } from '../../src/debug/redactor.js';
import { registerDebugCommands } from '../../src/commands/debug.js';

function makeMockLauncher(): BrowserLauncher {
  return {
    launch: vi.fn(async () => ({ pid: 4321, cdpUrl: 'http://127.0.0.1:9222' })),
    isProcessAlive: vi.fn(() => true),
    isCdpHealthy: vi.fn(async () => true),
    stop: vi.fn(async () => {}),
  };
}

describe('debug probe', () => {
  let baseTmpDir: string;
  let rootDir: string;
  let configStore: ConfigStore;
  let launcher: BrowserLauncher;
  let daemonManager: DaemonManager;

  beforeEach(async () => {
    baseTmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'plark-probe-'));
    rootDir = path.join(baseTmpDir, '.plark');
    configStore = new ConfigStore(rootDir);
    launcher = makeMockLauncher();
    daemonManager = new DaemonManager(configStore, launcher);
  });

  afterEach(async () => {
    await fs.rm(baseTmpDir, { recursive: true, force: true });
  });

  it('shouldCaptureNetworkEvent filters for /space/api/ and /suite/api/ JSON/multipart endpoints', () => {
    expect(
      shouldCaptureNetworkEvent({
        url: 'https://acme.larksuite.com/space/api/bitable/v1/tables',
        responseContentType: 'application/json; charset=utf-8',
      }),
    ).toBe(true);

    expect(
      shouldCaptureNetworkEvent({
        url: 'https://acme.larksuite.com/suite/api/upload/file',
        requestContentType: 'multipart/form-data; boundary=----123',
        responseContentType: 'text/plain',
      }),
    ).toBe(true);

    expect(
      shouldCaptureNetworkEvent({
        url: 'https://acme.larksuite.com/static/bundle.js',
        responseContentType: 'application/javascript',
      }),
    ).toBe(false);

    expect(
      shouldCaptureNetworkEvent({
        url: 'https://acme.larksuite.com/space/api/export/page',
        responseContentType: 'text/html',
      }),
    ).toBe(false);
  });

  it('runDebugProbe stops running daemon, uses saved tenantOrigin, redacts entries, and writes output file', async () => {
    await configStore.saveConfig({
      tenantOrigin: 'https://acme.larksuite.com',
      userName: 'Alice',
      updatedAt: '2026-12-26T00:00:00.000Z',
    });
    await daemonManager.ensureRunning();

    const probeRunner: ProbeRunner = vi.fn(async () => [
      {
        timestamp: '2026-12-26T01:00:00.000Z',
        method: 'POST',
        url: 'https://acme.larksuite.com/space/api/v1/records',
        status: 200,
        requestHeaders: {
          Cookie: 'session=abc',
          'x-csrftoken': 'csrf-xyz',
          'content-type': 'application/json',
        },
        requestBody: {
          table_id: 'tbl1',
          session_token: 'secret-sess',
        },
        responseBody: {
          record_id: 'rec1',
          _csrf_token: 'secret-csrf',
        },
      },
    ]);

    const outPath = path.join(baseTmpDir, 'nested', 'probe', 'capture.json');
    const result = await runDebugProbe({
      outPath,
      configStore,
      daemonManager,
      probeRunner,
    });

    expect(launcher.stop).toHaveBeenCalledWith(4321);
    expect(probeRunner).toHaveBeenCalledWith({
      profileDir: configStore.getPaths().profileDir,
      url: 'https://acme.larksuite.com',
    });
    expect(result).toEqual({ count: 1, outPath });

    const written = JSON.parse(await fs.readFile(outPath, 'utf8')) as Array<Record<string, unknown>>;
    expect(written).toHaveLength(1);
    expect(written[0].requestHeaders).toEqual({
      Cookie: REDACTED_VALUE,
      'x-csrftoken': REDACTED_VALUE,
      'content-type': 'application/json',
    });
    expect(written[0].requestBody).toEqual({
      table_id: 'tbl1',
      session_token: REDACTED_VALUE,
    });
    expect(written[0].responseBody).toEqual({
      record_id: 'rec1',
      _csrf_token: REDACTED_VALUE,
    });
  });

  it('runDebugProbe falls back to https://www.larksuite.com when no config exists and respects explicit url', async () => {
    const probeRunner: ProbeRunner = vi.fn(async () => []);
    const outPath = path.join(baseTmpDir, 'empty.json');

    await runDebugProbe({ outPath, configStore, daemonManager, probeRunner });
    expect(probeRunner).toHaveBeenLastCalledWith({
      profileDir: configStore.getPaths().profileDir,
      url: 'https://www.larksuite.com',
    });

    await runDebugProbe({
      url: 'https://custom.feishu.cn/drive/home',
      outPath,
      configStore,
      daemonManager,
      probeRunner,
    });
    expect(probeRunner).toHaveBeenLastCalledWith({
      profileDir: configStore.getPaths().profileDir,
      url: 'https://custom.feishu.cn/drive/home',
    });
  });

  it('runDebugProbe validates url and outPath with UsageError before launching browser', async () => {
    const probeRunner: ProbeRunner = vi.fn(async () => []);
    await expect(
      runDebugProbe({
        url: 'not-a-url',
        outPath: path.join(baseTmpDir, 'out.json'),
        configStore,
        daemonManager,
        probeRunner,
      }),
    ).rejects.toThrow(UsageError);

    await expect(
      runDebugProbe({
        url: 'file:///etc/passwd',
        outPath: path.join(baseTmpDir, 'out.json'),
        configStore,
        daemonManager,
        probeRunner,
      }),
    ).rejects.toThrow(UsageError);

    await expect(
      runDebugProbe({
        outPath: '   ',
        configStore,
        daemonManager,
        probeRunner,
      }),
    ).rejects.toThrow(UsageError);

    expect(probeRunner).not.toHaveBeenCalled();
  });

  it('registerDebugCommands wires `plark debug probe` with default --out and emits JSON output', async () => {
    const probeRunner: ProbeRunner = vi.fn(async () => []);
    const authManager = new AuthManager(configStore, daemonManager);

    const program = new Command();
    program.option('--format <format>', 'Output format', 'json');
    registerDebugCommands(
      program,
      { configStore, daemonManager, authManager },
      probeRunner,
    );

    const stdoutChunks: string[] = [];
    const writeSpy = vi.spyOn(process.stdout, 'write').mockImplementation((chunk) => {
      stdoutChunks.push(String(chunk));
      return true;
    });

    const outPath = path.join(baseTmpDir, 'cli-capture.json');
    try {
      await program.parseAsync([
        'node',
        'plark',
        'debug',
        'probe',
        '--url',
        'https://acme.larksuite.com/base/bascn1',
        '--out',
        outPath,
      ]);
    } finally {
      writeSpy.mockRestore();
    }

    expect(probeRunner).toHaveBeenCalledWith({
      profileDir: configStore.getPaths().profileDir,
      url: 'https://acme.larksuite.com/base/bascn1',
    });
    expect(JSON.parse(stdoutChunks.join(''))).toEqual({
      count: 0,
      outPath,
    });
  });

  it('runPlaywrightProbe exits promptly on SIGINT during slow goto and flushes captured entries', async () => {
    const pageEmitter = new EventEmitter();
    const contextEmitter = new EventEmitter();
    let pageClosed = false;
    let rejectGoto!: (err: Error) => void;

    const fakePage = Object.assign(pageEmitter, {
      isClosed: () => pageClosed,
      goto: vi.fn(
        () =>
          new Promise((_, reject) => {
            rejectGoto = reject;
          }),
      ),
    });

    const fakeContext = Object.assign(contextEmitter, {
      pages: () => (pageClosed ? [] : [fakePage]),
      newPage: vi.fn(async () => fakePage),
      close: vi.fn(async () => {
        pageClosed = true;
        rejectGoto?.(new Error('Target page, context or browser has been closed'));
        contextEmitter.emit('close');
      }),
    }) as unknown as BrowserContext;

    const probePromise = runPlaywrightProbe({
      profileDir: configStore.getPaths().profileDir,
      url: 'https://acme.larksuite.com',
      launchContext: async () => fakeContext,
    });

    // Wait a tick for page.goto and listeners to attach, then emit a captured response and SIGINT.
    await new Promise((r) => setTimeout(r, 10));
    pageEmitter.emit('response', {
      url: () => 'https://acme.larksuite.com/space/api/v1/tables',
      status: () => 200,
      allHeaders: async () => ({ 'content-type': 'application/json' }),
      headers: () => ({ 'content-type': 'application/json' }),
      text: async () => JSON.stringify({ table_id: 'tbl1', session_token: 'secret-during-goto' }),
      request: () => ({
        method: () => 'GET',
        allHeaders: async () => ({ cookie: 'session=abc' }),
        headers: () => ({ cookie: 'session=abc' }),
        postData: () => null,
      }),
    });

    process.emit('SIGINT', 'SIGINT');

    const entries = await probePromise;
    expect(entries).toHaveLength(1);
    expect(entries[0].requestHeaders).toEqual({ cookie: REDACTED_VALUE });
    expect(entries[0].responseBody).toEqual({
      table_id: 'tbl1',
      session_token: REDACTED_VALUE,
    });
  });

  it('runPlaywrightProbe flushes captured entries when last tab closes during goto before context.close fires', async () => {
    const pageEmitter = new EventEmitter();
    const contextEmitter = new EventEmitter();
    let pageClosed = false;
    let rejectGoto!: (err: Error) => void;

    const fakePage = Object.assign(pageEmitter, {
      isClosed: () => pageClosed,
      goto: vi.fn(
        () =>
          new Promise((_, reject) => {
            rejectGoto = reject;
          }),
      ),
    });

    const fakeContext = Object.assign(contextEmitter, {
      pages: () => (pageClosed ? [] : [fakePage]),
      newPage: vi.fn(async () => fakePage),
      close: vi.fn(async () => {
        contextEmitter.emit('close');
      }),
    }) as unknown as BrowserContext;

    const probePromise = runPlaywrightProbe({
      profileDir: configStore.getPaths().profileDir,
      url: 'https://acme.larksuite.com',
      launchContext: async () => fakeContext,
    });

    await new Promise((r) => setTimeout(r, 10));
    pageEmitter.emit('response', {
      url: () => 'https://acme.larksuite.com/suite/api/v1/doc',
      status: () => 200,
      allHeaders: async () => ({ 'content-type': 'application/json' }),
      headers: () => ({ 'content-type': 'application/json' }),
      text: async () => JSON.stringify({ doc_token: 'doxcn1', _csrf_token: 'csrf-early-close' }),
      request: () => ({
        method: () => 'GET',
        allHeaders: async () => ({}),
        headers: () => ({}),
        postData: () => null,
      }),
    });

    // Simulate last tab closing and aborting goto BEFORE context.on('close') fires.
    pageClosed = true;
    rejectGoto(new Error('Target page, context or browser has been closed'));
    pageEmitter.emit('close');

    const entries = await probePromise;
    expect(entries).toHaveLength(1);
    expect(entries[0].responseBody).toEqual({
      doc_token: 'doxcn1',
      _csrf_token: REDACTED_VALUE,
    });
  });
});
