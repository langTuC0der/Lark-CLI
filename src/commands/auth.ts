import type { Command } from 'commander';
import { formatOutput } from '../core/output.js';
import { parsePositiveMs, resolveCommandFormat, type AppDeps } from './types.js';

/** Registers `plark auth <login|status|logout>` subcommands. */
export function registerAuthCommands(program: Command, deps: AppDeps): void {
  const auth = program.command('auth').description('Manage Lark browser authentication');

  auth
    .command('login')
    .description('Open Chromium to log in to your Lark workspace')
    .option('--url <tenant-url>', 'Lark tenant or workspace URL to open')
    .option('--timeout <ms>', 'Login timeout in milliseconds')
    .action(async (opts: { url?: string; timeout?: string }, cmd: Command) => {
      const globalOpts =
        typeof cmd.optsWithGlobals === 'function'
          ? (cmd.optsWithGlobals() as { timeout?: string | number })
          : {};
      const rawTimeout = opts.timeout ?? globalOpts.timeout;
      const timeoutMs = parsePositiveMs(
        rawTimeout !== undefined ? String(rawTimeout) : undefined,
        '--timeout',
      );
      const config = await deps.authManager.login({ url: opts.url, timeoutMs });
      const format = resolveCommandFormat(cmd, deps);
      process.stdout.write(formatOutput({ authenticated: true, ...config }, format) + '\n');
    });

  auth
    .command('status')
    .description('Show authentication and daemon status')
    .action(async (_opts: Record<string, unknown>, cmd: Command) => {
      const status = await deps.authManager.status();
      const format = resolveCommandFormat(cmd, deps);
      process.stdout.write(formatOutput(status, format) + '\n');
    });

  auth
    .command('logout')
    .description('Stop daemon and remove local session state')
    .action(async (_opts: Record<string, unknown>, cmd: Command) => {
      await deps.authManager.logout();
      const format = resolveCommandFormat(cmd, deps);
      process.stdout.write(formatOutput({ loggedOut: true }, format) + '\n');
    });
}
