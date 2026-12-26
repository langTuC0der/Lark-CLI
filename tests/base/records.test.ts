import * as fs from 'node:fs/promises';
import * as os from 'node:os';
import * as path from 'node:path';
import * as zlib from 'node:zlib';
import { Command } from 'commander';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { BaseEndpoints } from '../../src/base/endpoints.js';
import { BaseRecordService } from '../../src/base/records.js';
import { BaseSchemaCache } from '../../src/base/schema-cache.js';
import { registerBaseRecordCommands } from '../../src/commands/base-records.js';
import type { AppDeps } from '../../src/commands/types.js';
import { ConfigStore } from '../../src/core/config.js';
import { ExitCode, NotFoundError, PlarkError, UsageError } from '../../src/core/errors.js';
import { AuthManager } from '../../src/session/auth.js';
import { DaemonManager, type BrowserLauncher } from '../../src/session/daemon.js';
import { MediaService } from '../../src/shared/media-service.js';
import type { ApiRequest, InternalApiClient } from '../../src/transport/internal-api.js';

function gzipBase64(payload: unknown): string {
  return zlib.gzipSync(Buffer.from(JSON.stringify(payload), 'utf8')).toString('base64');
}

function makeClientVarsResponse() {
  return {
    code: 0,
    msg: '',
    data: {
      encoding: 0,
      table: gzipBase64({
        meta: { id: 'tblMain', rev: 10 },
        fieldMap: {
          fldTitle: {
            name: 'Title',
            type: 1,
            isPrimary: true,
            fieldUIType: 'Text',
          },
          fldStatus: {
            name: 'Status',
            type: 3,
            fieldUIType: 'SingleSelect',
            property: {
              options: [
                { id: 'opt_todo', name: 'Todo' },
                { id: 'opt_done', name: 'Done' },
              ],
            },
          },
          fldScore: {
            name: 'Score',
            type: 2,
            fieldUIType: 'Number',
          },
          fldFiles: {
            name: 'Files',
            type: 17,
            fieldUIType: 'Attachment',
          },
        },
      }),
    },
  };
}

function makeMockLauncher(): BrowserLauncher {
  return {
    launch: vi.fn(async () => ({ pid: 1234, cdpUrl: 'http://127.0.0.1:9222' })),
    isProcessAlive: vi.fn(() => false),
    isCdpHealthy: vi.fn(async () => false),
    stop: vi.fn(async () => {}),
  };
}

describe('BaseRecordService and CLI base record/attachment commands', () => {
  let tmpDir: string;
  let stdoutWrites: string[];

  beforeEach(async () => {
    tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'plark-base-records-'));
    stdoutWrites = [];
    vi.spyOn(process.stdout, 'write').mockImplementation((chunk) => {
      stdoutWrites.push(String(chunk));
      return true;
    });
  });

  afterEach(async () => {
    vi.restoreAllMocks();
    await fs.rm(tmpDir, { recursive: true, force: true });
  });

  function createDeps(
    api: InternalApiClient,
    mediaService?: MediaService,
  ): { program: Command; baseCmd: Command; deps: AppDeps } {
    const configStore = new ConfigStore(tmpDir);
    const daemonManager = new DaemonManager(configStore, makeMockLauncher());
    const authManager = new AuthManager(configStore, daemonManager);
    const schemaCache = new BaseSchemaCache(api);
    const resolvedMedia = mediaService ?? new MediaService(api);
    const baseRecordService = new BaseRecordService(api, schemaCache, resolvedMedia);
    const deps: AppDeps = {
      configStore,
      daemonManager,
      authManager,
      apiClient: api,
      schemaCache,
      mediaService: resolvedMedia,
      baseRecordService,
    };
    const program = new Command();
    program.exitOverride().option('--format <format>', 'Output format', 'json');
    const baseCmd = program.command('base');
    registerBaseRecordCommands(baseCmd, deps);
    return { program, baseCmd, deps };
  }

  it('listRecords({ all: true }) follows pageToken across 3 pages and returns public field names', async () => {
    const requests: ApiRequest[] = [];
    const api = {
      request: vi.fn(async (req: ApiRequest) => {
        requests.push(req);
        if (req.path.includes('/clientvars')) {
          return { status: 200, headers: {}, data: makeClientVarsResponse() };
        }
        if (req.path.endsWith('/records')) {
          const token = req.query?.pageToken;
          if (!token) {
            return {
              status: 200,
              headers: {},
              data: {
                code: 0,
                data: {
                  encoding: 0,
                  records: gzipBase64({
                    recordMap: {
                      rec_1: {
                        id: 'rec_1',
                        fields: {
                          fldTitle: [{ type: 'text', text: 'Task 1' }],
                          fldStatus: 'opt_todo',
                          fldScore: 10,
                        },
                      },
                      rec_2: {
                        id: 'rec_2',
                        fields: {
                          fldTitle: 'Task 2',
                          fldStatus: 'opt_done',
                          fldScore: 20,
                        },
                      },
                    },
                    hasMore: true,
                    pageToken: 'page_2',
                  }),
                },
              },
            };
          }
          if (token === 'page_2') {
            return {
              status: 200,
              headers: {},
              data: {
                code: 0,
                data: {
                  items: [
                    {
                      recordId: 'rec_3',
                      fields: {
                        fldTitle: 'Task 3',
                        fldStatus: 'opt_todo',
                        fldScore: 30,
                      },
                    },
                  ],
                  hasMore: true,
                  pageToken: 'page_3',
                },
              },
            };
          }
          if (token === 'page_3') {
            return {
              status: 200,
              headers: {},
              data: {
                code: 0,
                data: {
                  records: {
                    recordMap: {
                      rec_4: {
                        fields: {
                          fldTitle: 'Task 4',
                          fldStatus: 'opt_done',
                          fldScore: 40,
                        },
                      },
                    },
                    hasMore: false,
                  },
                },
              },
            };
          }
        }
        return { status: 200, headers: {}, data: { code: 0, data: {} } };
      }),
    } as unknown as InternalApiClient;

    const schemaCache = new BaseSchemaCache(api);
    const service = new BaseRecordService(api, schemaCache, new MediaService(api));
    const result = await service.listRecords({
      baseToken: 'bascnTest123',
      tableId: 'tblMain',
      viewId: 'vewGrid',
      limit: 2,
      all: true,
    });

    const recordCalls = requests.filter((r) => r.path.endsWith('/records'));
    expect(recordCalls).toHaveLength(3);
    expect(recordCalls[0]?.path).toBe('/space/api/v1/bitable/bascnTest123/records');
    expect(recordCalls[0]?.query).toEqual({
      tableId: 'tblMain',
      tableID: 'tblMain',
      viewId: 'vewGrid',
      viewID: 'vewGrid',
      offset: 0,
      limit: 2,
    });
    expect(recordCalls[1]?.query).toMatchObject({
      tableId: 'tblMain',
      viewId: 'vewGrid',
      pageToken: 'page_2',
      limit: 2,
    });
    expect(recordCalls[2]?.query).toMatchObject({
      tableId: 'tblMain',
      viewId: 'vewGrid',
      pageToken: 'page_3',
      limit: 2,
    });

    expect(result.hasMore).toBe(false);
    expect(result.pageToken).toBeUndefined();
    expect(result.items).toEqual([
      { recordId: 'rec_1', fields: { Title: 'Task 1', Status: 'Todo', Score: 10 } },
      { recordId: 'rec_2', fields: { Title: 'Task 2', Status: 'Done', Score: 20 } },
      { recordId: 'rec_3', fields: { Title: 'Task 3', Status: 'Todo', Score: 30 } },
      { recordId: 'rec_4', fields: { Title: 'Task 4', Status: 'Done', Score: 40 } },
    ]);
  });

  it('batchCreate with 250 items splits into 3 chunks (100, 100, 50)', async () => {
    const changesetRequests: ApiRequest[] = [];
    let seq = 0;

    const api = {
      request: vi.fn(async (req: ApiRequest) => {
        if (req.path.includes('/clientvars')) {
          return { status: 200, headers: {}, data: makeClientVarsResponse() };
        }
        if (req.path === BaseEndpoints.changeset('bascnTest123')) {
          changesetRequests.push(req);
          const body = req.body as { operations: unknown[] };
          const records = body.operations.map(() => ({ recordId: `rec_${++seq}` }));
          return { status: 200, headers: {}, data: { code: 0, data: { records, rev: 11 } } };
        }
        return { status: 200, headers: {}, data: { code: 0, data: {} } };
      }),
    } as unknown as InternalApiClient;

    const schemaCache = new BaseSchemaCache(api);
    const service = new BaseRecordService(api, schemaCache, new MediaService(api));
    const input = Array.from({ length: 250 }, (_, i) => ({
      Title: `Item ${i + 1}`,
      Status: i % 2 === 0 ? 'Todo' : 'Done',
      Score: i + 1,
    }));

    const result = await service.batchCreate('bascnTest123', 'tblMain', input);

    expect(changesetRequests).toHaveLength(3);
    expect((changesetRequests[0]?.body as { operations: unknown[] }).operations).toHaveLength(100);
    expect((changesetRequests[1]?.body as { operations: unknown[] }).operations).toHaveLength(100);
    expect((changesetRequests[2]?.body as { operations: unknown[] }).operations).toHaveLength(50);

    expect(result.partialFailure).toBe(false);
    expect(result.chunks).toBe(3);
    expect(result.total).toBe(250);
    expect(result.succeeded).toHaveLength(250);
    expect(result.failed).toEqual([]);
  });

  it('reports exact succeeded and failed arrays across chunks and throws PlarkError(exitCode=1) in CLI when chunk 2 fails on 1 item', async () => {
    let chunkCall = 0;
    const api = {
      request: vi.fn(async (req: ApiRequest) => {
        if (req.path.includes('/clientvars')) {
          return { status: 200, headers: {}, data: makeClientVarsResponse() };
        }
        if (req.path === BaseEndpoints.changeset('bascnTest123')) {
          chunkCall += 1;
          const body = req.body as { operations: unknown[] };
          if (chunkCall === 2) {
            // Chunk 2 fails on 1 item (local index 5 -> global index 105)
            const results = body.operations.map((_, idx) =>
              idx === 5
                ? { ok: false, error: 'Validation failed on item 105', code: 4001 }
                : { ok: true, recordId: `rec_c2_${idx}` },
            );
            return { status: 200, headers: {}, data: { code: 0, data: { results } } };
          }
          const records = body.operations.map((_, idx) => ({
            recordId: `rec_c${chunkCall}_${idx}`,
          }));
          return { status: 200, headers: {}, data: { code: 0, data: { records } } };
        }
        return { status: 200, headers: {}, data: { code: 0, data: {} } };
      }),
    } as unknown as InternalApiClient;

    const schemaCache = new BaseSchemaCache(api);
    const service = new BaseRecordService(api, schemaCache, new MediaService(api));
    const input = Array.from({ length: 250 }, (_, i) => ({
      Title: `Item ${i}`,
      Score: i,
    }));

    // Direct service call checks exact aggregation across all 3 chunks
    const serviceResult = await service.batchCreate('bascnTest123', 'tblMain', input);
    expect(chunkCall).toBe(3);
    expect(serviceResult.partialFailure).toBe(true);
    expect(serviceResult.succeeded).toHaveLength(249);
    expect(serviceResult.failed).toEqual([
      expect.objectContaining({
        index: 105,
        error: 'Validation failed on item 105',
        code: 4001,
      }),
    ]);

    // CLI invocation must emit full result AND throw PlarkError with exitCode 1
    chunkCall = 0;
    const { program } = createDeps(api);
    const batchFile = path.join(tmpDir, 'batch-250.json');
    await fs.writeFile(batchFile, JSON.stringify(input), 'utf8');

    let caught: unknown;
    try {
      await program.parseAsync([
        'node',
        'plark',
        'base',
        '+record-batch-create',
        '--base-token',
        'bascnTest123',
        '--table-id',
        'tblMain',
        '--file',
        batchFile,
      ]);
    } catch (err) {
      caught = err;
    }

    expect(caught).toBeInstanceOf(PlarkError);
    const plarkErr = caught as PlarkError;
    expect(plarkErr.exitCode).toBe(ExitCode.ERROR);
    expect(plarkErr.code).toBe('BATCH_PARTIAL_FAILURE');
    expect(plarkErr.details).toMatchObject({
      partialFailure: true,
    });

    const emitted = JSON.parse(stdoutWrites.at(-1)!);
    expect(emitted.partialFailure).toBe(true);
    expect(emitted.succeeded).toHaveLength(249);
    expect(emitted.failed).toHaveLength(1);
    expect(emitted.failed[0].index).toBe(105);
  });

  it('batchUpdate and batchDelete chunk at 100 and aggregate full-chunk errors without aborting remaining chunks', async () => {
    const opsCounts: number[] = [];
    let callNum = 0;
    const api = {
      request: vi.fn(async (req: ApiRequest) => {
        if (req.path.includes('/clientvars')) {
          return { status: 200, headers: {}, data: makeClientVarsResponse() };
        }
        if (req.path === BaseEndpoints.changeset('bascnTest123')) {
          callNum += 1;
          const ops = (req.body as { operations: unknown[] }).operations;
          opsCounts.push(ops.length);
          if (callNum === 2) {
            throw new PlarkError('Transient batch error', 'BITABLE_API_ERROR', ExitCode.ERROR);
          }
          return { status: 200, headers: {}, data: { code: 0, data: { rev: 20 } } };
        }
        return { status: 200, headers: {}, data: { code: 0, data: {} } };
      }),
    } as unknown as InternalApiClient;

    const schemaCache = new BaseSchemaCache(api);
    const service = new BaseRecordService(api, schemaCache, new MediaService(api));

    const updates = Array.from({ length: 210 }, (_, i) => ({
      recordId: `rec_${i}`,
      fields: { Title: `Updated ${i}` },
    }));
    const updateRes = await service.batchUpdate('bascnTest123', 'tblMain', updates);
    expect(opsCounts).toEqual([100, 100, 10]);
    expect(updateRes.partialFailure).toBe(true);
    expect(updateRes.succeeded).toHaveLength(110);
    expect(updateRes.failed).toHaveLength(100);
    expect(updateRes.failed[0]).toMatchObject({ index: 100, recordId: 'rec_100' });

    callNum = 0;
    opsCounts.length = 0;
    const deletes = Array.from({ length: 120 }, (_, i) => `rec_${i}`);
    const deleteRes = await service.batchDelete('bascnTest123', 'tblMain', deletes);
    expect(opsCounts).toEqual([100, 20]);
    expect(deleteRes.partialFailure).toBe(true);
    expect(deleteRes.succeeded).toHaveLength(100);
    expect(deleteRes.failed).toHaveLength(20);
  });

  it('uploadAttachment and downloadAttachments delegate properly to MediaService', async () => {
    const sampleFile = path.join(tmpDir, 'evidence.pdf');
    await fs.writeFile(sampleFile, Buffer.from('%PDF-1.4 sample'));

    const api = {
      request: vi.fn(async (req: ApiRequest) => {
        if (req.path.includes('/clientvars')) {
          return { status: 200, headers: {}, data: makeClientVarsResponse() };
        }
        if (req.path.endsWith('/records')) {
          return {
            status: 200,
            headers: {},
            data: {
              code: 0,
              data: {
                items: [
                  {
                    recordId: 'rec_single',
                    fields: {
                      fldTitle: 'Single Attachment',
                      fldFiles: [{ file_token: 'boxcnFile1', name: 'report.pdf', size: 123 }],
                    },
                  },
                  {
                    recordId: 'rec_multi',
                    fields: {
                      fldTitle: 'Multi Attachments',
                      fldFiles: [
                        { file_token: 'boxcnA', name: 'a.png', size: 10 },
                        { file_token: 'boxcnB', name: 'b.csv', size: 20 },
                      ],
                    },
                  },
                ],
                hasMore: false,
              },
            },
          };
        }
        return { status: 200, headers: {}, data: { code: 0, data: {} } };
      }),
    } as unknown as InternalApiClient;

    const uploadForBase = vi.fn(async (_baseToken: string, filePath: string) => ({
      fileToken: 'boxcnUploaded99',
      name: path.basename(filePath),
      size: 15,
      mimeType: 'application/pdf',
    }));
    const downloadMedia = vi.fn(async (_token: string, destPath: string) => ({
      path: destPath,
      bytes: 123,
    }));

    const mediaService = {
      uploadForBase,
      downloadMedia,
    } as unknown as MediaService;

    const schemaCache = new BaseSchemaCache(api);
    const service = new BaseRecordService(api, schemaCache, mediaService);

    const uploaded = await service.uploadAttachment('bascnTest123', sampleFile);
    expect(uploadForBase).toHaveBeenCalledWith('bascnTest123', sampleFile);
    expect(uploaded).toEqual({
      fileToken: 'boxcnUploaded99',
      name: 'evidence.pdf',
      size: 15,
      mimeType: 'application/pdf',
    });

    // 1 file + file outPath -> saves directly to outPath
    const singleOut = path.join(tmpDir, 'custom-name.pdf');
    const singleRes = await service.downloadAttachments(
      'bascnTest123',
      'tblMain',
      'rec_single',
      'Files',
      singleOut,
    );
    expect(downloadMedia).toHaveBeenNthCalledWith(1, 'boxcnFile1', singleOut, {
      bitablePerm: {
        tableId: 'tblMain',
        attachments: {
          fldFiles: {
            rec_single: ['boxcnFile1'],
          },
        },
      },
    });
    expect(singleRes.files).toEqual([
      { fileToken: 'boxcnFile1', name: 'report.pdf', path: singleOut, bytes: 123 },
    ]);

    // Multiple files -> saves into <outDir>/<attachment.name>
    const multiOutDir = path.join(tmpDir, 'downloads');
    const multiRes = await service.downloadAttachments(
      'bascnTest123',
      'tblMain',
      'rec_multi',
      'Files',
      multiOutDir,
    );
    expect(downloadMedia).toHaveBeenNthCalledWith(
      2,
      'boxcnA',
      path.join(multiOutDir, 'a.png'),
      {
        bitablePerm: {
          tableId: 'tblMain',
          attachments: {
            fldFiles: {
              rec_multi: ['boxcnA'],
            },
          },
        },
      },
    );
    expect(downloadMedia).toHaveBeenNthCalledWith(
      3,
      'boxcnB',
      path.join(multiOutDir, 'b.csv'),
      {
        bitablePerm: {
          tableId: 'tblMain',
          attachments: {
            fldFiles: {
              rec_multi: ['boxcnB'],
            },
          },
        },
      },
    );
    expect(multiRes.files).toHaveLength(2);
  });

  it('supports getRecord, searchRecords, CRUD mutations, --dry-run, and CLI flags', async () => {
    const writeRequests: ApiRequest[] = [];
    const api = {
      request: vi.fn(async (req: ApiRequest) => {
        if (req.path.includes('/clientvars')) {
          return { status: 200, headers: {}, data: makeClientVarsResponse() };
        }
        if (req.path.includes('/wiki/v2/tree/m_get_node_info/')) {
          return {
            status: 200,
            headers: {},
            data: {
              code: 0,
              data: {
                entities: {
                  nodes: {
                    wikcnBase1: { obj_token: 'bascnTest123', obj_type: 8 },
                  },
                },
              },
            },
          };
        }
        if (req.path.endsWith('/records')) {
          return {
            status: 200,
            headers: {},
            data: {
              code: 0,
              data: {
                items: [
                  {
                    recordId: 'rec_1',
                    fields: { fldTitle: 'Alpha', fldStatus: 'opt_todo', fldScore: 50 },
                  },
                  {
                    recordId: 'rec_2',
                    fields: { fldTitle: 'Beta', fldStatus: 'opt_done', fldScore: 95 },
                  },
                ],
                hasMore: false,
              },
            },
          };
        }
        if (req.path.includes('/changeset')) {
          writeRequests.push(req);
          return { status: 200, headers: {}, data: { code: 0, data: { recordId: 'rec_new', rev: 12 } } };
        }
        return { status: 200, headers: {}, data: { code: 0, data: {} } };
      }),
    } as unknown as InternalApiClient;

    const { program } = createDeps(api);

    // +record-get via wiki URL
    await program.parseAsync([
      'node',
      'plark',
      'base',
      '+record-get',
      '--url',
      'https://acme.larksuite.com/wiki/wikcnBase1?table=tblMain',
      '--record-id',
      'rec_2',
    ]);
    expect(JSON.parse(stdoutWrites.at(-1)!)).toEqual({
      recordId: 'rec_2',
      fields: { Title: 'Beta', Status: 'Done', Score: 95 },
    });

    // +record-search with filter & sort
    await program.parseAsync([
      'node',
      'plark',
      'base',
      '+record-search',
      '--base-token',
      'bascnTest123',
      '--table-id',
      'tblMain',
      '--data',
      JSON.stringify({
        filter: { conjunction: 'and', conditions: [{ field_name: 'Status', operator: 'is', value: ['Done'] }] },
        sort: [{ field_name: 'Score', desc: true }],
      }),
    ]);
    expect(JSON.parse(stdoutWrites.at(-1)!).items).toEqual([
      { recordId: 'rec_2', fields: { Title: 'Beta', Status: 'Done', Score: 95 } },
    ]);

    // +record-create & +record-update
    await program.parseAsync([
      'node',
      'plark',
      'base',
      '+record-create',
      '--base-token',
      'bascnTest123',
      '--table-id',
      'tblMain',
      '--data',
      JSON.stringify({ Title: 'Gamma', Status: 'Todo', Score: 75 }),
    ]);
    expect(JSON.parse(stdoutWrites.at(-1)!)).toMatchObject({
      action: 'create_record',
      recordId: 'rec_new',
    });
    expect((writeRequests.at(-1)!.body as { operations: Array<{ data: unknown }> }).operations[0]?.data).toEqual({
      fields: {
        fldTitle: [{ type: 'text', text: 'Gamma' }],
        fldStatus: 'opt_todo',
        fldScore: 75,
      },
    });

    // --dry-run on +record-delete and +record-batch-create must not issue write requests
    const writeCountBeforeDryRun = writeRequests.length;
    await program.parseAsync([
      'node',
      'plark',
      'base',
      '+record-delete',
      '--base-token',
      'bascnTest123',
      '--table-id',
      'tblMain',
      '--record-id',
      'rec_1',
      '--dry-run',
    ]);
    expect(JSON.parse(stdoutWrites.at(-1)!)).toMatchObject({
      dryRun: true,
      action: 'delete_record',
      count: 1,
      chunks: 1,
    });

    await program.parseAsync([
      'node',
      'plark',
      'base',
      '+record-batch-create',
      '--base-token',
      'bascnTest123',
      '--table-id',
      'tblMain',
      '--data',
      JSON.stringify([{ Title: 'Dry1', Status: 'Todo' }]),
      '--dry-run',
    ]);
    expect(JSON.parse(stdoutWrites.at(-1)!)).toMatchObject({
      dryRun: true,
      action: 'batch_create',
      count: 1,
      chunks: 1,
    });
    expect(writeRequests.length).toBe(writeCountBeforeDryRun);

    // Invalid field name fails fast with UsageError without writes
    await expect(
      program.parseAsync([
        'node',
        'plark',
        'base',
        '+record-batch-update',
        '--base-token',
        'bascnTest123',
        '--table-id',
        'tblMain',
        '--data',
        JSON.stringify([{ recordId: 'rec_1', fields: { NonExistent: 'x' } }]),
        '--dry-run',
      ]),
    ).rejects.toBeInstanceOf(UsageError);
    expect(writeRequests.length).toBe(writeCountBeforeDryRun);

    // Missing record throws NotFoundError
    const schemaCache = new BaseSchemaCache(api);
    const service = new BaseRecordService(api, schemaCache, new MediaService(api));
    await expect(service.getRecord('bascnTest123', 'tblMain', 'rec_missing')).rejects.toBeInstanceOf(
      NotFoundError,
    );
  });

  it('wires +record-list, +record-update, +record-batch-update, +record-batch-delete, +attachment-upload, and +attachment-download via CLI', async () => {
    const sampleFile = path.join(tmpDir, 'upload.txt');
    await fs.writeFile(sampleFile, 'hello-attachment', 'utf8');

    const api = {
      request: vi.fn(async (req: ApiRequest) => {
        if (req.path.includes('/clientvars')) {
          return { status: 200, headers: {}, data: makeClientVarsResponse() };
        }
        if (req.path.endsWith('/records')) {
          return {
            status: 200,
            headers: {},
            data: {
              code: 0,
              data: {
                items: [
                  {
                    recordId: 'rec_1',
                    fields: {
                      fldTitle: 'Alpha',
                      fldFiles: [{ file_token: 'boxcnAtt1', name: 'doc.txt', size: 16 }],
                    },
                  },
                ],
                hasMore: false,
              },
            },
          };
        }
        if (req.path.includes('/changeset')) {
          const ops = (req.body as { operations: Array<{ action: string }> }).operations;
          if (ops[0]?.action === 'deleteRecord' && ops.length === 2) {
            return {
              status: 200,
              headers: {},
              data: {
                code: 0,
                data: {
                  failed: [{ index: 1, recordId: 'rec_missing', error: 'Not found', code: 404 }],
                },
              },
            };
          }
          return { status: 200, headers: {}, data: { code: 0, data: { rev: 55 } } };
        }
        return { status: 200, headers: {}, data: { code: 0, data: {} } };
      }),
    } as unknown as InternalApiClient;

    const mediaService = {
      uploadForBase: vi.fn(async (_baseToken: string, filePath: string) => ({
        fileToken: 'boxcnUp1',
        name: path.basename(filePath),
        size: 16,
        mimeType: 'text/plain',
      })),
      downloadMedia: vi.fn(async (_token: string, destPath: string) => ({
        path: destPath,
        bytes: 16,
      })),
    } as unknown as MediaService;

    const { program: textProgram } = createDeps(api, mediaService);

    await textProgram.parseAsync([
      'node',
      'plark',
      '--format',
      'text',
      'base',
      '+record-list',
      '--base-token',
      'bascnTest123',
      '--table-id',
      'tblMain',
      '--limit',
      '10',
    ]);
    expect(stdoutWrites.at(-1)!).toContain('items:');

    const { program } = createDeps(api, mediaService);

    await program.parseAsync([
      'node',
      'plark',
      'base',
      '+record-update',
      '--base-token',
      'bascnTest123',
      '--table-id',
      'tblMain',
      '--record-id',
      'rec_1',
      '--data',
      JSON.stringify({ Title: 'Updated Alpha' }),
    ]);
    expect(JSON.parse(stdoutWrites.at(-1)!)).toMatchObject({
      action: 'update_record',
      recordId: 'rec_1',
    });

    await program.parseAsync([
      'node',
      'plark',
      'base',
      '+record-batch-delete',
      '--base-token',
      'bascnTest123',
      '--table-id',
      'tblMain',
      '--data',
      JSON.stringify(['rec_1', 'rec_2']),
      '--dry-run',
    ]);
    expect(JSON.parse(stdoutWrites.at(-1)!)).toMatchObject({
      dryRun: true,
      action: 'batch_delete',
      count: 2,
      chunks: 1,
    });

    await expect(
      createDeps(api, mediaService).program.parseAsync([
        'node',
        'plark',
        'base',
        '+record-batch-delete',
        '--base-token',
        'bascnTest123',
        '--table-id',
        'tblMain',
        '--data',
        JSON.stringify(['rec_1', 'rec_missing']),
      ]),
    ).rejects.toMatchObject({
      code: 'BATCH_PARTIAL_FAILURE',
      exitCode: ExitCode.ERROR,
    });
    const batchDelOut = JSON.parse(stdoutWrites.at(-1)!);
    expect(batchDelOut.partialFailure).toBe(true);
    expect(batchDelOut.succeeded).toHaveLength(1);
    expect(batchDelOut.failed).toHaveLength(1);

    await program.parseAsync([
      'node',
      'plark',
      'base',
      '+attachment-upload',
      '--base-token',
      'bascnTest123',
      '--file',
      sampleFile,
    ]);
    expect(JSON.parse(stdoutWrites.at(-1)!)).toMatchObject({
      fileToken: 'boxcnUp1',
      name: 'upload.txt',
    });

    const outFile = path.join(tmpDir, 'downloaded-doc.txt');
    await program.parseAsync([
      'node',
      'plark',
      'base',
      '+attachment-download',
      '--base-token',
      'bascnTest123',
      '--table-id',
      'tblMain',
      '--record-id',
      'rec_1',
      '--field',
      'Files',
      '--out',
      outFile,
    ]);
    expect(JSON.parse(stdoutWrites.at(-1)!)).toMatchObject({
      recordId: 'rec_1',
      fieldName: 'Files',
      files: [{ fileToken: 'boxcnAtt1', name: 'doc.txt', path: outFile, bytes: 16 }],
    });
  });

  it('fails the chunk and exits with code 1 when data.failed contains unindexed errors on batchCreate', async () => {
    let chunkCall = 0;
    const api = {
      request: vi.fn(async (req: ApiRequest) => {
        if (req.path.includes('/clientvars')) {
          return { status: 200, headers: {}, data: makeClientVarsResponse() };
        }
        if (req.path === BaseEndpoints.changeset('bascnTest123')) {
          chunkCall += 1;
          if (chunkCall === 2) {
            return {
              status: 200,
              headers: {},
              data: {
                code: 0,
                data: {
                  failed: [{ error: 'Quota exceeded', code: 4290 }],
                },
              },
            };
          }
          const ops = (req.body as { operations: unknown[] }).operations;
          return {
            status: 200,
            headers: {},
            data: {
              code: 0,
              data: {
                records: ops.map((_, idx) => ({ recordId: `rec_ok_${chunkCall}_${idx}` })),
              },
            },
          };
        }
        return { status: 200, headers: {}, data: { code: 0, data: {} } };
      }),
    } as unknown as InternalApiClient;

    const schemaCache = new BaseSchemaCache(api);
    const service = new BaseRecordService(api, schemaCache, new MediaService(api));
    const input = Array.from({ length: 150 }, (_, i) => ({
      Title: `Row ${i}`,
      Score: i,
    }));

    const res = await service.batchCreate('bascnTest123', 'tblMain', input);
    expect(res.partialFailure).toBe(true);
    expect(res.succeeded).toHaveLength(100);
    expect(res.failed).toHaveLength(50);
    expect(res.failed[0]).toMatchObject({
      index: 100,
      error: 'Quota exceeded',
      code: 4290,
    });

    chunkCall = 0;
    const { program } = createDeps(api);
    await expect(
      program.parseAsync([
        'node',
        'plark',
        'base',
        '+record-batch-create',
        '--base-token',
        'bascnTest123',
        '--table-id',
        'tblMain',
        '--data',
        JSON.stringify(input),
      ]),
    ).rejects.toMatchObject({
      code: 'BATCH_PARTIAL_FAILURE',
      exitCode: ExitCode.ERROR,
    });

    const emitted = JSON.parse(stdoutWrites.at(-1)!);
    expect(emitted.partialFailure).toBe(true);
    expect(emitted.succeeded).toHaveLength(100);
    expect(emitted.failed).toHaveLength(50);
  });

  it('preserves recordMap and string-ID ordering when data.records is an ordered string array', async () => {
    const api = {
      request: vi.fn(async (req: ApiRequest) => {
        if (req.path.includes('/clientvars')) {
          return { status: 200, headers: {}, data: makeClientVarsResponse() };
        }
        if (req.path.endsWith('/records')) {
          return {
            status: 200,
            headers: {},
            data: {
              code: 0,
              data: {
                recordMap: {
                  rec_1: { id: 'rec_1', fields: { fldTitle: 'First', fldScore: 1 } },
                  rec_2: { id: 'rec_2', fields: { fldTitle: 'Second', fldScore: 2 } },
                },
                records: ['rec_2', 'rec_1'],
                hasMore: false,
              },
            },
          };
        }
        return { status: 200, headers: {}, data: { code: 0, data: {} } };
      }),
    } as unknown as InternalApiClient;

    const schemaCache = new BaseSchemaCache(api);
    const service = new BaseRecordService(api, schemaCache, new MediaService(api));
    const result = await service.listRecords({
      baseToken: 'bascnTest123',
      tableId: 'tblMain',
    });

    expect(result.items).toEqual([
      { recordId: 'rec_2', fields: { Title: 'Second', Score: 2 } },
      { recordId: 'rec_1', fields: { Title: 'First', Score: 1 } },
    ]);
  });
});
