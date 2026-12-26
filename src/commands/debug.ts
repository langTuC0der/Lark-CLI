import type { Command } from 'commander';
import { formatOutput } from '../core/output.js';
import { runDebugProbe, type ProbeRunner } from '../debug/probe.js';
import { resolveCommandFormat, type AppDeps } from './types.js';

export const DEFAULT_PROBE_OUT_PATH = 'fixtures/probe/capture.json';

/** Registers `plark debug <probe>` subcommands. */
export function registerDebugCommands(
  program: Command,
  deps: AppDeps,
  probeRunner?: ProbeRunner,
): void {
  const debug = program.command('debug').description('Developer diagnostics and endpoint discovery');

  debug
    .command('probe')
    .description('Open visible Chromium and capture redacted Lark API traffic')
    .option('--url <page-url>', 'Starting Lark page URL to open')
    .option('--out <file.json>', 'Output JSON file path', DEFAULT_PROBE_OUT_PATH)
    .action(async (opts: { url?: string; out: string }, cmd: Command) => {
      const result = await runDebugProbe({
        url: opts.url,
        outPath: opts.out,
        configStore: deps.configStore,
        daemonManager: deps.daemonManager,
        probeRunner,
      });
      const format = resolveCommandFormat(cmd, deps);
      process.stdout.write(formatOutput(result, format) + '\n');
    });
}
