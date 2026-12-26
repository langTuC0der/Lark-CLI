import type { Command } from 'commander';
import {
  BaseRecordService,
  type BatchMutationResult,
  type BatchUpdateInput,
  type RecordDryRunResult,
} from '../base/records.js';
import { BaseSchemaCache } from '../base/schema-cache.js';
import { ExitCode, PlarkError, UsageError } from '../core/errors.js';
import { readStructuredInput } from '../core/input.js';
import { MediaService } from '../shared/media-service.js';
import {
  assertJsonObject,
  emitResult,
  getApiClient,
  resolveBaseTarget,
  withBaseTargetOptions,
  type BaseTargetOptions,
} from './base-meta.js';
import type { AppDeps } from './types.js';

function getRecordService(deps: AppDeps): BaseRecordService {
  if (deps.baseRecordService) {
    return deps.baseRecordService;
  }
  const api = getApiClient(deps);
  const schemaCache = deps.schemaCache ?? new BaseSchemaCache(api);
  const mediaService = deps.mediaService ?? new MediaService(api);
  return new BaseRecordService(api, schemaCache, mediaService);
}

function parseOptionalPositiveInt(raw: string | undefined, flagName: string): number | undefined {
  if (raw === undefined) {
    return undefined;
  }
  const parsed = Number(raw);
  if (!Number.isFinite(parsed) || parsed <= 0 || !Number.isInteger(parsed)) {
    throw new UsageError(`${flagName} must be a positive integer.`);
  }
  return parsed;
}

function extractSingleRecordFields(input: unknown): Record<string, unknown> {
  const obj = assertJsonObject(input, 'Record payload');
  if ('fields' in obj && obj.fields !== undefined) {
    return assertJsonObject(obj.fields, 'Record "fields"');
  }
  return obj;
}

function extractBatchCreateRecords(input: unknown): Array<Record<string, unknown>> {
  if (Array.isArray(input)) {
    return input.map((item) => assertJsonObject(item, 'Record item'));
  }
  const obj = assertJsonObject(input, 'Batch create payload');
  if (!Array.isArray(obj.records)) {
    throw new UsageError('Batch create payload must be a JSON array or an object with a "records" array.');
  }
  return obj.records.map((item) => assertJsonObject(item, 'Record item'));
}

function extractBatchUpdateRecords(input: unknown): BatchUpdateInput[] {
  const rawList = Array.isArray(input)
    ? input
    : (() => {
        const obj = assertJsonObject(input, 'Batch update payload');
        if (!Array.isArray(obj.records)) {
          throw new UsageError(
            'Batch update payload must be a JSON array or an object with a "records" array.',
          );
        }
        return obj.records;
      })();

  return rawList.map((item) => {
    const obj = assertJsonObject(item, 'Batch update item');
    const rawId = obj.recordId ?? obj.record_id ?? obj.id;
    if (typeof rawId !== 'string' || !rawId.trim()) {
      throw new UsageError('Each batch update item must include a non-empty "recordId".');
    }
    const fields = assertJsonObject(obj.fields, `Record "${rawId}" fields`);
    return { recordId: rawId.trim(), fields };
  });
}

function extractBatchDeleteIds(input: unknown): string[] {
  const rawList = Array.isArray(input)
    ? input
    : (() => {
        const obj = assertJsonObject(input, 'Batch delete payload');
        const list = obj.recordIds ?? obj.record_ids ?? obj.records;
        if (!Array.isArray(list)) {
          throw new UsageError(
            'Batch delete payload must be a JSON array of record IDs or an object with "recordIds".',
          );
        }
        return list;
      })();

  return rawList.map((entry) => {
    if (typeof entry === 'string' && entry.trim()) {
      return entry.trim();
    }
    if (entry && typeof entry === 'object' && !Array.isArray(entry)) {
      const obj = entry as Record<string, unknown>;
      const rawId = obj.recordId ?? obj.record_id ?? obj.id;
      if (typeof rawId === 'string' && rawId.trim()) {
        return rawId.trim();
      }
    }
    throw new UsageError('Each batch delete entry must be a non-empty record ID string.');
  });
}

function isDryRunResult(result: BatchMutationResult | RecordDryRunResult): result is RecordDryRunResult {
  return 'dryRun' in result && result.dryRun === true;
}

function emitBatchResultAndAssert(
  result: BatchMutationResult | RecordDryRunResult,
  cmd: Command,
  deps: AppDeps,
): void {
  emitResult(result, cmd, deps);
  if (!isDryRunResult(result) && result.failed.length > 0) {
    throw new PlarkError(
      `Batch operation "${result.action}" completed with ${result.failed.length} failed item(s) out of ${result.total}.`,
      'BATCH_PARTIAL_FAILURE',
      ExitCode.ERROR,
      {
        succeeded: result.succeeded,
        failed: result.failed,
        partialFailure: true,
      },
    );
  }
}

/** Registers `plark base` record and attachment commands on `baseCmd`. */
export function registerBaseRecordCommands(baseCmd: Command, deps: AppDeps): void {
  withBaseTargetOptions(
    baseCmd.command('+record-list').description('List records from a Base table'),
  )
    .option('--table-id <id>', 'Target table ID')
    .option('--view-id <id>', 'Optional view ID')
    .option('--limit <n>', 'Maximum records per page')
    .option('--page-token <token>', 'Pagination token')
    .option('--all', 'Fetch all pages automatically')
    .action(
      async (
        opts: BaseTargetOptions & { limit?: string; pageToken?: string; all?: boolean },
        cmd: Command,
      ) => {
        const limit = parseOptionalPositiveInt(opts.limit, '--limit');
        const { baseToken, tableId, viewId } = await resolveBaseTarget(opts, deps, { table: true });
        const result = await getRecordService(deps).listRecords({
          baseToken,
          tableId: tableId!,
          viewId,
          limit,
          pageToken: opts.pageToken,
          all: Boolean(opts.all),
        });
        emitResult(result, cmd, deps);
      },
    );

  withBaseTargetOptions(
    baseCmd.command('+record-get').description('Get a single record by ID from a Base table'),
  )
    .option('--table-id <id>', 'Target table ID')
    .requiredOption('--record-id <id>', 'Target record ID')
    .action(async (opts: BaseTargetOptions & { recordId: string }, cmd: Command) => {
      const { baseToken, tableId } = await resolveBaseTarget(opts, deps, { table: true });
      const result = await getRecordService(deps).getRecord(baseToken, tableId!, opts.recordId);
      emitResult(result, cmd, deps);
    });

  withBaseTargetOptions(
    baseCmd.command('+record-search').description('Filter and sort records in a Base table'),
  )
    .option('--table-id <id>', 'Target table ID')
    .option('--view-id <id>', 'Optional view ID')
    .option('--data <json>', 'Inline JSON filter/sort specification')
    .option('--file <path>', 'JSON file path (or - for stdin) of filter/sort specification')
    .option('--limit <n>', 'Maximum matched records to return')
    .action(
      async (
        opts: BaseTargetOptions & { data?: string; file?: string; limit?: string },
        cmd: Command,
      ) => {
        const limit = parseOptionalPositiveInt(opts.limit, '--limit');
        const spec =
          opts.data !== undefined || opts.file !== undefined
            ? await readStructuredInput({ data: opts.data, file: opts.file })
            : undefined;
        const { baseToken, tableId, viewId } = await resolveBaseTarget(opts, deps, { table: true });
        const result = await getRecordService(deps).searchRecords({
          baseToken,
          tableId: tableId!,
          viewId,
          spec,
          limit,
        });
        emitResult(result, cmd, deps);
      },
    );

  withBaseTargetOptions(
    baseCmd.command('+record-create').description('Create a record in a Base table'),
  )
    .option('--table-id <id>', 'Target table ID')
    .option('--data <json>', 'Inline JSON record fields')
    .option('--file <path>', 'JSON file path (or - for stdin) of record fields')
    .action(async (opts: BaseTargetOptions & { data?: string; file?: string }, cmd: Command) => {
      const fields = extractSingleRecordFields(
        await readStructuredInput({ data: opts.data, file: opts.file }),
      );
      const { baseToken, tableId } = await resolveBaseTarget(opts, deps, { table: true });
      const result = await getRecordService(deps).createRecord(baseToken, tableId!, fields);
      emitResult(result, cmd, deps);
    });

  withBaseTargetOptions(
    baseCmd.command('+record-update').description('Update a record in a Base table'),
  )
    .option('--table-id <id>', 'Target table ID')
    .requiredOption('--record-id <id>', 'Target record ID')
    .option('--data <json>', 'Inline JSON record fields to update')
    .option('--file <path>', 'JSON file path (or - for stdin) of record fields to update')
    .action(
      async (
        opts: BaseTargetOptions & { recordId: string; data?: string; file?: string },
        cmd: Command,
      ) => {
        const fields = extractSingleRecordFields(
          await readStructuredInput({ data: opts.data, file: opts.file }),
        );
        const { baseToken, tableId } = await resolveBaseTarget(opts, deps, { table: true });
        const result = await getRecordService(deps).updateRecord(
          baseToken,
          tableId!,
          opts.recordId,
          fields,
        );
        emitResult(result, cmd, deps);
      },
    );

  withBaseTargetOptions(
    baseCmd.command('+record-delete').description('Delete a record from a Base table'),
  )
    .option('--table-id <id>', 'Target table ID')
    .requiredOption('--record-id <id>', 'Target record ID')
    .option('--dry-run', 'Preview deletion without mutating Base')
    .action(async (opts: BaseTargetOptions & { recordId: string; dryRun?: boolean }, cmd: Command) => {
      const { baseToken, tableId } = await resolveBaseTarget(opts, deps, { table: true });
      const result = await getRecordService(deps).deleteRecord(baseToken, tableId!, opts.recordId, {
        dryRun: Boolean(opts.dryRun),
      });
      emitResult(result, cmd, deps);
    });

  withBaseTargetOptions(
    baseCmd.command('+record-batch-create').description('Batch-create records in chunks of 100'),
  )
    .option('--table-id <id>', 'Target table ID')
    .option('--data <json>', 'Inline JSON array of records (or { records: [...] })')
    .option('--file <path>', 'JSON file path (or - for stdin) of batch records')
    .option('--dry-run', 'Validate and preview chunks without mutating Base')
    .action(
      async (
        opts: BaseTargetOptions & { data?: string; file?: string; dryRun?: boolean },
        cmd: Command,
      ) => {
        const records = extractBatchCreateRecords(
          await readStructuredInput({ data: opts.data, file: opts.file }),
        );
        const { baseToken, tableId } = await resolveBaseTarget(opts, deps, { table: true });
        const result = await getRecordService(deps).batchCreate(baseToken, tableId!, records, {
          dryRun: Boolean(opts.dryRun),
        });
        emitBatchResultAndAssert(result, cmd, deps);
      },
    );

  withBaseTargetOptions(
    baseCmd.command('+record-batch-update').description('Batch-update records in chunks of 100'),
  )
    .option('--table-id <id>', 'Target table ID')
    .option('--data <json>', 'Inline JSON array of { recordId, fields } items')
    .option('--file <path>', 'JSON file path (or - for stdin) of batch updates')
    .option('--dry-run', 'Validate and preview chunks without mutating Base')
    .action(
      async (
        opts: BaseTargetOptions & { data?: string; file?: string; dryRun?: boolean },
        cmd: Command,
      ) => {
        const records = extractBatchUpdateRecords(
          await readStructuredInput({ data: opts.data, file: opts.file }),
        );
        const { baseToken, tableId } = await resolveBaseTarget(opts, deps, { table: true });
        const result = await getRecordService(deps).batchUpdate(baseToken, tableId!, records, {
          dryRun: Boolean(opts.dryRun),
        });
        emitBatchResultAndAssert(result, cmd, deps);
      },
    );

  withBaseTargetOptions(
    baseCmd.command('+record-batch-delete').description('Batch-delete records in chunks of 100'),
  )
    .option('--table-id <id>', 'Target table ID')
    .option('--data <json>', 'Inline JSON array of record IDs (or { recordIds: [...] })')
    .option('--file <path>', 'JSON file path (or - for stdin) of record IDs')
    .option('--dry-run', 'Validate and preview chunks without mutating Base')
    .action(
      async (
        opts: BaseTargetOptions & { data?: string; file?: string; dryRun?: boolean },
        cmd: Command,
      ) => {
        const recordIds = extractBatchDeleteIds(
          await readStructuredInput({ data: opts.data, file: opts.file }),
        );
        const { baseToken, tableId } = await resolveBaseTarget(opts, deps, { table: true });
        const result = await getRecordService(deps).batchDelete(baseToken, tableId!, recordIds, {
          dryRun: Boolean(opts.dryRun),
        });
        emitBatchResultAndAssert(result, cmd, deps);
      },
    );

  withBaseTargetOptions(
    baseCmd.command('+attachment-upload').description('Upload a local file as a Lark Base attachment'),
  )
    .requiredOption('--file <path>', 'Local file path to upload')
    .action(async (opts: BaseTargetOptions & { file: string }, cmd: Command) => {
      const { baseToken } = await resolveBaseTarget(opts, deps);
      const result = await getRecordService(deps).uploadAttachment(baseToken, opts.file);
      emitResult(result, cmd, deps);
    });

  withBaseTargetOptions(
    baseCmd
      .command('+attachment-download')
      .description('Download attachments from a Base record field'),
  )
    .option('--table-id <id>', 'Target table ID')
    .requiredOption('--record-id <id>', 'Target record ID')
    .option('--field <name>', 'Attachment field name')
    .option('--field-name <name>', 'Attachment field name (alias)')
    .requiredOption('--out <path>', 'Destination file or directory path')
    .action(
      async (
        opts: BaseTargetOptions & {
          recordId: string;
          field?: string;
          fieldName?: string;
          out: string;
        },
        cmd: Command,
      ) => {
        const fieldName = (opts.field ?? opts.fieldName)?.trim();
        if (!fieldName) {
          throw new UsageError('Missing required --field <name>.');
        }
        const { baseToken, tableId } = await resolveBaseTarget(opts, deps, { table: true });
        const result = await getRecordService(deps).downloadAttachments(
          baseToken,
          tableId!,
          opts.recordId,
          fieldName,
          opts.out,
        );
        emitResult(result, cmd, deps);
      },
    );
}
