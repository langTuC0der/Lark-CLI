import { randomUUID } from 'node:crypto';
import type { DocxBlock } from './markdown.js';

/** Lark Drive/Space object type code for modern Docx documents. */
export const DocxObjType = 22;

export type DocExportFormat = 'md' | 'docx' | 'pdf';

export interface UserChangeOp {
  p: Array<string | number>;
  action?: Record<string, unknown>;
  subType?: Record<string, unknown>;
}

export interface UserChangeEntry {
  id: string;
  version: number;
  payload: {
    ops: UserChangeOp[];
  };
}

export interface UserChangePayload {
  uuid: string;
  page_id: string;
  change_map: Record<string, UserChangeEntry>;
}

/** Isolated Lark Web Docx internal API endpoint URL builders. */
export const DocsEndpoints = {
  clientVars(): string {
    return '/space/api/docx/pages/client_vars';
  },
  meta(): string {
    return '/space/api/meta/';
  },
  exportCreate(): string {
    return '/space/api/export/create/';
  },
  exportResult(ticket: string): string {
    return `/space/api/export/result/${encodeURIComponent(ticket)}`;
  },
  commentList(): string {
    return '/space/api/comment/commentid/all';
  },
  commentAdd(): string {
    return '/space/api/comment/add/';
  },
  commentReply(): string {
    return '/space/api/comment/reply/add/';
  },
  commentUpdate(): string {
    return '/space/api/comment/update/';
  },
  createObj(): string {
    return '/space/api/wiki/v2/tree/create_node/';
  },
  userChange(): string {
    return '/space/api/docx/blocks/user_change';
  },
  trash(): string {
    return '/space/api/explorer/v2/file/trash/';
  },
  search(): string {
    return '/space/api/search/refine_search/';
  },
} as const;

/** Builds query params for `GET /space/api/docx/pages/client_vars`. */
export function buildClientVarsQuery(
  docToken: string,
  cursor?: string,
): Record<string, string | number> {
  return {
    id: docToken,
    mode: 7,
    limit: 250,
    ...(cursor ? { cursor } : {}),
  };
}

/** Builds query params for `GET /space/api/meta/`. */
export function buildMetaQuery(docToken: string): Record<string, string | number> {
  return {
    token: docToken,
    type: DocxObjType,
  };
}

/** Builds POST body for `POST /space/api/export/create/`. */
export function buildExportCreatePayload(docToken: string, format: DocExportFormat) {
  return {
    token: docToken,
    type: 'docx',
    file_extension: format,
    event_source: '6',
    passback: '{"is_lark":true}',
    need_comment: false,
  };
}

/** Builds query params for `GET /space/api/export/result/<ticket>`. */
export function buildExportResultQuery(docToken: string): Record<string, string> {
  return {
    token: docToken,
    type: 'docx',
  };
}

/** Builds query params for `POST /space/api/comment/commentid/all`. */
export function buildCommentListQuery(docToken: string): Record<string, string | number | boolean> {
  return {
    obj_type: DocxObjType,
    token: docToken,
    comment_type_list: 0,
    need_comment_relations: true,
  };
}

/** Builds POST body for `POST /space/api/comment/add/`. */
export function buildCommentAddPayload(docToken: string, content: string, blockId?: string) {
  return {
    obj_type: '22',
    token: docToken,
    biz_type: '0',
    parent_type: '',
    parent_token: '',
    is_whole: blockId ? '0' : '1',
    quote: '',
    content,
    comment_uuid: randomUUID(),
    reply_uuid: randomUUID(),
    extra: '{"image_list":[],"image_extra_list":{}}',
    comment_extra: blockId ? JSON.stringify({ visibility: 0, content_anchor_id: blockId }) : '',
  };
}

/** Builds POST body for `POST /space/api/comment/reply/add/`. */
export function buildCommentReplyPayload(docToken: string, commentId: string, content: string) {
  return {
    obj_type: '22',
    token: docToken,
    biz_type: '0',
    parent_type: '',
    parent_token: '',
    position: '',
    is_whole: '0',
    content,
    comment_id: commentId,
    reply_uuid: randomUUID(),
    extra: '{"image_list":[],"image_extra_list":{}}',
    comment_extra: '',
  };
}

/** Builds POST body for `POST /space/api/comment/update/` to resolve a comment. */
export function buildCommentResolvePayload(docToken: string, commentId: string) {
  return {
    obj_type: '22',
    token: docToken,
    biz_type: '0',
    comment_id: commentId,
    finish: '1',
    client_version: '1',
  };
}

/** Builds POST body for `POST /space/api/wiki/v2/tree/create_node/` (Lark My Document Library / Wiki). */
export function buildCreateObjPayload(title: string, folderToken?: string) {
  return {
    title,
    ua_type: 'Web' as const,
    scene: 'wiki_create' as const,
    node_type: 0 as const,
    obj_type: DocxObjType,
    ...(folderToken ? { parent_wiki_token: folderToken } : {}),
  };
}

/** Builds POST body for `POST /space/api/explorer/v2/file/trash/`. */
export function buildTrashPayload(docToken: string) {
  return {
    token: docToken,
    type: DocxObjType,
  };
}

/** Builds query params for `GET /space/api/search/refine_search/`. */
export function buildSearchQuery(query: string, limit: number): Record<string, string | number> {
  return {
    query,
    count: limit,
    obj_types: '22',
  };
}

function toBlockData(block: DocxBlock, fallbackParentId: string): Record<string, unknown> {
  const raw = block.data ? { ...block.data } : { ...block };
  if (!raw.type && block.type) {
    raw.type = block.type;
  }
  if (!raw.parent_id) {
    raw.parent_id = fallbackParentId;
  }
  if (!Array.isArray(raw.children)) {
    raw.children = [];
  }
  if (!Array.isArray(raw.comments)) {
    raw.comments = [];
  }
  if (!Array.isArray(raw.revisions)) {
    raw.revisions = [];
  }
  delete raw.id;
  delete raw.version;
  return raw;
}

/** Builds a `POST /space/api/docx/blocks/user_change` commit payload for inserting/replacing/patching blocks. */
export function buildUserChangePayload(params: {
  pageId: string;
  pageVersion: number;
  blocks: DocxBlock[];
  insertIndex?: number;
  removeChildIds?: string[];
  patchBlock?: { blockId: string; version: number; data: Record<string, unknown> };
}): UserChangePayload {
  const changeMap: Record<string, UserChangeEntry> = {};

  if (params.patchBlock) {
    changeMap[params.patchBlock.blockId] = {
      id: params.patchBlock.blockId,
      version: params.patchBlock.version,
      payload: {
        ops: [
          {
            p: [],
            action: { oi: params.patchBlock.data },
          },
        ],
      },
    };
    return {
      uuid: randomUUID(),
      page_id: params.pageId,
      change_map: changeMap,
    };
  }

  const childIds = new Set<string>();
  for (const blk of params.blocks) {
    const data = blk.data ?? blk;
    if (Array.isArray(data.children)) {
      for (const cid of data.children) {
        childIds.add(cid);
      }
    }
    if (data.cell_set && typeof data.cell_set === 'object') {
      for (const cell of Object.values(data.cell_set)) {
        if (cell?.block_id) {
          childIds.add(cell.block_id);
        }
      }
    }
  }

  const topLevelBlocks = params.blocks.filter(
    (blk) => (blk.data?.type ?? blk.type) !== 'page' && !childIds.has(blk.id),
  );

  for (const blk of params.blocks) {
    if ((blk.data?.type ?? blk.type) === 'page') {
      continue;
    }
    const blockData = toBlockData(blk, params.pageId);
    changeMap[blk.id] = {
      id: blk.id,
      version: 0,
      payload: {
        ops: [
          {
            p: [],
            action: { oi: blockData },
          },
        ],
      },
    };
  }

  const pageOps: UserChangeOp[] = [];
  if (params.removeChildIds && params.removeChildIds.length > 0) {
    for (let i = params.removeChildIds.length - 1; i >= 0; i -= 1) {
      pageOps.push({
        p: ['children', i],
        action: { ld: params.removeChildIds[i] },
      });
    }
  }

  const startIndex = params.insertIndex ?? 0;
  topLevelBlocks.forEach((blk, offset) => {
    pageOps.push({
      p: ['children', startIndex + offset],
      action: { li: blk.id },
    });
  });

  if (pageOps.length > 0) {
    changeMap[params.pageId] = {
      id: params.pageId,
      version: params.pageVersion,
      payload: {
        ops: pageOps,
      },
    };
  }

  return {
    uuid: randomUUID(),
    page_id: params.pageId,
    change_map: changeMap,
  };
}
