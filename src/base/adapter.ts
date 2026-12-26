import { ExitCode, NotFoundError, PlarkError, UsageError } from '../core/errors.js';
import type { InternalApiClient } from '../transport/internal-api.js';
import {
  BaseEndpoints,
  buildClientVarsQuery,
  buildCopyAppPayload,
  buildCreateAppPayload,
  buildCreateFieldChangeset,
  buildCreateTableChangeset,
  buildCreateViewChangeset,
  buildDeleteFieldChangeset,
  buildDeleteTableChangeset,
  buildDeleteViewChangeset,
  buildSetViewVisibleFieldsChangeset,
  buildUpdateFieldChangeset,
  buildUpdateTableChangeset,
  buildUpdateViewChangeset,
  buildViewDetailsPayload,
  type BitableChangesetPayload,
} from './endpoints.js';
import { BaseSchemaCache, BitableFieldType, decodeBitableBlob, type BaseFieldDef } from './schema-cache.js';
import type { BitableRuntimeBridge } from './runtime-bridge.js';

export type BaseViewTypeName = 'grid' | 'kanban' | 'gallery' | 'gantt' | 'form' | 'calendar';

const VIEW_TYPE_NAME_TO_CODE: Record<BaseViewTypeName, number> = {
  grid: 1,
  kanban: 2,
  gallery: 3,
  gantt: 4,
  form: 5,
  calendar: 6,
};

const VIEW_TYPE_CODE_TO_NAME: Record<number, BaseViewTypeName> = {
  1: 'grid',
  2: 'kanban',
  3: 'gallery',
  4: 'gantt',
  5: 'form',
  6: 'calendar',
};

const FIELD_TYPE_NAME_TO_CODE: Record<string, number> = {
  text: BitableFieldType.TEXT,
  number: BitableFieldType.NUMBER,
  single_select: BitableFieldType.SINGLE_SELECT,
  singleselect: BitableFieldType.SINGLE_SELECT,
  multi_select: BitableFieldType.MULTI_SELECT,
  multiselect: BitableFieldType.MULTI_SELECT,
  datetime: BitableFieldType.DATETIME,
  date: BitableFieldType.DATETIME,
  checkbox: BitableFieldType.CHECKBOX,
  person: BitableFieldType.PERSON,
  user: BitableFieldType.PERSON,
  phone: BitableFieldType.PHONE,
  url: BitableFieldType.URL,
  attachment: BitableFieldType.ATTACHMENT,
  link: BitableFieldType.LINK,
  single_link: BitableFieldType.LINK,
  singlelink: BitableFieldType.LINK,
  lookup: BitableFieldType.LOOKUP,
  formula: BitableFieldType.FORMULA,
  duplex_link: BitableFieldType.DUPLEX_LINK,
  duplexlink: BitableFieldType.DUPLEX_LINK,
  created_time: BitableFieldType.CREATED_TIME,
  createdtime: BitableFieldType.CREATED_TIME,
  modified_time: BitableFieldType.MODIFIED_TIME,
  modifiedtime: BitableFieldType.MODIFIED_TIME,
  created_user: BitableFieldType.CREATED_USER,
  createduser: BitableFieldType.CREATED_USER,
  modified_user: BitableFieldType.MODIFIED_USER,
  modifieduser: BitableFieldType.MODIFIED_USER,
  auto_number: BitableFieldType.AUTO_NUMBER,
  autonumber: BitableFieldType.AUTO_NUMBER,
  rating: 22,
  progress: 23,
  currency: 24,
};

interface RawClientVarsBase {
  id?: string;
  token?: string;
  name?: string;
  rev?: number;
  timezone?: string;
  blocks?: string[];
  blockInfos?: Record<string, { id?: string; name?: string }>;
  trashBlockMap?: Record<string, boolean>;
  trashTableMap?: Record<string, boolean>;
  baseRoleMap?: Record<string, RawBaseRole>;
}

interface RawBaseRole {
  roleId?: string;
  name?: string;
  createdTime?: number;
  updatedTime?: number;
  members?: Array<Record<string, unknown>> | null;
  tableRoleMap?: Record<string, { tableId?: string; perm?: number }>;
}

interface RawViewEntry {
  id?: string;
  name?: string;
  type?: number | string;
  isPrivate?: boolean;
  owner?: string;
  property?: {
    fields?: string[];
    colInfos?: Record<string, { width?: number | null; hidden?: boolean }>;
    sortInfo?: unknown[];
    filterInfo?: unknown;
    group?: unknown[];
  };
}

interface RawClientVarsTable {
  meta?: {
    id?: string;
    rev?: number;
    recordsNum?: number;
  };
  recordCount?: number;
  fieldMap?: Record<string, { name: string; type: number }>;
  views?: string[];
  viewMap?: Record<string, RawViewEntry>;
}

interface BitableEnvelope<T = Record<string, unknown>> {
  code?: number;
  msg?: string;
  message?: string;
  data?: T;
}

export interface BaseTableSummary {
  tableId: string;
  name: string;
}

export interface BaseAppInfo {
  id?: string;
  token: string;
  name: string;
  rev?: number;
  timezone?: string;
  tables: BaseTableSummary[];
  roleCount: number;
}

export interface CreateAppResult {
  token: string;
  name: string;
  type: number;
  url?: string;
}

export interface CopyAppResult {
  sourceToken: string;
  token: string;
  name: string;
  url?: string;
}

export interface DryRunPreview {
  dryRun: true;
  action: string;
  target: Record<string, unknown>;
}

export interface BaseViewInfo {
  viewId: string;
  name: string;
  type: string;
  typeCode?: number;
  isPrivate?: boolean;
}

export interface BaseViewDetail extends BaseViewInfo {
  visibleFields: string[];
  visibleFieldIds: string[];
  property?: Record<string, unknown>;
}

export interface BaseFormInfo {
  formId: string;
  viewId: string;
  name: string;
  type: 'form';
  typeCode: 5;
  isPrivate?: boolean;
}

export interface BaseFormDetail extends BaseFormInfo {
  visibleFields: string[];
  visibleFieldIds: string[];
  property?: Record<string, unknown>;
}

export interface BaseRoleInfo {
  roleId: string;
  name: string;
  memberCount: number;
  members: Array<Record<string, unknown>>;
  tablePermissions: Array<{ tableId: string; perm: number }>;
  createdTime?: number;
  updatedTime?: number;
}

function requireNonEmpty(value: string, label: string): string {
  const trimmed = value?.trim();
  if (!trimmed) {
    throw new UsageError(`${label} is required.`);
  }
  return trimmed;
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

function normalizeViewType(rawType: string | number): { type: BaseViewTypeName; typeCode: number } {
  if (typeof rawType === 'number') {
    const mapped = VIEW_TYPE_CODE_TO_NAME[rawType];
    if (!mapped) {
      throw new UsageError(`Unsupported view type code: ${rawType}.`);
    }
    return { type: mapped, typeCode: rawType };
  }
  const normalized = rawType.trim().toLowerCase();
  if (/^\d+$/.test(normalized)) {
    return normalizeViewType(Number(normalized));
  }
  const code = VIEW_TYPE_NAME_TO_CODE[normalized as BaseViewTypeName];
  if (!code) {
    throw new UsageError(
      `Unsupported view type "${rawType}". Expected one of: ${Object.keys(VIEW_TYPE_NAME_TO_CODE).join(', ')}.`,
    );
  }
  return { type: normalized as BaseViewTypeName, typeCode: code };
}

function resolveViewTypeLabel(rawType: number | string | undefined): {
  type: string;
  typeCode?: number;
} {
  if (typeof rawType === 'number') {
    return {
      type: VIEW_TYPE_CODE_TO_NAME[rawType] ?? String(rawType),
      typeCode: rawType,
    };
  }
  if (typeof rawType === 'string') {
    const lower = rawType.trim().toLowerCase();
    const code = VIEW_TYPE_NAME_TO_CODE[lower as BaseViewTypeName];
    return {
      type: lower || 'unknown',
      ...(code !== undefined ? { typeCode: code } : {}),
    };
  }
  return { type: 'unknown' };
}

function normalizeFieldType(rawType: unknown): number {
  if (typeof rawType === 'number' && Number.isInteger(rawType) && rawType > 0) {
    return rawType;
  }
  if (typeof rawType === 'string') {
    const trimmed = rawType.trim();
    if (/^\d+$/.test(trimmed)) {
      return Number(trimmed);
    }
    const normalized = trimmed.toLowerCase().replace(/[\s-]+/g, '_');
    const code = FIELD_TYPE_NAME_TO_CODE[normalized];
    if (code !== undefined) {
      return code;
    }
  }
  throw new UsageError(`Unsupported or missing field type: ${String(rawType)}.`);
}

function normalizeFieldSpec(spec: Record<string, unknown>, requireNameAndType: boolean): Record<string, unknown> {
  const normalized: Record<string, unknown> = { ...spec };
  const rawName = spec.name ?? spec.field_name ?? spec.fieldName;
  if (rawName !== undefined) {
    if (typeof rawName !== 'string' || !rawName.trim()) {
      throw new UsageError('Field name must be a non-empty string.');
    }
    normalized.name = rawName.trim();
    delete normalized.field_name;
    delete normalized.fieldName;
  } else if (requireNameAndType) {
    throw new UsageError('Field spec must include a non-empty "name".');
  }

  if (spec.type !== undefined) {
    normalized.type = normalizeFieldType(spec.type);
  } else if (requireNameAndType) {
    throw new UsageError('Field spec must include "type".');
  }

  if (!requireNameAndType && Object.keys(normalized).length === 0) {
    throw new UsageError('Field update spec cannot be empty.');
  }

  return normalized;
}

function extractActiveTables(base: RawClientVarsBase): BaseTableSummary[] {
  const trashed = new Set([
    ...Object.keys(base.trashTableMap ?? {}).filter((id) => base.trashTableMap?.[id]),
    ...Object.keys(base.trashBlockMap ?? {}).filter((id) => base.trashBlockMap?.[id]),
  ]);

  const orderedIds = Array.isArray(base.blocks)
    ? base.blocks
    : Object.keys(base.blockInfos ?? {});

  return orderedIds
    .filter((id) => !trashed.has(id))
    .map((tableId) => ({
      tableId,
      name: base.blockInfos?.[tableId]?.name ?? '',
    }));
}

function isFormView(raw: RawViewEntry): boolean {
  return raw.type === 5 || (typeof raw.type === 'string' && raw.type.trim().toLowerCase() === 'form');
}

/** Adapter for Lark Base metadata operations (apps, tables, fields, views, forms, and roles). */
export class BaseAdapter {
  private readonly schemaCache: BaseSchemaCache;

  constructor(
    private readonly api: InternalApiClient,
    schemaCache?: BaseSchemaCache,
    private readonly runtimeBridge?: BitableRuntimeBridge,
  ) {
    this.schemaCache = schemaCache ?? new BaseSchemaCache(api);
  }

  private async fetchClientVars(
    baseToken: string,
    tableId?: string,
  ): Promise<{ base: RawClientVarsBase; table?: RawClientVarsTable }> {
    const cleanBase = requireNonEmpty(baseToken, 'baseToken');
    const cleanTable = tableId !== undefined ? requireNonEmpty(tableId, 'tableId') : undefined;

    const res = await this.api.request<BitableEnvelope<{ base?: unknown; table?: unknown }>>({
      method: 'GET',
      path: BaseEndpoints.clientVars(cleanBase),
      query: buildClientVarsQuery(cleanTable),
    });

    assertBitableOk(res.data, `Base clientvars lookup for "${cleanBase}"`, {
      baseToken: cleanBase,
      ...(cleanTable ? { tableId: cleanTable } : {}),
    });

    const rawBase = res.data?.data?.base;
    if (!rawBase) {
      throw new NotFoundError(`Base "${cleanBase}" metadata missing from clientvars response.`, {
        baseToken: cleanBase,
      });
    }

    const base = decodeBitableBlob<RawClientVarsBase>(rawBase);
    const rawTable = res.data?.data?.table;
    const table = rawTable ? decodeBitableBlob<RawClientVarsTable>(rawTable) : undefined;

    if (cleanTable && !table) {
      throw new NotFoundError(`Table "${cleanTable}" metadata missing from clientvars response.`, {
        baseToken: cleanBase,
        tableId: cleanTable,
      });
    }

    return { base, table };
  }

  private async submitChangeset(
    baseToken: string,
    payload: BitableChangesetPayload,
    actionLabel: string,
  ): Promise<Record<string, unknown>> {
    const res = await this.api.request<BitableEnvelope<Record<string, unknown>>>({
      method: 'POST',
      path: BaseEndpoints.changeset(baseToken),
      body: payload,
    });
    assertBitableOk(res.data, actionLabel, { baseToken });
    return res.data?.data ?? {};
  }

  private async invalidateSchemaCache(baseToken: string, tableId: string): Promise<void> {
    if (typeof this.schemaCache.invalidate === 'function') {
      this.schemaCache.invalidate(baseToken, tableId);
      return;
    }
    if (typeof this.schemaCache.clear === 'function') {
      this.schemaCache.clear();
      return;
    }
    await this.schemaCache.getFields(baseToken, tableId, true);
  }

  /** Fetches Base app metadata, active tables, and role count. */
  async getApp(baseToken: string): Promise<BaseAppInfo> {
    const cleanBase = requireNonEmpty(baseToken, 'baseToken');
    const { base } = await this.fetchClientVars(cleanBase);
    return {
      ...(base.id !== undefined ? { id: base.id } : {}),
      token: base.token ?? cleanBase,
      name: base.name ?? '',
      ...(base.rev !== undefined ? { rev: base.rev } : {}),
      ...(base.timezone !== undefined ? { timezone: base.timezone } : {}),
      tables: extractActiveTables(base),
      roleCount: Object.keys(base.baseRoleMap ?? {}).length,
    };
  }

  /** Creates a new Lark Base app via Explorer create_obj API. */
  async createApp(opts: { name: string; folderToken?: string }): Promise<CreateAppResult> {
    const name = requireNonEmpty(opts.name, 'App name');
    const res = await this.api.request<
      BitableEnvelope<{ token?: string; obj_token?: string; name?: string; url?: string }>
    >({
      method: 'POST',
      path: BaseEndpoints.createApp(),
      body: buildCreateAppPayload({ name, folderToken: opts.folderToken }),
    });
    assertBitableOk(res.data, 'Create Base app');
    const data = res.data?.data ?? {};
    const token = data.token ?? data.obj_token;
    if (!token) {
      throw new PlarkError('Create Base app response missing token.', 'BITABLE_API_ERROR', ExitCode.ERROR);
    }
    return {
      token,
      name: data.name ?? name,
      type: 8,
      ...(data.url ? { url: data.url } : {}),
    };
  }

  /** Copies an existing Lark Base app. */
  async copyApp(
    baseToken: string,
    opts: { name: string; folderToken?: string },
  ): Promise<CopyAppResult> {
    const cleanBase = requireNonEmpty(baseToken, 'baseToken');
    const name = requireNonEmpty(opts.name, 'App name');
    const res = await this.api.request<
      BitableEnvelope<{ token?: string; obj_token?: string; name?: string; url?: string }>
    >({
      method: 'POST',
      path: BaseEndpoints.copyApp(),
      body: buildCopyAppPayload({ token: cleanBase, name, folderToken: opts.folderToken }),
    });
    assertBitableOk(res.data, `Copy Base app "${cleanBase}"`, { baseToken: cleanBase });
    const data = res.data?.data ?? {};
    const token = data.token ?? data.obj_token;
    if (!token) {
      throw new PlarkError('Copy Base app response missing token.', 'BITABLE_API_ERROR', ExitCode.ERROR);
    }
    return {
      sourceToken: cleanBase,
      token,
      name: data.name ?? name,
      ...(data.url ? { url: data.url } : {}),
    };
  }

  /** Lists non-trashed tables in a Base. */
  async listTables(baseToken: string): Promise<BaseTableSummary[]> {
    const { base } = await this.fetchClientVars(baseToken);
    return extractActiveTables(base);
  }

  /** Creates a new table in a Base, optionally pre-populating field definitions. */
  async createTable(
    baseToken: string,
    opts: { name: string; fields?: Array<Record<string, unknown>> },
  ): Promise<Record<string, unknown>> {
    const cleanBase = requireNonEmpty(baseToken, 'baseToken');
    const name = requireNonEmpty(opts.name, 'Table name');
    const normalizedFields = opts.fields?.map((f) => normalizeFieldSpec(f, true));
    if (this.runtimeBridge?.createTable) {
      const created = await this.runtimeBridge.createTable({ baseToken: cleanBase, name });
      return {
        action: 'create_table',
        baseToken: cleanBase,
        name,
        ...(created.tableId !== undefined ? { tableId: created.tableId } : {}),
      };
    }
    const { base } = await this.fetchClientVars(cleanBase);
    const data = await this.submitChangeset(
      cleanBase,
      buildCreateTableChangeset({ name, fields: normalizedFields, baseRev: base.rev }),
      `Create table "${name}"`,
    );
    return {
      action: 'create_table',
      baseToken: cleanBase,
      name,
      ...(data.tableId !== undefined ? { tableId: data.tableId } : {}),
      ...(data.rev !== undefined ? { rev: data.rev } : {}),
    };
  }

  /** Renames/updates an existing table in a Base. */
  async updateTable(
    baseToken: string,
    tableId: string,
    opts: { name: string },
  ): Promise<Record<string, unknown>> {
    const cleanBase = requireNonEmpty(baseToken, 'baseToken');
    const cleanTable = requireNonEmpty(tableId, 'tableId');
    const name = requireNonEmpty(opts.name, 'Table name');
    const { base } = await this.fetchClientVars(cleanBase);
    const active = extractActiveTables(base);
    if (!active.some((t) => t.tableId === cleanTable)) {
      throw new NotFoundError(`Table "${cleanTable}" was not found in Base "${cleanBase}".`, {
        baseToken: cleanBase,
        tableId: cleanTable,
      });
    }
    if (this.runtimeBridge?.updateTable) {
      await this.runtimeBridge.updateTable({ baseToken: cleanBase, tableId: cleanTable, name });
      return { action: 'update_table', baseToken: cleanBase, tableId: cleanTable, name };
    }
    const data = await this.submitChangeset(
      cleanBase,
      buildUpdateTableChangeset({ tableId: cleanTable, name, baseRev: base.rev }),
      `Update table "${cleanTable}"`,
    );
    return {
      action: 'update_table',
      baseToken: cleanBase,
      tableId: cleanTable,
      name,
      ...(data.rev !== undefined ? { rev: data.rev } : {}),
    };
  }

  /** Deletes a table, or returns a dry-run preview without executing write calls. */
  async deleteTable(
    baseToken: string,
    tableId: string,
    opts?: { dryRun?: boolean },
  ): Promise<Record<string, unknown> | DryRunPreview> {
    const cleanBase = requireNonEmpty(baseToken, 'baseToken');
    const cleanTable = requireNonEmpty(tableId, 'tableId');
    if (opts?.dryRun) {
      return {
        dryRun: true,
        action: 'delete_table',
        target: { baseToken: cleanBase, tableId: cleanTable },
      };
    }
    if (this.runtimeBridge?.deleteTable) {
      await this.runtimeBridge.deleteTable({ baseToken: cleanBase, tableId: cleanTable });
      await this.invalidateSchemaCache(cleanBase, cleanTable);
      return { action: 'delete_table', baseToken: cleanBase, tableId: cleanTable, deleted: true };
    }
    const data = await this.submitChangeset(
      cleanBase,
      buildDeleteTableChangeset({ tableId: cleanTable }),
      `Delete table "${cleanTable}"`,
    );
    await this.invalidateSchemaCache(cleanBase, cleanTable);
    return {
      action: 'delete_table',
      baseToken: cleanBase,
      tableId: cleanTable,
      deleted: true,
      ...(data.rev !== undefined ? { rev: data.rev } : {}),
    };
  }

  /** Lists field definitions for a Base table via `BaseSchemaCache`. */
  async listFields(baseToken: string, tableId: string): Promise<BaseFieldDef[]> {
    return this.schemaCache.getFields(baseToken, tableId);
  }

  /** Creates a field in a Base table and invalidates `BaseSchemaCache`. */
  async createField(
    baseToken: string,
    tableId: string,
    spec: Record<string, unknown>,
  ): Promise<Record<string, unknown>> {
    const cleanBase = requireNonEmpty(baseToken, 'baseToken');
    const cleanTable = requireNonEmpty(tableId, 'tableId');
    const field = normalizeFieldSpec(spec, true);
    if (this.runtimeBridge?.createField) {
      const created = await this.runtimeBridge.createField({
        baseToken: cleanBase,
        tableId: cleanTable,
        data: field,
      });
      await this.invalidateSchemaCache(cleanBase, cleanTable);
      return {
        action: 'create_field',
        baseToken: cleanBase,
        tableId: cleanTable,
        fieldName: field.name,
        type: field.type,
        ...(created.fieldId !== undefined ? { fieldId: created.fieldId } : {}),
      };
    }
    const data = await this.submitChangeset(
      cleanBase,
      buildCreateFieldChangeset({ tableId: cleanTable, field }),
      `Create field "${String(field.name)}"`,
    );
    await this.invalidateSchemaCache(cleanBase, cleanTable);
    return {
      action: 'create_field',
      baseToken: cleanBase,
      tableId: cleanTable,
      fieldName: field.name,
      type: field.type,
      ...(data.fieldId !== undefined ? { fieldId: data.fieldId } : {}),
      ...(data.rev !== undefined ? { rev: data.rev } : {}),
    };
  }

  /** Updates a field in a Base table and invalidates `BaseSchemaCache`. */
  async updateField(
    baseToken: string,
    tableId: string,
    fieldId: string,
    spec: Record<string, unknown>,
  ): Promise<Record<string, unknown>> {
    const cleanBase = requireNonEmpty(baseToken, 'baseToken');
    const cleanTable = requireNonEmpty(tableId, 'tableId');
    const cleanField = requireNonEmpty(fieldId, 'fieldId');
    const field = normalizeFieldSpec(spec, false);
    if (this.runtimeBridge?.updateField) {
      await this.runtimeBridge.updateField({
        baseToken: cleanBase,
        tableId: cleanTable,
        fieldId: cleanField,
        data: field,
      });
      await this.invalidateSchemaCache(cleanBase, cleanTable);
      return {
        action: 'update_field',
        baseToken: cleanBase,
        tableId: cleanTable,
        fieldId: cleanField,
        ...(field.name !== undefined ? { fieldName: field.name } : {}),
      };
    }
    const data = await this.submitChangeset(
      cleanBase,
      buildUpdateFieldChangeset({ tableId: cleanTable, fieldId: cleanField, field }),
      `Update field "${cleanField}"`,
    );
    await this.invalidateSchemaCache(cleanBase, cleanTable);
    return {
      action: 'update_field',
      baseToken: cleanBase,
      tableId: cleanTable,
      fieldId: cleanField,
      ...(field.name !== undefined ? { fieldName: field.name } : {}),
      ...(data.rev !== undefined ? { rev: data.rev } : {}),
    };
  }

  /** Deletes a field from a Base table (invalidating cache), or returns a dry-run preview. */
  async deleteField(
    baseToken: string,
    tableId: string,
    fieldId: string,
    opts?: { dryRun?: boolean },
  ): Promise<Record<string, unknown> | DryRunPreview> {
    const cleanBase = requireNonEmpty(baseToken, 'baseToken');
    const cleanTable = requireNonEmpty(tableId, 'tableId');
    const cleanField = requireNonEmpty(fieldId, 'fieldId');
    if (opts?.dryRun) {
      return {
        dryRun: true,
        action: 'delete_field',
        target: { baseToken: cleanBase, tableId: cleanTable, fieldId: cleanField },
      };
    }
    const data = await this.submitChangeset(
      cleanBase,
      buildDeleteFieldChangeset({ tableId: cleanTable, fieldId: cleanField }),
      `Delete field "${cleanField}"`,
    );
    await this.invalidateSchemaCache(cleanBase, cleanTable);
    return {
      action: 'delete_field',
      baseToken: cleanBase,
      tableId: cleanTable,
      fieldId: cleanField,
      deleted: true,
      ...(data.rev !== undefined ? { rev: data.rev } : {}),
    };
  }

  private async fetchHydratedView(
    cleanBase: string,
    cleanTable: string,
    cleanView: string,
  ): Promise<{ rawView: RawViewEntry; table: RawClientVarsTable }> {
    const { table } = await this.fetchClientVars(cleanBase, cleanTable);
    const viewMap = table?.viewMap ?? {};
    let rawView = viewMap[cleanView];

    if (!rawView) {
      throw new NotFoundError(`View "${cleanView}" was not found in table "${cleanTable}".`, {
        baseToken: cleanBase,
        tableId: cleanTable,
        viewId: cleanView,
      });
    }

    if (!rawView.property) {
      const res = await this.api.request<
        BitableEnvelope<{ gzipViews?: unknown; views?: unknown }>
      >({
        method: 'POST',
        path: BaseEndpoints.viewDetails(),
        body: buildViewDetailsPayload({
          token: cleanBase,
          tableId: cleanTable,
          tableRev: table?.meta?.rev ?? 0,
          viewIdList: [cleanView],
        }),
      });
      assertBitableOk(res.data, `Fetch view details for "${cleanView}"`, {
        baseToken: cleanBase,
        tableId: cleanTable,
        viewId: cleanView,
      });
      const rawPayload = res.data?.data?.gzipViews ?? res.data?.data?.views;
      if (rawPayload) {
        const decodedViews = decodeBitableBlob<Record<string, RawViewEntry>>(rawPayload);
        if (decodedViews?.[cleanView]) {
          rawView = { ...rawView, ...decodedViews[cleanView] };
        }
      }
    }

    return { rawView, table: table! };
  }

  private buildViewDetail(rawView: RawViewEntry, table: RawClientVarsTable, viewId: string): BaseViewDetail {
    const { type, typeCode } = resolveViewTypeLabel(rawView.type);
    const fieldMap = table.fieldMap ?? {};
    const orderedIds = rawView.property?.fields ?? Object.keys(fieldMap);
    const colInfos = rawView.property?.colInfos ?? {};
    const visibleFieldIds = orderedIds.filter((fid) => colInfos[fid]?.hidden !== true);
    const visibleFields = visibleFieldIds.map((fid) => fieldMap[fid]?.name ?? fid);

    return {
      viewId: rawView.id ?? viewId,
      name: rawView.name ?? '',
      type,
      ...(typeCode !== undefined ? { typeCode } : {}),
      ...(rawView.isPrivate !== undefined ? { isPrivate: rawView.isPrivate } : {}),
      visibleFields,
      visibleFieldIds,
      ...(rawView.property ? { property: rawView.property as Record<string, unknown> } : {}),
    };
  }

  /** Lists all views in a Base table. */
  async listViews(baseToken: string, tableId: string): Promise<BaseViewInfo[]> {
    const cleanBase = requireNonEmpty(baseToken, 'baseToken');
    const cleanTable = requireNonEmpty(tableId, 'tableId');
    const { table } = await this.fetchClientVars(cleanBase, cleanTable);
    const viewMap = table?.viewMap ?? {};
    const orderedIds = Array.isArray(table?.views)
      ? [...new Set([...table.views, ...Object.keys(viewMap)])]
      : Object.keys(viewMap);

    return orderedIds
      .filter((id) => Boolean(viewMap[id]))
      .map((viewId) => {
        const entry = viewMap[viewId]!;
        const { type, typeCode } = resolveViewTypeLabel(entry.type);
        return {
          viewId: entry.id ?? viewId,
          name: entry.name ?? '',
          type,
          ...(typeCode !== undefined ? { typeCode } : {}),
          ...(entry.isPrivate !== undefined ? { isPrivate: entry.isPrivate } : {}),
        };
      });
  }

  /** Fetches full details (including visible fields) for a view, hydrating lazy views via `/views/`. */
  async getView(baseToken: string, tableId: string, viewId: string): Promise<BaseViewDetail> {
    const cleanBase = requireNonEmpty(baseToken, 'baseToken');
    const cleanTable = requireNonEmpty(tableId, 'tableId');
    const cleanView = requireNonEmpty(viewId, 'viewId');
    const { rawView, table } = await this.fetchHydratedView(cleanBase, cleanTable, cleanView);
    return this.buildViewDetail(rawView, table, cleanView);
  }

  /** Creates a new view in a Base table. */
  async createView(
    baseToken: string,
    tableId: string,
    opts: { name: string; type: string | number },
  ): Promise<Record<string, unknown>> {
    const cleanBase = requireNonEmpty(baseToken, 'baseToken');
    const cleanTable = requireNonEmpty(tableId, 'tableId');
    const name = requireNonEmpty(opts.name, 'View name');
    const { type, typeCode } = normalizeViewType(opts.type);
    if (this.runtimeBridge?.createView) {
      const created = await this.runtimeBridge.createView({
        baseToken: cleanBase,
        tableId: cleanTable,
        name,
        type: typeCode,
      });
      return {
        action: 'create_view',
        baseToken: cleanBase,
        tableId: cleanTable,
        name,
        type,
        typeCode,
        ...(created.viewId !== undefined ? { viewId: created.viewId } : {}),
      };
    }
    const data = await this.submitChangeset(
      cleanBase,
      buildCreateViewChangeset({ tableId: cleanTable, name, type: typeCode }),
      `Create view "${name}"`,
    );
    return {
      action: 'create_view',
      baseToken: cleanBase,
      tableId: cleanTable,
      name,
      type,
      typeCode,
      ...(data.viewId !== undefined ? { viewId: data.viewId } : {}),
      ...(data.rev !== undefined ? { rev: data.rev } : {}),
    };
  }

  /** Updates properties of a view in a Base table. */
  async updateView(
    baseToken: string,
    tableId: string,
    viewId: string,
    spec: Record<string, unknown>,
  ): Promise<Record<string, unknown>> {
    const cleanBase = requireNonEmpty(baseToken, 'baseToken');
    const cleanTable = requireNonEmpty(tableId, 'tableId');
    const cleanView = requireNonEmpty(viewId, 'viewId');
    if (!spec || typeof spec !== 'object' || Array.isArray(spec) || Object.keys(spec).length === 0) {
      throw new UsageError('View update spec must be a non-empty JSON object.');
    }
    const data = await this.submitChangeset(
      cleanBase,
      buildUpdateViewChangeset({ tableId: cleanTable, viewId: cleanView, spec }),
      `Update view "${cleanView}"`,
    );
    return {
      action: 'update_view',
      baseToken: cleanBase,
      tableId: cleanTable,
      viewId: cleanView,
      ...(data.rev !== undefined ? { rev: data.rev } : {}),
    };
  }

  /** Sets visible fields on a view, accepting field names or field IDs. */
  async setViewVisibleFields(
    baseToken: string,
    tableId: string,
    viewId: string,
    visibleFields: string[],
  ): Promise<Record<string, unknown>> {
    const cleanBase = requireNonEmpty(baseToken, 'baseToken');
    const cleanTable = requireNonEmpty(tableId, 'tableId');
    const cleanView = requireNonEmpty(viewId, 'viewId');
    if (!Array.isArray(visibleFields) || visibleFields.some((f) => typeof f !== 'string' || !f.trim())) {
      throw new UsageError('visible_fields must be an array of non-empty field names or IDs.');
    }

    const tableFields = await this.schemaCache.getFields(cleanBase, cleanTable);
    const byName = new Map(tableFields.map((f) => [f.fieldName, f]));
    const byId = new Map(tableFields.map((f) => [f.fieldId, f]));

    const visibleFieldIds: string[] = [];
    const resolvedFieldNames: string[] = [];
    for (const entry of visibleFields) {
      const cleanEntry = entry.trim();
      const matched = byName.get(cleanEntry) ?? byId.get(cleanEntry);
      if (!matched) {
        throw new UsageError(`Unknown field "${cleanEntry}" in table "${cleanTable}".`, {
          field: cleanEntry,
          tableId: cleanTable,
        });
      }
      if (!visibleFieldIds.includes(matched.fieldId)) {
        visibleFieldIds.push(matched.fieldId);
        resolvedFieldNames.push(matched.fieldName);
      }
    }

    const visibleSet = new Set(visibleFieldIds);
    const colInfos: Record<string, { hidden: boolean }> = {};
    for (const field of tableFields) {
      colInfos[field.fieldId] = { hidden: !visibleSet.has(field.fieldId) };
    }

    const data = await this.submitChangeset(
      cleanBase,
      buildSetViewVisibleFieldsChangeset({
        tableId: cleanTable,
        viewId: cleanView,
        visibleFieldIds,
        colInfos,
      }),
      `Set visible fields on view "${cleanView}"`,
    );

    return {
      action: 'set_view_visible_fields',
      baseToken: cleanBase,
      tableId: cleanTable,
      viewId: cleanView,
      visibleFields: resolvedFieldNames,
      visibleFieldIds,
      ...(data.rev !== undefined ? { rev: data.rev } : {}),
    };
  }

  /** Deletes a view from a Base table, or returns a dry-run preview. */
  async deleteView(
    baseToken: string,
    tableId: string,
    viewId: string,
    opts?: { dryRun?: boolean },
  ): Promise<Record<string, unknown> | DryRunPreview> {
    const cleanBase = requireNonEmpty(baseToken, 'baseToken');
    const cleanTable = requireNonEmpty(tableId, 'tableId');
    const cleanView = requireNonEmpty(viewId, 'viewId');
    if (opts?.dryRun) {
      return {
        dryRun: true,
        action: 'delete_view',
        target: { baseToken: cleanBase, tableId: cleanTable, viewId: cleanView },
      };
    }
    const data = await this.submitChangeset(
      cleanBase,
      buildDeleteViewChangeset({ tableId: cleanTable, viewId: cleanView }),
      `Delete view "${cleanView}"`,
    );
    return {
      action: 'delete_view',
      baseToken: cleanBase,
      tableId: cleanTable,
      viewId: cleanView,
      deleted: true,
      ...(data.rev !== undefined ? { rev: data.rev } : {}),
    };
  }

  /** Lists form views (`type === 5` or `'form'`) in a Base table. */
  async listForms(baseToken: string, tableId: string): Promise<BaseFormInfo[]> {
    const views = await this.listViews(baseToken, tableId);
    return views
      .filter((v) => v.typeCode === 5 || v.type === 'form')
      .map((v) => ({
        formId: v.viewId,
        viewId: v.viewId,
        name: v.name,
        type: 'form',
        typeCode: 5,
        ...(v.isPrivate !== undefined ? { isPrivate: v.isPrivate } : {}),
      }));
  }

  /** Fetches details for a specific form view. */
  async getForm(baseToken: string, tableId: string, formId: string): Promise<BaseFormDetail> {
    const cleanBase = requireNonEmpty(baseToken, 'baseToken');
    const cleanTable = requireNonEmpty(tableId, 'tableId');
    const cleanForm = requireNonEmpty(formId, 'formId');
    const { rawView, table } = await this.fetchHydratedView(cleanBase, cleanTable, cleanForm);
    if (!isFormView(rawView)) {
      throw new NotFoundError(`Form "${cleanForm}" was not found in table "${cleanTable}".`, {
        baseToken: cleanBase,
        tableId: cleanTable,
        formId: cleanForm,
      });
    }
    const detail = this.buildViewDetail(rawView, table, cleanForm);
    return {
      formId: detail.viewId,
      viewId: detail.viewId,
      name: detail.name,
      type: 'form',
      typeCode: 5,
      ...(detail.isPrivate !== undefined ? { isPrivate: detail.isPrivate } : {}),
      visibleFields: detail.visibleFields,
      visibleFieldIds: detail.visibleFieldIds,
      ...(detail.property ? { property: detail.property } : {}),
    };
  }

  /** Lists custom/built-in roles defined on a Base (`baseRoleMap`). */
  async listRoles(baseToken: string): Promise<BaseRoleInfo[]> {
    const { base } = await this.fetchClientVars(baseToken);
    const roleMap = base.baseRoleMap ?? {};
    return Object.entries(roleMap).map(([key, role]) => {
      const members = Array.isArray(role.members) ? role.members : [];
      const tablePermissions = Object.entries(role.tableRoleMap ?? {}).map(([tblKey, tp]) => ({
        tableId: tp.tableId ?? tblKey,
        perm: tp.perm ?? 0,
      }));
      return {
        roleId: role.roleId ?? key,
        name: role.name ?? '',
        memberCount: members.length,
        members,
        tablePermissions,
        ...(role.createdTime !== undefined ? { createdTime: role.createdTime } : {}),
        ...(role.updatedTime !== undefined ? { updatedTime: role.updatedTime } : {}),
      };
    });
  }
}
