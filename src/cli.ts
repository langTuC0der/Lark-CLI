import { Command, CommanderError } from 'commander';
import { registerAuthCommands } from './commands/auth.js';
import { registerDaemonCommands } from './commands/daemon.js';
import { registerDebugCommands } from './commands/debug.js';
import { parsePositiveMs, type AppDeps } from './commands/types.js';
import { ConfigStore } from './core/config.js';
import { ExitCode, PlarkError, UsageError } from './core/errors.js';
import type { OutputFormat } from './core/output.js';
import { redactValue } from './debug/redactor.js';
import { AuthManager } from './session/auth.js';
import { DaemonManager } from './session/daemon.js';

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
  return {
    configStore,
    daemonManager,
    authManager,
    ...(deps?.getFormat ? { getFormat: deps.getFormat } : {}),
  };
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
    .exitOverride()
    .option('--format <format>', 'Output format (json|markdown|text)', parseOutputFormat, 'json')
    .option('--timeout <ms>', 'Command timeout in milliseconds', parseTimeoutOption);

  registerAuthCommands(program, resolvedDeps);
  registerDaemonCommands(program, resolvedDeps);
  registerDebugCommands(program, resolvedDeps);

  return program;
}

/** Parses and executes `plark` CLI arguments, emitting structured JSON errors and returning a deterministic exit code. */
export async function runCli(argv: string[], deps?: Partial<AppDeps>): Promise<number> {
  const program = createProgram(deps);
  applyExitOverrideRecursively(program);
  program.configureOutput({ outputError: () => {} });

  let timeoutTimer: ReturnType<typeof setTimeout> | undefined;
  const timeoutPromise = new Promise<never>((_resolve, reject) => {
    program.hook('preAction', () => {
      const timeoutMs = (program.opts() as { timeout?: number }).timeout;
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
