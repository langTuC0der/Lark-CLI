import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import * as fs from 'node:fs/promises';
import * as os from 'node:os';
import * as path from 'node:path';
import { Readable } from 'node:stream';
import { readStructuredInput, readTextInput } from '../../src/core/input.js';
import { UsageError } from '../../src/core/errors.js';

describe('readStructuredInput', () => {
  let tmpDir: string;

  beforeEach(async () => {
    tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'plark-input-'));
  });

  afterEach(async () => {
    await fs.rm(tmpDir, { recursive: true, force: true });
  });

  it('parses valid inline JSON data', async () => {
    await expect(readStructuredInput({ data: '{"a":1}' })).resolves.toEqual({ a: 1 });
  });

  it('rejects malformed inline JSON with UsageError (exitCode 2)', async () => {
    const promise = readStructuredInput({ data: '{bad json' });
    await expect(promise).rejects.toBeInstanceOf(UsageError);
    await expect(promise).rejects.toMatchObject({ exitCode: 2 });
  });

  it('rejects when both data and file are supplied with UsageError (exitCode 2)', async () => {
    const promise = readStructuredInput({ data: '{}', file: 'a.json' });
    await expect(promise).rejects.toBeInstanceOf(UsageError);
    await expect(promise).rejects.toMatchObject({ exitCode: 2 });
  });

  it('rejects when file does not exist with UsageError (exitCode 2)', async () => {
    const promise = readStructuredInput({ file: '/nonexistent/path.json' });
    await expect(promise).rejects.toBeInstanceOf(UsageError);
    await expect(promise).rejects.toMatchObject({ exitCode: 2 });
  });

  it('reads valid JSON from file', async () => {
    const filePath = path.join(tmpDir, 'payload.json');
    await fs.writeFile(filePath, '{"fields":{"Title":"Hello"}}', 'utf8');
    await expect(readStructuredInput({ file: filePath })).resolves.toEqual({
      fields: { Title: 'Hello' },
    });
  });

  it('reads valid JSON from stdin when file is "-"', async () => {
    const stdin = Readable.from(['{"from":"stdin"}']);
    await expect(readStructuredInput({ file: '-', stdin })).resolves.toEqual({ from: 'stdin' });
  });

  it('rejects when neither data, file, nor stdin is provided', async () => {
    const promise = readStructuredInput({});
    await expect(promise).rejects.toBeInstanceOf(UsageError);
    await expect(promise).rejects.toMatchObject({ exitCode: 2 });
  });
});

describe('readTextInput', () => {
  let tmpDir: string;

  beforeEach(async () => {
    tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'plark-text-'));
  });

  afterEach(async () => {
    await fs.rm(tmpDir, { recursive: true, force: true });
  });

  it('returns inline content directly', async () => {
    await expect(readTextInput({ content: '# Heading' })).resolves.toBe('# Heading');
  });

  it('reads markdown content from file', async () => {
    const filePath = path.join(tmpDir, 'doc.md');
    await fs.writeFile(filePath, 'Hello Markdown', 'utf8');
    await expect(readTextInput({ file: filePath })).resolves.toBe('Hello Markdown');
  });

  it('reads text from stdin when file is "-"', async () => {
    const stdin = Readable.from(['piped markdown']);
    await expect(readTextInput({ file: '-', stdin })).resolves.toBe('piped markdown');
  });

  it('rejects conflicting content and file with UsageError (exitCode 2)', async () => {
    const promise = readTextInput({ content: 'hi', file: 'doc.md' });
    await expect(promise).rejects.toBeInstanceOf(UsageError);
    await expect(promise).rejects.toMatchObject({ exitCode: 2 });
  });

  it('rejects missing file with UsageError (exitCode 2)', async () => {
    const promise = readTextInput({ file: '/nonexistent/doc.md' });
    await expect(promise).rejects.toBeInstanceOf(UsageError);
    await expect(promise).rejects.toMatchObject({ exitCode: 2 });
  });
});
