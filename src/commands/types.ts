import type { Command } from 'commander';
import type { BaseAdapter } from '../base/adapter.js';
import type { BaseRecordService } from '../base/records.js';
import type { BaseSchemaCache } from '../base/schema-cache.js';
import type { ConfigStore } from '../core/config.js';
import { UsageError } from '../core/errors.js';
import type { OutputFormat } from '../core/output.js';
import type { DocsAdapter } from '../docs/adapter.js';
import type { AuthManager } from '../session/auth.js';
import type { DaemonManager } from '../session/daemon.js';
import type { MediaService } from '../shared/media-service.js';
import type { InternalApiClient } from '../transport/internal-api.js';
import type { UiFallbackRunner } from '../transport/ui-fallback.js';

/** Shared dependency container injected into CLI command registrars. */
export interface AppDeps {
  configStore: ConfigStore;
  daemonManager: DaemonManager;
  authManager: AuthManager;
  apiClient?: InternalApiClient;
  schemaCache?: BaseSchemaCache;
  baseAdapter?: BaseAdapter;
  mediaService?: MediaService;
  baseRecordService?: BaseRecordService;
  uiFallback?: UiFallbackRunner;
  docsAdapter?: DocsAdapter;
  getFormat?: (cmd: Command) => OutputFormat;
}

/** Resolves `--format` from command/global options, defaulting to `'json'`. */
export function resolveCommandFormat(cmd: Command, deps: AppDeps): OutputFormat {
  if (deps.getFormat) {
    return deps.getFormat(cmd);
  }
  const localFormat = cmd.opts().format as OutputFormat | undefined;
  if (localFormat !== undefined) {
    return localFormat;
  }
  const opts = typeof cmd.optsWithGlobals === 'function' ? cmd.optsWithGlobals() : cmd.opts();
  return (opts.format as OutputFormat | undefined) ?? 'json';
}

/** Parses an optional positive integer millisecond flag, raising `UsageError` if invalid. */
export function parsePositiveMs(raw: string | undefined, flagName: string): number | undefined {
  if (raw === undefined) {
    return undefined;
  }
  const value = Number(raw);
  if (!Number.isFinite(value) || value <= 0) {
    throw new UsageError(`${flagName} must be a positive number of milliseconds.`);
  }
  return Math.floor(value);
}
