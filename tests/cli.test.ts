import * as fs from 'node:fs/promises';
import * as os from 'node:os';
import * as path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createProgram, runCli } from '../src/cli.js';
import type { AppDeps } from '../src/commands/types.js';
import { ConfigStore } from '../src/core/config.js';
import {
  AuthExpiredError,
  ExitCode,
  NotFoundError,
  PlarkError,
  UsageError,
} from '../src/core/errors.js';
import type { BaseAdapter } from '../src/base/adapter.js';
import type { BaseRecordService } from '../src/base/records.js';
import type { DocsAdapter } from '../src/docs/adapter.js';
import { AuthManager } from '../src/session/auth.js';
import { DaemonManager, type BrowserLauncher } from '../src/session/daemon.js';
import type { InternalApiClient } from '../src/transport/internal-api.js';

function makeMockLauncher(): BrowserLauncher {
  return {
    launch: vi.fn(async () => ({ pid: 1234, cdpUrl: 'http://127.0.0.1:9222' })),
    isProcessAlive: vi.fn(() => false),
    isCdpHealthy: vi.fn(async () => false),
    stop: vi.fn(async () => {}),
  };
}

describe('root CLI (createProgram & runCli)', () => {
  let tmpDir: string;
  let deps: AppDeps;

  beforeEach(async () => {
    tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'plark-cli-test-'));
    const configStore = new ConfigStore(tmpDir);
    const daemonManager = new DaemonManager(configStore, makeMockLauncher());
    const authManager = new AuthManager(configStore, daemonManager);
    deps = { configStore, daemonManager, authManager };
  });

  afterEach(async () => {
    vi.restoreAllMocks();
    await fs.rm(tmpDir, { recursive: true, force: true });
  });

  it('registers auth, daemon, and debug subcommand trees and global options', () => {
    const program = createProgram(deps);
    const commandNames = program.commands.map((c) => c.name());
    expect(commandNames).toEqual(expect.arrayContaining(['auth', 'daemon', 'debug']));

    const authCmd = program.commands.find((c) => c.name() === 'auth');
    expect(authCmd?.commands.map((c) => c.name())).toEqual(
      expect.arrayContaining(['login', 'status', 'logout']),
    );

    const daemonCmd = program.commands.find((c) => c.name() === 'daemon');
    expect(daemonCmd?.commands.map((c) => c.name())).toEqual(
      expect.arrayContaining(['start', 'stop', 'status']),
    );

    const debugCmd = program.commands.find((c) => c.name() === 'debug');
    expect(debugCmd?.commands.map((c) => c.name())).toEqual(expect.arrayContaining(['probe']));

    const optionFlags = program.options.map((o) => o.long);
    expect(optionFlags).toEqual(expect.arrayContaining(['--format', '--timeout']));
  });

  it('validates global --format and --timeout options and forwards --format to subcommands', async () => {
    const stdoutWrites: string[] = [];
    const stderrWrites: string[] = [];
    vi.spyOn(process.stdout, 'write').mockImplementation((chunk) => {
      stdoutWrites.push(String(chunk));
      return true;
    });
    vi.spyOn(process.stderr, 'write').mockImplementation((chunk) => {
      stderrWrites.push(String(chunk));
      return true;
    });

    const code = await runCli(
      ['node', 'plark', '--format', 'text', '--timeout', '5000', 'auth', 'status'],
      deps,
    );
    expect(code).toBe(ExitCode.OK);
    expect(stderrWrites).toEqual([]);
    expect(stdoutWrites.join('')).toContain('authenticated: false');
    expect(stdoutWrites.join('')).toContain('daemonRunning: false');

    const badFormatCode = await runCli(
      ['node', 'plark', '--format', 'yaml', 'auth', 'status'],
      deps,
    );
    expect(badFormatCode).toBe(ExitCode.USAGE);
    const badFormatPayload = JSON.parse(stderrWrites.at(-1)!);
    expect(badFormatPayload.error.code).toBe('USAGE_ERROR');

    const badTimeoutCode = await runCli(
      ['node', 'plark', '--timeout', '-10', 'auth', 'status'],
      deps,
    );
    expect(badTimeoutCode).toBe(ExitCode.USAGE);
    const badTimeoutPayload = JSON.parse(stderrWrites.at(-1)!);
    expect(badTimeoutPayload.error.code).toBe('USAGE_ERROR');
  });

  it('maps PlarkError subclasses to exact exit codes and structured stderr JSON', async () => {
    const stderrWrites: string[] = [];
    vi.spyOn(process.stderr, 'write').mockImplementation((chunk) => {
      stderrWrites.push(String(chunk));
      return true;
    });

    vi.spyOn(deps.authManager, 'status').mockRejectedValueOnce(
      new PlarkError('generic failure', 'CUSTOM_FAIL', ExitCode.ERROR, { step: 'status' }),
    );
    expect(await runCli(['node', 'plark', 'auth', 'status'], deps)).toBe(ExitCode.ERROR);
    expect(JSON.parse(stderrWrites.at(-1)!)).toEqual({
      error: {
        code: 'CUSTOM_FAIL',
        message: 'generic failure',
        details: { step: 'status' },
      },
    });

    vi.spyOn(deps.authManager, 'status').mockRejectedValueOnce(
      new AuthExpiredError('session expired'),
    );
    expect(await runCli(['node', 'plark', 'auth', 'status'], deps)).toBe(ExitCode.AUTH_EXPIRED);
    expect(JSON.parse(stderrWrites.at(-1)!)).toEqual({
      error: {
        code: 'AUTH_EXPIRED',
        message: 'session expired',
      },
    });

    vi.spyOn(deps.authManager, 'status').mockRejectedValueOnce(
      new UsageError('bad input', { field: 'url' }),
    );
    expect(await runCli(['node', 'plark', 'auth', 'status'], deps)).toBe(ExitCode.USAGE);
    expect(JSON.parse(stderrWrites.at(-1)!)).toEqual({
      error: {
        code: 'USAGE_ERROR',
        message: 'bad input',
        details: { field: 'url' },
      },
    });

    vi.spyOn(deps.authManager, 'status').mockRejectedValueOnce(new NotFoundError('missing doc'));
    expect(await runCli(['node', 'plark', 'auth', 'status'], deps)).toBe(ExitCode.NOT_FOUND);
    expect(JSON.parse(stderrWrites.at(-1)!)).toEqual({
      error: {
        code: 'NOT_FOUND',
        message: 'missing doc',
      },
    });
  });

  it('maps Commander usage errors to exit code 2 and unexpected errors to exit code 1', async () => {
    const stderrWrites: string[] = [];
    vi.spyOn(process.stderr, 'write').mockImplementation((chunk) => {
      stderrWrites.push(String(chunk));
      return true;
    });

    expect(await runCli(['node', 'plark', '--bogus-flag'], deps)).toBe(ExitCode.USAGE);
    expect(JSON.parse(stderrWrites.at(-1)!).error.code).toBe('USAGE_ERROR');

    expect(await runCli(['node', 'plark', 'unknown-subcommand'], deps)).toBe(ExitCode.USAGE);
    expect(JSON.parse(stderrWrites.at(-1)!).error.code).toBe('USAGE_ERROR');

    vi.spyOn(deps.authManager, 'status').mockRejectedValueOnce(new Error('unexpected crash'));
    expect(await runCli(['node', 'plark', 'auth', 'status'], deps)).toBe(ExitCode.ERROR);
    expect(JSON.parse(stderrWrites.at(-1)!)).toEqual({
      error: {
        code: 'INTERNAL_ERROR',
        message: 'unexpected crash',
      },
    });
  });

  it('redacts cookies and secrets from structured error output', async () => {
    const stderrWrites: string[] = [];
    vi.spyOn(process.stderr, 'write').mockImplementation((chunk) => {
      stderrWrites.push(String(chunk));
      return true;
    });

    vi.spyOn(deps.authManager, 'status').mockRejectedValueOnce(
      new PlarkError('request failed with session=topsecret123', 'REQ_FAIL', ExitCode.ERROR, {
        cookie: 'bear-session=verysecret',
        authorization: 'Bearer abcdef',
      }),
    );

    expect(await runCli(['node', 'plark', 'auth', 'status'], deps)).toBe(ExitCode.ERROR);
    const raw = stderrWrites.at(-1)!;
    expect(raw).not.toContain('topsecret123');
    expect(raw).not.toContain('verysecret');
    expect(raw).not.toContain('abcdef');
  });

  it('returns exit code 0 on --help', async () => {
    vi.spyOn(process.stdout, 'write').mockImplementation(() => true);
    expect(await runCli(['node', 'plark', '--help'], deps)).toBe(ExitCode.OK);
  });

  it('handles subcommand unknown flags, missing subcommand, and subcommand --help without process.exit', async () => {
    const stdoutWrites: string[] = [];
    const stderrWrites: string[] = [];
    vi.spyOn(process.stdout, 'write').mockImplementation((chunk) => {
      stdoutWrites.push(String(chunk));
      return true;
    });
    vi.spyOn(process.stderr, 'write').mockImplementation((chunk) => {
      stderrWrites.push(String(chunk));
      return true;
    });

    expect(await runCli(['node', 'plark', 'auth', 'status', '--bogus'], deps)).toBe(ExitCode.USAGE);
    expect(JSON.parse(stderrWrites.at(-1)!)).toEqual({
      error: {
        code: 'USAGE_ERROR',
        message: "unknown option '--bogus'",
      },
    });

    expect(await runCli(['node', 'plark', 'auth'], deps)).toBe(ExitCode.USAGE);
    expect(stderrWrites.join('')).toContain('Usage: plark auth');

    expect(await runCli(['node', 'plark', 'auth', 'status', '--help'], deps)).toBe(ExitCode.OK);
    expect(stdoutWrites.join('')).toContain('Usage: plark auth status');
  });

  it('forwards --timeout 1000 to authManager.login and enforces global --timeout deadline', async () => {
    const stdoutWrites: string[] = [];
    const stderrWrites: string[] = [];
    vi.spyOn(process.stdout, 'write').mockImplementation((chunk) => {
      stdoutWrites.push(String(chunk));
      return true;
    });
    vi.spyOn(process.stderr, 'write').mockImplementation((chunk) => {
      stderrWrites.push(String(chunk));
      return true;
    });

    const loginSpy = vi.spyOn(deps.authManager, 'login').mockResolvedValueOnce({
      tenantOrigin: 'https://acme.larksuite.com',
      userName: 'Alice',
      updatedAt: '2026-12-26T00:00:00.000Z',
    });

    const loginCode = await runCli(['node', 'plark', 'auth', 'login', '--timeout', '1000'], deps);
    expect(loginCode).toBe(ExitCode.OK);
    expect(loginSpy).toHaveBeenCalledWith({ url: undefined, timeoutMs: 1000 });
    expect(JSON.parse(stdoutWrites.at(-1)!)).toMatchObject({
      authenticated: true,
      tenantOrigin: 'https://acme.larksuite.com',
    });

    vi.spyOn(deps.authManager, 'status').mockImplementationOnce(
      () => new Promise(() => {}),
    );
    const timeoutCode = await runCli(['node', 'plark', '--timeout', '25', 'auth', 'status'], deps);
    expect(timeoutCode).toBe(ExitCode.ERROR);
    expect(JSON.parse(stderrWrites.at(-1)!)).toEqual({
      error: {
        code: 'TIMEOUT',
        message: 'Command timed out after 25ms.',
      },
    });
  });

  it('registers base and docs subcommand trees on the root program', () => {
    const program = createProgram(deps);
    const commandNames = program.commands.map((c) => c.name());
    expect(commandNames).toEqual(expect.arrayContaining(['auth', 'daemon', 'debug', 'base', 'docs']));

    const baseCmd = program.commands.find((c) => c.name() === 'base');
    expect(baseCmd?.commands.map((c) => c.name())).toEqual(
      expect.arrayContaining([
        '+app-get',
        '+app-create',
        '+app-copy',
        '+table-list',
        '+field-list',
        '+view-list',
        '+form-list',
        '+role-list',
        '+record-list',
        '+record-search',
        '+record-batch-create',
        '+attachment-upload',
        '+attachment-download',
      ]),
    );

    const docsCmd = program.commands.find((c) => c.name() === 'docs');
    expect(docsCmd?.commands.map((c) => c.name())).toEqual(
      expect.arrayContaining([
        '+fetch',
        '+meta',
        '+search',
        '+create',
        '+update',
        '+delete',
        '+comment-list',
        '+comment-create',
        '+comment-reply',
        '+comment-resolve',
        '+media-upload',
        '+media-download',
        '+export',
      ]),
    );
  });

  it('routes docs +fetch --format blocks and +export --format pdf without root --format rejection while keeping trailing --format text on auth status', async () => {
    const stdoutWrites: string[] = [];
    const stderrWrites: string[] = [];
    vi.spyOn(process.stdout, 'write').mockImplementation((chunk) => {
      stdoutWrites.push(String(chunk));
      return true;
    });
    vi.spyOn(process.stderr, 'write').mockImplementation((chunk) => {
      stderrWrites.push(String(chunk));
      return true;
    });

    const docsAdapter = {
      fetch: vi.fn(async () => ({
        docToken: 'doxcn1',
        format: 'blocks',
        blocks: [{ id: 'blk1', type: 'text' }],
      })),
      exportDoc: vi.fn(async () => ({
        docToken: 'doxcn1',
        format: 'pdf',
        path: '/tmp/a.pdf',
      })),
    } as unknown as DocsAdapter;

    const testDeps: AppDeps = { ...deps, docsAdapter };

    const fetchCode = await runCli(
      ['node', 'plark', 'docs', '+fetch', '--doc', 'doxcn1', '--format', 'blocks'],
      testDeps,
    );
    expect(fetchCode).toBe(ExitCode.OK);
    expect(stderrWrites).toEqual([]);
    expect(docsAdapter.fetch).toHaveBeenCalledWith('doxcn1', {
      format: 'blocks',
      downloadMediaDir: undefined,
    });
    expect(JSON.parse(stdoutWrites.at(-1)!)).toMatchObject({
      docToken: 'doxcn1',
      format: 'blocks',
    });

    const rootFmtFetchCode = await runCli(
      ['node', 'plark', '--format', 'text', 'docs', '+fetch', '--doc', 'doxcn1', '--format', 'blocks'],
      testDeps,
    );
    expect(rootFmtFetchCode).toBe(ExitCode.OK);
    expect(stdoutWrites.at(-1)!).toContain('docToken: doxcn1');

    const exportCode = await runCli(
      ['node', 'plark', 'docs', '+export', '--doc', 'doxcn1', '--format', 'pdf', '--out', '/tmp/a.pdf'],
      testDeps,
    );
    expect(exportCode).toBe(ExitCode.OK);
    expect(docsAdapter.exportDoc).toHaveBeenCalledWith('doxcn1', 'pdf', '/tmp/a.pdf');

    const authTextCode = await runCli(['node', 'plark', 'auth', 'status', '--format', 'text'], testDeps);
    expect(authTextCode).toBe(ExitCode.OK);
    expect(stdoutWrites.at(-1)!).toContain('authenticated: false');

    const badSubFormatCode = await runCli(
      ['node', 'plark', 'auth', 'status', '--format', 'yaml'],
      testDeps,
    );
    expect(badSubFormatCode).toBe(ExitCode.USAGE);
    expect(JSON.parse(stderrWrites.at(-1)!).error.code).toBe('USAGE_ERROR');
  });

  it('wires base commands, shares injected apiClient across base & docs, and enforces exitOverride on base/docs trees', async () => {
    const stdoutWrites: string[] = [];
    const stderrWrites: string[] = [];
    vi.spyOn(process.stdout, 'write').mockImplementation((chunk) => {
      stdoutWrites.push(String(chunk));
      return true;
    });
    vi.spyOn(process.stderr, 'write').mockImplementation((chunk) => {
      stderrWrites.push(String(chunk));
      return true;
    });

    const baseAdapter = {
      getApp: vi.fn(async (baseToken: string) => ({ baseToken, name: 'Demo Base' })),
    } as unknown as BaseAdapter;
    const baseRecordService = {
      listRecords: vi.fn(async () => ({ items: [{ recordId: 'rec1', fields: {} }], hasMore: false })),
    } as unknown as BaseRecordService;

    const appGetCode = await runCli(
      ['node', 'plark', 'base', '+app-get', '--base-token', 'app1'],
      { ...deps, baseAdapter, baseRecordService },
    );
    expect(appGetCode).toBe(ExitCode.OK);
    expect(baseAdapter.getApp).toHaveBeenCalledWith('app1');

    const recListCode = await runCli(
      ['node', 'plark', 'base', '+record-list', '--base-token', 'app1', '--table-id', 'tbl1'],
      { ...deps, baseAdapter, baseRecordService },
    );
    expect(recListCode).toBe(ExitCode.OK);
    expect(baseRecordService.listRecords).toHaveBeenCalledWith({
      baseToken: 'app1',
      tableId: 'tbl1',
      viewId: undefined,
      limit: undefined,
      pageToken: undefined,
      all: false,
    });

    // Shared apiClient forwarding when adapters are lazily constructed
    const apiRequest = vi.fn(async () => ({
      status: 200,
      headers: {},
      data: { code: 0, data: { id: 'doxcn1', block_sequence: [], block_map: {} } },
    }));
    const apiClient = { request: apiRequest } as unknown as InternalApiClient;
    const sharedFetchCode = await runCli(
      ['node', 'plark', 'docs', '+fetch', '--doc', 'doxcn1', '--format', 'json'],
      { ...deps, apiClient },
    );
    expect(sharedFetchCode).toBe(ExitCode.OK);
    expect(apiRequest).toHaveBeenCalled();

    // exitOverride covers base and docs subcommands (--help -> 0, unknown option -> 2)
    expect(await runCli(['node', 'plark', 'base', '--help'], deps)).toBe(ExitCode.OK);
    expect(await runCli(['node', 'plark', 'docs', '--help'], deps)).toBe(ExitCode.OK);
    expect(await runCli(['node', 'plark', 'base', '+app-get', '--bogus'], deps)).toBe(ExitCode.USAGE);
    expect(await runCli(['node', 'plark', 'docs', '+meta', '--bogus'], deps)).toBe(ExitCode.USAGE);
    expect(JSON.parse(stderrWrites.at(-1)!).error.code).toBe('USAGE_ERROR');
  });
});
