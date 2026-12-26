import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import { AuthExpiredError, ExitCode, NotFoundError, PlarkError, UsageError } from '../core/errors.js';
import type { BaseMediaUploadResult, MediaService } from '../shared/media-service.js';
import type { InternalApiClient } from '../transport/internal-api.js';
import {
  BaseEndpoints,
  buildCreateRecordsChangeset,
  buildDeleteRecordsChangeset,
  buildRecordsQuery,
  buildUpdateRecordsChangeset,
  type BitableChangesetPayload,
} from './endpoints.js';
import { translateFilterSort } from './filter-translator.js';
import { BaseSchemaCache, decodeBitableBlob } from './schema-cache.js';
import type { BitableRuntimeBridge } from './runtime-bridge.js';

export const BITABLE_BATCH_CHUNK_SIZE = 100;
const DEFAULT_RECORD_PAGE_SIZE = 100;

export interface PublicRecord {
  recordId: string;
  fields: Record<string, unknown>;
}

export interface ListRecordsOptions {
  baseToken: string;
  tableId: string;
  viewId?: string;
  limit?: number;
  pageToken?: string;
  all?: boolean;
}

export interface ListRecordsResult {
  items: PublicRecord[];
  hasMore: boolean;
  pageToken?: string;
}

export interface SearchRecordsOptions {
  baseToken: string;
  tableId: string;
  viewId?: string;
  spec?: unknown;
  filter?: unknown;
  sort?: unknown;
  limit?: number;
}

export interface SearchRecordsResult {
  items: PublicRecord[];
  hasMore: boolean;
  total: number;
}

export interface RecordDryRunResult {
  dryRun: true;
  action: 'delete_record' | 'batch_create' | 'batch_update' | 'batch_delete';
  count: number;
  chunks: number;
  preview: unknown[];
}

export interface BatchUpdateInput {
  recordId: string;
  fields: Record<string, unknown>;
}

export interface BatchSuccessItem {
  index: number;
  recordId?: string;
  fields?: Record<string, unknown>;
}

export interface BatchFailedItem {
  index: number;
  recordId?: string;
  fields?: Record<string, unknown>;
  error: string;
  code?: number | string;
}

export interface BatchMutationResult {
  action: 'batch_create' | 'batch_update' | 'batch_delete';
  total: number;
  chunks: number;
  succeeded: BatchSuccessItem[];
  failed: BatchFailedItem[];
  partialFailure: boolean;
}

export interface DownloadedAttachmentItem {
  fileToken: string;
  name: string;
  path: string;
  bytes: number;
}

export interface DownloadAttachmentsResult {
  baseToken: string;
  tableId: string;
  recordId: string;
  fieldName: string;
  files: DownloadedAttachmentItem[];
}

interface BitableEnvelope<T = Record<string, unknown>> {
  code?: number;
  msg?: string;
  message?: string;
  data?: T;
}

interface RawRecordsPayload {
  recordMap?: Record<string, Record<string, unknown>>;
  recordIDs?: string[];
  records?: unknown;
  items?: Array<Record<string, unknown>>;
  hasMore?: boolean;
  has_more?: boolean;
  pageToken?: string;
  page_token?: string;
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

function requireNonEmpty(value: string, label: string): string {
  const trimmed = value?.trim();
  if (!trimmed) {
    throw new UsageError(`${label} is required.`);
  }
  return trimmed;
}

function validatePositiveInt(value: number | undefined, label: string): number | undefined {
  if (value === undefined) {
    return undefined;
  }
  if (!Number.isFinite(value) || value <= 0 || !Number.isInteger(value)) {
    throw new UsageError(`${label} must be a positive integer.`);
  }
  return value;
}

function assertBitableOk(
  resData: BitableEnvelope<unknown> | undefined,
  context: string,
  details?: Record<string, unknown>,
): void {
  if (resData?.code === 3) {
    throw new NotFoundError(`${context} was not found.`, {
      ...details,
      code: resData.code,
      msg: resData.msg ?? resData.message,
    });
  }
  if (resData?.code !== 0) {
    throw new PlarkError(
      `${context} failed (code: ${String(resData?.code)}).`,
      'BITABLE_API_ERROR',
      ExitCode.ERROR,
      {
        ...details,
        code: resData?.code,
        msg: resData?.msg ?? resData?.message,
      },
    );
  }
}

const RECORD_META_KEYS = new Set([
  'id',
  'recordId',
  'record_id',
  'version',
  'rev',
  'createdTime',
  'modifiedTime',
  'createdUser',
  'modifiedUser',
]);

function extractRawFields(entry: Record<string, unknown>): Record<string, unknown> {
  const source = isPlainObject(entry.fields)
    ? entry.fields
    : isPlainObject(entry.data)
      ? entry.data
      : entry;
  const out: Record<string, unknown> = {};
  for (const [fid, cell] of Object.entries(source)) {
    if (source === entry && RECORD_META_KEYS.has(fid)) {
      continue;
    }
    if (isPlainObject(cell) && 'value' in cell) {
      out[fid] = cell.value;
    } else {
      out[fid] = cell;
    }
  }
  return out;
}

function normalizeCreateFieldsInput(raw: unknown): Record<string, unknown> {
  if (!isPlainObject(raw)) {
    throw new UsageError('Each record payload must be a JSON object.');
  }
  if (
    'fields' in raw &&
    isPlainObject(raw.fields) &&
    Object.keys(raw).every((k) => k === 'fields' || k === 'recordId' || k === 'id')
  ) {
    return raw.fields;
  }
  return raw;
}

function normalizeUpdateItemInput(raw: unknown): { recordId: string; fields: Record<string, unknown> } {
  if (!isPlainObject(raw)) {
    throw new UsageError('Each batch update entry must be a JSON object with recordId and fields.');
  }
  const rawId = raw.recordId ?? raw.record_id ?? raw.id;
  if (typeof rawId !== 'string' || !rawId.trim()) {
    throw new UsageError('Each update entry must include a non-empty "recordId".');
  }
  if (!isPlainObject(raw.fields) || Object.keys(raw.fields).length === 0) {
    throw new UsageError(`Update entry for "${rawId}" must include a non-empty "fields" object.`);
  }
  return { recordId: rawId.trim(), fields: raw.fields };
}

function chunkArray<T>(items: T[], size: number): T[][] {
  const chunks: T[][] = [];
  for (let i = 0; i < items.length; i += size) {
    chunks.push(items.slice(i, i + size));
  }
  return chunks;
}

function parseRawRecordsPage(data: RawRecordsPayload | undefined): {
  rawItems: Array<{ recordId: string; rawFields: Record<string, unknown> }>;
  hasMore: boolean;
  pageToken?: string;
} {
  if (!data) {
    return { rawItems: [], hasMore: false };
  }

  let decoded: RawRecordsPayload | undefined;
  if (data.records !== undefined) {
    const parsed = decodeBitableBlob<unknown>(data.records);
    if (isPlainObject(parsed)) {
      decoded = parsed as RawRecordsPayload;
    } else if (
      Array.isArray(parsed) &&
      !isPlainObject(data.recordMap) &&
      !parsed.every((el) => typeof el === 'string')
    ) {
      decoded = { items: parsed as Array<Record<string, unknown>> };
    }
  }

  const container = decoded ?? data;
  const rawItems: Array<{ recordId: string; rawFields: Record<string, unknown> }> = [];

  if (isPlainObject(container.recordMap)) {
    const orderedIds = Array.isArray(container.recordIDs)
      ? container.recordIDs
      : Array.isArray(container.records)
        ? (container.records.filter((r): r is string => typeof r === 'string'))
        : Object.keys(container.recordMap);

    for (const key of orderedIds) {
      const entry = container.recordMap[key];
      if (!isPlainObject(entry)) {
        continue;
      }
      const recordId =
        typeof entry.id === 'string' && entry.id.trim()
          ? entry.id
          : typeof entry.recordId === 'string' && entry.recordId.trim()
            ? entry.recordId
            : key;
      rawItems.push({ recordId, rawFields: extractRawFields(entry) });
    }
  } else if (Array.isArray(container.items)) {
    for (const item of container.items) {
      if (!isPlainObject(item)) {
        continue;
      }
      const recordId =
        typeof item.recordId === 'string' && item.recordId.trim()
          ? item.recordId
          : typeof item.id === 'string' && item.id.trim()
            ? item.id
            : '';
      if (!recordId) {
        continue;
      }
      rawItems.push({ recordId, rawFields: extractRawFields(item) });
    }
  }

  const hasMore = Boolean(
    decoded?.hasMore ?? decoded?.has_more ?? data.hasMore ?? data.has_more ?? false,
  );
  const pageTokenRaw =
    decoded?.pageToken ?? decoded?.page_token ?? data.pageToken ?? data.page_token;
  const pageToken =
    typeof pageTokenRaw === 'string' && pageTokenRaw.trim() ? pageTokenRaw : undefined;

  return {
    rawItems,
    hasMore,
    ...(pageToken ? { pageToken } : {}),
  };
}

function buildSearchSpec(opts: SearchRecordsOptions): unknown {
  if (opts.spec !== undefined) {
    return opts.spec;
  }
  if (opts.filter === undefined && opts.sort === undefined) {
    return undefined;
  }
  if (
    opts.filter !== undefined &&
    opts.sort === undefined &&
    isPlainObject(opts.filter) &&
    ('sort' in opts.filter ||
      'filter' in opts.filter ||
      'conditions' in opts.filter ||
      'field_name' in opts.filter ||
      'operator' in opts.filter)
  ) {
    return opts.filter;
  }
  return {
    ...(opts.filter !== undefined ? { filter: opts.filter } : {}),
    ...(opts.sort !== undefined ? { sort: opts.sort } : {}),
  };
}

interface ChunkEntryMeta {
  index: number;
  recordId?: string;
  fields?: Record<string, unknown>;
}

interface PerItemChangesetError {
  index?: number;
  recordId?: string;
  id?: string;
  error?: string;
  message?: string;
  msg?: string;
  code?: number | string;
}

interface ChangesetBatchResponseData {
  rev?: number;
  recordId?: string;
  recordIds?: string[];
  records?: Array<{ recordId?: string; id?: string }>;
  results?: Array<{
    ok?: boolean;
    success?: boolean;
    recordId?: string;
    id?: string;
    error?: string;
    message?: string;
    msg?: string;
    code?: number | string;
  }>;
  failed?: PerItemChangesetError[];
  errors?: PerItemChangesetError[];
}

function extractRecordIdFromChunkResponse(
  data: ChangesetBatchResponseData | undefined,
  localIndex: number,
  chunkLength: number,
  fallbackId?: string,
): string | undefined {
  return (
    data?.results?.[localIndex]?.recordId ??
    data?.results?.[localIndex]?.id ??
    data?.records?.[localIndex]?.recordId ??
    data?.records?.[localIndex]?.id ??
    data?.recordIds?.[localIndex] ??
    (chunkLength === 1 ? data?.recordId : undefined) ??
    fallbackId
  );
}

function partitionChunkResponse(
  resData: BitableEnvelope<ChangesetBatchResponseData> | undefined,
  chunkMeta: ChunkEntryMeta[],
): { succeeded: BatchSuccessItem[]; failed: BatchFailedItem[] } {
  const succeeded: BatchSuccessItem[] = [];
  const failed: BatchFailedItem[] = [];
  const data = resData?.data;

  // Case 1: Explicit per-item `results` array matching chunk items.
  if (Array.isArray(data?.results)) {
    for (let i = 0; i < chunkMeta.length; i += 1) {
      const meta = chunkMeta[i]!;
      const entry = data.results[i];
      const entryFailed =
        !entry ||
        entry.ok === false ||
        entry.success === false ||
        entry.error !== undefined ||
        (entry.code !== undefined && entry.code !== 0);

      if (entryFailed) {
        failed.push({
          index: meta.index,
          ...(meta.recordId !== undefined ? { recordId: meta.recordId } : {}),
          ...(meta.fields !== undefined ? { fields: meta.fields } : {}),
          error:
            entry?.error ??
            entry?.message ??
            entry?.msg ??
            `Item failed${entry?.code !== undefined ? ` (code: ${String(entry.code)})` : ''}.`,
          ...(entry?.code !== undefined ? { code: entry.code } : {}),
        });
      } else {
        const resolvedId = entry.recordId ?? entry.id ?? meta.recordId;
        succeeded.push({
          index: meta.index,
          ...(resolvedId !== undefined ? { recordId: resolvedId } : {}),
          ...(meta.fields !== undefined ? { fields: meta.fields } : {}),
        });
      }
    }
    return { succeeded, failed };
  }

  // Case 2: Explicit `failed` or `errors` list pinpointing specific items in the chunk.
  const rawFailures = Array.isArray(data?.failed)
    ? data.failed
    : Array.isArray(data?.errors)
      ? data.errors
      : undefined;

  if (rawFailures && rawFailures.length > 0) {
    const failedByLocalIdx = new Map<number, PerItemChangesetError>();
    const unmappedFailures: PerItemChangesetError[] = [];

    for (const rawErr of rawFailures) {
      const errItem: PerItemChangesetError =
        typeof rawErr === 'string' ? { error: rawErr } : rawErr ?? {};
      if (typeof errItem.index === 'number' && errItem.index >= 0 && errItem.index < chunkMeta.length) {
        failedByLocalIdx.set(errItem.index, errItem);
        continue;
      }
      const targetId = errItem.recordId ?? errItem.id;
      if (targetId) {
        const matchedIdx = chunkMeta.findIndex((m) => m.recordId === targetId);
        if (matchedIdx !== -1) {
          failedByLocalIdx.set(matchedIdx, errItem);
          continue;
        }
      }
      unmappedFailures.push(errItem);
    }

    if (unmappedFailures.length > 0) {
      const fallbackError =
        unmappedFailures
          .map((e) => e.error ?? e.message ?? e.msg)
          .filter((m): m is string => typeof m === 'string' && m.trim().length > 0)
          .join('; ') || 'Batch changeset failed with unindexed error.';
      const fallbackCode =
        unmappedFailures.find((e) => e.code !== undefined)?.code ?? resData?.code;

      for (let i = 0; i < chunkMeta.length; i += 1) {
        const meta = chunkMeta[i]!;
        const mapped = failedByLocalIdx.get(i);
        const itemCode = mapped?.code ?? fallbackCode;
        failed.push({
          index: meta.index,
          ...(meta.recordId !== undefined ? { recordId: meta.recordId } : {}),
          ...(meta.fields !== undefined ? { fields: meta.fields } : {}),
          error: mapped
            ? (mapped.error ?? mapped.message ?? mapped.msg ?? 'Item failed in batch changeset.')
            : fallbackError,
          ...(itemCode !== undefined ? { code: itemCode } : {}),
        });
      }
      return { succeeded, failed };
    }

    for (let i = 0; i < chunkMeta.length; i += 1) {
      const meta = chunkMeta[i]!;
      const errItem = failedByLocalIdx.get(i);
      if (errItem) {
        failed.push({
          index: meta.index,
          ...(meta.recordId !== undefined ? { recordId: meta.recordId } : {}),
          ...(meta.fields !== undefined ? { fields: meta.fields } : {}),
          error: errItem.error ?? errItem.message ?? errItem.msg ?? 'Item failed in batch changeset.',
          ...(errItem.code !== undefined ? { code: errItem.code } : {}),
        });
      } else {
        const resolvedId = extractRecordIdFromChunkResponse(data, i, chunkMeta.length, meta.recordId);
        succeeded.push({
          index: meta.index,
          ...(resolvedId !== undefined ? { recordId: resolvedId } : {}),
          ...(meta.fields !== undefined ? { fields: meta.fields } : {}),
        });
      }
    }
    return { succeeded, failed };
  }

  // Case 3: Whole-chunk failure when API returns non-zero code without per-item details.
  if (resData?.code !== 0) {
    const msg =
      resData?.msg ??
      resData?.message ??
      `Batch changeset failed (code: ${String(resData?.code)}).`;
    for (const meta of chunkMeta) {
      failed.push({
        index: meta.index,
        ...(meta.recordId !== undefined ? { recordId: meta.recordId } : {}),
        ...(meta.fields !== undefined ? { fields: meta.fields } : {}),
        error: msg,
        ...(resData?.code !== undefined ? { code: resData.code } : {}),
      });
    }
    return { succeeded, failed };
  }

  // Case 4: Whole-chunk success.
  for (let i = 0; i < chunkMeta.length; i += 1) {
    const meta = chunkMeta[i]!;
    const resolvedId = extractRecordIdFromChunkResponse(data, i, chunkMeta.length, meta.recordId);
    succeeded.push({
      index: meta.index,
      ...(resolvedId !== undefined ? { recordId: resolvedId } : {}),
      ...(meta.fields !== undefined ? { fields: meta.fields } : {}),
    });
  }
  return { succeeded, failed };
}

/** Service for Lark Base record queries, CRUD, chunked batch mutations, and attachments. */
export class BaseRecordService {
  constructor(
    private readonly api: InternalApiClient,
    private readonly schemaCache: BaseSchemaCache,
    private readonly mediaService: MediaService,
    private readonly runtimeBridge?: BitableRuntimeBridge,
  ) {}

  private async fetchRecordsPage(opts: {
    baseToken: string;
    tableId: string;
    viewId?: string;
    offset: number;
    limit: number;
    pageToken?: string;
  }): Promise<{ items: PublicRecord[]; hasMore: boolean; pageToken?: string }> {
    const res = await this.api.request<BitableEnvelope<RawRecordsPayload>>({
      method: 'GET',
      path: BaseEndpoints.records(opts.baseToken),
      query: buildRecordsQuery({
        tableId: opts.tableId,
        viewId: opts.viewId,
        offset: opts.offset,
        limit: opts.limit,
        pageToken: opts.pageToken,
      }),
    });

    assertBitableOk(res.data, `Fetch records for "${opts.baseToken}/${opts.tableId}"`, {
      baseToken: opts.baseToken,
      tableId: opts.tableId,
    });

    const parsed = parseRawRecordsPage(res.data?.data);
    const items: PublicRecord[] = [];
    for (const raw of parsed.rawItems) {
      const publicFields = await this.schemaCache.toPublicFields(
        opts.baseToken,
        opts.tableId,
        raw.rawFields,
      );
      items.push({ recordId: raw.recordId, fields: publicFields });
    }

    return {
      items,
      hasMore: parsed.hasMore,
      ...(parsed.pageToken ? { pageToken: parsed.pageToken } : {}),
    };
  }

  private async submitSingleChangeset(
    baseToken: string,
    payload: BitableChangesetPayload,
    actionLabel: string,
  ): Promise<ChangesetBatchResponseData> {
    const res = await this.api.request<BitableEnvelope<ChangesetBatchResponseData>>({
      method: 'POST',
      path: BaseEndpoints.changeset(baseToken),
      body: payload,
    });
    assertBitableOk(res.data, actionLabel, { baseToken });
    return res.data?.data ?? {};
  }

  private async executeChunkedBatch<TItem>(opts: {
    baseToken: string;
    action: BatchMutationResult['action'];
    items: TItem[];
    buildPayload: (chunk: TItem[]) => BitableChangesetPayload;
    toMeta: (item: TItem, globalIndex: number) => ChunkEntryMeta;
  }): Promise<BatchMutationResult> {
    const chunks = chunkArray(opts.items, BITABLE_BATCH_CHUNK_SIZE);
    const succeeded: BatchSuccessItem[] = [];
    const failed: BatchFailedItem[] = [];

    let offset = 0;
    for (const chunk of chunks) {
      const chunkMeta = chunk.map((item, idx) => opts.toMeta(item, offset + idx));
      offset += chunk.length;

      try {
        const res = await this.api.request<BitableEnvelope<ChangesetBatchResponseData>>({
          method: 'POST',
          path: BaseEndpoints.changeset(opts.baseToken),
          body: opts.buildPayload(chunk),
        });
        const partitioned = partitionChunkResponse(res.data, chunkMeta);
        succeeded.push(...partitioned.succeeded);
        failed.push(...partitioned.failed);
      } catch (err) {
        if (err instanceof AuthExpiredError) {
          throw err;
        }
        const message = err instanceof Error ? err.message : String(err);
        const code = err instanceof PlarkError ? err.code : undefined;
        for (const meta of chunkMeta) {
          failed.push({
            index: meta.index,
            ...(meta.recordId !== undefined ? { recordId: meta.recordId } : {}),
            ...(meta.fields !== undefined ? { fields: meta.fields } : {}),
            error: message,
            ...(code !== undefined ? { code } : {}),
          });
        }
      }
    }

    return {
      action: opts.action,
      total: opts.items.length,
      chunks: chunks.length,
      succeeded,
      failed,
      partialFailure: failed.length > 0,
    };
  }

  /** Lists records from a Base table with public field names, optionally auto-paginating with `--all`. */
  async listRecords(opts: ListRecordsOptions): Promise<ListRecordsResult> {
    const cleanBase = requireNonEmpty(opts.baseToken, 'baseToken');
    const cleanTable = requireNonEmpty(opts.tableId, 'tableId');
    const cleanView = opts.viewId?.trim() || undefined;
    const pageLimit = validatePositiveInt(opts.limit, '--limit') ?? DEFAULT_RECORD_PAGE_SIZE;

    if (!opts.all) {
      return this.fetchRecordsPage({
        baseToken: cleanBase,
        tableId: cleanTable,
        viewId: cleanView,
        offset: 0,
        limit: pageLimit,
        pageToken: opts.pageToken?.trim() || undefined,
      });
    }

    const allItems: PublicRecord[] = [];
    const seenTokens = new Set<string>();
    let offset = 0;
    let currentToken = opts.pageToken?.trim() || undefined;

    while (true) {
      if (currentToken) {
        if (seenTokens.has(currentToken)) {
          break;
        }
        seenTokens.add(currentToken);
      }

      const page = await this.fetchRecordsPage({
        baseToken: cleanBase,
        tableId: cleanTable,
        viewId: cleanView,
        offset,
        limit: pageLimit,
        pageToken: currentToken,
      });
      allItems.push(...page.items);

      if (!page.hasMore) {
        break;
      }
      if (page.pageToken) {
        currentToken = page.pageToken;
        offset += page.items.length;
      } else if (page.items.length > 0) {
        currentToken = undefined;
        offset += page.items.length;
      } else {
        break;
      }
    }

    return {
      items: allItems,
      hasMore: false,
    };
  }

  /** Fetches a single record by `recordId` with public field names. */
  async getRecord(baseToken: string, tableId: string, recordId: string): Promise<PublicRecord> {
    const cleanBase = requireNonEmpty(baseToken, 'baseToken');
    const cleanTable = requireNonEmpty(tableId, 'tableId');
    const cleanRecord = requireNonEmpty(recordId, 'recordId');

    const seenTokens = new Set<string>();
    let offset = 0;
    let currentToken: string | undefined;

    while (true) {
      if (currentToken) {
        if (seenTokens.has(currentToken)) {
          break;
        }
        seenTokens.add(currentToken);
      }

      const page = await this.fetchRecordsPage({
        baseToken: cleanBase,
        tableId: cleanTable,
        offset,
        limit: DEFAULT_RECORD_PAGE_SIZE,
        pageToken: currentToken,
      });

      const found = page.items.find((item) => item.recordId === cleanRecord);
      if (found) {
        return found;
      }

      if (!page.hasMore) {
        break;
      }
      if (page.pageToken) {
        currentToken = page.pageToken;
        offset += page.items.length;
      } else if (page.items.length > 0) {
        currentToken = undefined;
        offset += page.items.length;
      } else {
        break;
      }
    }

    throw new NotFoundError(
      `Record "${cleanRecord}" was not found in table "${cleanTable}".`,
      { baseToken: cleanBase, tableId: cleanTable, recordId: cleanRecord },
    );
  }

  /** Filters and sorts table records using the Open-Platform DSL via `translateFilterSort`. */
  async searchRecords(opts: SearchRecordsOptions): Promise<SearchRecordsResult> {
    const cleanBase = requireNonEmpty(opts.baseToken, 'baseToken');
    const cleanTable = requireNonEmpty(opts.tableId, 'tableId');
    const limit = validatePositiveInt(opts.limit, '--limit');

    const fields = await this.schemaCache.getFields(cleanBase, cleanTable);
    const spec = buildSearchSpec(opts);
    const translation = translateFilterSort(spec, fields);

    const listed = await this.listRecords({
      baseToken: cleanBase,
      tableId: cleanTable,
      viewId: opts.viewId,
      all: true,
    });

    let matched = translation.clientFilter
      ? listed.items.filter((rec) =>
          translation.clientFilter!(rec as unknown as Record<string, unknown>),
        )
      : [...listed.items];

    if (translation.clientSort) {
      matched = [...matched].sort((a, b) =>
        translation.clientSort!(
          a as unknown as Record<string, unknown>,
          b as unknown as Record<string, unknown>,
        ),
      );
    }

    const total = matched.length;
    const items = limit !== undefined ? matched.slice(0, limit) : matched;
    const hasMore = limit !== undefined ? total > limit : false;

    return {
      items,
      hasMore,
      total,
    };
  }

  /** Creates a single record with public field names. */
  async createRecord(
    baseToken: string,
    tableId: string,
    rawFields: Record<string, unknown>,
  ): Promise<Record<string, unknown>> {
    const cleanBase = requireNonEmpty(baseToken, 'baseToken');
    const cleanTable = requireNonEmpty(tableId, 'tableId');
    const fields = normalizeCreateFieldsInput(rawFields);
    const internalFields = await this.schemaCache.toInternalFields(cleanBase, cleanTable, fields);

    if (this.runtimeBridge) {
      const fieldDefs = await this.schemaCache.getFields(cleanBase, cleanTable);
      const created = await this.runtimeBridge.createRecords({
        baseToken: cleanBase,
        tableId: cleanTable,
        records: [internalFields],
        fields: fieldDefs,
      });
      const recordId = created[0]?.recordId;
      return {
        action: 'create_record',
        baseToken: cleanBase,
        tableId: cleanTable,
        ...(recordId !== undefined ? { recordId } : {}),
        fields,
      };
    }

    const data = await this.submitSingleChangeset(
      cleanBase,
      buildCreateRecordsChangeset({
        tableId: cleanTable,
        records: [{ fields: internalFields }],
      }),
      `Create record in "${cleanTable}"`,
    );

    const recordId = extractRecordIdFromChunkResponse(data, 0, 1);
    return {
      action: 'create_record',
      baseToken: cleanBase,
      tableId: cleanTable,
      ...(recordId !== undefined ? { recordId } : {}),
      fields,
      ...(data.rev !== undefined ? { rev: data.rev } : {}),
    };
  }

  /** Updates a single record by `recordId` using public field names. */
  async updateRecord(
    baseToken: string,
    tableId: string,
    recordId: string,
    rawFields: Record<string, unknown>,
  ): Promise<Record<string, unknown>> {
    const cleanBase = requireNonEmpty(baseToken, 'baseToken');
    const cleanTable = requireNonEmpty(tableId, 'tableId');
    const cleanRecord = requireNonEmpty(recordId, 'recordId');
    const fields = normalizeCreateFieldsInput(rawFields);
    if (Object.keys(fields).length === 0) {
      throw new UsageError('Record update fields object cannot be empty.');
    }
    const internalFields = await this.schemaCache.toInternalFields(cleanBase, cleanTable, fields);

    if (this.runtimeBridge) {
      const fieldDefs = await this.schemaCache.getFields(cleanBase, cleanTable);
      await this.runtimeBridge.updateRecords({
        baseToken: cleanBase,
        tableId: cleanTable,
        records: [{ recordId: cleanRecord, fields: internalFields }],
        fields: fieldDefs,
      });
      return {
        action: 'update_record',
        baseToken: cleanBase,
        tableId: cleanTable,
        recordId: cleanRecord,
        fields,
      };
    }

    const data = await this.submitSingleChangeset(
      cleanBase,
      buildUpdateRecordsChangeset({
        tableId: cleanTable,
        records: [{ recordId: cleanRecord, fields: internalFields }],
      }),
      `Update record "${cleanRecord}"`,
    );

    return {
      action: 'update_record',
      baseToken: cleanBase,
      tableId: cleanTable,
      recordId: cleanRecord,
      fields,
      ...(data.rev !== undefined ? { rev: data.rev } : {}),
    };
  }

  /** Deletes a single record by `recordId`, or returns a dry-run preview. */
  async deleteRecord(
    baseToken: string,
    tableId: string,
    recordId: string,
    opts?: { dryRun?: boolean },
  ): Promise<Record<string, unknown> | RecordDryRunResult> {
    const cleanBase = requireNonEmpty(baseToken, 'baseToken');
    const cleanTable = requireNonEmpty(tableId, 'tableId');
    const cleanRecord = requireNonEmpty(recordId, 'recordId');

    if (opts?.dryRun) {
      return {
        dryRun: true,
        action: 'delete_record',
        count: 1,
        chunks: 1,
        preview: [{ recordId: cleanRecord }],
      };
    }

    if (this.runtimeBridge) {
      await this.runtimeBridge.deleteRecords({
        baseToken: cleanBase,
        tableId: cleanTable,
        recordIds: [cleanRecord],
      });
      return {
        action: 'delete_record',
        baseToken: cleanBase,
        tableId: cleanTable,
        recordId: cleanRecord,
        deleted: true,
      };
    }

    const data = await this.submitSingleChangeset(
      cleanBase,
      buildDeleteRecordsChangeset({
        tableId: cleanTable,
        recordIds: [cleanRecord],
      }),
      `Delete record "${cleanRecord}"`,
    );

    return {
      action: 'delete_record',
      baseToken: cleanBase,
      tableId: cleanTable,
      recordId: cleanRecord,
      deleted: true,
      ...(data.rev !== undefined ? { rev: data.rev } : {}),
    };
  }

  /** Batch-creates records in chunks of 100, aggregating results across all chunks. */
  async batchCreate(
    baseToken: string,
    tableId: string,
    records: Array<Record<string, unknown>>,
    opts?: { dryRun?: boolean },
  ): Promise<BatchMutationResult | RecordDryRunResult> {
    const cleanBase = requireNonEmpty(baseToken, 'baseToken');
    const cleanTable = requireNonEmpty(tableId, 'tableId');
    if (!Array.isArray(records) || records.length === 0) {
      throw new UsageError('Batch create requires a non-empty array of records.');
    }

    const prepared: Array<{ publicFields: Record<string, unknown>; internalFields: Record<string, unknown> }> = [];
    for (const raw of records) {
      const publicFields = normalizeCreateFieldsInput(raw);
      const internalFields = await this.schemaCache.toInternalFields(
        cleanBase,
        cleanTable,
        publicFields,
      );
      prepared.push({ publicFields, internalFields });
    }

    if (opts?.dryRun) {
      return {
        dryRun: true,
        action: 'batch_create',
        count: prepared.length,
        chunks: Math.ceil(prepared.length / BITABLE_BATCH_CHUNK_SIZE),
        preview: prepared.slice(0, 10).map((item) => ({ fields: item.internalFields })),
      };
    }

    if (this.runtimeBridge) {
      const fieldDefs = await this.schemaCache.getFields(cleanBase, cleanTable);
      const chunks = chunkArray(prepared, BITABLE_BATCH_CHUNK_SIZE);
      const succeeded: BatchSuccessItem[] = [];
      const failed: BatchFailedItem[] = [];
      let offset = 0;
      for (const chunk of chunks) {
        try {
          const created = await this.runtimeBridge.createRecords({
            baseToken: cleanBase,
            tableId: cleanTable,
            records: chunk.map((c) => c.internalFields),
            fields: fieldDefs,
          });
          for (let i = 0; i < chunk.length; i += 1) {
            succeeded.push({
              index: offset + i,
              ...(created[i]?.recordId ? { recordId: created[i]!.recordId } : {}),
              fields: chunk[i]!.publicFields,
            });
          }
        } catch (err) {
          if (err instanceof AuthExpiredError) throw err;
          const message = err instanceof Error ? err.message : String(err);
          const code = err instanceof PlarkError ? err.code : undefined;
          for (let i = 0; i < chunk.length; i += 1) {
            failed.push({
              index: offset + i,
              fields: chunk[i]!.publicFields,
              error: message,
              ...(code !== undefined ? { code } : {}),
            });
          }
        }
        offset += chunk.length;
      }
      return {
        action: 'batch_create',
        total: prepared.length,
        chunks: chunks.length,
        succeeded,
        failed,
        partialFailure: failed.length > 0,
      };
    }

    return this.executeChunkedBatch({
      baseToken: cleanBase,
      action: 'batch_create',
      items: prepared,
      buildPayload: (chunk) =>
        buildCreateRecordsChangeset({
          tableId: cleanTable,
          records: chunk.map((c) => ({ fields: c.internalFields })),
        }),
      toMeta: (item, index) => ({ index, fields: item.publicFields }),
    });
  }

  /** Batch-updates records in chunks of 100, aggregating results across all chunks. */
  async batchUpdate(
    baseToken: string,
    tableId: string,
    records: BatchUpdateInput[],
    opts?: { dryRun?: boolean },
  ): Promise<BatchMutationResult | RecordDryRunResult> {
    const cleanBase = requireNonEmpty(baseToken, 'baseToken');
    const cleanTable = requireNonEmpty(tableId, 'tableId');
    if (!Array.isArray(records) || records.length === 0) {
      throw new UsageError('Batch update requires a non-empty array of { recordId, fields } items.');
    }

    const prepared: Array<{
      recordId: string;
      publicFields: Record<string, unknown>;
      internalFields: Record<string, unknown>;
    }> = [];
    for (const raw of records) {
      const { recordId, fields } = normalizeUpdateItemInput(raw);
      const internalFields = await this.schemaCache.toInternalFields(cleanBase, cleanTable, fields);
      prepared.push({ recordId, publicFields: fields, internalFields });
    }

    if (opts?.dryRun) {
      return {
        dryRun: true,
        action: 'batch_update',
        count: prepared.length,
        chunks: Math.ceil(prepared.length / BITABLE_BATCH_CHUNK_SIZE),
        preview: prepared
          .slice(0, 10)
          .map((item) => ({ recordId: item.recordId, fields: item.internalFields })),
      };
    }

    if (this.runtimeBridge) {
      const fieldDefs = await this.schemaCache.getFields(cleanBase, cleanTable);
      const chunks = chunkArray(prepared, BITABLE_BATCH_CHUNK_SIZE);
      const succeeded: BatchSuccessItem[] = [];
      const failed: BatchFailedItem[] = [];
      let offset = 0;
      for (const chunk of chunks) {
        try {
          await this.runtimeBridge.updateRecords({
            baseToken: cleanBase,
            tableId: cleanTable,
            records: chunk.map((c) => ({ recordId: c.recordId, fields: c.internalFields })),
            fields: fieldDefs,
          });
          for (let i = 0; i < chunk.length; i += 1) {
            succeeded.push({
              index: offset + i,
              recordId: chunk[i]!.recordId,
              fields: chunk[i]!.publicFields,
            });
          }
        } catch (err) {
          if (err instanceof AuthExpiredError) throw err;
          const message = err instanceof Error ? err.message : String(err);
          const code = err instanceof PlarkError ? err.code : undefined;
          for (let i = 0; i < chunk.length; i += 1) {
            failed.push({
              index: offset + i,
              recordId: chunk[i]!.recordId,
              fields: chunk[i]!.publicFields,
              error: message,
              ...(code !== undefined ? { code } : {}),
            });
          }
        }
        offset += chunk.length;
      }
      return {
        action: 'batch_update',
        total: prepared.length,
        chunks: chunks.length,
        succeeded,
        failed,
        partialFailure: failed.length > 0,
      };
    }

    return this.executeChunkedBatch({
      baseToken: cleanBase,
      action: 'batch_update',
      items: prepared,
      buildPayload: (chunk) =>
        buildUpdateRecordsChangeset({
          tableId: cleanTable,
          records: chunk.map((c) => ({ recordId: c.recordId, fields: c.internalFields })),
        }),
      toMeta: (item, index) => ({ index, recordId: item.recordId, fields: item.publicFields }),
    });
  }

  /** Batch-deletes records by ID in chunks of 100, aggregating results across all chunks. */
  async batchDelete(
    baseToken: string,
    tableId: string,
    recordIds: string[],
    opts?: { dryRun?: boolean },
  ): Promise<BatchMutationResult | RecordDryRunResult> {
    const cleanBase = requireNonEmpty(baseToken, 'baseToken');
    const cleanTable = requireNonEmpty(tableId, 'tableId');
    if (!Array.isArray(recordIds) || recordIds.length === 0) {
      throw new UsageError('Batch delete requires a non-empty array of record IDs.');
    }

    const cleanIds = recordIds.map((id) => {
      if (typeof id !== 'string' || !id.trim()) {
        throw new UsageError('Each record ID in batch delete must be a non-empty string.');
      }
      return id.trim();
    });

    if (opts?.dryRun) {
      return {
        dryRun: true,
        action: 'batch_delete',
        count: cleanIds.length,
        chunks: Math.ceil(cleanIds.length / BITABLE_BATCH_CHUNK_SIZE),
        preview: cleanIds.slice(0, 10).map((recordId) => ({ recordId })),
      };
    }

    if (this.runtimeBridge) {
      const chunks = chunkArray(cleanIds, BITABLE_BATCH_CHUNK_SIZE);
      const succeeded: BatchSuccessItem[] = [];
      const failed: BatchFailedItem[] = [];
      let offset = 0;
      for (const chunk of chunks) {
        try {
          await this.runtimeBridge.deleteRecords({
            baseToken: cleanBase,
            tableId: cleanTable,
            recordIds: chunk,
          });
          for (let i = 0; i < chunk.length; i += 1) {
            succeeded.push({ index: offset + i, recordId: chunk[i]! });
          }
        } catch (err) {
          if (err instanceof AuthExpiredError) throw err;
          const message = err instanceof Error ? err.message : String(err);
          const code = err instanceof PlarkError ? err.code : undefined;
          for (let i = 0; i < chunk.length; i += 1) {
            failed.push({
              index: offset + i,
              recordId: chunk[i]!,
              error: message,
              ...(code !== undefined ? { code } : {}),
            });
          }
        }
        offset += chunk.length;
      }
      return {
        action: 'batch_delete',
        total: cleanIds.length,
        chunks: chunks.length,
        succeeded,
        failed,
        partialFailure: failed.length > 0,
      };
    }

    return this.executeChunkedBatch({
      baseToken: cleanBase,
      action: 'batch_delete',
      items: cleanIds,
      buildPayload: (chunk) =>
        buildDeleteRecordsChangeset({
          tableId: cleanTable,
          recordIds: chunk,
        }),
      toMeta: (recordId, index) => ({ index, recordId }),
    });
  }

  /** Uploads a local file as a Lark Base attachment via `MediaService`. */
  async uploadAttachment(baseToken: string, filePath: string): Promise<BaseMediaUploadResult> {
    const cleanBase = requireNonEmpty(baseToken, 'baseToken');
    const cleanFile = requireNonEmpty(filePath, 'filePath');
    return this.mediaService.uploadForBase(cleanBase, cleanFile);
  }

  /** Downloads all attachments from `fieldName` on a Base record to `outPath`. */
  async downloadAttachments(
    baseToken: string,
    tableId: string,
    recordId: string,
    fieldName: string,
    outPath: string,
  ): Promise<DownloadAttachmentsResult> {
    const cleanBase = requireNonEmpty(baseToken, 'baseToken');
    const cleanTable = requireNonEmpty(tableId, 'tableId');
    const cleanRecord = requireNonEmpty(recordId, 'recordId');
    const cleanField = requireNonEmpty(fieldName, 'fieldName');
    const cleanOut = requireNonEmpty(outPath, 'outPath');

    const schemaFields = await this.schemaCache.getFields(cleanBase, cleanTable);
    const matchedField = schemaFields.find((f) => f.fieldName === cleanField);
    if (!matchedField) {
      throw new UsageError(`Unknown field "${cleanField}" in table "${cleanTable}".`, {
        fieldName: cleanField,
        tableId: cleanTable,
      });
    }

    const record = await this.getRecord(cleanBase, cleanTable, cleanRecord);
    const rawValue = record.fields[cleanField];
    if (!Array.isArray(rawValue) || rawValue.length === 0) {
      throw new NotFoundError(
        `No attachments found in field "${cleanField}" on record "${cleanRecord}".`,
        { baseToken: cleanBase, tableId: cleanTable, recordId: cleanRecord, fieldName: cleanField },
      );
    }

    const attachments = rawValue.map((entry, idx) => {
      if (!isPlainObject(entry)) {
        throw new PlarkError(
          `Invalid attachment entry at index ${idx} in field "${cleanField}".`,
          'BITABLE_API_ERROR',
          ExitCode.ERROR,
        );
      }
      const tokenRaw = entry.file_token ?? entry.fileToken ?? entry.token;
      if (typeof tokenRaw !== 'string' || !tokenRaw.trim()) {
        throw new PlarkError(
          `Attachment entry at index ${idx} is missing file_token.`,
          'BITABLE_API_ERROR',
          ExitCode.ERROR,
        );
      }
      const nameRaw = typeof entry.name === 'string' && entry.name.trim() ? entry.name.trim() : tokenRaw;
      return {
        fileToken: tokenRaw.trim(),
        name: path.basename(nameRaw),
      };
    });

    let outStat: Awaited<ReturnType<typeof fs.stat>> | undefined;
    try {
      outStat = await fs.stat(cleanOut);
    } catch {
      outStat = undefined;
    }

    const saveAsDir =
      Boolean(outStat?.isDirectory()) ||
      cleanOut.endsWith('/') ||
      cleanOut.endsWith(path.sep) ||
      attachments.length > 1;

    if (saveAsDir) {
      await fs.mkdir(cleanOut, { recursive: true });
    } else {
      await fs.mkdir(path.dirname(cleanOut), { recursive: true });
    }

    const files: DownloadedAttachmentItem[] = [];
    const usedPaths = new Set<string>();
    for (const att of attachments) {
      let destPath = saveAsDir ? path.join(cleanOut, att.name) : cleanOut;
      if (saveAsDir && usedPaths.has(destPath)) {
        const ext = path.extname(att.name);
        const stem = ext ? att.name.slice(0, -ext.length) : att.name;
        let counter = 1;
        while (usedPaths.has(destPath)) {
          destPath = path.join(cleanOut, `${stem}-${counter}${ext}`);
          counter += 1;
        }
      }
      usedPaths.add(destPath);

      const downloaded = await this.mediaService.downloadMedia(att.fileToken, destPath, {
        bitablePerm: {
          tableId: cleanTable,
          attachments: {
            [matchedField.fieldId]: {
              [cleanRecord]: [att.fileToken],
            },
          },
        },
      });
      files.push({
        fileToken: att.fileToken,
        name: att.name,
        path: downloaded.path,
        bytes: downloaded.bytes,
      });
    }

    return {
      baseToken: cleanBase,
      tableId: cleanTable,
      recordId: cleanRecord,
      fieldName: cleanField,
      files,
    };
  }
}
