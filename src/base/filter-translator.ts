import { UsageError } from '../core/errors.js';
import { BitableFieldType, type BaseFieldDef } from './schema-cache.js';

export type FilterConjunction = 'and' | 'or';

export type FilterOperator =
  | 'is'
  | 'isNot'
  | 'contains'
  | 'doesNotContain'
  | 'isEmpty'
  | 'isNotEmpty'
  | 'isGreater'
  | 'isGreaterEqual'
  | 'isLess'
  | 'isLessEqual';

export interface FilterCondition {
  field_name: string;
  operator: FilterOperator;
  value?: unknown[];
}

export interface FilterSortRule {
  field_name: string;
  desc?: boolean;
}

export interface FilterSortTranslation {
  serverPayload?: unknown;
  clientFilter?: (record: Record<string, unknown>) => boolean;
  clientSort?: (a: Record<string, unknown>, b: Record<string, unknown>) => number;
}

const VALID_OPERATORS = new Set<FilterOperator>([
  'is',
  'isNot',
  'contains',
  'doesNotContain',
  'isEmpty',
  'isNotEmpty',
  'isGreater',
  'isGreaterEqual',
  'isLess',
  'isLessEqual',
]);

const VALUE_OPTIONAL_OPERATORS = new Set<FilterOperator>(['isEmpty', 'isNotEmpty']);

interface NormalizedCondition {
  field: BaseFieldDef;
  operator: FilterOperator;
  values: unknown[];
}

interface NormalizedSortRule {
  field: BaseFieldDef;
  desc: boolean;
}

function isPlainObject(val: unknown): val is Record<string, unknown> {
  return Boolean(val) && typeof val === 'object' && !Array.isArray(val);
}

function parseCondition(raw: unknown, byName: Map<string, BaseFieldDef>): NormalizedCondition {
  if (!isPlainObject(raw)) {
    throw new UsageError('Each filter condition must be an object.');
  }

  const fieldName = raw.field_name;
  if (typeof fieldName !== 'string' || !fieldName.trim()) {
    throw new UsageError('Filter condition is missing a valid "field_name".');
  }

  const field = byName.get(fieldName);
  if (!field) {
    throw new UsageError(`Unknown field "${fieldName}" in filter condition.`, { fieldName });
  }

  const operator = raw.operator;
  if (typeof operator !== 'string' || !VALID_OPERATORS.has(operator as FilterOperator)) {
    throw new UsageError(`Unsupported filter operator "${String(operator)}".`, { operator });
  }
  const op = operator as FilterOperator;

  const rawValue = raw.value;
  const values =
    rawValue === undefined
      ? []
      : Array.isArray(rawValue)
        ? rawValue
        : [rawValue];

  if (!VALUE_OPTIONAL_OPERATORS.has(op) && values.length === 0) {
    throw new UsageError(
      `Filter operator "${op}" on field "${fieldName}" requires a non-empty "value" array.`,
      { fieldName, operator: op },
    );
  }

  return { field, operator: op, values };
}

function parseSortRules(rawSort: unknown, byName: Map<string, BaseFieldDef>): NormalizedSortRule[] {
  if (!Array.isArray(rawSort)) {
    throw new UsageError('"sort" must be an array of { field_name, desc? } objects.');
  }

  return rawSort.map((entry) => {
    if (!isPlainObject(entry) || typeof entry.field_name !== 'string' || !entry.field_name.trim()) {
      throw new UsageError('Each sort rule must be an object with a valid "field_name".');
    }
    const field = byName.get(entry.field_name);
    if (!field) {
      throw new UsageError(`Unknown field "${entry.field_name}" in sort rule.`, {
        fieldName: entry.field_name,
      });
    }
    return {
      field,
      desc: Boolean(entry.desc),
    };
  });
}

function translateOptionValues(field: BaseFieldDef, values: unknown[]): unknown[] {
  if (
    (field.type !== BitableFieldType.SINGLE_SELECT &&
      field.type !== BitableFieldType.MULTI_SELECT) ||
    !field.options
  ) {
    return values;
  }

  return values.map((v) => {
    if (typeof v !== 'string') {
      return v;
    }
    const opt = field.options?.find((o) => o.name === v);
    return opt ? opt.id : v;
  });
}

function readRecordField(record: Record<string, unknown>, fieldName: string): unknown {
  if (fieldName in record) {
    return record[fieldName];
  }
  const nested = record.fields;
  if (isPlainObject(nested)) {
    return nested[fieldName];
  }
  return undefined;
}

function isEmptyValue(val: unknown): boolean {
  if (val === null || val === undefined || val === '') {
    return true;
  }
  if (Array.isArray(val)) {
    return val.length === 0;
  }
  if (isPlainObject(val)) {
    if ('link' in val) {
      return !val.link;
    }
    return Object.keys(val).length === 0;
  }
  return false;
}

function extractScalarComparable(item: unknown): unknown {
  if (isPlainObject(item)) {
    if ('id' in item && item.id !== undefined) {
      return item.id;
    }
    if ('name' in item && item.name !== undefined) {
      return item.name;
    }
    if ('link' in item && item.link !== undefined) {
      return item.link;
    }
    if ('text' in item && item.text !== undefined) {
      return item.text;
    }
  }
  return item;
}

function scalarEquals(a: unknown, b: unknown): boolean {
  if (a === b) {
    return true;
  }
  if (typeof a === 'boolean' && typeof b === 'string') {
    return String(a) === b.toLowerCase();
  }
  if (typeof a === 'number' && typeof b === 'string' && b.trim() !== '') {
    return a === Number(b);
  }
  if (isPlainObject(a) && 'link' in a) {
    if (isPlainObject(b) && 'link' in b) {
      return a.link === b.link && (b.text === undefined || a.text === b.text);
    }
    return a.link === b || a.text === b;
  }
  return extractScalarComparable(a) === extractScalarComparable(b);
}

function matchesIs(val: unknown, values: unknown[]): boolean {
  if (val === null || val === undefined) {
    return values.length === 1 && values[0] === val;
  }

  if (Array.isArray(val)) {
    const targetList = values.length === 1 && Array.isArray(values[0]) ? values[0] : values;
    if (val.length !== targetList.length) {
      return false;
    }
    return targetList.every((target) => val.some((item) => scalarEquals(item, target)));
  }

  return scalarEquals(val, values[0]);
}

function matchesContains(val: unknown, values: unknown[]): boolean {
  if (val === null || val === undefined) {
    return false;
  }

  if (Array.isArray(val)) {
    return values.some((target) =>
      val.some((item) => {
        if (scalarEquals(item, target)) {
          return true;
        }
        if (isPlainObject(item) && typeof item.name === 'string' && typeof target === 'string') {
          return item.name.toLowerCase().includes(target.toLowerCase());
        }
        return false;
      }),
    );
  }

  if (isPlainObject(val) && ('link' in val || 'text' in val)) {
    const linkStr = typeof val.link === 'string' ? val.link.toLowerCase() : '';
    const textStr = typeof val.text === 'string' ? val.text.toLowerCase() : '';
    return values.some((target) => {
      const needle = String(target).toLowerCase();
      return linkStr.includes(needle) || textStr.includes(needle);
    });
  }

  const hay = String(val).toLowerCase();
  return values.some((target) => hay.includes(String(target).toLowerCase()));
}

function toComparableNumber(val: unknown, fieldType: number): number | null {
  if (typeof val === 'number' && Number.isFinite(val)) {
    return val;
  }
  if (typeof val === 'string' && val.trim() !== '') {
    const num = Number(val);
    if (Number.isFinite(num)) {
      return num;
    }
    if (fieldType === BitableFieldType.DATETIME) {
      const parsed = Date.parse(val);
      if (Number.isFinite(parsed)) {
        return parsed;
      }
    }
  }
  return null;
}

function compareOrder(a: unknown, b: unknown, fieldType: number): number | null {
  if (a === null || a === undefined || b === null || b === undefined) {
    return null;
  }

  const numA = toComparableNumber(a, fieldType);
  const numB = toComparableNumber(b, fieldType);
  if (numA !== null && numB !== null) {
    return numA - numB;
  }

  if (typeof a === 'string' && typeof b === 'string') {
    return a < b ? -1 : a > b ? 1 : 0;
  }

  return null;
}

function evaluateCondition(cond: NormalizedCondition, record: Record<string, unknown>): boolean {
  const val = readRecordField(record, cond.field.fieldName);
  const { operator, values } = cond;

  switch (operator) {
    case 'isEmpty':
      return isEmptyValue(val);
    case 'isNotEmpty':
      return !isEmptyValue(val);
    case 'is':
      return matchesIs(val, values);
    case 'isNot':
      return !matchesIs(val, values);
    case 'contains':
      return matchesContains(val, values);
    case 'doesNotContain':
      return !matchesContains(val, values);
    case 'isGreater': {
      const cmp = compareOrder(val, values[0], cond.field.type);
      return cmp !== null && cmp > 0;
    }
    case 'isGreaterEqual': {
      const cmp = compareOrder(val, values[0], cond.field.type);
      return cmp !== null && cmp >= 0;
    }
    case 'isLess': {
      const cmp = compareOrder(val, values[0], cond.field.type);
      return cmp !== null && cmp < 0;
    }
    case 'isLessEqual': {
      const cmp = compareOrder(val, values[0], cond.field.type);
      return cmp !== null && cmp <= 0;
    }
  }
}

function compareSortValues(a: unknown, b: unknown, fieldType: number): number {
  const ordered = compareOrder(a, b, fieldType);
  if (ordered !== null) {
    return ordered;
  }

  if (typeof a === 'boolean' && typeof b === 'boolean') {
    return (a ? 1 : 0) - (b ? 1 : 0);
  }

  if (Array.isArray(a) && Array.isArray(b)) {
    return a.map(extractScalarComparable).join(', ').localeCompare(b.map(extractScalarComparable).join(', '));
  }

  return String(extractScalarComparable(a)).localeCompare(String(extractScalarComparable(b)));
}

/**
 * Translates an Open-Platform filter/sort DSL spec into:
 * - `serverPayload` (field_id / option_id resolved payload),
 * - `clientFilter` (accurate predicate over public-field records), and
 * - `clientSort` (comparator over public-field records).
 */
export function translateFilterSort(spec: unknown, fields: BaseFieldDef[]): FilterSortTranslation {
  if (spec === undefined || spec === null) {
    return {};
  }
  if (!isPlainObject(spec)) {
    throw new UsageError('Filter/sort spec must be a JSON object.');
  }

  const byName = new Map(fields.map((f) => [f.fieldName, f]));

  const filterSource = isPlainObject(spec.filter) ? spec.filter : spec;
  const rawConjunction = filterSource.conjunction;
  if (rawConjunction !== undefined && rawConjunction !== 'and' && rawConjunction !== 'or') {
    throw new UsageError(`Invalid filter conjunction "${String(rawConjunction)}". Expected "and" or "or".`);
  }
  const conjunction: FilterConjunction = rawConjunction ?? 'and';

  let conditions: NormalizedCondition[] = [];
  if (filterSource.conditions !== undefined) {
    if (!Array.isArray(filterSource.conditions)) {
      throw new UsageError('"conditions" must be an array.');
    }
    conditions = filterSource.conditions.map((c) => parseCondition(c, byName));
  } else if ('field_name' in filterSource || 'operator' in filterSource) {
    conditions = [parseCondition(filterSource, byName)];
  }

  const sortRules =
    spec.sort !== undefined ? parseSortRules(spec.sort, byName) : [];

  if (conditions.length === 0 && sortRules.length === 0) {
    return {};
  }

  const serverPayload: Record<string, unknown> = {};
  if (conditions.length > 0) {
    serverPayload.filter = {
      conjunction,
      conditions: conditions.map((c) => ({
        field_id: c.field.fieldId,
        field_name: c.field.fieldName,
        operator: c.operator,
        ...(c.values.length > 0 ? { value: translateOptionValues(c.field, c.values) } : {}),
      })),
    };
  }
  if (sortRules.length > 0) {
    serverPayload.sort = sortRules.map((s) => ({
      field_id: s.field.fieldId,
      field_name: s.field.fieldName,
      desc: s.desc,
    }));
  }

  const result: FilterSortTranslation = { serverPayload };

  if (conditions.length > 0) {
    result.clientFilter = (record: Record<string, unknown>) =>
      conjunction === 'and'
        ? conditions.every((c) => evaluateCondition(c, record))
        : conditions.some((c) => evaluateCondition(c, record));
  }

  if (sortRules.length > 0) {
    result.clientSort = (a: Record<string, unknown>, b: Record<string, unknown>) => {
      for (const rule of sortRules) {
        const va = readRecordField(a, rule.field.fieldName);
        const vb = readRecordField(b, rule.field.fieldName);
        const emptyA = isEmptyValue(va);
        const emptyB = isEmptyValue(vb);
        if (emptyA && emptyB) {
          continue;
        }
        if (emptyA) {
          return 1;
        }
        if (emptyB) {
          return -1;
        }
        const cmp = compareSortValues(va, vb, rule.field.type);
        if (cmp !== 0) {
          return rule.desc ? -cmp : cmp;
        }
      }
      return 0;
    };
  }

  return result;
}
