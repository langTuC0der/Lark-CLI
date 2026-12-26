import * as zlib from 'node:zlib';
import { ExitCode, NotFoundError, PlarkError, UsageError } from '../core/errors.js';
import type { InternalApiClient } from '../transport/internal-api.js';

/** Bitable numeric field type codes used in clientvars `fieldMap`. */
export const BitableFieldType = {
  TEXT: 1,
  NUMBER: 2,
  SINGLE_SELECT: 3,
  MULTI_SELECT: 4,
  DATETIME: 5,
  CHECKBOX: 7,
  PERSON: 11,
  PHONE: 13,
  URL: 15,
  ATTACHMENT: 17,
  LINK: 18,
  LOOKUP: 19,
  FORMULA: 20,
  DUPLEX_LINK: 21,
  CREATED_TIME: 1001,
  MODIFIED_TIME: 1002,
  CREATED_USER: 1003,
  MODIFIED_USER: 1004,
  AUTO_NUMBER: 1005,
} as const;

/** Normalized field schema entry returned by `BaseSchemaCache`. */
export interface BaseFieldDef {
  fieldId: string;
  fieldName: string;
  type: number;
  fieldUIType?: string;
  isPrimary?: boolean;
  options?: Array<{ id: string; name: string }>;
}

interface RawFieldOption {
  id: string;
  name: string;
  color?: number;
}

interface RawFieldEntry {
  name: string;
  type: number;
  isPrimary?: boolean;
  fieldUIType?: string;
  property?: {
    options?: RawFieldOption[];
  };
}

interface ClientVarsTable {
  fieldMap?: Record<string, RawFieldEntry>;
}

interface ClientVarsResponse {
  code?: number;
  msg?: string;
  data?: {
    encoding?: number;
    table?: unknown;
  };
}

/**
 * Decodes a Bitable `clientvars` / `records` / `cells` payload blob.
 * Supports base64-encoded gzipped JSON, base64-encoded plain JSON, raw JSON strings, or already-parsed objects.
 */
export function decodeBitableBlob<T = unknown>(raw: unknown): T {
  if (typeof raw !== 'string') {
    return raw as T;
  }

  const trimmed = raw.trim();
  if (trimmed.startsWith('{') || trimmed.startsWith('[')) {
    try {
      return JSON.parse(trimmed) as T;
    } catch (err) {
      throw new PlarkError(
        `Failed to parse Bitable JSON payload: ${err instanceof Error ? err.message : String(err)}`,
        'BITABLE_DECODE_ERROR',
        ExitCode.ERROR,
      );
    }
  }

  const buf = Buffer.from(trimmed, 'base64');
  if (buf.length >= 2 && buf[0] === 0x1f && buf[1] === 0x8b) {
    try {
      const gunzipped = zlib.gunzipSync(buf).toString('utf8');
      return JSON.parse(gunzipped) as T;
    } catch (err) {
      throw new PlarkError(
        `Failed to gunzip and parse Bitable payload: ${err instanceof Error ? err.message : String(err)}`,
        'BITABLE_DECODE_ERROR',
        ExitCode.ERROR,
      );
    }
  }

  try {
    return JSON.parse(raw) as T;
  } catch {
    try {
      return JSON.parse(buf.toString('utf8')) as T;
    } catch (err) {
      throw new PlarkError(
        `Failed to decode Bitable blob: ${err instanceof Error ? err.message : String(err)}`,
        'BITABLE_DECODE_ERROR',
        ExitCode.ERROR,
      );
    }
  }
}

function normalizeTextToPublic(value: unknown): unknown {
  if (typeof value === 'string') {
    return value;
  }
  if (Array.isArray(value)) {
    return value
      .map((seg) => {
        if (typeof seg === 'string') {
          return seg;
        }
        if (seg && typeof seg === 'object' && 'text' in seg) {
          return String((seg as { text?: unknown }).text ?? '');
        }
        return '';
      })
      .join('');
  }
  return value;
}

function normalizeTextToInternal(field: BaseFieldDef, value: unknown): unknown {
  if (typeof value === 'string') {
    return [{ type: 'text', text: value }];
  }
  if (Array.isArray(value)) {
    return value;
  }
  throw new UsageError(`Field "${field.fieldName}" expects a string or text segment array.`);
}

function resolveOptionNameById(field: BaseFieldDef, optionId: unknown): unknown {
  if (typeof optionId !== 'string') {
    return optionId;
  }
  const match = field.options?.find((opt) => opt.id === optionId);
  return match ? match.name : optionId;
}

function resolveOptionIdByName(field: BaseFieldDef, optionName: unknown): string {
  if (typeof optionName !== 'string') {
    throw new UsageError(`Field "${field.fieldName}" expects option name string(s).`);
  }
  const match = field.options?.find((opt) => opt.name === optionName);
  if (!match) {
    const valid = (field.options ?? []).map((o) => o.name).join(', ');
    throw new UsageError(
      `Unknown option "${optionName}" for field "${field.fieldName}".${valid ? ` Valid options: ${valid}` : ''}`,
      { fieldName: field.fieldName, optionName },
    );
  }
  return match.id;
}

function toPublicValue(field: BaseFieldDef, value: unknown): unknown {
  if (value === null || value === undefined) {
    return value;
  }

  switch (field.type) {
    case BitableFieldType.TEXT:
      return normalizeTextToPublic(value);

    case BitableFieldType.NUMBER: {
      if (typeof value === 'number') {
        return value;
      }
      if (typeof value === 'string' && value.trim() !== '' && Number.isFinite(Number(value))) {
        return Number(value);
      }
      return value;
    }

    case BitableFieldType.SINGLE_SELECT:
      return resolveOptionNameById(field, value);

    case BitableFieldType.MULTI_SELECT:
      return Array.isArray(value)
        ? value.map((item) => resolveOptionNameById(field, item))
        : value;

    case BitableFieldType.DATETIME: {
      if (typeof value === 'number') {
        return value;
      }
      if (typeof value === 'string' && value.trim() !== '' && Number.isFinite(Number(value))) {
        return Number(value);
      }
      return value;
    }

    case BitableFieldType.CHECKBOX:
      return typeof value === 'boolean' ? value : Boolean(value);

    case BitableFieldType.URL: {
      if (typeof value === 'string') {
        return value;
      }
      if (value && typeof value === 'object' && 'link' in value) {
        const obj = value as { link?: unknown; text?: unknown };
        return {
          link: String(obj.link ?? ''),
          ...(obj.text !== undefined ? { text: String(obj.text) } : {}),
        };
      }
      return value;
    }

    case BitableFieldType.PERSON:
    case BitableFieldType.ATTACHMENT:
      return Array.isArray(value)
        ? value.map((item) => (item && typeof item === 'object' ? { ...(item as object) } : item))
        : value;

    case BitableFieldType.PHONE:
    case BitableFieldType.LINK:
    case BitableFieldType.LOOKUP:
    case BitableFieldType.FORMULA:
    case BitableFieldType.DUPLEX_LINK:
    case BitableFieldType.CREATED_TIME:
    case BitableFieldType.MODIFIED_TIME:
    case BitableFieldType.CREATED_USER:
    case BitableFieldType.MODIFIED_USER:
    case BitableFieldType.AUTO_NUMBER:
    default:
      return value;
  }
}

function toInternalValue(field: BaseFieldDef, value: unknown): unknown {
  if (value === null) {
    return null;
  }

  switch (field.type) {
    case BitableFieldType.TEXT:
      return normalizeTextToInternal(field, value);

    case BitableFieldType.NUMBER: {
      if (typeof value === 'number' && Number.isFinite(value)) {
        return value;
      }
      if (typeof value === 'string' && value.trim() !== '' && Number.isFinite(Number(value))) {
        return Number(value);
      }
      throw new UsageError(`Field "${field.fieldName}" expects a finite number.`);
    }

    case BitableFieldType.SINGLE_SELECT:
      return resolveOptionIdByName(field, value);

    case BitableFieldType.MULTI_SELECT: {
      if (!Array.isArray(value)) {
        throw new UsageError(`Field "${field.fieldName}" expects an array of option names.`);
      }
      return value.map((name) => resolveOptionIdByName(field, name));
    }

    case BitableFieldType.DATETIME: {
      if (typeof value === 'number' && Number.isFinite(value)) {
        return value;
      }
      if (value instanceof Date && Number.isFinite(value.getTime())) {
        return value.getTime();
      }
      if (typeof value === 'string') {
        const trimmed = value.trim();
        if (/^-?\d+$/.test(trimmed)) {
          return Number(trimmed);
        }
        const parsed = Date.parse(trimmed);
        if (Number.isFinite(parsed)) {
          return parsed;
        }
      }
      throw new UsageError(`Field "${field.fieldName}" expects a millisecond timestamp or valid date.`);
    }

    case BitableFieldType.CHECKBOX:
      if (typeof value === 'boolean') {
        return value;
      }
      throw new UsageError(`Field "${field.fieldName}" expects a boolean.`);

    case BitableFieldType.PERSON:
    case BitableFieldType.ATTACHMENT:
      if (!Array.isArray(value)) {
        throw new UsageError(`Field "${field.fieldName}" expects an array.`);
      }
      return value;

    case BitableFieldType.PHONE:
      if (typeof value === 'string') {
        return value;
      }
      throw new UsageError(`Field "${field.fieldName}" expects a phone string.`);

    case BitableFieldType.URL: {
      if (typeof value === 'string') {
        return { link: value, text: value };
      }
      if (value && typeof value === 'object' && typeof (value as { link?: unknown }).link === 'string') {
        const obj = value as { link: string; text?: unknown };
        return {
          link: obj.link,
          text: typeof obj.text === 'string' ? obj.text : obj.link,
        };
      }
      throw new UsageError(`Field "${field.fieldName}" expects a URL string or { link, text } object.`);
    }

    default:
      return value;
  }
}

/** Caches Lark Base table field schemas and maps records between public field names and internal IDs. */
export class BaseSchemaCache {
  private readonly cache = new Map<string, BaseFieldDef[]>();

  constructor(private readonly api: InternalApiClient) {}

  /** Invalidates cached schema for a specific table or all tables of a Base. */
  invalidate(baseToken: string, tableId?: string): void {
    const cleanBase = baseToken.trim();
    if (!cleanBase) {
      return;
    }
    if (tableId !== undefined) {
      this.cache.delete(`${cleanBase}:${tableId.trim()}`);
      return;
    }
    const prefix = `${cleanBase}:`;
    for (const key of this.cache.keys()) {
      if (key.startsWith(prefix)) {
        this.cache.delete(key);
      }
    }
  }

  /** Clears all cached Base table schemas. */
  clear(): void {
    this.cache.clear();
  }

  /** Fetches (or returns cached) field definitions for a Base table. */
  async getFields(baseToken: string, tableId: string, forceRefresh = false): Promise<BaseFieldDef[]> {
    const cleanBase = baseToken.trim();
    const cleanTable = tableId.trim();
    if (!cleanBase || !cleanTable) {
      throw new UsageError('Both baseToken and tableId are required.');
    }

    const cacheKey = `${cleanBase}:${cleanTable}`;
    if (!forceRefresh) {
      const cached = this.cache.get(cacheKey);
      if (cached) {
        return cached;
      }
    }

    const res = await this.api.request<ClientVarsResponse>({
      method: 'GET',
      path: `/space/api/v1/bitable/${encodeURIComponent(cleanBase)}/clientvars`,
      query: {
        tableID: cleanTable,
        needBase: false,
        recordLimit: 1,
        ondemandLimit: 1,
      },
    });

    if (res.data?.code === 3) {
      throw new NotFoundError(
        `Base "${cleanBase}" or table "${cleanTable}" was not found.`,
        { baseToken: cleanBase, tableId: cleanTable, code: res.data.code, msg: res.data.msg },
      );
    }

    if (res.data?.code !== 0) {
      throw new PlarkError(
        `Failed to fetch Base schema for ${cleanBase}/${cleanTable} (code: ${String(res.data?.code)}).`,
        'BITABLE_API_ERROR',
        ExitCode.ERROR,
        { baseToken: cleanBase, tableId: cleanTable, code: res.data?.code, msg: res.data?.msg },
      );
    }

    const rawTable = res.data?.data?.table;
    if (!rawTable) {
      throw new NotFoundError(
        `Table "${cleanTable}" metadata missing from clientvars response.`,
        { baseToken: cleanBase, tableId: cleanTable },
      );
    }

    const decodedTable = decodeBitableBlob<ClientVarsTable>(rawTable);
    const fieldMap = decodedTable?.fieldMap;
    if (!fieldMap || typeof fieldMap !== 'object') {
      throw new NotFoundError(
        `Table "${cleanTable}" fieldMap missing from decoded schema.`,
        { baseToken: cleanBase, tableId: cleanTable },
      );
    }

    const fields: BaseFieldDef[] = Object.entries(fieldMap).map(([fieldId, entry]) => ({
      fieldId,
      fieldName: entry.name,
      type: entry.type,
      ...(entry.fieldUIType !== undefined ? { fieldUIType: entry.fieldUIType } : {}),
      ...(entry.isPrimary !== undefined ? { isPrimary: entry.isPrimary } : {}),
      ...(entry.property?.options
        ? { options: entry.property.options.map((opt) => ({ id: opt.id, name: opt.name })) }
        : {}),
    }));

    this.cache.set(cacheKey, fields);
    return fields;
  }

  /** Converts a public `{ [fieldName]: value }` map into internal `{ [fieldId]: value }` format. */
  async toInternalFields(
    baseToken: string,
    tableId: string,
    namedFields: Record<string, unknown>,
  ): Promise<Record<string, unknown>> {
    const fields = await this.getFields(baseToken, tableId);
    const byName = new Map(fields.map((f) => [f.fieldName, f]));
    const internal: Record<string, unknown> = {};

    for (const [fieldName, value] of Object.entries(namedFields)) {
      if (value === undefined) {
        continue;
      }
      const field = byName.get(fieldName);
      if (!field) {
        throw new UsageError(`Unknown field "${fieldName}" in table "${tableId}".`, {
          fieldName,
          tableId,
        });
      }
      internal[field.fieldId] = toInternalValue(field, value);
    }

    return internal;
  }

  /** Converts an internal `{ [fieldId]: value }` map into normalized `{ [fieldName]: value }` format. */
  async toPublicFields(
    baseToken: string,
    tableId: string,
    internalFields: Record<string, unknown>,
  ): Promise<Record<string, unknown>> {
    const fields = await this.getFields(baseToken, tableId);
    const byId = new Map(fields.map((f) => [f.fieldId, f]));
    const pub: Record<string, unknown> = {};

    for (const [fieldId, value] of Object.entries(internalFields)) {
      const field = byId.get(fieldId);
      if (!field) {
        pub[fieldId] = value;
        continue;
      }
      pub[field.fieldName] = toPublicValue(field, value);
    }

    return pub;
  }
}
