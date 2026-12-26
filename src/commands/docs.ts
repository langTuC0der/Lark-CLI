import * as path from 'node:path';
import type { Command } from 'commander';
import { UsageError } from '../core/errors.js';
import { readTextInput } from '../core/input.js';
import { formatOutput, type OutputFormat } from '../core/output.js';
import { DocsAdapter, type DocFetchFormat, type DocUpdateMode } from '../docs/adapter.js';
import type { DocExportFormat } from '../docs/endpoints.js';
import { MediaService } from '../shared/media-service.js';
import { UiFallbackRunner } from '../transport/ui-fallback.js';
import { getApiClient } from './base-meta.js';
import type { AppDeps } from './types.js';

function getDocsAdapter(deps: AppDeps): DocsAdapter {
  if (deps.docsAdapter) {
    return deps.docsAdapter;
  }
  const api = getApiClient(deps);
  const mediaService = deps.mediaService ?? new MediaService(api);
  const uiFallback = deps.uiFallback ?? new UiFallbackRunner(deps.daemonManager, deps.configStore);
  return new DocsAdapter(api, mediaService, uiFallback);
}

function getRootCommand(cmd: Command): Command {
  let root = cmd;
  while (root.parent) {
    root = root.parent;
  }
  return root;
}

const VALID_OUTPUT_FORMATS = new Set<OutputFormat>(['json', 'markdown', 'text']);

function parseFormatFlagsInSlice(tokens: string[]): string | undefined {
  let found: string | undefined;
  for (let i = 0; i < tokens.length; i += 1) {
    const tok = tokens[i];
    if (tok === '--') {
      break;
    }
    if (tok === '--format' && i + 1 < tokens.length) {
      found = tokens[i + 1];
      i += 1;
    } else if (tok.startsWith('--format=')) {
      found = tok.slice('--format='.length);
    }
  }
  return found;
}

function getRawArgs(cmd: Command): string[] {
  const raw = (cmd as unknown as { rawArgs?: unknown }).rawArgs;
  return Array.isArray(raw) ? (raw as string[]) : [];
}

function resolveScopedFormats(
  cmd: Command,
  subcommandName: string,
  subFormat: string | undefined,
  deps: AppDeps,
): { subFormat?: string; rootOutputFormat: OutputFormat; hasExplicitRootFormat: boolean } {
  const root = getRootCommand(cmd);
  const rawArgs = getRawArgs(root);
  const subIdx = rawArgs.indexOf(subcommandName);

  const rootFormatBeforeSub =
    subIdx >= 0 ? parseFormatFlagsInSlice(rawArgs.slice(0, subIdx)) : undefined;
  const subFormatAfterSub =
    subIdx >= 0 ? parseFormatFlagsInSlice(rawArgs.slice(subIdx + 1)) : undefined;

  const resolvedSubFormat = subFormat ?? subFormatAfterSub;

  if (deps.getFormat) {
    return {
      subFormat: resolvedSubFormat,
      rootOutputFormat: deps.getFormat(cmd),
      hasExplicitRootFormat: true,
    };
  }

  const fallbackRootFmt = root.opts().format as OutputFormat | undefined;
  const candidateRootFmt =
    rootFormatBeforeSub ?? (subFormat !== undefined ? fallbackRootFmt : undefined);
  const hasExplicitRootFormat =
    rootFormatBeforeSub !== undefined ||
    (subFormat !== undefined &&
      typeof root.getOptionValueSource === 'function' &&
      root.getOptionValueSource('format') === 'cli');

  const rootOutputFormat =
    candidateRootFmt && VALID_OUTPUT_FORMATS.has(candidateRootFmt as OutputFormat)
      ? (candidateRootFmt as OutputFormat)
      : fallbackRootFmt && VALID_OUTPUT_FORMATS.has(fallbackRootFmt) && !resolvedSubFormat
        ? fallbackRootFmt
        : 'json';

  return {
    subFormat: resolvedSubFormat,
    rootOutputFormat,
    hasExplicitRootFormat,
  };
}

function resolveRootOutputFormat(cmd: Command, deps: AppDeps): OutputFormat {
  if (deps.getFormat) {
    return deps.getFormat(cmd);
  }
  const root = getRootCommand(cmd);
  const rawArgs = getRawArgs(root);
  const rawFmt = parseFormatFlagsInSlice(rawArgs);
  if (rawFmt && VALID_OUTPUT_FORMATS.has(rawFmt as OutputFormat)) {
    return rawFmt as OutputFormat;
  }
  const rootFmt = root.opts().format as OutputFormat | undefined;
  return rootFmt && VALID_OUTPUT_FORMATS.has(rootFmt) ? rootFmt : 'json';
}

function emitDocsResult(result: unknown, cmd: Command, deps: AppDeps, overrideFormat?: OutputFormat): void {
  const format = overrideFormat ?? resolveRootOutputFormat(cmd, deps);
  process.stdout.write(formatOutput(result, format) + '\n');
}

function parsePositiveInt(raw: string, flagName: string): number {
  const parsed = Number(raw);
  if (!Number.isFinite(parsed) || parsed <= 0 || !Number.isInteger(parsed)) {
    throw new UsageError(`${flagName} must be a positive integer.`);
  }
  return parsed;
}

function resolveFetchTargetFormat(
  cmd: Command,
  subFormatOpt: string | undefined,
  deps: AppDeps,
): { fetchFormat: DocFetchFormat; outputFormat: OutputFormat } {
  const { subFormat, rootOutputFormat, hasExplicitRootFormat } = resolveScopedFormats(
    cmd,
    '+fetch',
    subFormatOpt,
    deps,
  );
  if (subFormat !== undefined) {
    return {
      fetchFormat: subFormat as DocFetchFormat,
      outputFormat: subFormat === 'markdown' ? 'markdown' : rootOutputFormat,
    };
  }
  if (!hasExplicitRootFormat) {
    return { fetchFormat: 'markdown', outputFormat: 'markdown' };
  }
  if (rootOutputFormat === 'text') {
    return { fetchFormat: 'markdown', outputFormat: 'text' };
  }
  return {
    fetchFormat: rootOutputFormat as DocFetchFormat,
    outputFormat: rootOutputFormat,
  };
}

/** Registers `plark docs` subcommands (+fetch, +meta, +search, CRUD, comments, media, +export). */
export function registerDocsCommands(program: Command, deps: AppDeps): void {
  const docsCmd = program.command('docs').description('Read, write, comment on, and export Lark Docx documents');

  docsCmd
    .command('+fetch')
    .description('Fetch a Lark Docx document as Markdown, JSON, or blocks')
    .requiredOption('--doc <url-or-token>', 'Lark Docx URL, Wiki URL, or document token')
    .option('--format <format>', 'Fetch format (markdown|json|blocks)')
    .option('--download-media <dir>', 'Directory to download embedded media assets')
    .action(
      async (
        opts: { doc: string; format?: string; downloadMedia?: string },
        cmd: Command,
      ) => {
        const { fetchFormat, outputFormat } = resolveFetchTargetFormat(cmd, opts.format, deps);
        const result = await getDocsAdapter(deps).fetch(opts.doc, {
          format: fetchFormat,
          downloadMediaDir: opts.downloadMedia,
        });
        emitDocsResult(result, cmd, deps, outputFormat);
      },
    );

  docsCmd
    .command('+meta')
    .description('Get metadata for a Lark Docx document')
    .requiredOption('--doc <url-or-token>', 'Lark Docx URL, Wiki URL, or document token')
    .action(async (opts: { doc: string }, cmd: Command) => {
      const result = await getDocsAdapter(deps).getMeta(opts.doc);
      emitDocsResult(result, cmd, deps);
    });

  docsCmd
    .command('+search')
    .description('Search Lark Docx documents')
    .requiredOption('--query <text>', 'Search query')
    .option('--limit <n>', 'Maximum number of results', '20')
    .action(async (opts: { query: string; limit: string }, cmd: Command) => {
      const limit = parsePositiveInt(opts.limit, '--limit');
      const result = await getDocsAdapter(deps).search(opts.query, limit);
      emitDocsResult(result, cmd, deps);
    });

  docsCmd
    .command('+create')
    .description('Create a new Lark Docx document from Markdown')
    .requiredOption('--title <title>', 'Document title')
    .option('--content <text>', 'Inline Markdown content')
    .option('--file <path>', 'Markdown file path (or - for stdin)')
    .option('--folder-token <token>', 'Destination Drive folder token')
    .action(
      async (
        opts: { title: string; content?: string; file?: string; folderToken?: string },
        cmd: Command,
      ) => {
        const content =
          opts.content !== undefined || opts.file !== undefined
            ? await readTextInput({ content: opts.content, file: opts.file })
            : '';
        const baseDir =
          opts.file && opts.file !== '-' ? path.dirname(path.resolve(opts.file)) : undefined;
        const result = await getDocsAdapter(deps).create({
          title: opts.title,
          content,
          folderToken: opts.folderToken,
          ...(baseDir ? { baseDir } : {}),
        });
        emitDocsResult(result, cmd, deps);
      },
    );

  docsCmd
    .command('+update')
    .description('Update a Lark Docx document from Markdown')
    .requiredOption('--doc <url-or-token>', 'Lark Docx URL, Wiki URL, or document token')
    .option('--mode <mode>', 'Update mode (append|replace|patch)', 'append')
    .option('--content <text>', 'Inline Markdown content')
    .option('--file <path>', 'Markdown file path (or - for stdin)')
    .option('--block-id <id>', 'Target block ID (for patch mode)')
    .option('--dry-run', 'Validate and preview update without writing')
    .action(
      async (
        opts: {
          doc: string;
          mode: string;
          content?: string;
          file?: string;
          blockId?: string;
          dryRun?: boolean;
        },
        cmd: Command,
      ) => {
        const content = await readTextInput({ content: opts.content, file: opts.file });
        const baseDir =
          opts.file && opts.file !== '-' ? path.dirname(path.resolve(opts.file)) : undefined;
        const result = await getDocsAdapter(deps).update(opts.doc, {
          mode: opts.mode as DocUpdateMode,
          content,
          blockId: opts.blockId,
          dryRun: opts.dryRun,
          ...(baseDir ? { baseDir } : {}),
        });
        emitDocsResult(result, cmd, deps);
      },
    );

  docsCmd
    .command('+delete')
    .description('Move a Lark Docx document to Trash')
    .requiredOption('--doc <url-or-token>', 'Lark Docx URL, Wiki URL, or document token')
    .option('--dry-run', 'Validate and preview deletion without writing')
    .action(async (opts: { doc: string; dryRun?: boolean }, cmd: Command) => {
      const result = await getDocsAdapter(deps).delete(opts.doc, { dryRun: opts.dryRun });
      emitDocsResult(result, cmd, deps);
    });

  docsCmd
    .command('+comment-list')
    .description('List comments on a Lark Docx document')
    .requiredOption('--doc <url-or-token>', 'Lark Docx URL, Wiki URL, or document token')
    .action(async (opts: { doc: string }, cmd: Command) => {
      const result = await getDocsAdapter(deps).listComments(opts.doc);
      emitDocsResult(result, cmd, deps);
    });

  docsCmd
    .command('+comment-create')
    .description('Add a comment to a Lark Docx document')
    .requiredOption('--doc <url-or-token>', 'Lark Docx URL, Wiki URL, or document token')
    .requiredOption('--content <text>', 'Comment text')
    .option('--block-id <id>', 'Target block ID for an inline comment')
    .action(async (opts: { doc: string; content: string; blockId?: string }, cmd: Command) => {
      const result = await getDocsAdapter(deps).createComment(opts.doc, opts.content, opts.blockId);
      emitDocsResult(result, cmd, deps);
    });

  docsCmd
    .command('+comment-reply')
    .description('Reply to a comment on a Lark Docx document')
    .requiredOption('--doc <url-or-token>', 'Lark Docx URL, Wiki URL, or document token')
    .requiredOption('--comment-id <id>', 'Comment ID to reply to')
    .requiredOption('--content <text>', 'Reply text')
    .action(async (opts: { doc: string; commentId: string; content: string }, cmd: Command) => {
      const result = await getDocsAdapter(deps).replyComment(opts.doc, opts.commentId, opts.content);
      emitDocsResult(result, cmd, deps);
    });

  docsCmd
    .command('+comment-resolve')
    .description('Resolve a comment on a Lark Docx document')
    .requiredOption('--doc <url-or-token>', 'Lark Docx URL, Wiki URL, or document token')
    .requiredOption('--comment-id <id>', 'Comment ID to resolve')
    .action(async (opts: { doc: string; commentId: string }, cmd: Command) => {
      const result = await getDocsAdapter(deps).resolveComment(opts.doc, opts.commentId);
      emitDocsResult(result, cmd, deps);
    });

  docsCmd
    .command('+media-upload')
    .description('Upload a local image/media file to a Lark Docx document')
    .requiredOption('--doc <url-or-token>', 'Lark Docx URL, Wiki URL, or document token')
    .requiredOption('--file <path>', 'Local image/media file path')
    .action(async (opts: { doc: string; file: string }, cmd: Command) => {
      const result = await getDocsAdapter(deps).uploadMedia(opts.doc, opts.file);
      emitDocsResult(result, cmd, deps);
    });

  docsCmd
    .command('+media-download')
    .description('Download a Lark Box media asset to a local file')
    .requiredOption('--media-token <token>', 'Lark Box media token')
    .requiredOption('--out <path>', 'Destination file path')
    .action(async (opts: { mediaToken: string; out: string }, cmd: Command) => {
      const result = await getDocsAdapter(deps).downloadMedia(opts.mediaToken, opts.out);
      emitDocsResult(result, cmd, deps);
    });

  docsCmd
    .command('+export')
    .description('Export a Lark Docx document to md, docx, or pdf')
    .requiredOption('--doc <url-or-token>', 'Lark Docx URL, Wiki URL, or document token')
    .option('--format <format>', 'Export format (md|docx|pdf)')
    .requiredOption('--out <path>', 'Destination output file path')
    .action(async (opts: { doc: string; format?: string; out: string }, cmd: Command) => {
      const { subFormat, rootOutputFormat } = resolveScopedFormats(
        cmd,
        '+export',
        opts.format,
        deps,
      );
      if (!subFormat) {
        throw new UsageError('Missing required --format <md|docx|pdf> option.');
      }
      const result = await getDocsAdapter(deps).exportDoc(
        opts.doc,
        subFormat as DocExportFormat,
        opts.out,
      );
      emitDocsResult(result, cmd, deps, rootOutputFormat);
    });
}
