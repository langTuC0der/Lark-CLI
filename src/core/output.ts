import { UsageError } from './errors.js';

export type OutputFormat = 'json' | 'markdown' | 'text';

/** Format command output into compact JSON, Markdown, or human-readable text. */
export function formatOutput(data: unknown, format: OutputFormat): string {
  switch (format) {
    case 'json':
      return JSON.stringify(data === undefined ? null : data);
    case 'markdown':
      if (typeof data === 'string') return data;
      if (data === null || data === undefined) return '';
      return `\`\`\`json\n${JSON.stringify(data, null, 2)}\n\`\`\``;
    case 'text':
      if (typeof data === 'string') return data;
      if (data === null || data === undefined) return '';
      if (typeof data === 'object' && !Array.isArray(data)) {
        return Object.entries(data as Record<string, unknown>)
          .map(([k, v]) => `${k}: ${typeof v === 'object' && v !== null ? JSON.stringify(v) : String(v)}`)
          .join('\n');
      }
      return JSON.stringify(data, null, 2);
    default:
      throw new UsageError(`Unsupported output format: ${String(format)}`);
  }
}
