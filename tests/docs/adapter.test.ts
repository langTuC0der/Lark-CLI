import * as fs from 'node:fs/promises';
import * as os from 'node:os';
import * as path from 'node:path';
import { Command } from 'commander';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { registerDocsCommands } from '../../src/commands/docs.js';
import type { AppDeps } from '../../src/commands/types.js';
import { ConfigStore } from '../../src/core/config.js';
import { ExitCode, NotFoundError, PlarkError, UsageError } from '../../src/core/errors.js';
import { DocsAdapter } from '../../src/docs/adapter.js';
import { DocsEndpoints } from '../../src/docs/endpoints.js';
import { AuthManager } from '../../src/session/auth.js';
import { DaemonManager, type BrowserLauncher } from '../../src/session/daemon.js';
import { MediaService } from '../../src/shared/media-service.js';
import type { ApiRequest, InternalApiClient } from '../../src/transport/internal-api.js';
import type { PageLike, UiFallbackRunner } from '../../src/transport/ui-fallback.js';

interface RecordedRequest {
  method: ApiRequest['method'];
  path: string;
  query?: ApiRequest['query'];
  body?: unknown;
}

function makeMockLauncher(): BrowserLauncher {
  return {
    launch: vi.fn(async () => ({ pid: 1234, cdpUrl: 'http://127.0.0.1:9222' })),
    isProcessAlive: vi.fn(() => false),
    isCdpHealthy: vi.fn(async () => false),
    stop: vi.fn(async () => {}),
  };
}

function makeMockApi(options: {
  rejectUserChange?: boolean;
  unsupportedInFetch?: boolean;
  exportPollsBeforeDone?: number;
} = {}) {
  const requests: RecordedRequest[] = [];
  let exportPollCount = 0;
  let uploadCounter = 0;

  const api = {
    request: vi.fn(async (req: ApiRequest) => {
      requests.push({
        method: req.method,
        path: req.path,
        query: req.query,
        body: req.body,
      });

      if (req.path === '/space/api/wiki/v2/tree/m_get_node_info/') {
        const wikiToken = String(req.query?.wiki_tokens ?? '');
        if (wikiToken === 'wikMissing') {
          return { status: 200, headers: {}, data: { code: 0, data: { entities: { nodes: {} } } } };
        }
        return {
          status: 200,
          headers: {},
          data: {
            code: 0,
            data: {
              entities: {
                nodes: {
                  [wikiToken]: {
                    obj_token: 'docResolvedFromWiki',
                    obj_type: 22,
                    title: 'Wiki Doc',
                  },
                },
              },
            },
          },
        };
      }

      if (req.path === DocsEndpoints.clientVars()) {
        const cursor = req.query?.cursor ? String(req.query.cursor) : undefined;
        const docId = String(req.query?.id ?? '');

        if (!cursor) {
          if (options.unsupportedInFetch) {
            return {
              status: 200,
              headers: {},
              data: {
                code: 0,
                data: {
                  id: docId,
                  has_more: false,
                  block_sequence: [docId, 'blk_text_1', 'blk_sheet_1'],
                  block_map: {
                    [docId]: {
                      id: docId,
                      version: 1,
                      data: {
                        type: 'page',
                        children: ['blk_text_1', 'blk_sheet_1'],
                        text: { initialAttributedTexts: { text: { '0': 'Embedded Doc' } } },
                      },
                    },
                    blk_text_1: {
                      id: 'blk_text_1',
                      version: 1,
                      data: {
                        type: 'text',
                        parent_id: docId,
                        text: { initialAttributedTexts: { text: { '0': 'Before sheet' } } },
                      },
                    },
                    blk_sheet_1: {
                      id: 'blk_sheet_1',
                      version: 1,
                      data: {
                        type: 'sheet',
                        parent_id: docId,
                        token: 'sht999',
                      },
                    },
                  },
                },
              },
            };
          }

          return {
            status: 200,
            headers: {},
            data: {
              code: 0,
              data: {
                id: docId,
                has_more: true,
                cursor: 'cursor_page_2',
                block_sequence: [docId, 'blk_p1'],
                block_map: {
                  [docId]: {
                    id: docId,
                    version: 3,
                    data: {
                      type: 'page',
                      children: ['blk_p1', 'blk_img1'],
                      text: { initialAttributedTexts: { text: { '0': 'Architecture Spec' } } },
                    },
                  },
                  blk_p1: {
                    id: 'blk_p1',
                    version: 1,
                    data: {
                      type: 'text',
                      parent_id: docId,
                      text: { initialAttributedTexts: { text: { '0': 'First page paragraph.' } } },
                    },
                  },
                },
              },
            },
          };
        }

        return {
          status: 200,
          headers: {},
          data: {
            code: 0,
            data: {
              id: docId,
              has_more: false,
              block_sequence: ['blk_img1'],
              block_map: {
                blk_img1: {
                  id: 'blk_img1',
                  version: 1,
                  data: {
                    type: 'image',
                    parent_id: docId,
                    image: { token: 'imgTokMedia1', name: 'diagram.png' },
                  },
                },
              },
            },
          },
        };
      }

      if (req.path === DocsEndpoints.meta()) {
        return {
          status: 200,
          headers: {},
          data: {
            code: 0,
            data: {
              token: req.query?.token,
              type: 22,
              title: 'Architecture Spec',
              owner_id: '7408379641524535328',
              edit_user_name: 'Alice',
            },
          },
        };
      }

      if (req.path === DocsEndpoints.search()) {
        return {
          status: 200,
          headers: {},
          data: {
            code: 0,
            data: {
              tokens: ['doc1', 'doc2'],
              entities: {
                objs: {
                  doc1: { token: 'doc1', title: 'Exam Spec', type: 22, url: 'https://acme.larksuite.com/docx/doc1' },
                  doc2: { token: 'doc2', title: 'CLI Spec', type: 22, url: 'https://acme.larksuite.com/docx/doc2' },
                },
              },
            },
          },
        };
      }

      if (req.path === DocsEndpoints.createObj()) {
        return {
          status: 200,
          headers: {},
          data: {
            code: 0,
            data: {
              token: 'docCreated123',
              url: 'https://acme.larksuite.com/docx/docCreated123',
            },
          },
        };
      }

      if (req.path === DocsEndpoints.userChange()) {
        if (options.rejectUserChange) {
          return {
            status: 200,
            headers: {},
            data: {
              code: 1770001,
              msg: 'Collaborative editor state required',
              data: { type: 'REJECT_COMMIT' },
            },
          };
        }
        return {
          status: 200,
          headers: {},
          data: {
            code: 0,
            msg: 'success',
            data: { type: 'ACCEPT_COMMIT', structure_version: 5 },
          },
        };
      }

      if (req.path === DocsEndpoints.trash()) {
        return { status: 200, headers: {}, data: { code: 0, msg: 'success', data: { success: true } } };
      }

      if (req.path === DocsEndpoints.commentList()) {
        return {
          status: 200,
          headers: {},
          data: {
            code: 0,
            data: {
              wholeCommentIDs: ['cmt_1'],
              partCommentIDs: ['cmt_2'],
              finishCommentIDs: [],
              entities: { users: { u1: { id: 'u1', name: 'Alice' } } },
            },
          },
        };
      }

      if (req.path === DocsEndpoints.commentAdd()) {
        return {
          status: 200,
          headers: {},
          data: {
            code: 0,
            data: {
              comment: {
                comment_id: 'cmt_created_1',
                is_whole: Number((req.body as Record<string, unknown>)?.is_whole ?? 1),
              },
            },
          },
        };
      }

      if (req.path === DocsEndpoints.commentReply()) {
        return {
          status: 200,
          headers: {},
          data: {
            code: 0,
            data: {
              comment_id: (req.body as Record<string, unknown>)?.comment_id,
              reply: { reply_id: 'rpl_1', content: (req.body as Record<string, unknown>)?.content },
            },
          },
        };
      }

      if (req.path === DocsEndpoints.commentUpdate()) {
        return {
          status: 200,
          headers: {},
          data: {
            code: 0,
            data: {
              comment_id: (req.body as Record<string, unknown>)?.comment_id,
              finish: 1,
            },
          },
        };
      }

      if (req.path === DocsEndpoints.exportCreate()) {
        return { status: 200, headers: {}, data: { code: 0, data: { ticket: 'tkt_export_1' } } };
      }

      if (req.path === DocsEndpoints.exportResult('tkt_export_1')) {
        exportPollCount += 1;
        const targetPolls = options.exportPollsBeforeDone ?? 1;
        if (exportPollCount < targetPolls) {
          return {
            status: 200,
            headers: {},
            data: { code: 0, data: { result: { job_status: 1 } } },
          };
        }
        return {
          status: 200,
          headers: {},
          data: {
            code: 0,
            data: {
              result: {
                job_status: 0,
                file_token: 'expFileTok777',
                file_name: 'Architecture Spec',
              },
            },
          },
        };
      }

      if (req.path === '/space/api/box/upload/prepare/') {
        uploadCounter += 1;
        return { status: 200, headers: {}, data: { code: 0, data: { upload_id: `up_${uploadCounter}`, num_blocks: 1 } } };
      }

      if (req.path === '/space/api/box/upload/finish/') {
        return {
          status: 200,
          headers: {},
          data: { code: 0, data: { file_token: `uploadedTok_${uploadCounter}` } },
        };
      }

      if (req.path === '/space/api/box/file/cdn_url_v2/') {
        const token = ((req.body as { files?: Array<{ file_token?: string }> })?.files?.[0]?.file_token) ?? 'tok';
        return {
          status: 200,
          headers: {},
          data: { code: 0, data: [{ file_token: token, url: `https://cdn.example.com/${token}` }] },
        };
      }

      throw new Error(`Unexpected API request: ${req.method} ${req.path}`);
    }),
    uploadBinary: vi.fn(async () => ({
      status: 200,
      headers: {},
      data: { code: 0, data: { success_seq_list: [0] } },
    })),
    downloadBinary: vi.fn(async (_url: string, outPath: string) => {
      await fs.mkdir(path.dirname(outPath), { recursive: true });
      await fs.writeFile(outPath, 'binary-content', 'utf8');
      return { path: outPath, bytes: 14 };
    }),
  } as unknown as InternalApiClient;

  return { api, requests };
}

function makeMockUiFallback(markdownResult = '# Exported via UI\n\nEmbedded content'): {
  uiFallback: UiFallbackRunner;
  calls: string[];
} {
  const calls: string[] = [];
  const uiFallback = {
    withPage: vi.fn(async (url: string, fn: (page: PageLike) => Promise<unknown>) => {
      calls.push(url);
      const fakePage: PageLike = {
        url: () => `https://acme.larksuite.com${url}`,
        goto: vi.fn(async () => {}),
        evaluate: vi.fn(async () => markdownResult),
        close: vi.fn(async () => {}),
      };
      return fn(fakePage);
    }),
  } as unknown as UiFallbackRunner;

  return { uiFallback, calls };
}

describe('DocsAdapter & plark docs CLI', () => {
  let tmpDir: string;
  let stdoutWrites: string[];

  beforeEach(async () => {
    tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'plark-docs-test-'));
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

  function createTestProgram(api: InternalApiClient, uiFallback?: UiFallbackRunner) {
    const configStore = new ConfigStore(tmpDir);
    const daemonManager = new DaemonManager(configStore, makeMockLauncher());
    const authManager = new AuthManager(configStore, daemonManager);
    const mediaService = new MediaService(api);
    const docsAdapter = new DocsAdapter(api, mediaService, uiFallback);
    const deps: AppDeps = {
      configStore,
      daemonManager,
      authManager,
      apiClient: api,
      mediaService,
      uiFallback,
      docsAdapter,
    };

    const program = new Command();
    program
      .name('plark')
      .exitOverride()
      .option('--format <format>', 'Output format', 'json');
    registerDocsCommands(program, deps);
    return { program, docsAdapter, deps };
  }

  it('resolves /wiki/ URLs on +fetch, paginates client_vars, downloads media, and defaults CLI output to markdown', async () => {
    const { api, requests } = makeMockApi();
    const { uiFallback, calls } = makeMockUiFallback();
    const { program } = createTestProgram(api, uiFallback);
    const mediaDir = path.join(tmpDir, 'media-out');

    await program.parseAsync([
      'node',
      'plark',
      'docs',
      '+fetch',
      '--doc',
      'https://acme.larksuite.com/wiki/wikDoc999',
      '--download-media',
      mediaDir,
    ]);

    expect(calls).toEqual([]);
    const clientVarCalls = requests.filter((r) => r.path === DocsEndpoints.clientVars());
    expect(clientVarCalls).toHaveLength(2);
    expect(clientVarCalls[0].query?.id).toBe('docResolvedFromWiki');
    expect(clientVarCalls[1].query?.cursor).toBe('cursor_page_2');

    const output = stdoutWrites.at(-1)!;
    expect(output).toContain('# Architecture Spec');
    expect(output).toContain('First page paragraph.');
    expect(output).toContain('![image](lark-media://imgTokMedia1)');

    const downloaded = await fs.readFile(path.join(mediaDir, 'imgTokMedia1'), 'utf8');
    expect(downloaded).toBe('binary-content');
  });

  it('triggers UiFallbackRunner on fetch when hasUnsupportedNodes is true', async () => {
    const { api } = makeMockApi({ unsupportedInFetch: true });
    const { uiFallback, calls } = makeMockUiFallback('# UI Exported Doc\n\nRendered Sheet Table');
    const { docsAdapter } = createTestProgram(api, uiFallback);

    const md = await docsAdapter.fetch('https://acme.larksuite.com/docx/docWithSheet', {
      format: 'markdown',
    });

    expect(calls).toEqual(['/docx/docWithSheet']);
    expect(md).toBe('# UI Exported Doc\n\nRendered Sheet Table');
  });

  it('uploads local Markdown images before inserting blocks on +create', async () => {
    const { api, requests } = makeMockApi();
    const { program } = createTestProgram(api);

    const localImg = path.join(tmpDir, 'diagram.png');
    await fs.writeFile(localImg, 'png-bytes', 'utf8');
    const mdFile = path.join(tmpDir, 'doc.md');
    await fs.writeFile(mdFile, `# New Doc\n\n![diagram](${localImg})\n`, 'utf8');

    await program.parseAsync([
      'node',
      'plark',
      'docs',
      '+create',
      '--title',
      'Design Doc',
      '--file',
      mdFile,
      '--folder-token',
      'fldRoot',
    ]);

    const createIndex = requests.findIndex((r) => r.path === DocsEndpoints.createObj());
    const uploadPrepIndex = requests.findIndex((r) => r.path === '/space/api/box/upload/prepare/');
    const userChangeIndex = requests.findIndex((r) => r.path === DocsEndpoints.userChange());

    expect(createIndex).toBeGreaterThanOrEqual(0);
    expect(uploadPrepIndex).toBeGreaterThan(createIndex);
    expect(userChangeIndex).toBeGreaterThan(uploadPrepIndex);

    expect(requests[uploadPrepIndex].body).toMatchObject({
      mount_point: 'docx_image',
      mount_node_token: 'docCreated123',
      name: 'diagram.png',
    });

    const userChangeBody = JSON.stringify(requests[userChangeIndex].body);
    expect(userChangeBody).toContain('uploadedTok_1');

    const result = JSON.parse(stdoutWrites.at(-1)!);
    expect(result).toMatchObject({
      docToken: 'docCreated123',
      title: 'Design Doc',
      uploadedMedia: [{ path: localImg, mediaToken: 'uploadedTok_1' }],
    });
  });

  it('falls back to UiFallbackRunner on update when user_change rejects', async () => {
    const { api, requests } = makeMockApi({ rejectUserChange: true });
    const { uiFallback, calls } = makeMockUiFallback('updated');
    const { docsAdapter } = createTestProgram(api, uiFallback);

    const res = await docsAdapter.update('docTarget1', {
      mode: 'append',
      content: 'Appended paragraph',
    });

    expect(requests.some((r) => r.path === DocsEndpoints.userChange())).toBe(true);
    expect(calls).toEqual(['/docx/docTarget1']);
    expect(res).toMatchObject({
      docToken: 'docTarget1',
      mode: 'append',
      transport: 'ui_fallback',
    });
  });

  it('performs no write calls when --dry-run is set on +update and +delete', async () => {
    const { api, requests } = makeMockApi();
    const { uiFallback, calls } = makeMockUiFallback();
    const { program } = createTestProgram(api, uiFallback);

    await program.parseAsync([
      'node',
      'plark',
      'docs',
      '+update',
      '--doc',
      'docTarget1',
      '--mode',
      'replace',
      '--content',
      '# Updated\n\nBody',
      '--dry-run',
    ]);

    const updateDry = JSON.parse(stdoutWrites.at(-1)!);
    expect(updateDry).toMatchObject({
      dryRun: true,
      action: 'update',
      docToken: 'docTarget1',
      mode: 'replace',
    });

    await program.parseAsync([
      'node',
      'plark',
      'docs',
      '+delete',
      '--doc',
      'https://acme.larksuite.com/docx/docTarget1',
      '--dry-run',
    ]);

    const deleteDry = JSON.parse(stdoutWrites.at(-1)!);
    expect(deleteDry).toEqual({
      dryRun: true,
      action: 'delete',
      docToken: 'docTarget1',
    });

    expect(requests).toHaveLength(0);
    expect(calls).toHaveLength(0);
  });

  it('executes meta, search, delete, comments, media upload/download, and export polling via CLI', async () => {
    const { api, requests } = makeMockApi({ exportPollsBeforeDone: 2 });
    const { program } = createTestProgram(api);

    await program.parseAsync(['node', 'plark', 'docs', '+meta', '--doc', 'docMeta1']);
    expect(JSON.parse(stdoutWrites.at(-1)!)).toMatchObject({ token: 'docMeta1', title: 'Architecture Spec' });

    await program.parseAsync(['node', 'plark', 'docs', '+search', '--query', 'Spec', '--limit', '5']);
    expect(JSON.parse(stdoutWrites.at(-1)!)).toHaveLength(2);

    await program.parseAsync(['node', 'plark', 'docs', '+comment-list', '--doc', 'docMeta1']);
    expect(JSON.parse(stdoutWrites.at(-1)!)).toMatchObject({ wholeCommentIDs: ['cmt_1'], partCommentIDs: ['cmt_2'] });

    await program.parseAsync([
      'node',
      'plark',
      'docs',
      '+comment-create',
      '--doc',
      'docMeta1',
      '--content',
      'Review note',
      '--block-id',
      'blk_p1',
    ]);
    const addReq = requests.find((r) => r.path === DocsEndpoints.commentAdd())!;
    expect((addReq.body as Record<string, unknown>).is_whole).toBe('0');

    await program.parseAsync([
      'node',
      'plark',
      'docs',
      '+comment-reply',
      '--doc',
      'docMeta1',
      '--comment-id',
      'cmt_created_1',
      '--content',
      'Fixed',
    ]);
    expect(JSON.parse(stdoutWrites.at(-1)!)).toMatchObject({ comment_id: 'cmt_created_1' });

    await program.parseAsync([
      'node',
      'plark',
      'docs',
      '+comment-resolve',
      '--doc',
      'docMeta1',
      '--comment-id',
      'cmt_created_1',
    ]);
    expect(JSON.parse(stdoutWrites.at(-1)!)).toMatchObject({ comment_id: 'cmt_created_1', finish: 1 });

    const outExport = path.join(tmpDir, 'out.pdf');
    await program.parseAsync([
      'node',
      'plark',
      'docs',
      '+export',
      '--doc',
      'docMeta1',
      '--format',
      'pdf',
      '--out',
      outExport,
    ]);
    expect(JSON.parse(stdoutWrites.at(-1)!)).toMatchObject({
      docToken: 'docMeta1',
      format: 'pdf',
      fileToken: 'expFileTok777',
      path: outExport,
    });
    expect(await fs.readFile(outExport, 'utf8')).toBe('binary-content');

    const localAsset = path.join(tmpDir, 'upload.png');
    await fs.writeFile(localAsset, 'img-bytes', 'utf8');
    await program.parseAsync([
      'node',
      'plark',
      'docs',
      '+media-upload',
      '--doc',
      'docMeta1',
      '--file',
      localAsset,
    ]);
    expect(JSON.parse(stdoutWrites.at(-1)!)).toMatchObject({
      mediaToken: 'uploadedTok_1',
      name: 'upload.png',
    });

    const dlOut = path.join(tmpDir, 'dl.png');
    await program.parseAsync([
      'node',
      'plark',
      'docs',
      '+media-download',
      '--media-token',
      'imgTokMedia1',
      '--out',
      dlOut,
    ]);
    expect(JSON.parse(stdoutWrites.at(-1)!)).toMatchObject({ path: dlOut, bytes: 14 });

    await program.parseAsync(['node', 'plark', 'docs', '+delete', '--doc', 'docMeta1']);
    expect(JSON.parse(stdoutWrites.at(-1)!)).toMatchObject({ docToken: 'docMeta1', deleted: true });
  });

  it('rejects invalid formats/modes and missing wiki docs with deterministic errors', async () => {
    const { api } = makeMockApi();
    const { program } = createTestProgram(api);

    await expect(
      program.parseAsync(['node', 'plark', 'docs', '+fetch', '--doc', 'https://acme.larksuite.com/wiki/wikMissing']),
    ).rejects.toBeInstanceOf(NotFoundError);

    await expect(
      program.parseAsync(['node', 'plark', 'docs', '+fetch', '--doc', 'doc1', '--format', 'yaml']),
    ).rejects.toBeInstanceOf(UsageError);

    await expect(
      program.parseAsync([
        'node',
        'plark',
        'docs',
        '+update',
        '--doc',
        'doc1',
        '--mode',
        'invalid',
        '--content',
        'x',
      ]),
    ).rejects.toBeInstanceOf(UsageError);

    await expect(
      program.parseAsync([
        'node',
        'plark',
        'docs',
        '+export',
        '--doc',
        'doc1',
        '--format',
        'txt',
        '--out',
        path.join(tmpDir, 'x.txt'),
      ]),
    ).rejects.toBeInstanceOf(UsageError);
  });

  it('supports +fetch --format json and --format blocks, and internal_api +update modes', async () => {
    const { api, requests } = makeMockApi();
    const { program } = createTestProgram(api);

    await program.parseAsync(['node', 'plark', 'docs', '+fetch', '--doc', 'docJson1', '--format', 'json']);
    const jsonOut = JSON.parse(stdoutWrites.at(-1)!);
    expect(jsonOut).toMatchObject({ docToken: 'docJson1' });
    expect(Array.isArray(jsonOut.blocks)).toBe(true);

    const { program: prog2 } = createTestProgram(api);
    await prog2.parseAsync(['node', 'plark', 'docs', '+fetch', '--doc', 'docBlk1', '--format', 'blocks']);
    const blocksOut = JSON.parse(stdoutWrites.at(-1)!);
    expect(Array.isArray(blocksOut)).toBe(true);
    expect(blocksOut.length).toBeGreaterThan(0);

    const { program: prog3 } = createTestProgram(api);
    await prog3.parseAsync([
      'node',
      'plark',
      'docs',
      '+update',
      '--doc',
      'docTarget1',
      '--mode',
      'patch',
      '--block-id',
      'blk_p1',
      '--content',
      'Patched paragraph',
    ]);
    const updateOut = JSON.parse(stdoutWrites.at(-1)!);
    expect(updateOut).toMatchObject({
      docToken: 'docTarget1',
      mode: 'patch',
      blockId: 'blk_p1',
      transport: 'internal_api',
    });
    expect(requests.some((r) => r.path === DocsEndpoints.userChange())).toBe(true);
  });
});
