import { describe, it, expect } from 'vitest';
import { formatOutput } from '../../src/core/output.js';

describe('formatOutput', () => {
  it('formats json compactly', () => {
    expect(formatOutput({ ok: true, count: 2 }, 'json')).toBe('{"ok":true,"count":2}');
  });

  it('returns markdown string directly', () => {
    expect(formatOutput('# Title\n\nBody', 'markdown')).toBe('# Title\n\nBody');
  });

  it('formats objects in markdown and text formats', () => {
    const md = formatOutput({ status: 'ready', count: 3 }, 'markdown');
    expect(md).toContain('status');
    expect(md).toContain('ready');

    const text = formatOutput({ status: 'ready', count: 3 }, 'text');
    expect(text).toContain('status');
    expect(text).toContain('ready');
  });
});
