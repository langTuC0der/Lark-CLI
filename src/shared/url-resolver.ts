import { NotFoundError, UsageError } from '../core/errors.js';
import type { InternalApiClient } from '../transport/internal-api.js';

export type LarkResourceKind = 'base' | 'docx';

/** Normalized target resolved from a Lark `/base/`, `/docx/`, `/wiki/` URL or bare token. */
export interface ResolvedLarkTarget {
  kind: LarkResourceKind;
  token: string;
  tableId?: string;
  viewId?: string;
  wikiToken?: string;
}

interface WikiNodeInfo {
  obj_token?: string;
  obj_type?: number;
  space_id?: string;
  title?: string;
}

interface WikiNodeInfoResponse {
  code?: number;
  msg?: string;
  data?: {
    entities?: {
      nodes?: Record<string, WikiNodeInfo>;
    };
  };
}

const WIKI_NODE_INFO_PATH = '/space/api/wiki/v2/tree/m_get_node_info/';
const WIKI_OBJ_TYPE_BASE = 8;
const WIKI_OBJ_TYPE_DOCX = 22;

function assertExpectedKind(kind: LarkResourceKind, expectedKind?: LarkResourceKind): void {
  if (expectedKind && kind !== expectedKind) {
    throw new UsageError(
      `Expected a Lark ${expectedKind} target, but resolved ${kind}.`,
      { expectedKind, actualKind: kind },
    );
  }
}

function extractBaseParams(url: URL): { tableId?: string; viewId?: string } {
  const tableId = url.searchParams.get('table')?.trim() || undefined;
  const viewId = url.searchParams.get('view')?.trim() || undefined;
  return {
    ...(tableId ? { tableId } : {}),
    ...(viewId ? { viewId } : {}),
  };
}

function mapWikiObjType(objType: number | undefined, wikiToken: string): LarkResourceKind {
  if (objType === WIKI_OBJ_TYPE_BASE) {
    return 'base';
  }
  if (objType === WIKI_OBJ_TYPE_DOCX) {
    return 'docx';
  }
  throw new UsageError(
    `Unsupported wiki node obj_type ${String(objType)} for wiki token "${wikiToken}".`,
    { wikiToken, objType },
  );
}

/**
 * Resolves a Lark Web URL (`/base/`, `/docx/`, `/wiki/`) or bare token into a normalized
 * `{ kind, token, tableId?, viewId?, wikiToken? }` target.
 */
export async function resolveLarkUrl(
  input: string,
  api: InternalApiClient,
  expectedKind?: LarkResourceKind,
): Promise<ResolvedLarkTarget> {
  const trimmed = input.trim();
  if (!trimmed) {
    throw new UsageError('A Lark URL or token is required.');
  }

  if (!/^https?:\/\//i.test(trimmed)) {
    if (/^[a-zA-Z][a-zA-Z\d+.-]*:/.test(trimmed) || trimmed.includes('/') || /\s/.test(trimmed)) {
      throw new UsageError(`Invalid Lark URL or token: "${trimmed}".`);
    }
    if (!expectedKind) {
      throw new UsageError(
        `Cannot determine resource kind for bare token "${trimmed}" without an expected kind.`,
      );
    }
    return { kind: expectedKind, token: trimmed };
  }

  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    throw new UsageError(`Invalid Lark URL: "${trimmed}".`);
  }

  const segments = parsed.pathname.split('/').filter(Boolean);
  const route = segments[0];
  const token = segments[1];

  if (!token) {
    throw new UsageError(`Missing resource token in Lark URL: "${trimmed}".`);
  }

  if (route === 'base') {
    assertExpectedKind('base', expectedKind);
    return {
      kind: 'base',
      token,
      ...extractBaseParams(parsed),
    };
  }

  if (route === 'docx') {
    assertExpectedKind('docx', expectedKind);
    return {
      kind: 'docx',
      token,
    };
  }

  if (route === 'wiki') {
    const res = await api.request<WikiNodeInfoResponse>({
      method: 'GET',
      path: WIKI_NODE_INFO_PATH,
      query: {
        expand_shortcut: true,
        need_all_detail: false,
        wiki_tokens: token,
      },
    });

    if (res.data?.code !== 0) {
      throw new NotFoundError(
        `Wiki node "${token}" could not be resolved (code: ${String(res.data?.code)}).`,
        { wikiToken: token, code: res.data?.code, msg: res.data?.msg },
      );
    }

    const node = res.data?.data?.entities?.nodes?.[token];
    if (!node || !node.obj_token) {
      throw new NotFoundError(`Wiki node "${token}" was not found.`, { wikiToken: token });
    }

    const kind = mapWikiObjType(node.obj_type, token);
    assertExpectedKind(kind, expectedKind);

    return {
      kind,
      token: node.obj_token,
      wikiToken: token,
      ...(kind === 'base' ? extractBaseParams(parsed) : {}),
    };
  }

  throw new UsageError(`Unsupported Lark URL path "${parsed.pathname}". Expected /base/, /docx/, or /wiki/.`);
}
