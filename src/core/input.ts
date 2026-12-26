import * as fs from 'node:fs/promises';
import { UsageError } from './errors.js';

async function readStream(stream: NodeJS.ReadableStream): Promise<string> {
  const chunks: Buffer[] = [];
  for await (const chunk of stream) {
    chunks.push(typeof chunk === 'string' ? Buffer.from(chunk, 'utf8') : Buffer.from(chunk));
  }
  return Buffer.concat(chunks).toString('utf8');
}

async function resolveInputText(
  inlineValue: string | undefined,
  inlineFlagName: string,
  file: string | undefined,
  stdin?: NodeJS.ReadableStream,
): Promise<string> {
  if (inlineValue !== undefined && file !== undefined) {
    throw new UsageError(`Cannot specify both ${inlineFlagName} and --file.`);
  }
  if (file !== undefined) {
    if (file === '-') {
      return readStream(stdin ?? process.stdin);
    }
    try {
      return await fs.readFile(file, 'utf8');
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      throw new UsageError(`Failed to read file "${file}": ${msg}`);
    }
  }
  if (inlineValue !== undefined) {
    return inlineValue;
  }
  if (stdin !== undefined) {
    return readStream(stdin);
  }
  throw new UsageError(`Must provide either ${inlineFlagName} or --file.`);
}

/** Read and parse a JSON payload from `--data`, `--file <path>`, or stdin (`--file -`). */
export async function readStructuredInput(opts: {
  data?: string;
  file?: string;
  stdin?: NodeJS.ReadableStream;
}): Promise<unknown> {
  const raw = await resolveInputText(opts.data, '--data', opts.file, opts.stdin);
  try {
    return JSON.parse(raw) as unknown;
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    throw new UsageError(`Invalid JSON input: ${msg}`);
  }
}

/** Read plain or Markdown text from `--content`, `--file <path>`, or stdin (`--file -`). */
export async function readTextInput(opts: {
  content?: string;
  file?: string;
  stdin?: NodeJS.ReadableStream;
}): Promise<string> {
  return resolveInputText(opts.content, '--content', opts.file, opts.stdin);
}
