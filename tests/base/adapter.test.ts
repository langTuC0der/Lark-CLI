import * as fs from 'node:fs/promises';
import * as os from 'node:os';
import * as path from 'node:path';
import * as zlib from 'node:zlib';
import { Command } from 'commander';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { BaseAdapter } from '../../src/base/adapter.js';
import { BaseEndpoints } from '../../src/base/endpoints.js';
import { BaseSchemaCache } from '../../src/base/schema-cache.js';
import { registerBaseMetaCommands } from '../../src/commands/base-meta.js';
import type { AppDeps } from '../../src/commands/types.js';
import { ConfigStore } from '../../src/core/config.js';
import { ExitCode, NotFoundError, UsageError } from '../../src/core/errors.js';
import { AuthManager } from '../../src/session/auth.js';
import { DaemonManager, type BrowserLauncher } from '../../src/session/daemon.js';
import type { ApiRequest, InternalApiClient } from '../../src/transport/internal-api.js';

function gzipBase64(payload: unknown): string {
  return zlib.gzipSync(Buffer.from(JSON.stringify(payload), 'utf8')).toString('base64');
}

function makeSampleClientVarsPayload() {
  const baseObj = {
    id: '7527603292843573286',
    token: 'bascnTest123',
    name: 'Project Tracker',
    rev: 13,
    timezone: 'Asia/Bangkok',
    blocks: ['tblMain', 'tblSecond', 'tblTrash'],
    blockInfos: {
      tblMain: { id: 'tblMain', name: 'Tasks' },
      tblSecond: { id: 'tblSecond', name: 'People' },
      tblTrash: { id: 'tblTrash', name: 'Deleted Table' },
    },
    trashTableMap: {
      tblTrash: true,
    },
    baseRoleMap: {
      rolEditor: {
        roleId: 'rolEditor',
        name: 'Editor',
        createdTime: 1758594116,
        updatedTime: 1758594116,
        members: null,
        tableRoleMap: {
          tblMain: { tableId: 'tblMain', perm: 4 },
        },
      },
      rolReviewer: {
        roleId: 'rolReviewer',
        name: 'Reviewer',
        createdTime: 1758594116,
        updatedTime: 1776742319,
        members: [{ memberType: 2, memberId: 'u_100' }],
        tableRoleMap: {
          tblMain: { tableId: 'tblMain', perm: 2 },
        },
      },
    },
  };

  const tableObj = {
    meta: {
      id: 'tblMain',
      rev: 229,
      recordsNum: 42,
    },
    recordCount: 42,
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
            { id: 'opt_todo', name: 'Todo', color: 0 },
            { id: 'opt_done', name: 'Done', color: 1 },
          ],
        },
      },
      fldScore: {
        name: 'Score',
        type: 2,
        fieldUIType: 'Number',
      },
    },
    views: ['vewGrid', 'vewLazy', 'vewForm'],
    viewMap: {
      vewGrid: {
        id: 'vewGrid',
        name: 'All Tasks',
        type: 1,
        isPrivate: false,
        property: {
          fields: ['fldTitle', 'fldStatus', 'fldScore'],
          colInfos: {
            fldTitle: { width: 200, hidden: false },
            fldStatus: { width: 120, hidden: false },
            fldScore: { width: 100, hidden: true },
          },
          sortInfo: [],
          filterInfo: null,
        },
      },
      vewLazy: {
        id: 'vewLazy',
        name: 'Board',
        type: 2,
        isPrivate: false,
      },
      vewForm: {
        id: 'vewForm',
        name: 'Intake Form',
        type: 5,
        isPrivate: false,
        property: {
          fields: ['fldTitle', 'fldStatus'],
          colInfos: {
            fldTitle: { hidden: false },
            fldStatus: { hidden: false },
            fldScore: { hidden: true },
          },
        },
      },
    },
  };

  return {
    code: 0,
    msg: '',
    data: {
      encoding: 0,
      base: gzipBase64(baseObj),
      table: gzipBase64(tableObj),
    },
  };
}

function makeMockApi(handler?: (req: ApiRequest) => Promise<unknown>) {
  const requests: ApiRequest[] = [];
  const requestMock = vi.fn(async (req: ApiRequest) => {
    requests.push(req);
    if (handler) {
      return handler(req);
    }
    if (req.path.includes('/clientvars')) {
      return { status: 200, headers: {}, data: makeSampleClientVarsPayload() };
    }
    if (req.path === BaseEndpoints.viewDetails()) {
      return {
        status: 200,
        headers: {},
        data: {
          code: 0,
          msg: 'success',
          data: {
            gzipViews: gzipBase64({
              vewLazy: {
                id: 'vewLazy',
                name: 'Board',
                type: 2,
                property: {
                  fields: ['fldTitle', 'fldStatus'],
                  colInfos: {
                    fldTitle: { hidden: false },
                    fldStatus: { hidden: false },
                    fldScore: { hidden: true },
                  },
                },
              },
            }),
          },
        },
      };
    }
    if (req.path === BaseEndpoints.createApp()) {
      return {
        status: 200,
        headers: {},
        data: {
          code: 0,
          msg: 'Success',
          data: {
            token: 'bascnCreated999',
            name: (req.body as { name?: string })?.name,
            url: 'https://acme.larksuite.com/base/bascnCreated999',
          },
        },
      };
    }
    if (req.path === BaseEndpoints.copyApp()) {
      return {
        status: 200,
        headers: {},
        data: {
          code: 0,
          msg: 'Success',
          data: {
            token: 'bascnCopied888',
            name: (req.body as { name?: string })?.name,
          },
        },
      };
    }
    if (req.path.includes('/changeset')) {
      return {
        status: 200,
        headers: {},
        data: {
          code: 0,
          msg: 'success',
          data: { rev: 230 },
        },
      };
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
                wikcnBase777: {
                  obj_token: 'bascnTest123',
                  obj_type: 8,
                },
              },
            },
          },
        },
      };
    }
    return { status: 200, headers: {}, data: { code: 0, data: {} } };
  });

  return {
    api: { request: requestMock } as unknown as InternalApiClient,
    requestMock,
    requests,
  };
}

describe('BaseAdapter', () => {
  it('getApp decodes clientvars base blob, excludes trashed tables, and summarizes roles', async () => {
    const { api, requests } = makeMockApi();
    const adapter = new BaseAdapter(api);

    const app = await adapter.getApp('bascnTest123');
    expect(app.token).toBe('bascnTest123');
    expect(app.name).toBe('Project Tracker');
    expect(app.timezone).toBe('Asia/Bangkok');
    expect(app.rev).toBe(13);
    expect(app.tables).toEqual([
      { tableId: 'tblMain', name: 'Tasks' },
      { tableId: 'tblSecond', name: 'People' },
    ]);
    expect(app.roleCount).toBe(2);
    expect(requests[0]?.path).toBe('/space/api/v1/bitable/bascnTest123/clientvars');
    expect(requests[0]?.query).toMatchObject({ needBase: true, viewLazyLoad: true });
  });

  it('getApp throws NotFoundError on Bitable code 3', async () => {
    const { api } = makeMockApi(async () => ({
      status: 200,
      headers: {},
      data: { code: 3, msg: 'Not Found', data: {} },
    }));
    const adapter = new BaseAdapter(api);

    await expect(adapter.getApp('bascnMissing')).rejects.toMatchObject({
      exitCode: ExitCode.NOT_FOUND,
    });
  });

  it('createApp and copyApp post to explorer endpoints and validate inputs', async () => {
    const { api, requests } = makeMockApi();
    const adapter = new BaseAdapter(api);

    const created = await adapter.createApp({ name: 'Q1 Roadmap', folderToken: 'fldRoot' });
    expect(created.token).toBe('bascnCreated999');
    expect(created.name).toBe('Q1 Roadmap');
    expect(requests[0]).toMatchObject({
      method: 'POST',
      path: '/space/api/wiki/v2/tree/create_node/',
      body: {
        title: 'Q1 Roadmap',
        ua_type: 'Web',
        scene: 'wiki_create',
        node_type: 0,
        obj_type: 8,
        parent_wiki_token: 'fldRoot',
      },
    });

    const copied = await adapter.copyApp('bascnTest123', { name: 'Roadmap Copy' });
    expect(copied.token).toBe('bascnCopied888');
    expect(copied.sourceToken).toBe('bascnTest123');
    expect(requests[1]).toMatchObject({
      method: 'POST',
      path: '/space/api/explorer/v2/file/copy/',
      body: { token: 'bascnTest123', type: 8, name: 'Roadmap Copy', folder_token: '' },
    });

    await expect(adapter.createApp({ name: '   ' })).rejects.toBeInstanceOf(UsageError);
  });

  it('handles table CRUD and returns dryRun preview for deleteTable without write calls', async () => {
    const { api, requests } = makeMockApi();
    const adapter = new BaseAdapter(api);

    const tables = await adapter.listTables('bascnTest123');
    expect(tables).toEqual([
      { tableId: 'tblMain', name: 'Tasks' },
      { tableId: 'tblSecond', name: 'People' },
    ]);

    const created = await adapter.createTable('bascnTest123', {
      name: 'Milestones',
      fields: [{ name: 'Name', type: 'text' }],
    });
    expect(created.action).toBe('create_table');
    expect(requests.some((r) => r.method === 'POST' && r.path.includes('/changeset'))).toBe(true);

    const updated = await adapter.updateTable('bascnTest123', 'tblMain', { name: 'All Tasks' });
    expect(updated.action).toBe('update_table');
    expect(updated.name).toBe('All Tasks');

    const countBeforeDryRun = requests.length;
    const preview = await adapter.deleteTable('bascnTest123', 'tblSecond', { dryRun: true });
    expect(preview).toEqual({
      dryRun: true,
      action: 'delete_table',
      target: { baseToken: 'bascnTest123', tableId: 'tblSecond' },
    });
    expect(requests.length).toBe(countBeforeDryRun);

    const deleted = await adapter.deleteTable('bascnTest123', 'tblSecond');
    expect(deleted).toMatchObject({ action: 'delete_table', tableId: 'tblSecond', deleted: true });
  });

  it('handles field CRUD, invalidates schemaCache on mutations, and supports dryRun delete', async () => {
    const { api, requests } = makeMockApi();
    const schemaCache = new BaseSchemaCache(api);
    const adapter = new BaseAdapter(api, schemaCache);

    const fields1 = await adapter.listFields('bascnTest123', 'tblMain');
    expect(fields1.map((f) => f.fieldName)).toEqual(['Title', 'Status', 'Score']);

    // Second listFields uses cached schema (no additional clientvars call)
    const countAfterFirstList = requests.length;
    await adapter.listFields('bascnTest123', 'tblMain');
    expect(requests.length).toBe(countAfterFirstList);

    await adapter.createField('bascnTest123', 'tblMain', {
      name: 'Priority',
      type: 'single_select',
      property: { options: [{ name: 'High' }, { name: 'Low' }] },
    });
    // Cache was invalidated by createField, so next listFields must fetch again
    const countAfterCreate = requests.length;
    await adapter.listFields('bascnTest123', 'tblMain');
    expect(requests.length).toBe(countAfterCreate + 1);

    await adapter.updateField('bascnTest123', 'tblMain', 'fldScore', { name: 'Points' });
    const countAfterUpdate = requests.length;
    await adapter.listFields('bascnTest123', 'tblMain');
    expect(requests.length).toBe(countAfterUpdate + 1);

    const beforeDry = requests.length;
    const dryRes = await adapter.deleteField('bascnTest123', 'tblMain', 'fldScore', { dryRun: true });
    expect(dryRes).toEqual({
      dryRun: true,
      action: 'delete_field',
      target: { baseToken: 'bascnTest123', tableId: 'tblMain', fieldId: 'fldScore' },
    });
    expect(requests.length).toBe(beforeDry);

    await adapter.deleteField('bascnTest123', 'tblMain', 'fldScore');
    const countAfterDelete = requests.length;
    await adapter.listFields('bascnTest123', 'tblMain');
    expect(requests.length).toBe(countAfterDelete + 1);
  });

  it('handles view CRUD, lazy view hydration, setViewVisibleFields, and dryRun delete', async () => {
    const { api, requests } = makeMockApi();
    const schemaCache = new BaseSchemaCache(api);
    const adapter = new BaseAdapter(api, schemaCache);

    const views = await adapter.listViews('bascnTest123', 'tblMain');
    expect(views.map((v) => ({ viewId: v.viewId, name: v.name, type: v.type }))).toEqual([
      { viewId: 'vewGrid', name: 'All Tasks', type: 'grid' },
      { viewId: 'vewLazy', name: 'Board', type: 'kanban' },
      { viewId: 'vewForm', name: 'Intake Form', type: 'form' },
    ]);

    const gridView = await adapter.getView('bascnTest123', 'tblMain', 'vewGrid');
    expect(gridView.visibleFields).toEqual(['Title', 'Status']);

    // Lazy view triggers POST /space/api/bitable/views/
    const lazyView = await adapter.getView('bascnTest123', 'tblMain', 'vewLazy');
    expect(lazyView.name).toBe('Board');
    expect(lazyView.type).toBe('kanban');
    expect(lazyView.visibleFields).toEqual(['Title', 'Status']);
    expect(requests.some((r) => r.method === 'POST' && r.path === '/space/api/bitable/views/')).toBe(
      true,
    );

    await expect(adapter.getView('bascnTest123', 'tblMain', 'vewMissing')).rejects.toBeInstanceOf(
      NotFoundError,
    );

    const createdView = await adapter.createView('bascnTest123', 'tblMain', {
      name: 'Timeline',
      type: 'gantt',
    });
    expect(createdView).toMatchObject({ action: 'create_view', name: 'Timeline', type: 'gantt', typeCode: 4 });

    await expect(
      adapter.createView('bascnTest123', 'tblMain', { name: 'Bad', type: 'unknown' }),
    ).rejects.toBeInstanceOf(UsageError);

    await adapter.updateView('bascnTest123', 'tblMain', 'vewGrid', { name: 'Renamed Grid' });

    const visResult = await adapter.setViewVisibleFields('bascnTest123', 'tblMain', 'vewGrid', [
      'Title',
      'Score',
    ]);
    expect(visResult).toMatchObject({
      action: 'set_view_visible_fields',
      viewId: 'vewGrid',
      visibleFields: ['Title', 'Score'],
      visibleFieldIds: ['fldTitle', 'fldScore'],
    });

    await expect(
      adapter.setViewVisibleFields('bascnTest123', 'tblMain', 'vewGrid', ['NoSuchField']),
    ).rejects.toBeInstanceOf(UsageError);

    const beforeDry = requests.length;
    const dryDelete = await adapter.deleteView('bascnTest123', 'tblMain', 'vewGrid', {
      dryRun: true,
    });
    expect(dryDelete).toEqual({
      dryRun: true,
      action: 'delete_view',
      target: { baseToken: 'bascnTest123', tableId: 'tblMain', viewId: 'vewGrid' },
    });
    expect(requests.length).toBe(beforeDry);

    const deletedView = await adapter.deleteView('bascnTest123', 'tblMain', 'vewGrid');
    expect(deletedView).toMatchObject({ action: 'delete_view', viewId: 'vewGrid', deleted: true });
  });

  it('lists and gets forms (type 5) and lists roles from baseRoleMap', async () => {
    const { api } = makeMockApi();
    const adapter = new BaseAdapter(api);

    const forms = await adapter.listForms('bascnTest123', 'tblMain');
    expect(forms).toHaveLength(1);
    expect(forms[0]).toMatchObject({
      formId: 'vewForm',
      name: 'Intake Form',
      type: 'form',
    });

    const formDetail = await adapter.getForm('bascnTest123', 'tblMain', 'vewForm');
    expect(formDetail.formId).toBe('vewForm');
    expect(formDetail.visibleFields).toEqual(['Title', 'Status']);

    await expect(adapter.getForm('bascnTest123', 'tblMain', 'vewGrid')).rejects.toBeInstanceOf(
      NotFoundError,
    );

    const roles = await adapter.listRoles('bascnTest123');
    expect(roles).toHaveLength(2);
    expect(roles[0]).toMatchObject({
      roleId: 'rolEditor',
      name: 'Editor',
      memberCount: 0,
      tablePermissions: [{ tableId: 'tblMain', perm: 4 }],
    });
    expect(roles[1]).toMatchObject({
      roleId: 'rolReviewer',
      name: 'Reviewer',
      memberCount: 1,
    });
  });
});

describe('registerBaseMetaCommands CLI wiring', () => {
  let tmpDir: string;
  let deps: AppDeps;
  let stdoutWrites: string[];

  function makeLauncher(): BrowserLauncher {
    return {
      launch: vi.fn(async () => ({ pid: 1234, cdpUrl: 'http://127.0.0.1:9222' })),
      isProcessAlive: vi.fn(() => false),
      isCdpHealthy: vi.fn(async () => false),
      stop: vi.fn(async () => {}),
    };
  }

  function createTestProgram(customApi?: InternalApiClient) {
    const { api } = makeMockApi();
    const apiClient = customApi ?? api;
    const schemaCache = new BaseSchemaCache(apiClient);
    const baseAdapter = new BaseAdapter(apiClient, schemaCache);
    const fullDeps: AppDeps = {
      ...deps,
      apiClient,
      schemaCache,
      baseAdapter,
    };
    const program = new Command();
    program.option('--format <format>', 'Output format', 'json');
    const baseCmd = program.command('base').description('Manage Lark Base');
    registerBaseMetaCommands(baseCmd, fullDeps);
    return { program, baseCmd };
  }

  beforeEach(async () => {
    tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'plark-base-meta-test-'));
    const configStore = new ConfigStore(tmpDir);
    const daemonManager = new DaemonManager(configStore, makeLauncher());
    const authManager = new AuthManager(configStore, daemonManager);
    deps = { configStore, daemonManager, authManager };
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

  it('registers all 20 base metadata subcommands', () => {
    const { baseCmd } = createTestProgram();
    const names = baseCmd.commands.map((c) => c.name());
    expect(names).toEqual(
      expect.arrayContaining([
        '+app-get',
        '+app-create',
        '+app-copy',
        '+table-list',
        '+table-create',
        '+table-update',
        '+table-delete',
        '+field-list',
        '+field-create',
        '+field-update',
        '+field-delete',
        '+view-list',
        '+view-get',
        '+view-create',
        '+view-update',
        '+view-set-visible-fields',
        '+view-delete',
        '+form-list',
        '+form-get',
        '+role-list',
      ]),
    );
  });

  it('resolves /wiki/ URL and auto-extracts tableId and viewId from --url', async () => {
    const { api } = makeMockApi();
    const { program } = createTestProgram(api);

    await program.parseAsync([
      'node',
      'plark',
      'base',
      '+view-get',
      '--url',
      'https://acme.larksuite.com/wiki/wikcnBase777?table=tblMain&view=vewGrid',
    ]);

    const out = JSON.parse(stdoutWrites.join(''));
    expect(out.viewId).toBe('vewGrid');
    expect(out.visibleFields).toEqual(['Title', 'Status']);
  });

  it('supports --file for structured input and --dry-run on deletes without network write calls', async () => {
    const { api, requests } = makeMockApi();
    const { program } = createTestProgram(api);

    const specPath = path.join(tmpDir, 'visible.json');
    await fs.writeFile(specPath, JSON.stringify({ visible_fields: ['Title', 'Score'] }), 'utf8');

    await program.parseAsync([
      'node',
      'plark',
      'base',
      '+view-set-visible-fields',
      '--base-token',
      'bascnTest123',
      '--table-id',
      'tblMain',
      '--view-id',
      'vewGrid',
      '--file',
      specPath,
    ]);

    const setOut = JSON.parse(stdoutWrites.at(-1)!);
    expect(setOut.visibleFields).toEqual(['Title', 'Score']);

    const reqCountBeforeDryDelete = requests.length;
    await program.parseAsync([
      'node',
      'plark',
      'base',
      '+field-delete',
      '--base-token',
      'bascnTest123',
      '--table-id',
      'tblMain',
      '--field-id',
      'fldScore',
      '--dry-run',
    ]);
    const dryOut = JSON.parse(stdoutWrites.at(-1)!);
    expect(dryOut).toEqual({
      dryRun: true,
      action: 'delete_field',
      target: { baseToken: 'bascnTest123', tableId: 'tblMain', fieldId: 'fldScore' },
    });
    expect(requests.length).toBe(reqCountBeforeDryDelete);

    await program.parseAsync([
      'node',
      'plark',
      'base',
      '+table-delete',
      '--base-token',
      'bascnTest123',
      '--table-id',
      'tblMain',
      '--dry-run',
    ]);
    expect(JSON.parse(stdoutWrites.at(-1)!)).toEqual({
      dryRun: true,
      action: 'delete_table',
      target: { baseToken: 'bascnTest123', tableId: 'tblMain' },
    });

    await program.parseAsync([
      'node',
      'plark',
      'base',
      '+view-delete',
      '--url',
      'https://acme.larksuite.com/base/bascnTest123?table=tblMain&view=vewGrid',
      '--dry-run',
    ]);
    expect(JSON.parse(stdoutWrites.at(-1)!)).toEqual({
      dryRun: true,
      action: 'delete_view',
      target: { baseToken: 'bascnTest123', tableId: 'tblMain', viewId: 'vewGrid' },
    });
    expect(requests.length).toBe(reqCountBeforeDryDelete);
  });

  it('executes app-create, app-copy, form-list, form-get, and role-list via CLI', async () => {
    const { api } = makeMockApi();
    const { program } = createTestProgram(api);

    await program.parseAsync(['node', 'plark', 'base', '+app-create', '--name', 'New Base']);
    expect(JSON.parse(stdoutWrites.at(-1)!)).toMatchObject({
      token: 'bascnCreated999',
      name: 'New Base',
    });

    await program.parseAsync([
      'node',
      'plark',
      'base',
      '+app-copy',
      '--base-token',
      'bascnTest123',
      '--name',
      'Copied Base',
    ]);
    expect(JSON.parse(stdoutWrites.at(-1)!)).toMatchObject({
      sourceToken: 'bascnTest123',
      token: 'bascnCopied888',
      name: 'Copied Base',
    });

    await program.parseAsync([
      'node',
      'plark',
      'base',
      '+form-list',
      '--base-token',
      'bascnTest123',
      '--table-id',
      'tblMain',
    ]);
    expect(JSON.parse(stdoutWrites.at(-1)!)).toHaveLength(1);

    await program.parseAsync([
      'node',
      'plark',
      'base',
      '+form-get',
      '--base-token',
      'bascnTest123',
      '--table-id',
      'tblMain',
      '--form-id',
      'vewForm',
    ]);
    expect(JSON.parse(stdoutWrites.at(-1)!)).toMatchObject({
      formId: 'vewForm',
      name: 'Intake Form',
    });

    await program.parseAsync(['node', 'plark', 'base', '+role-list', '--base-token', 'bascnTest123']);
    expect(JSON.parse(stdoutWrites.at(-1)!)).toHaveLength(2);
  });

  it('fails fast with UsageError on conflicting target flags or invalid --data JSON', async () => {
    const { api, requests } = makeMockApi();
    const { program } = createTestProgram(api);

    await expect(
      program.parseAsync([
        'node',
        'plark',
        'base',
        '+app-get',
        '--base-token',
        'bascnTest123',
        '--url',
        'https://acme.larksuite.com/base/bascnTest123',
      ]),
    ).rejects.toBeInstanceOf(UsageError);

    await expect(
      program.parseAsync([
        'node',
        'plark',
        'base',
        '+field-create',
        '--base-token',
        'bascnTest123',
        '--table-id',
        'tblMain',
        '--data',
        '{bad-json',
      ]),
    ).rejects.toBeInstanceOf(UsageError);

    expect(requests.length).toBe(0);
  });
});
