import { describe, it, expect, vi } from 'vitest';
import { ExitCode, NotFoundError, UsageError } from '../../src/core/errors.js';
import type { InternalApiClient } from '../../src/transport/internal-api.js';
import { resolveLarkUrl } from '../../src/shared/url-resolver.js';

function makeMockApi(requestImpl?: InternalApiClient['request']): {
  api: InternalApiClient;
  requestMock: ReturnType<typeof vi.fn>;
} {
  const requestMock = vi.fn(
    requestImpl ??
      (async () => ({
        status: 200,
        data: { code: 0, data: { entities: { nodes: {} } } },
        headers: {},
      })),
  );
  return {
    api: { request: requestMock } as unknown as InternalApiClient,
    requestMock,
  };
}

describe('resolveLarkUrl', () => {
  it('resolves /base/ URL syntactically with table and view query params without API calls', async () => {
    const { api, requestMock } = makeMockApi();

    const result = await resolveLarkUrl(
      'https://acme.larksuite.com/base/bascn123?table=tbl456&view=vew789',
      api,
    );

    expect(result).toEqual({
      kind: 'base',
      token: 'bascn123',
      tableId: 'tbl456',
      viewId: 'vew789',
    });
    expect(requestMock).not.toHaveBeenCalled();
  });

  it('resolves /docx/ URL syntactically without API calls', async () => {
    const { api, requestMock } = makeMockApi();

    const result = await resolveLarkUrl('https://acme.larksuite.com/docx/doxcn999', api);

    expect(result).toEqual({
      kind: 'docx',
      token: 'doxcn999',
    });
    expect(requestMock).not.toHaveBeenCalled();
  });

  it('resolves /wiki/ URL pointing to a Base (obj_type 8) and preserves table/view query params', async () => {
    const { api, requestMock } = makeMockApi(async () => ({
      status: 200,
      headers: {},
      data: {
        code: 0,
        data: {
          entities: {
            nodes: {
              wikcn777: {
                obj_token: 'bascn123',
                obj_type: 8,
                space_id: '7579832144151744223',
                title: 'Project Tracker',
              },
            },
          },
        },
      },
    }));

    const result = await resolveLarkUrl(
      'https://acme.larksuite.com/wiki/wikcn777?table=tbl111&view=vew222',
      api,
    );

    expect(requestMock).toHaveBeenCalledTimes(1);
    expect(requestMock).toHaveBeenCalledWith({
      method: 'GET',
      path: '/space/api/wiki/v2/tree/m_get_node_info/',
      query: {
        expand_shortcut: true,
        need_all_detail: false,
        wiki_tokens: 'wikcn777',
      },
    });
    expect(result).toEqual({
      kind: 'base',
      token: 'bascn123',
      wikiToken: 'wikcn777',
      tableId: 'tbl111',
      viewId: 'vew222',
    });
  });

  it('resolves /wiki/ URL pointing to a Docx (obj_type 22)', async () => {
    const { api, requestMock } = makeMockApi(async () => ({
      status: 200,
      headers: {},
      data: {
        code: 0,
        data: {
          entities: {
            nodes: {
              wikcn888: {
                obj_token: 'doxcn888',
                obj_type: 22,
                space_id: '7579832144151744223',
                title: 'Design Doc',
              },
            },
          },
        },
      },
    }));

    const result = await resolveLarkUrl('https://acme.larksuite.com/wiki/wikcn888', api, 'docx');

    expect(requestMock).toHaveBeenCalledTimes(1);
    expect(result).toEqual({
      kind: 'docx',
      token: 'doxcn888',
      wikiToken: 'wikcn888',
    });
  });

  it('rejects with UsageError when /wiki/ resolved kind mismatches expectedKind', async () => {
    const { api } = makeMockApi(async () => ({
      status: 200,
      headers: {},
      data: {
        code: 0,
        data: {
          entities: {
            nodes: {
              wikcn777: {
                obj_token: 'bascn123',
                obj_type: 8,
              },
            },
          },
        },
      },
    }));

    await expect(
      resolveLarkUrl('https://acme.larksuite.com/wiki/wikcn777', api, 'docx'),
    ).rejects.toSatisfy((err: unknown) => err instanceof UsageError && err.exitCode === ExitCode.USAGE);
  });

  it('rejects with UsageError when direct /base/ or /docx/ URL mismatches expectedKind', async () => {
    const { api } = makeMockApi();

    await expect(
      resolveLarkUrl('https://acme.larksuite.com/base/bascn123', api, 'docx'),
    ).rejects.toBeInstanceOf(UsageError);

    await expect(
      resolveLarkUrl('https://acme.larksuite.com/docx/doxcn999', api, 'base'),
    ).rejects.toBeInstanceOf(UsageError);
  });

  it('throws NotFoundError when wiki node is missing or API returns non-zero code', async () => {
    const { api: missingNodeApi } = makeMockApi(async () => ({
      status: 200,
      headers: {},
      data: {
        code: 0,
        data: { entities: { nodes: {} } },
      },
    }));

    await expect(
      resolveLarkUrl('https://acme.larksuite.com/wiki/wikcnMissing', missingNodeApi),
    ).rejects.toSatisfy((err: unknown) => err instanceof NotFoundError && err.exitCode === ExitCode.NOT_FOUND);

    const { api: errorCodeApi } = makeMockApi(async () => ({
      status: 200,
      headers: {},
      data: {
        code: 131005,
        msg: 'node not found',
      },
    }));

    await expect(
      resolveLarkUrl('https://acme.larksuite.com/wiki/wikcnErr', errorCodeApi),
    ).rejects.toBeInstanceOf(NotFoundError);
  });

  it('throws UsageError when wiki node has unsupported obj_type', async () => {
    const { api } = makeMockApi(async () => ({
      status: 200,
      headers: {},
      data: {
        code: 0,
        data: {
          entities: {
            nodes: {
              wikcnSheet: {
                obj_token: 'shtcn123',
                obj_type: 3,
              },
            },
          },
        },
      },
    }));

    await expect(
      resolveLarkUrl('https://acme.larksuite.com/wiki/wikcnSheet', api),
    ).rejects.toBeInstanceOf(UsageError);
  });

  it('accepts raw bare tokens when expectedKind is provided without API calls', async () => {
    const { api, requestMock } = makeMockApi();

    await expect(resolveLarkUrl('bascnBare123', api, 'base')).resolves.toEqual({
      kind: 'base',
      token: 'bascnBare123',
    });
    await expect(resolveLarkUrl('doxcnBare999', api, 'docx')).resolves.toEqual({
      kind: 'docx',
      token: 'doxcnBare999',
    });
    expect(requestMock).not.toHaveBeenCalled();
  });

  it('throws UsageError for bare token without expectedKind, empty input, or unsupported URL path', async () => {
    const { api } = makeMockApi();

    await expect(resolveLarkUrl('bascnBare123', api)).rejects.toBeInstanceOf(UsageError);
    await expect(resolveLarkUrl('   ', api, 'base')).rejects.toBeInstanceOf(UsageError);
    await expect(resolveLarkUrl('https://acme.larksuite.com/sheets/shtcn123', api)).rejects.toBeInstanceOf(
      UsageError,
    );
  });
});
