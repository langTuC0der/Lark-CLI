import type { Command } from 'commander';
import { formatOutput } from '../core/output.js';
import { parsePositiveMs, resolveCommandFormat, type AppDeps } from './types.js';

/** Registers `plark daemon <start|stop|status>` subcommands. */
export function registerDaemonCommands(program: Command, deps: AppDeps): void {
  const daemon = program.command('daemon').description('Manage the warm headless Chromium daemon');

  daemon
    .command('start')
    .description('Ensure the warm Chromium daemon is running')
    .option('--idle-timeout <ms>', 'Idle timeout metadata in milliseconds')
    .action(async (opts: { idleTimeout?: string }, cmd: Command) => {
      const idleTimeoutMs = parsePositiveMs(opts.idleTimeout, '--idle-timeout');
      const metadata = await deps.daemonManager.ensureRunning(idleTimeoutMs);
      const format = resolveCommandFormat(cmd, deps);
      process.stdout.write(formatOutput({ running: true, ...metadata }, format) + '\n');
    });

  daemon
    .command('stop')
    .description('Stop the running Chromium daemon')
    .action(async (_opts: Record<string, unknown>, cmd: Command) => {
      const stopped = await deps.daemonManager.stop();
      const format = resolveCommandFormat(cmd, deps);
      process.stdout.write(formatOutput({ stopped }, format) + '\n');
    });

  daemon
    .command('status')
    .description('Check whether the Chromium daemon is running')
    .action(async (_opts: Record<string, unknown>, cmd: Command) => {
      const status = await deps.daemonManager.getStatus();
      const format = resolveCommandFormat(cmd, deps);
      process.stdout.write(formatOutput(status, format) + '\n');
    });
}
