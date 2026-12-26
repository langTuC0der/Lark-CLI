import * as zlib from 'node:zlib';
import { describe, it, expect, vi } from 'vitest';
import { ExitCode, NotFoundError, PlarkError, UsageError } from '../../src/core/errors.js';
import type { InternalApiClient } from '../../src/transport/internal-api.js';
import { BaseSchemaCache, decodeBitableBlob, type BaseFieldDef } from '../../src/base/schema-cache.js';

function gzipBase64(payload: unknown): string {
  const json = JSON.stringify(payload);
  return zlib.gzipSync(Buffer.from(json, 'utf8')).toString('base64');
}

function makeSampleFieldMap() {
  return {
    fld_text: {
      name: 'Title',
      type: 1,
      isPrimary: true,
      fieldUIType: 'Text',
    },
    fld_num: {
      name: 'Score',
      type: 2,
      fieldUIType: 'Number',
    },
    fld_single: {
      name: 'Status',
      type: 3,
      fieldUIType: 'SingleSelect',
      property: {
        options: [
          { id: 'opt_1', name: 'Done', color: 0 },
          { id: 'opt_2', name: 'In Progress', color: 1 },
        ],
      },
    },
    fld_multi: {
      name: 'Tags',
      type: 4,
      fieldUIType: 'MultiSelect',
      property: {
        options: [
          { id: 'opt_a', name: 'Alpha', color: 0 },
          { id: 'opt_b', name: 'Beta', color: 1 },
          { id: 'opt_c', name: 'Gamma', color: 2 },
        ],
      },
    },
    fld_date: {
      name: 'Due Date',
      type: 5,
      fieldUIType: 'DateTime',
    },
    fld_check: {
      name: 'Approved',
      type: 7,
      fieldUIType: 'Checkbox',
    },
    fld_person: {
      name: 'Owner',
      type: 11,
      fieldUIType: 'User',
    },
    fld_phone: {
      name: 'Phone',
      type: 13,
      fieldUIType: 'Phone',
    },
    fld_url: {
      name: 'Docs Link',
      type: 15,
      fieldUIType: 'Url',
    },
    fld_attach: {
      name: 'Files',
      type: 17,
      fieldUIType: 'Attachment',
    },
    fld_link: {
      name: 'Parent Task',
      type: 18,
      fieldUIType: 'SingleLink',
    },
    fld_lookup: {
      name: 'Parent Status',
      type: 19,
      fieldUIType: 'Lookup',
    },
    fld_formula: {
      name: 'Computed',
      type: 20,
      fieldUIType: 'Formula',
    },
    fld_created: {
      name: 'Created At',
      type: 1001,
      fieldUIType: 'CreatedTime',
    },
  };
}

function makeMockApi(requestImpl?: InternalApiClient['request']): {
  api: InternalApiClient;
  requestMock: ReturnType<typeof vi.fn>;
} {
  const requestMock = vi.fn(
    requestImpl ??
      (async () => ({
        status: 200,
        headers: {},
        data: {
          code: 0,
          data: {
            encoding: 0,
            table: gzipBase64({ fieldMap: makeSampleFieldMap() }),
          },
        },
      })),
  );
  return {
    api: { request: requestMock } as unknown as InternalApiClient,
    requestMock,
  };
}

describe('decodeBitableBlob', () => {
  it('decodes base64-gzipped JSON strings', () => {
    const encoded = gzipBase64({ hello: 'world', items: [1, 2, 3] });
    expect(decodeBitableBlob<{ hello: string; items: number[] }>(encoded)).toEqual({
      hello: 'world',
      items: [1, 2, 3],
    });
  });

  it('decodes plain JSON strings and base64-encoded plain JSON strings', () => {
    expect(decodeBitableBlob('{"a":1}')).toEqual({ a: 1 });
    const b64Plain = Buffer.from('{"b":2}', 'utf8').toString('base64');
    expect(decodeBitableBlob(b64Plain)).toEqual({ b: 2 });
  });

  it('returns already-parsed objects as-is', () => {
    const obj = { fieldMap: { fld1: { name: 'A', type: 1 } } };
    expect(decodeBitableBlob(obj)).toBe(obj);
  });

  it('throws PlarkError for malformed non-JSON strings', () => {
    expect(() => decodeBitableBlob('not-valid-json-or-gzip')).toThrow(PlarkError);
  });
});

describe('BaseSchemaCache', () => {
  it('fetches, decodes gzipped clientvars table schema, maps BaseFieldDef, and caches by baseToken+tableId', async () => {
    const { api, requestMock } = makeMockApi();
    const cache = new BaseSchemaCache(api);

    const fields = await cache.getFields('bascn123', 'tbl456');
    expect(requestMock).toHaveBeenCalledTimes(1);
    expect(requestMock).toHaveBeenCalledWith({
      method: 'GET',
      path: '/space/api/v1/bitable/bascn123/clientvars',
      query: {
        tableID: 'tbl456',
        needBase: false,
        recordLimit: 1,
        ondemandLimit: 1,
      },
    });

    const titleField = fields.find((f: BaseFieldDef) => f.fieldId === 'fld_text');
    expect(titleField).toEqual({
      fieldId: 'fld_text',
      fieldName: 'Title',
      type: 1,
      isPrimary: true,
      fieldUIType: 'Text',
    });

    const statusField = fields.find((f: BaseFieldDef) => f.fieldId === 'fld_single');
    expect(statusField).toEqual({
      fieldId: 'fld_single',
      fieldName: 'Status',
      type: 3,
      fieldUIType: 'SingleSelect',
      options: [
        { id: 'opt_1', name: 'Done' },
        { id: 'opt_2', name: 'In Progress' },
      ],
    });

    // Cached hit does not trigger another API request
    const cached = await cache.getFields('bascn123', 'tbl456');
    expect(cached).toEqual(fields);
    expect(requestMock).toHaveBeenCalledTimes(1);

    // forceRefresh bypasses cache
    const refreshed = await cache.getFields('bascn123', 'tbl456', true);
    expect(refreshed).toEqual(fields);
    expect(requestMock).toHaveBeenCalledTimes(2);
  });

  it('supports object table responses (uncompressed)', async () => {
    const { api } = makeMockApi(async () => ({
      status: 200,
      headers: {},
      data: {
        code: 0,
        data: {
          encoding: 17,
          table: {
            fieldMap: {
              fld_1: { name: 'Name', type: 1, isPrimary: true },
            },
          },
        },
      },
    }));
    const cache = new BaseSchemaCache(api);

    const fields = await cache.getFields('bascnObj', 'tblObj');
    expect(fields).toEqual([
      {
        fieldId: 'fld_1',
        fieldName: 'Name',
        type: 1,
        isPrimary: true,
      },
    ]);
  });

  it('throws NotFoundError when clientvars reports not found or missing table', async () => {
    const { api } = makeMockApi(async () => ({
      status: 200,
      headers: {},
      data: { code: 3, msg: 'Not Found', data: {} },
    }));
    const cache = new BaseSchemaCache(api);

    await expect(cache.getFields('bascnMissing', 'tblMissing')).rejects.toBeInstanceOf(NotFoundError);
  });

  it('maps all field types cleanly from internal IDs to public names (toPublicFields)', async () => {
    const { api } = makeMockApi();
    const cache = new BaseSchemaCache(api);

    const publicFields = await cache.toPublicFields('bascn123', 'tbl456', {
      fld_text: [
        { type: 'text', text: 'Ship ' },
        { type: 'text', text: 'plark' },
      ],
      fld_num: 98.5,
      fld_single: 'opt_1',
      fld_multi: ['opt_a', 'opt_c'],
      fld_date: 1735200000000,
      fld_check: true,
      fld_person: [{ id: 'ou_123', name: 'Alice' }],
      fld_phone: '+84-900-000-000',
      fld_url: { link: 'https://example.com', text: 'Docs' },
      fld_attach: [{ file_token: 'boxcn1', name: 'spec.pdf', size: 1024, type: 'application/pdf' }],
      fld_link: ['rec_parent_1'],
      fld_lookup: ['Done'],
      fld_formula: 197,
      fld_created: 1735100000000,
    });

    expect(publicFields).toEqual({
      Title: 'Ship plark',
      Score: 98.5,
      Status: 'Done',
      Tags: ['Alpha', 'Gamma'],
      'Due Date': 1735200000000,
      Approved: true,
      Owner: [{ id: 'ou_123', name: 'Alice' }],
      Phone: '+84-900-000-000',
      'Docs Link': { link: 'https://example.com', text: 'Docs' },
      Files: [{ file_token: 'boxcn1', name: 'spec.pdf', size: 1024, type: 'application/pdf' }],
      'Parent Task': ['rec_parent_1'],
      'Parent Status': ['Done'],
      Computed: 197,
      'Created At': 1735100000000,
    });
  });

  it('normalizes plain string Text values and preserves unknown option IDs in toPublicFields', async () => {
    const { api } = makeMockApi();
    const cache = new BaseSchemaCache(api);

    const publicFields = await cache.toPublicFields('bascn123', 'tbl456', {
      fld_text: 'Already plain text',
      fld_single: 'opt_stale_id',
      fld_multi: ['opt_a', 'opt_unknown'],
      fld_url: 'https://example.com/raw',
      fld_num: null,
    });

    expect(publicFields).toEqual({
      Title: 'Already plain text',
      Status: 'opt_stale_id',
      Tags: ['Alpha', 'opt_unknown'],
      'Docs Link': 'https://example.com/raw',
      Score: null,
    });
  });

  it('maps all writable field types cleanly from public names to internal IDs (toInternalFields)', async () => {
    const { api } = makeMockApi();
    const cache = new BaseSchemaCache(api);

    const internalFields = await cache.toInternalFields('bascn123', 'tbl456', {
      Title: 'Implement task 7',
      Score: 100,
      Status: 'Done',
      Tags: ['Alpha', 'Beta'],
      'Due Date': 1735200000000,
      Approved: false,
      Owner: [{ id: 'ou_123', name: 'Alice' }],
      Phone: '+84-911-222-333',
      'Docs Link': { link: 'https://example.com', text: 'Spec' },
      Files: [{ attachmentToken: 'boxcn2', name: 'diagram.png', size: 2048, type: 'image/png' }],
    });

    expect(internalFields).toEqual({
      fld_text: [{ type: 'text', text: 'Implement task 7' }],
      fld_num: 100,
      fld_single: 'opt_1',
      fld_multi: ['opt_a', 'opt_b'],
      fld_date: 1735200000000,
      fld_check: false,
      fld_person: [{ id: 'ou_123', name: 'Alice' }],
      fld_phone: '+84-911-222-333',
      fld_url: { link: 'https://example.com', text: 'Spec' },
      fld_attach: [{ attachmentToken: 'boxcn2', name: 'diagram.png', size: 2048, type: 'image/png' }],
    });

    // Round-trip back to public fields
    const roundTripped = await cache.toPublicFields('bascn123', 'tbl456', internalFields);
    expect(roundTripped).toEqual({
      Title: 'Implement task 7',
      Score: 100,
      Status: 'Done',
      Tags: ['Alpha', 'Beta'],
      'Due Date': 1735200000000,
      Approved: false,
      Owner: [{ id: 'ou_123', name: 'Alice' }],
      Phone: '+84-911-222-333',
      'Docs Link': { link: 'https://example.com', text: 'Spec' },
      Files: [{ attachmentToken: 'boxcn2', name: 'diagram.png', size: 2048, type: 'image/png' }],
    });
  });

  it('normalizes string URL input to { link, text } in toInternalFields and passes null through', async () => {
    const { api } = makeMockApi();
    const cache = new BaseSchemaCache(api);

    const internal = await cache.toInternalFields('bascn123', 'tbl456', {
      'Docs Link': 'https://larksuite.com',
      Status: null,
    });

    expect(internal).toEqual({
      fld_url: { link: 'https://larksuite.com', text: 'https://larksuite.com' },
      fld_single: null,
    });
  });

  it('throws UsageError for unknown field names in toInternalFields', async () => {
    const { api } = makeMockApi();
    const cache = new BaseSchemaCache(api);

    await expect(
      cache.toInternalFields('bascn123', 'tbl456', { NonExistentField: 'value' }),
    ).rejects.toSatisfy((err: unknown) => err instanceof UsageError && err.exitCode === ExitCode.USAGE);
  });

  it('throws UsageError for unknown Single Select or Multi Select option names in toInternalFields', async () => {
    const { api } = makeMockApi();
    const cache = new BaseSchemaCache(api);

    await expect(
      cache.toInternalFields('bascn123', 'tbl456', { Status: 'Archived' }),
    ).rejects.toBeInstanceOf(UsageError);

    await expect(
      cache.toInternalFields('bascn123', 'tbl456', { Tags: ['Alpha', 'UnknownTag'] }),
    ).rejects.toBeInstanceOf(UsageError);
  });
});
