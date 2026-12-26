import { randomUUID } from 'node:crypto';

/** Text payload shapes encountered across Lark Web Docx `client_vars` and simplified block fixtures. */
export interface DocxTextShape {
  apool?: {
    nextNum?: number;
    numToAttrib?: Record<string, [string, string]>;
  };
  initialAttributedTexts?: {
    attribs?: Record<string, string>;
    text?: Record<string, string>;
  };
  text?: string;
  elements?: Array<{
    text_run?: { content?: string; text_element_style?: Record<string, unknown> };
    mention_user?: { user_id?: string; name?: string };
    mention_doc?: { token?: string; title?: string; url?: string };
  }>;
}

export interface DocxImageData {
  token?: string;
  name?: string;
  localPath?: string;
  width?: number;
  height?: number;
  mimeType?: string;
  caption?: { text?: DocxTextShape };
}

export interface DocxCalloutData {
  kind?: string;
  background_color?: number;
  border_color?: number;
  text_color?: number;
  emoji_id?: string;
}

export interface DocxTableCellRef {
  block_id?: string;
  merge_info?: {
    row_span?: number;
    col_span?: number;
  };
}

/** Normalized or raw Lark Web Docx block representation. */
export interface DocxBlockData {
  type: string;
  parent_id?: string;
  children?: string[];
  text?: DocxTextShape;
  code?: DocxTextShape | string;
  language?: string | number;
  seq?: string;
  image?: DocxImageData;
  callout?: DocxCalloutData;
  rows_id?: string[];
  columns_id?: string[];
  cell_set?: Record<string, DocxTableCellRef>;
  done?: boolean;
  [key: string]: unknown;
}

export interface DocxBlock {
  id: string;
  version?: number;
  type?: string;
  data?: DocxBlockData;
  parent_id?: string;
  children?: string[];
  text?: DocxTextShape;
  code?: DocxTextShape | string;
  language?: string | number;
  seq?: string;
  image?: DocxImageData;
  callout?: DocxCalloutData;
  rows_id?: string[];
  columns_id?: string[];
  cell_set?: Record<string, DocxTableCellRef>;
  done?: boolean;
  [key: string]: unknown;
}

export interface BlocksToMarkdownResult {
  markdown: string;
  mediaTokens: string[];
  hasUnsupportedNodes: boolean;
}

export interface MarkdownToBlocksResult {
  blocks: DocxBlock[];
  localImagePaths: string[];
}

const HEADING_PREFIX_BY_TYPE: Record<string, string> = {
  heading1: '#',
  heading2: '##',
  heading3: '###',
  heading4: '####',
  heading5: '#####',
  heading6: '######',
};

const CALLOUT_EMOJI_TO_KIND: Record<string, string> = {
  bulb: 'TIP',
  pushpin: 'IMPORTANT',
  warning: 'WARNING',
  octagonal_sign: 'CAUTION',
  memo: 'NOTE',
};

const CALLOUT_KIND_TO_EMOJI: Record<string, string> = {
  NOTE: 'memo',
  TIP: 'bulb',
  IMPORTANT: 'pushpin',
  WARNING: 'warning',
  CAUTION: 'octagonal_sign',
};

const LARK_LANG_CODE_TO_NAME: Record<number, string> = {
  1: 'plaintext',
  2: 'abap',
  3: 'ada',
  4: 'apache',
  5: 'apex',
  7: 'bash',
  10: 'c',
  12: 'cpp',
  13: 'csharp',
  14: 'css',
  20: 'dockerfile',
  24: 'go',
  25: 'groovy',
  27: 'html',
  29: 'java',
  30: 'javascript',
  31: 'json',
  32: 'kotlin',
  36: 'markdown',
  43: 'php',
  49: 'python',
  52: 'ruby',
  53: 'rust',
  56: 'shell',
  57: 'sql',
  60: 'swift',
  63: 'typescript',
  67: 'xml',
  68: 'yaml',
};

function getBlockData(block: DocxBlock): DocxBlockData {
  if (block.data && typeof block.data === 'object') {
    return block.data;
  }
  return {
    type: block.type ?? 'unknown',
    parent_id: block.parent_id,
    children: block.children,
    text: block.text,
    code: block.code,
    language: block.language,
    seq: block.seq,
    image: block.image,
    callout: block.callout,
    rows_id: block.rows_id,
    columns_id: block.columns_id,
    cell_set: block.cell_set,
    done: block.done,
  };
}

function extractTextFromShape(shape: DocxTextShape | string | undefined): string {
  if (typeof shape === 'string') {
    return shape;
  }
  if (!shape || typeof shape !== 'object') {
    return '';
  }

  if (shape.initialAttributedTexts?.text) {
    const textMap = shape.initialAttributedTexts.text;
    const keys = Object.keys(textMap).sort((a, b) => Number(a) - Number(b));
    if (keys.length > 0) {
      return keys.map((k) => textMap[k] ?? '').join('');
    }
  }

  if (typeof shape.text === 'string') {
    return shape.text;
  }

  if (Array.isArray(shape.elements)) {
    return shape.elements
      .map((el) => {
        if (el.text_run?.content !== undefined) {
          return el.text_run.content;
        }
        if (el.mention_doc) {
          const label = el.mention_doc.title ?? el.mention_doc.token ?? 'doc';
          return el.mention_doc.url ? `[${label}](${el.mention_doc.url})` : label;
        }
        if (el.mention_user) {
          return el.mention_user.name ?? `@${el.mention_user.user_id ?? 'user'}`;
        }
        return '';
      })
      .join('');
  }

  return '';
}

function resolveCodeLanguage(language: string | number | undefined): string {
  if (typeof language === 'number') {
    return LARK_LANG_CODE_TO_NAME[language] ?? '';
  }
  if (typeof language === 'string') {
    const trimmed = language.trim();
    return trimmed === 'plaintext' || trimmed === 'plain_text' ? '' : trimmed;
  }
  return '';
}

function escapeTableCell(value: string): string {
  return value.replace(/\|/g, '\\|').replace(/\r?\n/g, '<br>');
}

function renderListBlock(
  block: DocxBlock,
  kind: 'bullet' | 'ordered',
  orderNumber: number,
  depth: number,
  blockMap: Map<string, DocxBlock>,
  visited: Set<string>,
  renderNode: (id: string, listDepth: number) => string[],
): string[] {
  const data = getBlockData(block);
  const text = extractTextFromShape(data.text);
  const indent = '  '.repeat(depth);
  const prefix = kind === 'bullet' ? '-' : `${orderNumber}.`;
  const lines = [`${indent}${prefix} ${text}`.trimEnd()];

  let childOrder = 1;
  for (const childId of data.children ?? []) {
    const child = blockMap.get(childId);
    if (!child || visited.has(childId)) {
      continue;
    }
    const childType = getBlockData(child).type;
    if (childType === 'ordered') {
      visited.add(childId);
      lines.push(...renderListBlock(child, 'ordered', childOrder, depth + 1, blockMap, visited, renderNode));
      childOrder += 1;
    } else if (childType === 'bullet') {
      childOrder = 1;
      visited.add(childId);
      lines.push(...renderListBlock(child, 'bullet', 1, depth + 1, blockMap, visited, renderNode));
    } else {
      childOrder = 1;
      lines.push(...renderNode(childId, depth + 1));
    }
  }

  return lines;
}

/**
 * Converts Lark Docx blocks into Markdown, collecting referenced media tokens
 * and flagging whether unsupported/embedded block types were encountered.
 */
export function blocksToMarkdown(blocks: DocxBlock[]): BlocksToMarkdownResult {
  const blockMap = new Map<string, DocxBlock>();
  const orderedIds: string[] = [];
  for (const blk of blocks) {
    if (!blk?.id) {
      continue;
    }
    blockMap.set(blk.id, blk);
    orderedIds.push(blk.id);
  }

  const mediaTokens: string[] = [];
  const seenMedia = new Set<string>();
  let hasUnsupportedNodes = false;
  const visited = new Set<string>();

  const recordMediaToken = (token: string | undefined): void => {
    const trimmed = token?.trim();
    if (trimmed && !seenMedia.has(trimmed)) {
      seenMedia.add(trimmed);
      mediaTokens.push(trimmed);
    }
  };

  const renderTable = (data: DocxBlockData): string => {
    const rows = data.rows_id ?? [];
    const cols = data.columns_id ?? [];
    const cellSet = data.cell_set ?? {};
    if (rows.length === 0 || cols.length === 0) {
      return '';
    }

    const matrix: string[][] = rows.map((rowId) =>
      cols.map((colId) => {
        const cellRef = cellSet[`${rowId}${colId}`] ?? cellSet[`${rowId}_${colId}`];
        const cellBlockId = cellRef?.block_id;
        if (!cellBlockId) {
          return '';
        }
        visited.add(cellBlockId);
        const cellBlock = blockMap.get(cellBlockId);
        if (!cellBlock) {
          return '';
        }
        const cellData = getBlockData(cellBlock);
        const parts: string[] = [];
        const ownText = extractTextFromShape(cellData.text);
        if (ownText) {
          parts.push(ownText);
        }
        for (const childId of cellData.children ?? []) {
          const rendered = renderBlockById(childId, 0);
          if (rendered.length > 0) {
            parts.push(...rendered);
          }
        }
        return escapeTableCell(parts.join(' ').trim());
      }),
    );

    const header = `| ${matrix[0].join(' | ')} |`;
    const separator = `| ${cols.map(() => '---').join(' | ')} |`;
    const body = matrix.slice(1).map((row) => `| ${row.join(' | ')} |`);
    return [header, separator, ...body].join('\n');
  };

  const renderChildrenGroup = (childIds: string[], depth = 0): string[] => {
    const segments: string[] = [];
    let i = 0;

    while (i < childIds.length) {
      const childId = childIds[i];
      const child = blockMap.get(childId);
      if (!child || visited.has(childId)) {
        i += 1;
        continue;
      }

      const childType = getBlockData(child).type;
      if (childType === 'bullet' || childType === 'ordered') {
        const listLines: string[] = [];
        let orderNum = 1;
        while (i < childIds.length) {
          const nextId = childIds[i];
          const nextBlk = blockMap.get(nextId);
          if (!nextBlk || visited.has(nextId)) {
            i += 1;
            continue;
          }
          const nextType = getBlockData(nextBlk).type;
          if (nextType !== childType) {
            break;
          }
          visited.add(nextId);
          listLines.push(
            ...renderListBlock(
              nextBlk,
              childType,
              orderNum,
              depth,
              blockMap,
              visited,
              (id, d) => renderBlockById(id, d),
            ),
          );
          orderNum += 1;
          i += 1;
        }
        if (listLines.length > 0) {
          segments.push(listLines.join('\n'));
        }
        continue;
      }

      const rendered = renderBlockById(childId, depth);
      if (rendered.length > 0) {
        segments.push(rendered.join('\n\n'));
      }
      i += 1;
    }

    return segments;
  };

  const renderBlockById = (blockId: string, depth: number): string[] => {
    if (visited.has(blockId)) {
      return [];
    }
    const block = blockMap.get(blockId);
    if (!block) {
      return [];
    }
    visited.add(blockId);

    const data = getBlockData(block);
    const type = data.type;

    if (type === 'page') {
      const out: string[] = [];
      const title = extractTextFromShape(data.text).trim();
      if (title) {
        out.push(`# ${title}`);
      }
      if (Array.isArray(data.children) && data.children.length > 0) {
        out.push(...renderChildrenGroup(data.children, 0));
      }
      return out;
    }

    if (type in HEADING_PREFIX_BY_TYPE) {
      const text = extractTextFromShape(data.text).trim();
      return text ? [`${HEADING_PREFIX_BY_TYPE[type]} ${text}`] : [];
    }

    if (type === 'text' || type === 'paragraph') {
      const text = extractTextFromShape(data.text);
      const out: string[] = [];
      if (text.length > 0) {
        out.push(text);
      }
      if (Array.isArray(data.children) && data.children.length > 0) {
        out.push(...renderChildrenGroup(data.children, depth));
      }
      return out;
    }

    if (type === 'bullet' || type === 'ordered') {
      return renderListBlock(block, type, 1, depth, blockMap, visited, renderBlockById);
    }

    if (type === 'todo') {
      const text = extractTextFromShape(data.text);
      const mark = data.done ? 'x' : ' ';
      return [`${'  '.repeat(depth)}- [${mark}] ${text}`.trimEnd()];
    }

    if (type === 'code') {
      const lang = resolveCodeLanguage(data.language);
      const codeText = extractTextFromShape(data.code ?? data.text);
      return [`\`\`\`${lang}\n${codeText}\n\`\`\``];
    }

    if (type === 'quote') {
      const text = extractTextFromShape(data.text);
      const lines = text.split(/\r?\n/).map((line) => `> ${line}`.trimEnd());
      return [lines.join('\n')];
    }

    if (type === 'quote_container') {
      const inner = renderChildrenGroup(data.children ?? [], 0).join('\n\n');
      const own = extractTextFromShape(data.text);
      const combined = [own, inner].filter(Boolean).join('\n\n');
      if (!combined) {
        return [];
      }
      return [
        combined
          .split(/\r?\n/)
          .map((line) => (line ? `> ${line}` : '>'))
          .join('\n'),
      ];
    }

    if (type === 'callout') {
      const kind =
        data.callout?.kind?.toUpperCase() ||
        (data.callout?.emoji_id ? CALLOUT_EMOJI_TO_KIND[data.callout.emoji_id] : undefined) ||
        'NOTE';
      const own = extractTextFromShape(data.text);
      const inner = renderChildrenGroup(data.children ?? [], 0).join('\n\n');
      const body = [own, inner].filter(Boolean).join('\n\n');
      const bodyLines = body
        ? body.split(/\r?\n/).map((line) => (line ? `> ${line}` : '>'))
        : [];
      return [[`> [!${kind}]`, ...bodyLines].join('\n')];
    }

    if (type === 'divider') {
      return ['---'];
    }

    if (type === 'image') {
      const token = data.image?.token;
      recordMediaToken(token);
      const caption = extractTextFromShape(data.image?.caption?.text).trim();
      const alt = caption || 'image';
      if (token) {
        return [`![${alt}](lark-media://${token})`];
      }
      if (data.image?.localPath) {
        return [`![${alt}](${data.image.localPath})`];
      }
      return [];
    }

    if (type === 'table') {
      const rendered = renderTable(data);
      return rendered ? [rendered] : [];
    }

    if (type === 'table_cell') {
      const parts: string[] = [];
      const own = extractTextFromShape(data.text);
      if (own) {
        parts.push(own);
      }
      if (Array.isArray(data.children) && data.children.length > 0) {
        parts.push(...renderChildrenGroup(data.children, 0));
      }
      return parts;
    }

    hasUnsupportedNodes = true;
    return [`<!-- unsupported block: ${type} -->`];
  };

  const pageBlocks = blocks.filter((b) => getBlockData(b).type === 'page');
  const sections: string[] = [];

  if (pageBlocks.length > 0) {
    for (const page of pageBlocks) {
      sections.push(...renderBlockById(page.id, 0));
    }
  } else {
    const referencedChildren = new Set<string>();
    for (const blk of blocks) {
      const data = getBlockData(blk);
      for (const cid of data.children ?? []) {
        referencedChildren.add(cid);
      }
      if (data.cell_set) {
        for (const cell of Object.values(data.cell_set)) {
          if (cell?.block_id) {
            referencedChildren.add(cell.block_id);
          }
        }
      }
    }
    const topIds = orderedIds.filter((id) => !referencedChildren.has(id));
    sections.push(...renderChildrenGroup(topIds, 0));
  }

  return {
    markdown: sections.filter((s) => s.length > 0).join('\n\n'),
    mediaTokens,
    hasUnsupportedNodes,
  };
}

function makeAttributedText(text: string): DocxTextShape {
  return {
    apool: { nextNum: 0, numToAttrib: {} },
    initialAttributedTexts: {
      attribs: { '0': '' },
      text: { '0': text },
    },
  };
}

function makeBlock(
  type: string,
  extra: Partial<DocxBlockData> = {},
  id = `blk_${randomUUID().replace(/-/g, '').slice(0, 16)}`,
): DocxBlock {
  return {
    id,
    version: 1,
    data: {
      type,
      children: [],
      ...extra,
    },
  };
}

function parseTableRow(line: string): string[] {
  let trimmed = line.trim();
  if (trimmed.startsWith('|')) {
    trimmed = trimmed.slice(1);
  }
  if (trimmed.endsWith('|')) {
    trimmed = trimmed.slice(0, -1);
  }
  const cells: string[] = [];
  let current = '';
  for (let i = 0; i < trimmed.length; i += 1) {
    if (trimmed[i] === '\\' && trimmed[i + 1] === '|') {
      current += '|';
      i += 1;
    } else if (trimmed[i] === '|') {
      cells.push(current.trim());
      current = '';
    } else {
      current += trimmed[i];
    }
  }
  cells.push(current.trim());
  return cells;
}

function isTableSeparatorLine(line: string): boolean {
  const trimmed = line.trim();
  if (!trimmed.includes('|')) {
    return false;
  }
  const cells = parseTableRow(trimmed);
  return cells.length > 0 && cells.every((cell) => /^:?-{3,}:?$/.test(cell));
}

function isLocalImageTarget(src: string): boolean {
  const lower = src.toLowerCase();
  return (
    !lower.startsWith('http://') &&
    !lower.startsWith('https://') &&
    !lower.startsWith('lark-media://') &&
    !lower.startsWith('data:')
  );
}

/**
 * Parses Markdown into Lark Docx blocks and extracts local image paths
 * (`![alt](./path)`) that need to be uploaded via `MediaService`.
 */
export function markdownToBlocks(markdown: string): MarkdownToBlocksResult {
  const lines = markdown.replace(/\r\n/g, '\n').split('\n');
  const blocks: DocxBlock[] = [];
  const localImagePaths: string[] = [];

  const createImageBlock = (alt: string, src: string): DocxBlock => {
    const cleanSrc = src.trim();
    if (cleanSrc.startsWith('lark-media://')) {
      const token = cleanSrc.slice('lark-media://'.length);
      return makeBlock('image', {
        image: {
          token,
          name: alt || 'image',
        },
      });
    }
    if (isLocalImageTarget(cleanSrc)) {
      localImagePaths.push(cleanSrc);
      return makeBlock('image', {
        image: {
          token: '',
          localPath: cleanSrc,
          name: alt || 'image',
        },
      });
    }
    return makeBlock('text', {
      text: makeAttributedText(`![${alt}](${cleanSrc})`),
    });
  };

  let i = 0;
  while (i < lines.length) {
    const line = lines[i];
    const trimmed = line.trim();

    if (!trimmed) {
      i += 1;
      continue;
    }

    // Fenced code block (``` or ~~~)
    const fenceMatch = trimmed.match(/^(```+|~~~+)\s*(.*)$/);
    if (fenceMatch) {
      const fence = fenceMatch[1];
      const fenceChar = fence[0];
      const language = fenceMatch[2].trim();
      const codeLines: string[] = [];
      i += 1;
      while (i < lines.length) {
        const currentTrimmed = lines[i].trim();
        if (currentTrimmed.startsWith(fenceChar.repeat(fence.length)) && currentTrimmed.replaceAll(fenceChar, '') === '') {
          i += 1;
          break;
        }
        codeLines.push(lines[i]);
        i += 1;
      }
      blocks.push(
        makeBlock('code', {
          language: language || 'plaintext',
          text: makeAttributedText(codeLines.join('\n')),
        }),
      );
      continue;
    }

    // Heading (# .. ######)
    const headingMatch = line.match(/^\s{0,3}(#{1,6})\s+(.*)$/);
    if (headingMatch) {
      const level = headingMatch[1].length;
      const text = headingMatch[2].replace(/\s+#+\s*$/, '').trim();
      blocks.push(makeBlock(`heading${level}`, { text: makeAttributedText(text) }));
      i += 1;
      continue;
    }

    // Divider (---, ***, ___)
    if (/^\s{0,3}([-*_])(?:\s*\1){2,}\s*$/.test(line)) {
      blocks.push(makeBlock('divider'));
      i += 1;
      continue;
    }

    // Standalone image (![alt](src))
    const imageMatch = trimmed.match(/^!\[([^\]]*)\]\(([^)]+)\)$/);
    if (imageMatch) {
      blocks.push(createImageBlock(imageMatch[1], imageMatch[2]));
      i += 1;
      continue;
    }

    // GFM Table
    if (
      line.includes('|') &&
      i + 1 < lines.length &&
      isTableSeparatorLine(lines[i + 1])
    ) {
      const tableRows: string[][] = [parseTableRow(line)];
      i += 2;
      while (i < lines.length && lines[i].trim().includes('|')) {
        tableRows.push(parseTableRow(lines[i]));
        i += 1;
      }

      const colCount = Math.max(...tableRows.map((r) => r.length));
      const tableId = `tbl_${randomUUID().replace(/-/g, '').slice(0, 12)}`;
      const rowsId = tableRows.map((_, rIdx) => `row_${rIdx}_${randomUUID().slice(0, 6)}`);
      const colsId = Array.from({ length: colCount }, (_, cIdx) => `col_${cIdx}_${randomUUID().slice(0, 6)}`);
      const cellSet: Record<string, DocxTableCellRef> = {};
      const cellBlocks: DocxBlock[] = [];

      for (let r = 0; r < tableRows.length; r += 1) {
        for (let c = 0; c < colCount; c += 1) {
          const cellText = tableRows[r][c] ?? '';
          const cellId = `tc_${r}_${c}_${randomUUID().slice(0, 8)}`;
          const cellTextId = `tct_${r}_${c}_${randomUUID().slice(0, 8)}`;
          cellSet[`${rowsId[r]}${colsId[c]}`] = {
            block_id: cellId,
            merge_info: { row_span: 1, col_span: 1 },
          };
          cellBlocks.push(
            makeBlock(
              'table_cell',
              {
                parent_id: tableId,
                children: [cellTextId],
              },
              cellId,
            ),
            makeBlock(
              'text',
              {
                parent_id: cellId,
                text: makeAttributedText(cellText),
              },
              cellTextId,
            ),
          );
        }
      }

      blocks.push(
        makeBlock(
          'table',
          {
            rows_id: rowsId,
            columns_id: colsId,
            cell_set: cellSet,
          },
          tableId,
        ),
        ...cellBlocks,
      );
      continue;
    }

    // Callout or Blockquote (> ...)
    if (/^\s*>\s?/.test(line)) {
      const quoteLines: string[] = [];
      while (i < lines.length && /^\s*>\s?/.test(lines[i])) {
        quoteLines.push(lines[i].replace(/^\s*>\s?/, ''));
        i += 1;
      }

      const calloutHeader = quoteLines[0]?.trim().match(/^\[!(NOTE|TIP|IMPORTANT|WARNING|CAUTION)\]$/i);
      if (calloutHeader) {
        const kind = calloutHeader[1].toUpperCase();
        const bodyText = quoteLines.slice(1).join('\n').trim();
        const calloutId = `cal_${randomUUID().replace(/-/g, '').slice(0, 12)}`;
        const childTextId = `calt_${randomUUID().replace(/-/g, '').slice(0, 12)}`;
        const childIds = bodyText ? [childTextId] : [];
        blocks.push(
          makeBlock(
            'callout',
            {
              children: childIds,
              callout: {
                kind,
                emoji_id: CALLOUT_KIND_TO_EMOJI[kind] ?? 'memo',
              },
            },
            calloutId,
          ),
        );
        if (bodyText) {
          blocks.push(
            makeBlock(
              'text',
              {
                parent_id: calloutId,
                text: makeAttributedText(bodyText),
              },
              childTextId,
            ),
          );
        }
      } else {
        blocks.push(
          makeBlock('quote', {
            text: makeAttributedText(quoteLines.join('\n')),
          }),
        );
      }
      continue;
    }

    // Bullet list (- , * , + )
    const bulletMatch = line.match(/^(\s*)[-*+]\s+(.*)$/);
    if (bulletMatch) {
      blocks.push(
        makeBlock('bullet', {
          text: makeAttributedText(bulletMatch[2]),
        }),
      );
      i += 1;
      continue;
    }

    // Ordered list (1. , 2. )
    const orderedMatch = line.match(/^(\s*)\d+\.\s+(.*)$/);
    if (orderedMatch) {
      blocks.push(
        makeBlock('ordered', {
          seq: 'auto',
          text: makeAttributedText(orderedMatch[2]),
        }),
      );
      i += 1;
      continue;
    }

    // Paragraph (gather consecutive plain lines until blank or block starter)
    const paraLines: string[] = [];
    while (i < lines.length) {
      const cur = lines[i];
      const curTrim = cur.trim();
      if (
        !curTrim ||
        /^(```+|~~~+)/.test(curTrim) ||
        /^\s{0,3}#{1,6}\s+/.test(cur) ||
        /^\s{0,3}([-*_])(?:\s*\1){2,}\s*$/.test(cur) ||
        /^!\[([^\]]*)\]\(([^)]+)\)$/.test(curTrim) ||
        /^\s*>\s?/.test(cur) ||
        /^(\s*)[-*+]\s+/.test(cur) ||
        /^(\s*)\d+\.\s+/.test(cur) ||
        (cur.includes('|') && i + 1 < lines.length && isTableSeparatorLine(lines[i + 1]))
      ) {
        break;
      }
      paraLines.push(cur);
      i += 1;
    }

    const paragraphText = paraLines.join('\n').trim();
    if (paragraphText) {
      // Collect any inline local images embedded inside paragraph text
      const inlineImageRe = /!\[([^\]]*)\]\(([^)]+)\)/g;
      let match: RegExpExecArray | null;
      while ((match = inlineImageRe.exec(paragraphText)) !== null) {
        if (isLocalImageTarget(match[2].trim())) {
          localImagePaths.push(match[2].trim());
        }
      }
      blocks.push(
        makeBlock('text', {
          text: makeAttributedText(paragraphText),
        }),
      );
    }
  }

  return {
    blocks,
    localImagePaths,
  };
}
