import { describe, expect, it } from 'vitest';
import {
  blocksToMarkdown,
  markdownToBlocks,
  type DocxBlock,
} from '../../src/docs/markdown.js';

function makeLarkTextBlock(
  id: string,
  type: string,
  text: string,
  extra: Record<string, unknown> = {},
): DocxBlock {
  return {
    id,
    version: 1,
    data: {
      type,
      parent_id: 'page_root',
      children: [],
      text: {
        apool: { nextNum: 0, numToAttrib: {} },
        initialAttributedTexts: {
          attribs: { '0': '' },
          text: { '0': text },
        },
      },
      ...extra,
    },
  };
}

describe('docs markdown serializer', () => {
  it('round-trips headings (#..###), paragraphs, bullet/ordered lists, code blocks, quotes, callouts, dividers, tables, and image tokens', () => {
    const markdownInput = [
      '# Heading One',
      '',
      '## Heading Two',
      '',
      '### Heading Three',
      '',
      'This is a regular paragraph with plain text.',
      '',
      '- Bullet one',
      '- Bullet two',
      '',
      '1. First item',
      '2. Second item',
      '',
      '```typescript',
      'const x = 42;',
      'console.log(x);',
      '```',
      '',
      '> Quoted line one',
      '> Quoted line two',
      '',
      '> [!NOTE]',
      '> Important callout body',
      '',
      '---',
      '',
      '| Name | Role |',
      '| --- | --- |',
      '| Alice | Admin |',
      '| Bob | Editor |',
      '',
      '![image](lark-media://imgTok123)',
    ].join('\n');

    const parsed = markdownToBlocks(markdownInput);
    expect(parsed.localImagePaths).toEqual([]);
    expect(parsed.blocks.length).toBeGreaterThan(0);

    const rendered = blocksToMarkdown(parsed.blocks);
    expect(rendered.hasUnsupportedNodes).toBe(false);
    expect(rendered.mediaTokens).toEqual(['imgTok123']);

    expect(rendered.markdown).toContain('# Heading One');
    expect(rendered.markdown).toContain('## Heading Two');
    expect(rendered.markdown).toContain('### Heading Three');
    expect(rendered.markdown).toContain('This is a regular paragraph with plain text.');
    expect(rendered.markdown).toContain('- Bullet one');
    expect(rendered.markdown).toContain('- Bullet two');
    expect(rendered.markdown).toContain('1. First item');
    expect(rendered.markdown).toContain('2. Second item');
    expect(rendered.markdown).toContain('```typescript\nconst x = 42;\nconsole.log(x);\n```');
    expect(rendered.markdown).toContain('> Quoted line one\n> Quoted line two');
    expect(rendered.markdown).toContain('> [!NOTE]\n> Important callout body');
    expect(rendered.markdown).toContain('---');
    expect(rendered.markdown).toContain('| Name | Role |\n| --- | --- |\n| Alice | Admin |\n| Bob | Editor |');
    expect(rendered.markdown).toContain('![image](lark-media://imgTok123)');
  });

  it('extracts local image paths from Markdown without including HTTP or lark-media URLs', () => {
    const md = [
      '# Images',
      '',
      '![local diagram](./img.png)',
      '',
      '![nested asset](assets/screenshot.jpg)',
      '',
      '![remote](https://example.com/pic.png)',
      '',
      '![existing](lark-media://boxcnExisting)',
    ].join('\n');

    const parsed = markdownToBlocks(md);
    expect(parsed.localImagePaths).toEqual(['./img.png', 'assets/screenshot.jpg']);

    const imageBlocks = parsed.blocks.filter((b) => (b.data?.type ?? b.type) === 'image');
    expect(imageBlocks.length).toBeGreaterThanOrEqual(3);
  });

  it('supports Lark client_vars initialAttributedTexts, elements, and simplified text shapes in blocksToMarkdown', () => {
    const blocks: DocxBlock[] = [
      {
        id: 'page_root',
        version: 1,
        data: {
          type: 'page',
          children: ['h1', 'p_elements', 'p_simple', 'tbl1', 'img1'],
          text: {
            initialAttributedTexts: {
              text: { '0': 'Document Title' },
            },
          },
        },
      },
      makeLarkTextBlock('h1', 'heading4', 'Section Four'),
      {
        id: 'p_elements',
        type: 'paragraph',
        text: {
          elements: [
            { text_run: { content: 'Hello ' } },
            { text_run: { content: 'World' } },
          ],
        },
      },
      {
        id: 'p_simple',
        type: 'text',
        text: {
          text: 'Simple text shape',
        },
      },
      {
        id: 'tbl1',
        data: {
          type: 'table',
          parent_id: 'page_root',
          rows_id: ['r1', 'r2'],
          columns_id: ['c1', 'c2'],
          cell_set: {
            r1c1: { block_id: 'tc11' },
            r1c2: { block_id: 'tc12' },
            r2c1: { block_id: 'tc21' },
            r2c2: { block_id: 'tc22' },
          },
        },
      },
      { id: 'tc11', data: { type: 'table_cell', parent_id: 'tbl1', children: ['tct11'] } },
      { id: 'tc12', data: { type: 'table_cell', parent_id: 'tbl1', children: ['tct12'] } },
      { id: 'tc21', data: { type: 'table_cell', parent_id: 'tbl1', children: ['tct21'] } },
      { id: 'tc22', data: { type: 'table_cell', parent_id: 'tbl1', children: ['tct22'] } },
      makeLarkTextBlock('tct11', 'text', 'Col A', { parent_id: 'tc11' }),
      makeLarkTextBlock('tct12', 'text', 'Col B', { parent_id: 'tc12' }),
      makeLarkTextBlock('tct21', 'text', '100', { parent_id: 'tc21' }),
      makeLarkTextBlock('tct22', 'text', '200', { parent_id: 'tc22' }),
      {
        id: 'img1',
        data: {
          type: 'image',
          parent_id: 'page_root',
          image: {
            token: 'imgProbeTok',
            name: 'chart.png',
          },
        },
      },
    ];

    const res = blocksToMarkdown(blocks);
    expect(res.hasUnsupportedNodes).toBe(false);
    expect(res.mediaTokens).toEqual(['imgProbeTok']);
    expect(res.markdown).toContain('# Document Title');
    expect(res.markdown).toContain('#### Section Four');
    expect(res.markdown).toContain('Hello World');
    expect(res.markdown).toContain('Simple text shape');
    expect(res.markdown).toContain('| Col A | Col B |\n| --- | --- |\n| 100 | 200 |');
    expect(res.markdown).toContain('![image](lark-media://imgProbeTok)');
  });

  it('sets hasUnsupportedNodes = true when encountering embedded or unknown block types', () => {
    const blocks: DocxBlock[] = [
      {
        id: 'page_root',
        data: {
          type: 'page',
          children: ['p1', 's1', 'b1'],
        },
      },
      makeLarkTextBlock('p1', 'text', 'Intro'),
      { id: 's1', data: { type: 'sheet', parent_id: 'page_root', token: 'sht123' } },
      { id: 'b1', data: { type: 'bitable', parent_id: 'page_root', token: 'bas123' } },
    ];

    const res = blocksToMarkdown(blocks);
    expect(res.hasUnsupportedNodes).toBe(true);
    expect(res.markdown).toContain('Intro');
  });
});
