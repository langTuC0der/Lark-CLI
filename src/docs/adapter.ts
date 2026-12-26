import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import {
  AuthExpiredError,
  ExitCode,
  NotFoundError,
  PlarkError,
  UsageError,
} from '../core/errors.js';
import type { MediaService } from '../shared/media-service.js';
import { resolveLarkUrl } from '../shared/url-resolver.js';
import type { InternalApiClient } from '../transport/internal-api.js';
import type { PageLike, UiFallbackRunner } from '../transport/ui-fallback.js';
import {
  DocsEndpoints,
  buildClientVarsQuery,
  buildCommentAddPayload,
  buildCommentListQuery,
  buildCommentReplyPayload,
  buildCommentResolvePayload,
  buildCreateObjPayload,
  buildExportCreatePayload,
  buildExportResultQuery,
  buildMetaQuery,
  buildSearchQuery,
  buildTrashPayload,
  buildUserChangePayload,
  type DocExportFormat,
} from './endpoints.js';
import { blocksToMarkdown, markdownToBlocks, type DocxBlock, type DocxBlockData } from './markdown.js';

export type DocFetchFormat = 'markdown' | 'json' | 'blocks';
export type DocUpdateMode = 'append' | 'replace' | 'patch';

interface DocsEnvelope<T = unknown> {
  code?: number;
  msg?: string;
  message?: string;
  data?: T;
}

interface RawClientVarsData {
  id?: string;
  block_map?: Record<string, { id?: string; version?: number; data?: DocxBlockData } | DocxBlock>;
  block_sequence?: string[];
  has_more?: boolean;
  cursor?: string;
}

interface ExportCreateData {
  ticket?: string;
}

interface ExportResultData {
  result?: {
    job_status?: number;
    job_error_msg?: string;
    file_token?: string;
    file_name?: string;
    file_size?: number;
  };
}

interface CreateObjData {
  token?: string;
  obj_token?: string;
  url?: string;
}

interface UserChangeData {
  type?: string;
  structure_version?: number;
  block_map?: Record<string, unknown>;
}

const VALID_FETCH_FORMATS = new Set<DocFetchFormat>(['markdown', 'json', 'blocks']);
const VALID_UPDATE_MODES = new Set<DocUpdateMode>(['append', 'replace', 'patch']);
const VALID_EXPORT_FORMATS = new Set<DocExportFormat>(['md', 'docx', 'pdf']);
const DEFAULT_EXPORT_POLL_MS = 250;
const DEFAULT_EXPORT_MAX_POLLS = 120;

function requireNonEmpty(value: string, label: string): string {
  const trimmed = value?.trim();
  if (!trimmed) {
    throw new UsageError(`${label} is required.`);
  }
  return trimmed;
}

function assertDocsOk<T>(resData: DocsEnvelope<T> | undefined, context: string): T {
  const code = resData?.code;
  if (code === 3 || code === 404) {
    throw new NotFoundError(`${context} was not found.`, {
      code,
      msg: resData?.msg ?? resData?.message,
    });
  }
  if (code !== undefined && code !== 0) {
    throw new PlarkError(
      `${context} failed (code: ${String(code)}).`,
      'DOCS_API_ERROR',
      ExitCode.ERROR,
      {
        code,
        msg: resData?.msg ?? resData?.message,
        data: resData?.data,
      },
    );
  }
  return (resData?.data ?? {}) as T;
}

function normalizeBlockEntry(
  id: string,
  entry: { id?: string; version?: number; data?: DocxBlockData } | DocxBlock,
): DocxBlock {
  if (entry && typeof entry === 'object' && 'data' in entry && entry.data) {
    return {
      id: entry.id ?? id,
      ...(entry.version !== undefined ? { version: entry.version } : {}),
      data: entry.data,
    };
  }
  return {
    ...(entry as DocxBlock),
    id: (entry as DocxBlock)?.id ?? id,
  };
}

function orderBlocks(
  blockMap: Record<string, { id?: string; version?: number; data?: DocxBlockData } | DocxBlock>,
  sequence: string[],
): DocxBlock[] {
  const seen = new Set<string>();
  const ordered: DocxBlock[] = [];

  for (const id of sequence) {
    if (seen.has(id) || !blockMap[id]) {
      continue;
    }
    seen.add(id);
    ordered.push(normalizeBlockEntry(id, blockMap[id]));
  }

  for (const [id, entry] of Object.entries(blockMap)) {
    if (seen.has(id)) {
      continue;
    }
    seen.add(id);
    ordered.push(normalizeBlockEntry(id, entry));
  }

  return ordered;
}

function defaultSleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export interface DocsAdapterOptions {
  exportPollIntervalMs?: number;
  exportMaxPolls?: number;
  sleep?: (ms: number) => Promise<void>;
}

/** Adapter for Lark Docx reading, Markdown conversion, mutations, comments, media, and export. */
export class DocsAdapter {
  private readonly exportPollIntervalMs: number;
  private readonly exportMaxPolls: number;
  private readonly sleep: (ms: number) => Promise<void>;

  constructor(
    private readonly api: InternalApiClient,
    private readonly mediaService: MediaService,
    private readonly uiFallback?: UiFallbackRunner,
    options: DocsAdapterOptions = {},
  ) {
    this.exportPollIntervalMs = options.exportPollIntervalMs ?? DEFAULT_EXPORT_POLL_MS;
    this.exportMaxPolls = options.exportMaxPolls ?? DEFAULT_EXPORT_MAX_POLLS;
    this.sleep = options.sleep ?? defaultSleep;
  }

  private async resolveDocTarget(docInput: string): Promise<{ docToken: string; wikiToken?: string }> {
    const resolved = await resolveLarkUrl(docInput, this.api, 'docx');
    return {
      docToken: resolved.token,
      ...(resolved.wikiToken ? { wikiToken: resolved.wikiToken } : {}),
    };
  }

  private async fetchClientVars(docToken: string): Promise<{
    blockMap: Record<string, { id?: string; version?: number; data?: DocxBlockData } | DocxBlock>;
    blockSequence: string[];
    blocks: DocxBlock[];
  }> {
    const blockMap: Record<string, { id?: string; version?: number; data?: DocxBlockData } | DocxBlock> = {};
    const blockSequence: string[] = [];
    let cursor: string | undefined;
    let hasMore = false;

    do {
      const res = await this.api.request<DocsEnvelope<RawClientVarsData>>({
        method: 'GET',
        path: DocsEndpoints.clientVars(),
        query: buildClientVarsQuery(docToken, cursor),
      });
      const data = assertDocsOk(res.data, `Document "${docToken}"`);
      if (data.block_map && typeof data.block_map === 'object') {
        Object.assign(blockMap, data.block_map);
      }
      if (Array.isArray(data.block_sequence)) {
        blockSequence.push(...data.block_sequence);
      }
      hasMore = Boolean(data.has_more && data.cursor);
      cursor = data.cursor;
    } while (hasMore && cursor);

    return {
      blockMap,
      blockSequence,
      blocks: orderBlocks(blockMap, blockSequence),
    };
  }

  private async uploadLocalImagesForBlocks(
    docToken: string,
    blocks: DocxBlock[],
    baseDir?: string,
  ): Promise<Array<{ path: string; mediaToken: string }>> {
    const uploaded: Array<{ path: string; mediaToken: string }> = [];
    const tokenByLocalPath = new Map<string, string>();
    const rootDir = baseDir ?? process.cwd();

    for (const blk of blocks) {
      const data = blk.data;
      if (data?.type !== 'image' || !data.image?.localPath) {
        continue;
      }
      const rawPath = data.image.localPath;
      let mediaToken = tokenByLocalPath.get(rawPath);
      if (!mediaToken) {
        const resolvedPath = path.isAbsolute(rawPath) ? rawPath : path.resolve(rootDir, rawPath);
        const res = await this.mediaService.uploadForDoc(docToken, resolvedPath);
        mediaToken = res.mediaToken;
        tokenByLocalPath.set(rawPath, mediaToken);
        uploaded.push({ path: rawPath, mediaToken });
      }
      data.image.token = mediaToken;
      delete data.image.localPath;
    }

    return uploaded;
  }

  private async exportMarkdownViaUi(docToken: string): Promise<string> {
    if (!this.uiFallback) {
      throw new PlarkError(
        'Document contains unsupported nodes and no UI fallback runner is configured.',
        'UI_FALLBACK_UNAVAILABLE',
      );
    }
    return this.uiFallback.withPage(`/docx/${encodeURIComponent(docToken)}`, async (page: PageLike) => {
      return page.evaluate(() => {
        const doc = (globalThis as { document?: { body?: { innerText?: string } } }).document;
        return doc?.body?.innerText ?? '';
      });
    });
  }

  private async updateViaUiFallback(
    docToken: string,
    mode: DocUpdateMode,
    content: string,
    blockId?: string,
  ): Promise<unknown> {
    if (!this.uiFallback) {
      throw new PlarkError(
        'UI fallback runner is not configured for collaborative Docx update.',
        'UI_FALLBACK_UNAVAILABLE',
      );
    }
    const result = await this.uiFallback.withPage(
      `/docx/${encodeURIComponent(docToken)}`,
      async (page: PageLike) => {
        const isLivePlaywrightPage = typeof (page as unknown as { keyboard?: unknown }).keyboard === 'object';
        if (isLivePlaywrightPage) {
          // Wait redirect-tolerantly for Lark Docx editor to mount.
          const deadline = Date.now() + 20_000;
          let found = false;
          while (Date.now() < deadline && !found) {
            try {
              found = await page.evaluate(() => {
                const el = document.querySelector('[contenteditable="true"], .docx-editor-container, [data-zone-id]');
                return Boolean(el);
              });
            } catch {
              // Redirect in progress (/docx/ -> /wiki/); retry.
            }
            if (!found) await new Promise((r) => setTimeout(r, 350));
          }
          if (found && (mode === 'append' || mode === 'replace')) {
            await new Promise((r) => setTimeout(r, 1200));
            const pasted = await page.evaluate(
              (payload: { mode: string; content: string }) => {
                const editable = document.querySelector(
                  '[contenteditable="true"]',
                ) as HTMLElement | null;
                if (!editable) return { applied: false, reason: 'No contenteditable element after wait.' };
                editable.focus();
                const sel = window.getSelection();
                const range = document.createRange();
                range.selectNodeContents(editable);
                if (payload.mode === 'append') {
                  range.collapse(false);
                }
                sel?.removeAllRanges();
                sel?.addRange(range);
                const dt = new DataTransfer();
                dt.setData('text/plain', payload.content);
                const ev = new ClipboardEvent('paste', {
                  clipboardData: dt,
                  bubbles: true,
                  cancelable: true,
                });
                editable.dispatchEvent(ev);
                return { applied: true, length: payload.content.length };
              },
              { mode, content },
            );
            await new Promise((r) => setTimeout(r, 1200));
            return pasted;
          }
        }

        return page.evaluate(
          (payload) => {
            const g = globalThis as {
              __plarkDocUpdate?: (input: typeof payload) => unknown;
              document?: {
                querySelector?: (selector: string) => {
                  textContent?: string | null;
                  focus?: () => void;
                } | null;
              };
            };
            if (typeof g.__plarkDocUpdate === 'function') {
              return g.__plarkDocUpdate(payload);
            }
            const editable = g.document?.querySelector?.('[contenteditable="true"]');
            if (editable) {
              editable.focus?.();
              if (payload.mode === 'replace') {
                editable.textContent = payload.content;
                return { applied: true, length: payload.content.length };
              }
              if (payload.mode === 'append') {
                const existing = editable.textContent ?? '';
                editable.textContent = existing ? `${existing}\n${payload.content}` : payload.content;
                return { applied: true, length: payload.content.length };
              }
              return {
                applied: false,
                reason: 'Block-level patch requires __plarkDocUpdate or collaborative editor state.',
              };
            }
            return {
              applied: false,
              reason:
                'No editable Lark Docx container ([contenteditable="true"]) or __plarkDocUpdate hook found.',
            };
          },
          { docToken, mode, content, blockId },
        );
      },
    );

    if (
      result &&
      typeof result === 'object' &&
      'applied' in result &&
      (result as { applied?: unknown }).applied === false
    ) {
      const reason =
        (result as { reason?: string }).reason ??
        'UI fallback could not apply the document update.';
      throw new PlarkError(reason, 'DOCS_UI_FALLBACK_FAILED', ExitCode.ERROR, result);
    }
    if (result === undefined || result === null) {
      throw new PlarkError(
        'UI fallback did not return an update confirmation.',
        'DOCS_UI_FALLBACK_FAILED',
      );
    }
    return result;
  }

  /** Fetches document blocks/JSON or converts to Markdown (falling back to UI export for embedded nodes). */
  async fetch(
    docInput: string,
    opts: { format: DocFetchFormat; downloadMediaDir?: string } = { format: 'markdown' },
  ): Promise<string | unknown> {
    if (!VALID_FETCH_FORMATS.has(opts.format)) {
      throw new UsageError(
        `Unsupported fetch format "${String(opts.format)}". Expected one of: markdown, json, blocks.`,
      );
    }

    const { docToken, wikiToken } = await this.resolveDocTarget(docInput);
    const { blockMap, blockSequence, blocks } = await this.fetchClientVars(docToken);

    if (opts.format === 'blocks') {
      return blocks;
    }

    if (opts.format === 'json') {
      return {
        docToken,
        ...(wikiToken ? { wikiToken } : {}),
        blockSequence,
        blockMap,
        blocks,
      };
    }

    const converted = blocksToMarkdown(blocks);
    if (opts.downloadMediaDir && converted.mediaTokens.length > 0) {
      await fs.mkdir(opts.downloadMediaDir, { recursive: true });
      for (const token of converted.mediaTokens) {
        const dest = path.join(opts.downloadMediaDir, token);
        await this.mediaService.downloadMedia(token, dest);
      }
    }

    if (converted.hasUnsupportedNodes && this.uiFallback) {
      return this.exportMarkdownViaUi(docToken);
    }

    return converted.markdown;
  }

  /** Retrieves document metadata via `GET /space/api/meta/`. */
  async getMeta(docInput: string): Promise<Record<string, unknown>> {
    const { docToken, wikiToken } = await this.resolveDocTarget(docInput);
    const res = await this.api.request<DocsEnvelope<Record<string, unknown>>>({
      method: 'GET',
      path: DocsEndpoints.meta(),
      query: buildMetaQuery(docToken),
    });
    const data = assertDocsOk(res.data, `Document metadata for "${docToken}"`);
    return {
      docToken,
      ...(wikiToken ? { wikiToken } : {}),
      ...data,
    };
  }

  /** Searches Lark Docx documents via `GET /space/api/search/refine_search/`. */
  async search(query: string, limit = 20): Promise<Array<Record<string, unknown>>> {
    const cleanQuery = requireNonEmpty(query, 'Search query');
    if (!Number.isInteger(limit) || limit <= 0) {
      throw new UsageError('--limit must be a positive integer.');
    }

    const res = await this.api.request<
      DocsEnvelope<{
        tokens?: string[];
        items?: Array<Record<string, unknown>>;
        entities?: { objs?: Record<string, Record<string, unknown>> };
      }>
    >({
      method: 'GET',
      path: DocsEndpoints.search(),
      query: buildSearchQuery(cleanQuery, limit),
    });

    const data = assertDocsOk(res.data, 'Document search');
    if (Array.isArray(data.items)) {
      return data.items;
    }
    const objs = data.entities?.objs ?? {};
    if (Array.isArray(data.tokens)) {
      return data.tokens.map((tok) => objs[tok] ?? { token: tok });
    }
    return Object.values(objs);
  }

  /** Creates a new Docx document, uploads any local Markdown images, and inserts parsed blocks. */
  async create(opts: {
    title: string;
    content?: string;
    folderToken?: string;
    baseDir?: string;
  }): Promise<Record<string, unknown>> {
    const title = requireNonEmpty(opts.title, 'Document title');
    const createRes = await this.api.request<DocsEnvelope<CreateObjData>>({
      method: 'POST',
      path: DocsEndpoints.createObj(),
      body: buildCreateObjPayload(title, opts.folderToken?.trim() || undefined),
    });
    const created = assertDocsOk(createRes.data, `Create document "${title}"`);
    const docToken = created.token ?? created.obj_token;
    if (!docToken) {
      throw new PlarkError('Document creation did not return a document token.', 'DOCS_API_ERROR');
    }

    const parsed = markdownToBlocks(opts.content ?? '');
    const uploadedMedia = await this.uploadLocalImagesForBlocks(docToken, parsed.blocks, opts.baseDir);

    let transport: 'internal_api' | 'ui_fallback' | 'none' = 'none';
    if (parsed.blocks.length > 0) {
      const payload = buildUserChangePayload({
        pageId: docToken,
        pageVersion: 1,
        blocks: parsed.blocks,
        insertIndex: 0,
      });
      const changeRes = await this.api.request<DocsEnvelope<UserChangeData>>({
        method: 'POST',
        path: DocsEndpoints.userChange(),
        body: payload,
      });
      if (changeRes.data?.code === 0 && changeRes.data?.data?.type !== 'REJECT_COMMIT') {
        transport = 'internal_api';
      } else if (this.uiFallback) {
        await this.updateViaUiFallback(docToken, 'replace', opts.content ?? '');
        transport = 'ui_fallback';
      } else {
        assertDocsOk(changeRes.data, `Insert initial blocks into "${docToken}"`);
      }
    }

    return {
      docToken,
      title,
      ...(created.url ? { url: created.url } : {}),
      blockCount: parsed.blocks.length,
      uploadedMedia,
      transport,
    };
  }

  /** Updates an existing Docx document (`append` | `replace` | `patch`), falling back to UI if rejected. */
  async update(
    docInput: string,
    opts: {
      mode: DocUpdateMode;
      content: string;
      blockId?: string;
      dryRun?: boolean;
      baseDir?: string;
    },
  ): Promise<Record<string, unknown>> {
    if (!VALID_UPDATE_MODES.has(opts.mode)) {
      throw new UsageError(
        `Unsupported update mode "${String(opts.mode)}". Expected one of: append, replace, patch.`,
      );
    }

    const parsed = markdownToBlocks(opts.content);
    const trimmedBlockId = opts.blockId?.trim();

    if (opts.mode === 'patch') {
      if (!trimmedBlockId) {
        throw new UsageError('Missing required --block-id when --mode is "patch".');
      }
      if (parsed.blocks.length === 0) {
        throw new UsageError('Patch content must produce at least one block.');
      }
      const childIds = new Set<string>();
      for (const blk of parsed.blocks) {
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
      const topLevelBlocks = parsed.blocks.filter(
        (blk) => (blk.data?.type ?? blk.type) !== 'page' && !childIds.has(blk.id),
      );
      if (topLevelBlocks.length > 1) {
        throw new UsageError(
          'Patch mode supports updating a single block; provide single-block content or use --mode replace/append.',
        );
      }
    }

    const { docToken, wikiToken } = await this.resolveDocTarget(docInput);

    if (opts.dryRun) {
      return {
        dryRun: true,
        action: 'update',
        docToken,
        ...(wikiToken ? { wikiToken } : {}),
        mode: opts.mode,
        ...(trimmedBlockId ? { blockId: trimmedBlockId } : {}),
        blockCount: parsed.blocks.length,
        localImagePaths: parsed.localImagePaths,
        blocks: parsed.blocks,
      };
    }

    const uploadedMedia = await this.uploadLocalImagesForBlocks(docToken, parsed.blocks, opts.baseDir);

    let fallbackReason: unknown;
    try {
      const current = await this.fetchClientVars(docToken);
      let pageVersion = 1;
      let existingChildren: string[] = [];
      let targetBlockVersion = 1;
      let targetParentId = docToken;

      const pageEntry = current.blockMap[docToken];
      if (pageEntry && typeof pageEntry === 'object') {
        pageVersion = pageEntry.version ?? 1;
        const pageData = 'data' in pageEntry && pageEntry.data ? pageEntry.data : (pageEntry as DocxBlock);
        existingChildren = Array.isArray(pageData.children) ? pageData.children : [];
      }
      if (trimmedBlockId && current.blockMap[trimmedBlockId]) {
        const targetEntry = current.blockMap[trimmedBlockId];
        targetBlockVersion = targetEntry.version ?? 1;
        const targetData =
          'data' in targetEntry && targetEntry.data ? targetEntry.data : (targetEntry as DocxBlock);
        if (typeof targetData.parent_id === 'string' && targetData.parent_id) {
          targetParentId = targetData.parent_id;
        }
      }

      const firstBlock = parsed.blocks[0];
      const patchBlock =
        opts.mode === 'patch' && trimmedBlockId && firstBlock
          ? (() => {
              const rawFirst = firstBlock.data ? { ...firstBlock.data } : { ...firstBlock };
              delete rawFirst.id;
              delete rawFirst.version;
              return {
                blockId: trimmedBlockId,
                version: targetBlockVersion,
                data: { ...rawFirst, parent_id: targetParentId },
              };
            })()
          : undefined;

      const payload = buildUserChangePayload({
        pageId: docToken,
        pageVersion,
        blocks: parsed.blocks,
        insertIndex: opts.mode === 'append' ? existingChildren.length : 0,
        ...(opts.mode === 'replace' && existingChildren.length > 0
          ? { removeChildIds: existingChildren }
          : {}),
        ...(patchBlock ? { patchBlock } : {}),
      });

      const res = await this.api.request<DocsEnvelope<UserChangeData>>({
        method: 'POST',
        path: DocsEndpoints.userChange(),
        body: payload,
      });

      if (res.data?.code === 0 && res.data?.data?.type !== 'REJECT_COMMIT') {
        return {
          docToken,
          ...(wikiToken ? { wikiToken } : {}),
          mode: opts.mode,
          ...(trimmedBlockId ? { blockId: trimmedBlockId } : {}),
          transport: 'internal_api',
          blockCount: parsed.blocks.length,
          uploadedMedia,
          result: res.data.data ?? {},
        };
      }
      fallbackReason = res.data;
    } catch (err) {
      if (err instanceof AuthExpiredError || err instanceof NotFoundError || err instanceof UsageError) {
        throw err;
      }
      fallbackReason = err;
    }

    if (this.uiFallback) {
      const uiResult = await this.updateViaUiFallback(docToken, opts.mode, opts.content, trimmedBlockId);
      return {
        docToken,
        ...(wikiToken ? { wikiToken } : {}),
        mode: opts.mode,
        ...(trimmedBlockId ? { blockId: trimmedBlockId } : {}),
        transport: 'ui_fallback',
        blockCount: parsed.blocks.length,
        uploadedMedia,
        result: uiResult,
      };
    }

    if (fallbackReason instanceof Error) {
      throw fallbackReason;
    }
    assertDocsOk(fallbackReason as DocsEnvelope<unknown>, `Update document "${docToken}"`);
    return {};
  }

  /** Moves a Docx document to Trash via `POST /space/api/explorer/v2/file/trash/`. */
  async delete(
    docInput: string,
    opts: { dryRun?: boolean } = {},
  ): Promise<Record<string, unknown>> {
    const { docToken, wikiToken } = await this.resolveDocTarget(docInput);
    if (opts.dryRun) {
      return {
        dryRun: true,
        action: 'delete',
        docToken,
        ...(wikiToken ? { wikiToken } : {}),
      };
    }

    const res = await this.api.request<DocsEnvelope<unknown>>({
      method: 'POST',
      path: DocsEndpoints.trash(),
      body: buildTrashPayload(docToken),
    });
    assertDocsOk(res.data, `Delete document "${docToken}"`);
    return {
      docToken,
      ...(wikiToken ? { wikiToken } : {}),
      deleted: true,
    };
  }

  /** Lists comments on a Docx document via `POST /space/api/comment/commentid/all`. */
  async listComments(docInput: string): Promise<Record<string, unknown>> {
    const { docToken } = await this.resolveDocTarget(docInput);
    const res = await this.api.request<DocsEnvelope<Record<string, unknown>>>({
      method: 'POST',
      path: DocsEndpoints.commentList(),
      query: buildCommentListQuery(docToken),
    });
    return assertDocsOk(res.data, `List comments for "${docToken}"`);
  }

  /** Creates a document-level or block-anchored comment via `POST /space/api/comment/add/`. */
  async createComment(
    docInput: string,
    content: string,
    blockId?: string,
  ): Promise<Record<string, unknown>> {
    const cleanContent = requireNonEmpty(content, 'Comment content');
    const { docToken } = await this.resolveDocTarget(docInput);
    const res = await this.api.request<DocsEnvelope<Record<string, unknown>>>({
      method: 'POST',
      path: DocsEndpoints.commentAdd(),
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: buildCommentAddPayload(docToken, cleanContent, blockId?.trim() || undefined),
    });
    return assertDocsOk(res.data, `Create comment on "${docToken}"`);
  }

  /** Replies to an existing comment via `POST /space/api/comment/reply/add/`. */
  async replyComment(
    docInput: string,
    commentId: string,
    content: string,
  ): Promise<Record<string, unknown>> {
    const cleanCommentId = requireNonEmpty(commentId, 'Comment ID');
    const cleanContent = requireNonEmpty(content, 'Reply content');
    const { docToken } = await this.resolveDocTarget(docInput);
    const res = await this.api.request<DocsEnvelope<Record<string, unknown>>>({
      method: 'POST',
      path: DocsEndpoints.commentReply(),
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: buildCommentReplyPayload(docToken, cleanCommentId, cleanContent),
    });
    return assertDocsOk(res.data, `Reply to comment "${cleanCommentId}"`);
  }

  /** Resolves a comment via `POST /space/api/comment/update/`. */
  async resolveComment(docInput: string, commentId: string): Promise<Record<string, unknown>> {
    const cleanCommentId = requireNonEmpty(commentId, 'Comment ID');
    const { docToken } = await this.resolveDocTarget(docInput);
    const res = await this.api.request<DocsEnvelope<Record<string, unknown>>>({
      method: 'POST',
      path: DocsEndpoints.commentUpdate(),
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: buildCommentResolvePayload(docToken, cleanCommentId),
    });
    return assertDocsOk(res.data, `Resolve comment "${cleanCommentId}"`);
  }

  /** Uploads a local image/media asset to a Docx document via `MediaService.uploadForDoc`. */
  async uploadMedia(docInput: string, filePath: string) {
    const { docToken } = await this.resolveDocTarget(docInput);
    return this.mediaService.uploadForDoc(docToken, filePath);
  }

  /** Downloads a Docx media asset via `MediaService.downloadMedia`. */
  async downloadMedia(mediaToken: string, outPath: string) {
    return this.mediaService.downloadMedia(mediaToken, outPath);
  }

  /** Exports a Docx document to `md`, `docx`, or `pdf` by polling export job status and downloading the result. */
  async exportDoc(
    docInput: string,
    format: DocExportFormat,
    outPath: string,
  ): Promise<Record<string, unknown>> {
    if (!VALID_EXPORT_FORMATS.has(format)) {
      throw new UsageError(
        `Unsupported export format "${String(format)}". Expected one of: md, docx, pdf.`,
      );
    }
    const cleanOut = requireNonEmpty(outPath, 'Output path');
    const { docToken, wikiToken } = await this.resolveDocTarget(docInput);

    const createRes = await this.api.request<DocsEnvelope<ExportCreateData>>({
      method: 'POST',
      path: DocsEndpoints.exportCreate(),
      body: buildExportCreatePayload(docToken, format),
    });
    const created = assertDocsOk(createRes.data, `Create export job for "${docToken}"`);
    const ticket = created.ticket;
    if (!ticket) {
      throw new PlarkError('Export job creation did not return a ticket.', 'DOCS_EXPORT_ERROR');
    }

    for (let attempt = 0; attempt < this.exportMaxPolls; attempt += 1) {
      const pollRes = await this.api.request<DocsEnvelope<ExportResultData>>({
        method: 'GET',
        path: DocsEndpoints.exportResult(ticket),
        query: buildExportResultQuery(docToken),
      });
      const pollData = assertDocsOk(pollRes.data, `Poll export job "${ticket}"`);
      const job = pollData.result;

      if (job?.job_status === 0 && job.file_token) {
        const downloaded = await this.mediaService.downloadMedia(job.file_token, cleanOut);
        return {
          docToken,
          ...(wikiToken ? { wikiToken } : {}),
          format,
          ticket,
          fileToken: job.file_token,
          ...(job.file_name ? { fileName: job.file_name } : {}),
          path: downloaded.path,
          bytes: downloaded.bytes,
        };
      }

      if (job?.job_status !== undefined && job.job_status !== 0 && job.job_status !== 1 && job.job_status !== 2) {
        throw new PlarkError(
          `Export job "${ticket}" failed (status: ${String(job.job_status)}): ${job.job_error_msg ?? 'unknown error'}.`,
          'DOCS_EXPORT_ERROR',
          ExitCode.ERROR,
          job,
        );
      }

      await this.sleep(this.exportPollIntervalMs);
    }

    throw new PlarkError(`Export job "${ticket}" timed out waiting for completion.`, 'TIMEOUT');
  }
}
