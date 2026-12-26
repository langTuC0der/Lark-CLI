import { describe, it, expect } from 'vitest';
import { ExitCode, UsageError } from '../../src/core/errors.js';
import type { BaseFieldDef } from '../../src/base/schema-cache.js';
import { translateFilterSort } from '../../src/base/filter-translator.js';

const FIELDS: BaseFieldDef[] = [
  { fieldId: 'fld_title', fieldName: 'Title', type: 1 },
  { fieldId: 'fld_score', fieldName: 'Score', type: 2 },
  {
    fieldId: 'fld_status',
    fieldName: 'Status',
    type: 3,
    options: [
      { id: 'opt_1', name: 'Done' },
      { id: 'opt_2', name: 'In Progress' },
      { id: 'opt_3', name: 'Todo' },
    ],
  },
  {
    fieldId: 'fld_tags',
    fieldName: 'Tags',
    type: 4,
    options: [
      { id: 'opt_a', name: 'Frontend' },
      { id: 'opt_b', name: 'Backend' },
    ],
  },
  { fieldId: 'fld_due', fieldName: 'Due Date', type: 5 },
  { fieldId: 'fld_done', fieldName: 'Approved', type: 7 },
];

const RECORDS: Array<Record<string, unknown>> = [
  {
    Title: 'Build parser',
    Score: 90,
    Status: 'Done',
    Tags: ['Backend'],
    'Due Date': 1735000000000,
    Approved: true,
  },
  {
    Title: 'Design UI',
    Score: 70,
    Status: 'In Progress',
    Tags: ['Frontend', 'Backend'],
    'Due Date': 1736000000000,
    Approved: false,
  },
  {
    Title: '',
    Score: null,
    Status: 'Todo',
    Tags: [],
    'Due Date': null,
    Approved: false,
  },
];

describe('translateFilterSort', () => {
  it('returns empty translation when spec is undefined or null', () => {
    expect(translateFilterSort(undefined, FIELDS)).toEqual({});
    expect(translateFilterSort(null, FIELDS)).toEqual({});
  });

  it('translates Open-Platform filter DSL to serverPayload with fieldId and optionId', () => {
    const res = translateFilterSort(
      {
        conjunction: 'and',
        conditions: [
          { field_name: 'Status', operator: 'is', value: ['Done'] },
          { field_name: 'Score', operator: 'isGreaterEqual', value: [80] },
        ],
        sort: [{ field_name: 'Score', desc: true }],
      },
      FIELDS,
    );

    expect(res.serverPayload).toEqual({
      filter: {
        conjunction: 'and',
        conditions: [
          {
            field_id: 'fld_status',
            field_name: 'Status',
            operator: 'is',
            value: ['opt_1'],
          },
          {
            field_id: 'fld_score',
            field_name: 'Score',
            operator: 'isGreaterEqual',
            value: [80],
          },
        ],
      },
      sort: [
        {
          field_id: 'fld_score',
          field_name: 'Score',
          desc: true,
        },
      ],
    });
    expect(typeof res.clientFilter).toBe('function');
    expect(typeof res.clientSort).toBe('function');
  });

  it('supports shorthand single-condition { field_name, operator, value }', () => {
    const { clientFilter } = translateFilterSort(
      { field_name: 'Status', operator: 'is', value: ['Done'] },
      FIELDS,
    );

    expect(RECORDS.filter(clientFilter!)).toEqual([RECORDS[0]]);
  });

  it('evaluates is, isNot, contains, doesNotContain, isEmpty, isNotEmpty accurately', () => {
    const isNotDone = translateFilterSort(
      { conditions: [{ field_name: 'Status', operator: 'isNot', value: ['Done'] }] },
      FIELDS,
    ).clientFilter!;
    expect(RECORDS.filter(isNotDone)).toEqual([RECORDS[1], RECORDS[2]]);

    const titleContainsDesign = translateFilterSort(
      { conditions: [{ field_name: 'Title', operator: 'contains', value: ['design'] }] },
      FIELDS,
    ).clientFilter!;
    expect(RECORDS.filter(titleContainsDesign)).toEqual([RECORDS[1]]);

    const tagsContainFrontend = translateFilterSort(
      { conditions: [{ field_name: 'Tags', operator: 'contains', value: ['Frontend'] }] },
      FIELDS,
    ).clientFilter!;
    expect(RECORDS.filter(tagsContainFrontend)).toEqual([RECORDS[1]]);

    const tagsNotBackend = translateFilterSort(
      { conditions: [{ field_name: 'Tags', operator: 'doesNotContain', value: ['Backend'] }] },
      FIELDS,
    ).clientFilter!;
    expect(RECORDS.filter(tagsNotBackend)).toEqual([RECORDS[2]]);

    const emptyTitle = translateFilterSort(
      { conditions: [{ field_name: 'Title', operator: 'isEmpty' }] },
      FIELDS,
    ).clientFilter!;
    expect(RECORDS.filter(emptyTitle)).toEqual([RECORDS[2]]);

    const emptyTags = translateFilterSort(
      { conditions: [{ field_name: 'Tags', operator: 'isEmpty' }] },
      FIELDS,
    ).clientFilter!;
    expect(RECORDS.filter(emptyTags)).toEqual([RECORDS[2]]);

    const nonEmptyScore = translateFilterSort(
      { conditions: [{ field_name: 'Score', operator: 'isNotEmpty' }] },
      FIELDS,
    ).clientFilter!;
    expect(RECORDS.filter(nonEmptyScore)).toEqual([RECORDS[0], RECORDS[1]]);
  });

  it('evaluates numeric and date comparisons: isGreater, isGreaterEqual, isLess, isLessEqual', () => {
    const gt70 = translateFilterSort(
      { conditions: [{ field_name: 'Score', operator: 'isGreater', value: [70] }] },
      FIELDS,
    ).clientFilter!;
    expect(RECORDS.filter(gt70)).toEqual([RECORDS[0]]);

    const gte70 = translateFilterSort(
      { conditions: [{ field_name: 'Score', operator: 'isGreaterEqual', value: [70] }] },
      FIELDS,
    ).clientFilter!;
    expect(RECORDS.filter(gte70)).toEqual([RECORDS[0], RECORDS[1]]);

    const lt90 = translateFilterSort(
      { conditions: [{ field_name: 'Score', operator: 'isLess', value: [90] }] },
      FIELDS,
    ).clientFilter!;
    expect(RECORDS.filter(lt90)).toEqual([RECORDS[1]]);

    const lte1735 = translateFilterSort(
      { conditions: [{ field_name: 'Due Date', operator: 'isLessEqual', value: [1735000000000] }] },
      FIELDS,
    ).clientFilter!;
    expect(RECORDS.filter(lte1735)).toEqual([RECORDS[0]]);
  });

  it('evaluates conjunction "or" vs "and" and also works with { recordId, fields } wrappers', () => {
    const orFilter = translateFilterSort(
      {
        conjunction: 'or',
        conditions: [
          { field_name: 'Status', operator: 'is', value: ['Done'] },
          { field_name: 'Approved', operator: 'is', value: [false] },
        ],
      },
      FIELDS,
    ).clientFilter!;
    expect(RECORDS.filter(orFilter)).toHaveLength(3);

    const wrapped = RECORDS.map((fields, i) => ({ recordId: `rec_${i}`, fields }));
    const andFilter = translateFilterSort(
      {
        conjunction: 'and',
        conditions: [
          { field_name: 'Status', operator: 'is', value: ['In Progress'] },
          { field_name: 'Approved', operator: 'is', value: [false] },
        ],
      },
      FIELDS,
    ).clientFilter!;
    expect(wrapped.filter(andFilter)).toEqual([wrapped[1]]);
  });

  it('sorts records cleanly with clientSort across multiple fields and null values last', () => {
    const items = [
      { Title: 'C', Score: 50, Approved: false },
      { Title: 'A', Score: null, Approved: true },
      { Title: 'B', Score: 90, Approved: true },
      { Title: 'D', Score: 90, Approved: false },
    ];

    const { clientSort } = translateFilterSort(
      {
        sort: [
          { field_name: 'Score', desc: true },
          { field_name: 'Title', desc: false },
        ],
      },
      FIELDS,
    );

    const sorted = [...items].sort(clientSort!);
    expect(sorted.map((r) => r.Title)).toEqual(['B', 'D', 'C', 'A']);
  });

  it('throws UsageError for unknown field_name in conditions or sort', () => {
    expect(() =>
      translateFilterSort(
        { conditions: [{ field_name: 'MissingField', operator: 'is', value: ['x'] }] },
        FIELDS,
      ),
    ).toThrowError(UsageError);

    try {
      translateFilterSort({ sort: [{ field_name: 'UnknownSortField', desc: false }] }, FIELDS);
      expect.unreachable('Should have thrown UsageError');
    } catch (err) {
      expect(err).toBeInstanceOf(UsageError);
      expect((err as UsageError).exitCode).toBe(ExitCode.USAGE);
    }
  });

  it('throws UsageError for invalid operator, conjunction, or missing required value', () => {
    expect(() =>
      translateFilterSort(
        { conjunction: 'xor', conditions: [{ field_name: 'Title', operator: 'is', value: ['a'] }] },
        FIELDS,
      ),
    ).toThrowError(UsageError);

    expect(() =>
      translateFilterSort(
        { conditions: [{ field_name: 'Title', operator: 'regexMatch', value: ['.*'] }] },
        FIELDS,
      ),
    ).toThrowError(UsageError);

    expect(() =>
      translateFilterSort(
        { conditions: [{ field_name: 'Title', operator: 'is' }] },
        FIELDS,
      ),
    ).toThrowError(UsageError);
  });
});
