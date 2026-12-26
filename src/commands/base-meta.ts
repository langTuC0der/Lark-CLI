import type { Command } from 'commander';
import { BaseAdapter } from '../base/adapter.js';
import { BaseSchemaCache } from '../base/schema-cache.js';
import { UsageError } from '../core/errors.js';
import { readStructuredInput } from '../core/input.js';
import { formatOutput } from '../core/output.js';
import { resolveLarkUrl } from '../shared/url-resolver.js';
import { InternalApiClient } from '../transport/internal-api.js';
import { resolveCommandFormat, type AppDeps } from './types.js';

export interface BaseTargetOptions {
  baseToken?: string;
  url?: string;
  tableId?: string;
  viewId?: string;
  formId?: string;
}

/** Returns the shared or default `InternalApiClient` instance from `AppDeps`. */
export function getApiClient(deps: AppDeps): InternalApiClient {
  return deps.apiClient ?? new InternalApiClient(deps.configStore, deps.daemonManager);
}

function getBaseAdapter(deps: AppDeps): BaseAdapter {
  if (deps.baseAdapter) {
    return deps.baseAdapter;
  }
  const api = getApiClient(deps);
  const schemaCache = deps.schemaCache ?? new BaseSchemaCache(api);
  return new BaseAdapter(api, schemaCache);
}

/** Validates that a parsed JSON value is a non-null plain object. */
export function assertJsonObject(value: unknown, label: string): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new UsageError(`${label} must be a JSON object.`);
  }
  return value as Record<string, unknown>;
}

function extractVisibleFields(input: unknown): string[] {
  if (Array.isArray(input)) {
    return input as string[];
  }
  const obj = assertJsonObject(input, 'Input payload');
  const raw = obj.visible_fields ?? obj.visibleFields;
  if (!Array.isArray(raw)) {
    throw new UsageError('Payload must include a "visible_fields" array.');
  }
  return raw as string[];
}

function extractTableFields(input: unknown): Array<Record<string, unknown>> {
  if (Array.isArray(input)) {
    return input.map((item) => assertJsonObject(item, 'Field definition'));
  }
  const obj = assertJsonObject(input, 'Table fields payload');
  if (!Array.isArray(obj.fields)) {
    throw new UsageError('Table fields payload must be a JSON array or an object with a "fields" array.');
  }
  return obj.fields.map((item) => assertJsonObject(item, 'Field definition'));
}

/** Resolves `--base-token` or `--url` (including `/wiki/` resolution) and enforces required table/view/form IDs. */
export async function resolveBaseTarget(
  opts: BaseTargetOptions,
  deps: AppDeps,
  requirements: { table?: boolean; view?: boolean; form?: boolean } = {},
): Promise<{ baseToken: string; tableId?: string; viewId?: string }> {
  if (opts.baseToken !== undefined && opts.url !== undefined) {
    throw new UsageError('Cannot specify both --base-token and --url.');
  }
  const rawTarget = opts.url ?? opts.baseToken;
  if (!rawTarget?.trim()) {
    throw new UsageError('Must provide either --base-token or --url.');
  }

  const resolved = await resolveLarkUrl(rawTarget, getApiClient(deps), 'base');
  const tableId = opts.tableId?.trim() || resolved.tableId;
  const viewId = opts.formId?.trim() || opts.viewId?.trim() || resolved.viewId;

  if (requirements.table && !tableId) {
    throw new UsageError('Missing required --table-id (or provide a --url containing ?table=...).');
  }
  if (requirements.view && !viewId) {
    throw new UsageError('Missing required --view-id (or provide a --url containing ?view=...).');
  }
  if (requirements.form && !viewId) {
    throw new UsageError('Missing required --form-id (or provide a --url containing ?view=...).');
  }

  return {
    baseToken: resolved.token,
    ...(tableId ? { tableId } : {}),
    ...(viewId ? { viewId } : {}),
  };
}

/** Attaches `--base-token` and `--url` options to a Base subcommand. */
export function withBaseTargetOptions(cmd: Command): Command {
  return cmd
    .option('--base-token <token>', 'Lark Base app token')
    .option('--url <base-or-wiki-url>', 'Lark Base or Wiki URL');
}

/** Formats and writes a command result to stdout. */
export function emitResult(result: unknown, cmd: Command, deps: AppDeps): void {
  const format = resolveCommandFormat(cmd, deps);
  process.stdout.write(formatOutput(result, format) + '\n');
}

/** Registers `plark base` metadata commands (apps, tables, fields, views, forms, and roles). */
export function registerBaseMetaCommands(baseCmd: Command, deps: AppDeps): void {
  withBaseTargetOptions(
    baseCmd.command('+app-get').description('Get Lark Base app metadata and table list'),
  ).action(async (opts: BaseTargetOptions, cmd: Command) => {
    const { baseToken } = await resolveBaseTarget(opts, deps);
    const result = await getBaseAdapter(deps).getApp(baseToken);
    emitResult(result, cmd, deps);
  });

  baseCmd
    .command('+app-create')
    .description('Create a new Lark Base app')
    .requiredOption('--name <name>', 'Base app name')
    .option('--folder-token <token>', 'Destination Drive folder token')
    .action(async (opts: { name: string; folderToken?: string }, cmd: Command) => {
      const result = await getBaseAdapter(deps).createApp({
        name: opts.name,
        folderToken: opts.folderToken,
      });
      emitResult(result, cmd, deps);
    });

  withBaseTargetOptions(baseCmd.command('+app-copy').description('Copy an existing Lark Base app'))
    .requiredOption('--name <name>', 'New Base app name')
    .option('--folder-token <token>', 'Destination Drive folder token')
    .action(async (opts: BaseTargetOptions & { name: string; folderToken?: string }, cmd: Command) => {
      const { baseToken } = await resolveBaseTarget(opts, deps);
      const result = await getBaseAdapter(deps).copyApp(baseToken, {
        name: opts.name,
        folderToken: opts.folderToken,
      });
      emitResult(result, cmd, deps);
    });

  withBaseTargetOptions(
    baseCmd.command('+table-list').description('List tables in a Lark Base app'),
  ).action(async (opts: BaseTargetOptions, cmd: Command) => {
    const { baseToken } = await resolveBaseTarget(opts, deps);
    const result = await getBaseAdapter(deps).listTables(baseToken);
    emitResult(result, cmd, deps);
  });

  withBaseTargetOptions(baseCmd.command('+table-create').description('Create a table in a Lark Base'))
    .requiredOption('--name <name>', 'Table name')
    .option('--data <json>', 'Inline JSON array of initial field specs')
    .option('--file <path>', 'JSON file path (or - for stdin) of initial field specs')
    .action(
      async (opts: BaseTargetOptions & { name: string; data?: string; file?: string }, cmd: Command) => {
        const fields =
          opts.data !== undefined || opts.file !== undefined
            ? extractTableFields(await readStructuredInput({ data: opts.data, file: opts.file }))
            : undefined;
        const { baseToken } = await resolveBaseTarget(opts, deps);
        const result = await getBaseAdapter(deps).createTable(baseToken, { name: opts.name, fields });
        emitResult(result, cmd, deps);
      },
    );

  withBaseTargetOptions(baseCmd.command('+table-update').description('Rename a table in a Lark Base'))
    .option('--table-id <id>', 'Target table ID')
    .requiredOption('--name <name>', 'New table name')
    .action(async (opts: BaseTargetOptions & { name: string }, cmd: Command) => {
      const { baseToken, tableId } = await resolveBaseTarget(opts, deps, { table: true });
      const result = await getBaseAdapter(deps).updateTable(baseToken, tableId!, { name: opts.name });
      emitResult(result, cmd, deps);
    });

  withBaseTargetOptions(baseCmd.command('+table-delete').description('Delete a table from a Lark Base'))
    .option('--table-id <id>', 'Target table ID')
    .option('--dry-run', 'Preview deletion without mutating Base')
    .action(async (opts: BaseTargetOptions & { dryRun?: boolean }, cmd: Command) => {
      const { baseToken, tableId } = await resolveBaseTarget(opts, deps, { table: true });
      const result = await getBaseAdapter(deps).deleteTable(baseToken, tableId!, {
        dryRun: Boolean(opts.dryRun),
      });
      emitResult(result, cmd, deps);
    });

  withBaseTargetOptions(baseCmd.command('+field-list').description('List fields in a Base table'))
    .option('--table-id <id>', 'Target table ID')
    .action(async (opts: BaseTargetOptions, cmd: Command) => {
      const { baseToken, tableId } = await resolveBaseTarget(opts, deps, { table: true });
      const result = await getBaseAdapter(deps).listFields(baseToken, tableId!);
      emitResult(result, cmd, deps);
    });

  withBaseTargetOptions(baseCmd.command('+field-create').description('Create a field in a Base table'))
    .option('--table-id <id>', 'Target table ID')
    .option('--data <json>', 'Inline JSON field specification')
    .option('--file <path>', 'JSON file path (or - for stdin) of field specification')
    .action(async (opts: BaseTargetOptions & { data?: string; file?: string }, cmd: Command) => {
      const spec = assertJsonObject(
        await readStructuredInput({ data: opts.data, file: opts.file }),
        'Field specification',
      );
      const { baseToken, tableId } = await resolveBaseTarget(opts, deps, { table: true });
      const result = await getBaseAdapter(deps).createField(baseToken, tableId!, spec);
      emitResult(result, cmd, deps);
    });

  withBaseTargetOptions(baseCmd.command('+field-update').description('Update a field in a Base table'))
    .option('--table-id <id>', 'Target table ID')
    .requiredOption('--field-id <id>', 'Target field ID')
    .option('--data <json>', 'Inline JSON field update specification')
    .option('--file <path>', 'JSON file path (or - for stdin) of field update specification')
    .action(
      async (opts: BaseTargetOptions & { fieldId: string; data?: string; file?: string }, cmd: Command) => {
        const spec = assertJsonObject(
          await readStructuredInput({ data: opts.data, file: opts.file }),
          'Field update specification',
        );
        const { baseToken, tableId } = await resolveBaseTarget(opts, deps, { table: true });
        const result = await getBaseAdapter(deps).updateField(baseToken, tableId!, opts.fieldId, spec);
        emitResult(result, cmd, deps);
      },
    );

  withBaseTargetOptions(baseCmd.command('+field-delete').description('Delete a field from a Base table'))
    .option('--table-id <id>', 'Target table ID')
    .requiredOption('--field-id <id>', 'Target field ID')
    .option('--dry-run', 'Preview deletion without mutating Base')
    .action(async (opts: BaseTargetOptions & { fieldId: string; dryRun?: boolean }, cmd: Command) => {
      const { baseToken, tableId } = await resolveBaseTarget(opts, deps, { table: true });
      const result = await getBaseAdapter(deps).deleteField(baseToken, tableId!, opts.fieldId, {
        dryRun: Boolean(opts.dryRun),
      });
      emitResult(result, cmd, deps);
    });

  withBaseTargetOptions(baseCmd.command('+view-list').description('List views in a Base table'))
    .option('--table-id <id>', 'Target table ID')
    .action(async (opts: BaseTargetOptions, cmd: Command) => {
      const { baseToken, tableId } = await resolveBaseTarget(opts, deps, { table: true });
      const result = await getBaseAdapter(deps).listViews(baseToken, tableId!);
      emitResult(result, cmd, deps);
    });

  withBaseTargetOptions(baseCmd.command('+view-get').description('Get details for a Base view'))
    .option('--table-id <id>', 'Target table ID')
    .option('--view-id <id>', 'Target view ID')
    .action(async (opts: BaseTargetOptions, cmd: Command) => {
      const { baseToken, tableId, viewId } = await resolveBaseTarget(opts, deps, {
        table: true,
        view: true,
      });
      const result = await getBaseAdapter(deps).getView(baseToken, tableId!, viewId!);
      emitResult(result, cmd, deps);
    });

  withBaseTargetOptions(baseCmd.command('+view-create').description('Create a view in a Base table'))
    .option('--table-id <id>', 'Target table ID')
    .requiredOption('--name <name>', 'View name')
    .requiredOption('--type <type>', 'View type (grid|kanban|gallery|gantt|form|calendar)')
    .action(async (opts: BaseTargetOptions & { name: string; type: string }, cmd: Command) => {
      const { baseToken, tableId } = await resolveBaseTarget(opts, deps, { table: true });
      const result = await getBaseAdapter(deps).createView(baseToken, tableId!, {
        name: opts.name,
        type: opts.type,
      });
      emitResult(result, cmd, deps);
    });

  withBaseTargetOptions(baseCmd.command('+view-update').description('Update a view in a Base table'))
    .option('--table-id <id>', 'Target table ID')
    .option('--view-id <id>', 'Target view ID')
    .option('--data <json>', 'Inline JSON view update specification')
    .option('--file <path>', 'JSON file path (or - for stdin) of view update specification')
    .action(async (opts: BaseTargetOptions & { data?: string; file?: string }, cmd: Command) => {
      const spec = assertJsonObject(
        await readStructuredInput({ data: opts.data, file: opts.file }),
        'View update specification',
      );
      const { baseToken, tableId, viewId } = await resolveBaseTarget(opts, deps, {
        table: true,
        view: true,
      });
      const result = await getBaseAdapter(deps).updateView(baseToken, tableId!, viewId!, spec);
      emitResult(result, cmd, deps);
    });

  withBaseTargetOptions(
    baseCmd
      .command('+view-set-visible-fields')
      .description('Set visible fields for a Base view'),
  )
    .option('--table-id <id>', 'Target table ID')
    .option('--view-id <id>', 'Target view ID')
    .option('--data <json>', 'Inline JSON payload containing visible_fields array')
    .option('--file <path>', 'JSON file path (or - for stdin) containing visible_fields array')
    .action(async (opts: BaseTargetOptions & { data?: string; file?: string }, cmd: Command) => {
      const visibleFields = extractVisibleFields(
        await readStructuredInput({ data: opts.data, file: opts.file }),
      );
      const { baseToken, tableId, viewId } = await resolveBaseTarget(opts, deps, {
        table: true,
        view: true,
      });
      const result = await getBaseAdapter(deps).setViewVisibleFields(
        baseToken,
        tableId!,
        viewId!,
        visibleFields,
      );
      emitResult(result, cmd, deps);
    });

  withBaseTargetOptions(baseCmd.command('+view-delete').description('Delete a view from a Base table'))
    .option('--table-id <id>', 'Target table ID')
    .option('--view-id <id>', 'Target view ID')
    .option('--dry-run', 'Preview deletion without mutating Base')
    .action(async (opts: BaseTargetOptions & { dryRun?: boolean }, cmd: Command) => {
      const { baseToken, tableId, viewId } = await resolveBaseTarget(opts, deps, {
        table: true,
        view: true,
      });
      const result = await getBaseAdapter(deps).deleteView(baseToken, tableId!, viewId!, {
        dryRun: Boolean(opts.dryRun),
      });
      emitResult(result, cmd, deps);
    });

  withBaseTargetOptions(baseCmd.command('+form-list').description('List form views in a Base table'))
    .option('--table-id <id>', 'Target table ID')
    .action(async (opts: BaseTargetOptions, cmd: Command) => {
      const { baseToken, tableId } = await resolveBaseTarget(opts, deps, { table: true });
      const result = await getBaseAdapter(deps).listForms(baseToken, tableId!);
      emitResult(result, cmd, deps);
    });

  withBaseTargetOptions(baseCmd.command('+form-get').description('Get details for a Base form view'))
    .option('--table-id <id>', 'Target table ID')
    .option('--form-id <id>', 'Target form view ID')
    .option('--view-id <id>', 'Target form view ID (alias)')
    .action(async (opts: BaseTargetOptions, cmd: Command) => {
      const { baseToken, tableId, viewId } = await resolveBaseTarget(opts, deps, {
        table: true,
        form: true,
      });
      const result = await getBaseAdapter(deps).getForm(baseToken, tableId!, viewId!);
      emitResult(result, cmd, deps);
    });

  withBaseTargetOptions(
    baseCmd.command('+role-list').description('List roles configured on a Lark Base'),
  ).action(async (opts: BaseTargetOptions, cmd: Command) => {
    const { baseToken } = await resolveBaseTarget(opts, deps);
    const result = await getBaseAdapter(deps).listRoles(baseToken);
    emitResult(result, cmd, deps);
  });
}
