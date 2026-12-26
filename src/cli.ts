import { Command, CommanderError } from 'commander';
import { BaseAdapter } from './base/adapter.js';
import { BaseRecordService } from './base/records.js';
import { PlaywrightBitableRuntimeBridge } from './base/runtime-bridge.js';
import { BaseSchemaCache } from './base/schema-cache.js';
import { registerAuthCommands } from './commands/auth.js';
import { registerBaseMetaCommands } from './commands/base-meta.js';
import { registerBaseRecordCommands } from './commands/base-records.js';
import { registerDaemonCommands } from './commands/daemon.js';
import { registerDebugCommands } from './commands/debug.js';
import { registerDocsCommands } from './commands/docs.js';
import { parsePositiveMs, type AppDeps } from './commands/types.js';
import { ConfigStore } from './core/config.js';
import { ExitCode, PlarkError, UsageError } from './core/errors.js';
import type { OutputFormat } from './core/output.js';
import { redactValue } from './debug/redactor.js';
import { DocsAdapter } from './docs/adapter.js';
import { AuthManager } from './session/auth.js';
import { DaemonManager } from './session/daemon.js';
import { MediaService } from './shared/media-service.js';
import { InternalApiClient } from './transport/internal-api.js';
import { UiFallbackRunner } from './transport/ui-fallback.js';

const CLI_VERSION = '0.1.0';
const VALID_FORMATS = new Set<OutputFormat>(['json', 'markdown', 'text']);

function parseOutputFormat(raw: string): OutputFormat {
  if (VALID_FORMATS.has(raw as OutputFormat)) {
    return raw as OutputFormat;
  }
  throw new UsageError(`Unsupported output format: ${raw}`);
}

function parseTimeoutOption(raw: string): number {
  return parsePositiveMs(raw, '--timeout') as number;
}

function resolveAppDeps(deps?: Partial<AppDeps>): AppDeps {
  const configStore = deps?.configStore ?? new ConfigStore();
  const daemonManager = deps?.daemonManager ?? new DaemonManager(configStore);
  const authManager = deps?.authManager ?? new AuthManager(configStore, daemonManager);
  const apiClient = deps?.apiClient ?? new InternalApiClient(configStore, daemonManager);
  const schemaCache = deps?.schemaCache ?? new BaseSchemaCache(apiClient);
  const mediaService = deps?.mediaService ?? new MediaService(apiClient);
  const uiFallback = deps?.uiFallback ?? new UiFallbackRunner(daemonManager, configStore);
  const bitableRuntimeBridge = new PlaywrightBitableRuntimeBridge(uiFallback);
  const baseAdapter = deps?.baseAdapter ?? new BaseAdapter(apiClient, schemaCache, bitableRuntimeBridge);
  const baseRecordService =
    deps?.baseRecordService ??
    new BaseRecordService(apiClient, schemaCache, mediaService, bitableRuntimeBridge);
  const docsAdapter = deps?.docsAdapter ?? new DocsAdapter(apiClient, mediaService, uiFallback);

  return {
    configStore,
    daemonManager,
    authManager,
    apiClient,
    schemaCache,
    mediaService,
    uiFallback,
    baseAdapter,
    baseRecordService,
    docsAdapter,
    ...(deps?.getFormat ? { getFormat: deps.getFormat } : {}),
  };
}

function propagateSharedOptions(cmd: Command, root: Command): void {
  if (cmd !== root && cmd.commands.length === 0) {
    if (!cmd.options.some((o) => o.long === '--format')) {
      cmd.option('--format <format>', 'Output format (json|markdown|text)', parseOutputFormat);
    }
    if (!cmd.options.some((o) => o.long === '--timeout')) {
      cmd.option('--timeout <ms>', 'Command timeout in milliseconds', parseTimeoutOption);
    }
    return;
  }
  for (const sub of cmd.commands) {
    propagateSharedOptions(sub, root);
  }
}

function applyExitOverrideRecursively(cmd: Command): void {
  cmd.exitOverride();
  for (const sub of cmd.commands) {
    applyExitOverrideRecursively(sub);
  }
}

function emitStructuredError(payload: {
  code: string;
  message: string;
  details?: unknown;
}): void {
  const sanitizedMessage = redactValue(payload.message);
  const errorBody: Record<string, unknown> = {
    code: payload.code,
    message: typeof sanitizedMessage === 'string' ? sanitizedMessage : payload.message,
  };
  if (payload.details !== undefined) {
    errorBody.details = redactValue(payload.details);
  }
  process.stderr.write(JSON.stringify({ error: errorBody }) + '\n');
}

/** Builds the root `plark` Commander program with global flags and subcommand trees. */
export function createProgram(deps?: Partial<AppDeps>): Command {
  const resolvedDeps = resolveAppDeps(deps);
  const program = new Command();

  program
    .name('plark')
    .description('Personal Lark CLI for AI agents over authenticated Lark Web sessions')
    .version(CLI_VERSION)
    .enablePositionalOptions()
    .exitOverride()
    .option('--format <format>', 'Output format (json|markdown|text)', parseOutputFormat, 'json')
    .option('--timeout <ms>', 'Command timeout in milliseconds', parseTimeoutOption);

  registerAuthCommands(program, resolvedDeps);
  registerDaemonCommands(program, resolvedDeps);
  registerDebugCommands(program, resolvedDeps);

  const baseCmd = program
    .command('base')
    .description(
      'Interact with Lark Base (Bitable) apps, tables, fields, views, records, and attachments',
    );
  registerBaseMetaCommands(baseCmd, resolvedDeps);
  registerBaseRecordCommands(baseCmd, resolvedDeps);

  registerDocsCommands(program, resolvedDeps);

  propagateSharedOptions(program, program);
  applyExitOverrideRecursively(program);

  return program;
}

/** Parses and executes `plark` CLI arguments, emitting structured JSON errors and returning a deterministic exit code. */
export async function runCli(argv: string[], deps?: Partial<AppDeps>): Promise<number> {
  const program = createProgram(deps);
  applyExitOverrideRecursively(program);
  program.configureOutput({ outputError: () => {} });

  let timeoutTimer: ReturnType<typeof setTimeout> | undefined;
  const timeoutPromise = new Promise<never>((_resolve, reject) => {
    program.hook('preAction', (_thisCommand, actionCommand) => {
      const rootTimeout = (program.opts() as { timeout?: number }).timeout;
      const actionTimeout =
        actionCommand.name() !== 'login'
          ? (actionCommand.opts() as { timeout?: number }).timeout
          : undefined;
      const timeoutMs = actionTimeout ?? rootTimeout;
      if (timeoutMs !== undefined && timeoutTimer === undefined) {
        timeoutTimer = setTimeout(() => {
          reject(new PlarkError(`Command timed out after ${timeoutMs}ms.`, 'TIMEOUT'));
        }, timeoutMs);
      }
    });
  });

  const parsePromise = program.parseAsync(argv);
  // Prevent unhandled rejection if timeoutPromise rejects before parsePromise settles.
  parsePromise.catch(() => {});

  try {
    await Promise.race([parsePromise, timeoutPromise]);
    return ExitCode.OK;
  } catch (err) {
    if (err instanceof PlarkError) {
      emitStructuredError({
        code: err.code,
        message: err.message,
        details: err.details,
      });
      return err.exitCode;
    }

    if (err instanceof CommanderError) {
      if (err.exitCode === 0) {
        return ExitCode.OK;
      }
      if (err.code === 'commander.help') {
        return ExitCode.USAGE;
      }
      emitStructuredError({
        code: 'USAGE_ERROR',
        message: err.message.replace(/^error:\s*/i, '').trim(),
      });
      return ExitCode.USAGE;
    }

    const message = err instanceof Error ? err.message : String(err);
    emitStructuredError({
      code: 'INTERNAL_ERROR',
      message,
    });
    return ExitCode.ERROR;
  } finally {
    if (timeoutTimer !== undefined) {
      clearTimeout(timeoutTimer);
    }
  }
}
