import { ExitCode, PlarkError } from '../core/errors.js';
import type { PageLike } from '../transport/internal-api.js';
import type { UiFallbackRunner } from '../transport/ui-fallback.js';
import type { BaseFieldDef } from './schema-cache.js';

export interface BitableRuntimeBridge {
  createRecords(params: {
    baseToken: string;
    tableId: string;
    records: Array<Record<string, unknown>>;
    fields: BaseFieldDef[];
  }): Promise<Array<{ recordId: string }>>;
  updateRecords(params: {
    baseToken: string;
    tableId: string;
    records: Array<{ recordId: string; fields: Record<string, unknown> }>;
    fields: BaseFieldDef[];
  }): Promise<Array<{ recordId: string }>>;
  deleteRecords(params: {
    baseToken: string;
    tableId: string;
    recordIds: string[];
  }): Promise<string[]>;
}

/**
 * Formats internal field values into Lark Web `tableOperate.setRecords` cell payloads
 * (`{ type, value }`).
 */
export function toRuntimeCellMap(
  internalFields: Record<string, unknown>,
  fieldDefs: BaseFieldDef[],
): Record<string, { type: number; value: unknown }> {
  const byId = new Map(fieldDefs.map((f) => [f.fieldId, f]));
  const out: Record<string, { type: number; value: unknown }> = {};
  for (const [fieldId, val] of Object.entries(internalFields)) {
    const def = byId.get(fieldId);
    const type = def?.type ?? 1;
    if (val === null || val === undefined) {
      out[fieldId] = { type, value: null };
      continue;
    }
    if (type === 1 && typeof val === 'string') {
      out[fieldId] = { type: 1, value: [{ type: 'text', text: val }] };
    } else {
      out[fieldId] = { type, value: val };
    }
  }
  return out;
}

/**
 * Polls from Node until Lark Bitable's `activeModuleStore.operate` is mounted on the page,
 * tolerating client-side `/base/` → `/wiki/` redirects that destroy an earlier execution context.
 */
async function waitForBitableStore(page: PageLike, tableId: string, timeoutMs = 30_000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      const ready = await page.evaluate((tid: string) => {
        const roots = [
          document.getElementById('root'),
          document.getElementById('app'),
          document.body?.firstElementChild,
        ].filter((el): el is Element => Boolean(el));
        const candidates: Element[] = [...roots, ...Array.from(document.querySelectorAll('body > div'))];
        for (const el of candidates) {
          const fk = Object.keys(el).find((k) => k.startsWith('__reactFiber$') || k.startsWith('__reactContainer$'));
          if (!fk) continue;
          const seen = new Set<unknown>();
          const stack: unknown[] = [(el as unknown as Record<string, unknown>)[fk]];
          let steps = 0;
          while (stack.length && steps < 25_000) {
            steps++;
            const cur = stack.pop() as Record<string, unknown> | undefined;
            if (!cur || seen.has(cur)) continue;
            seen.add(cur);
            const props = cur.memoizedProps as Record<string, unknown> | undefined;
            const pv = props?.value as Record<string, unknown> | undefined;
            const ams = pv?.activeModuleStore as any;
            const tbl = ams?.base?.getTable?.(tid);
            if (ams?.operate && tbl && tbl.getActiveViewId?.()) {
              (globalThis as unknown as Record<string, unknown>).__plarkBitableStore = ams;
              return true;
            }
            if (cur.child) stack.push(cur.child);
            if (cur.sibling) stack.push(cur.sibling);
          }
        }
        return false;
      }, tableId);
      if (ready) {
        // Give Frontier WebSocket a brief moment to finish handshake after React mount.
        await new Promise((r) => setTimeout(r, 1500));
        return;
      }
    } catch {
      // Redirect or context reload in progress; retry until deadline.
    }
    await new Promise((r) => setTimeout(r, 350));
  }
  throw new PlarkError(
    'Timed out waiting for Lark Bitable runtime to initialize.',
    'BITABLE_RUNTIME_TIMEOUT',
    ExitCode.ERROR,
  );
}

/**
 * Bridges Bitable write operations through Lark Web's authenticated in-page
 * `activeModuleStore.operate` controller (which handles Frontier WebSocket + OT sync).
 */
export class PlaywrightBitableRuntimeBridge implements BitableRuntimeBridge {
  constructor(private readonly uiFallback: UiFallbackRunner) {}

  private buildBaseUrl(baseToken: string, tableId: string): string {
    return `/base/${encodeURIComponent(baseToken)}?table=${encodeURIComponent(tableId)}`;
  }

  async createRecords(params: {
    baseToken: string;
    tableId: string;
    records: Array<Record<string, unknown>>;
    fields: BaseFieldDef[];
  }): Promise<Array<{ recordId: string }>> {
    if (params.records.length === 0) return [];
    const cellMaps = params.records.map((r) => toRuntimeCellMap(r, params.fields));
    const url = this.buildBaseUrl(params.baseToken, params.tableId);
    return this.uiFallback.withPage(url, async (page) => {
      await waitForBitableStore(page, params.tableId);
      const outcome = await page.evaluate(
        async (arg: { tableId: string; cellMaps: Array<Record<string, { type: number; value: unknown }>> }) => {
          const ams = (globalThis as any).__plarkBitableStore;
          if (!ams?.operate) return { ok: false, error: 'Bitable store unavailable.' };
          const op = ams.operate;
          const tbl = ams.base.getTable(arg.tableId);
          const viewId = tbl?.getActiveViewId?.();
          const addRes = await op.tableOperate.addRecords({
            tableId: arg.tableId,
            viewId,
            count: arg.cellMaps.length,
          });
          const newIds: string[] = Array.isArray(addRes?.data)
            ? addRes.data
                .map((x: unknown) => (x && typeof x === 'object' ? (x as { recordId?: string }).recordId : undefined))
                .filter((id: unknown): id is string => typeof id === 'string' && id.length > 0)
            : Array.isArray(addRes?.data?.recordIds)
              ? addRes.data.recordIds
              : typeof addRes?.data?.recordId === 'string'
                ? [addRes.data.recordId]
                : [];
          if (!newIds.length || addRes?.failInfo) {
            return { ok: false, error: `addRecords failed: ${JSON.stringify(addRes)}` };
          }
          const dataMap: Record<string, unknown> = {};
          for (let i = 0; i < Math.min(newIds.length, arg.cellMaps.length); i++) {
            dataMap[newIds[i]] = arg.cellMaps[i];
          }
          const setRes = await op.tableOperate.setRecords({
            tableId: arg.tableId,
            viewId,
            data: dataMap,
          });
          if (setRes?.failInfo) {
            return { ok: false, error: `setRecords failed: ${JSON.stringify(setRes.failInfo)}` };
          }
          await new Promise((r) => setTimeout(r, 800));
          return { ok: true, recordIds: newIds.slice(0, arg.cellMaps.length) };
        },
        { tableId: params.tableId, cellMaps },
      );

      if (!outcome.ok || !outcome.recordIds) {
        throw new PlarkError(
          outcome.error ?? 'Bitable runtime createRecords failed.',
          'BITABLE_RUNTIME_ERROR',
          ExitCode.ERROR,
        );
      }
      return outcome.recordIds.map((recordId) => ({ recordId }));
    });
  }

  async updateRecords(params: {
    baseToken: string;
    tableId: string;
    records: Array<{ recordId: string; fields: Record<string, unknown> }>;
    fields: BaseFieldDef[];
  }): Promise<Array<{ recordId: string }>> {
    if (params.records.length === 0) return [];
    const dataMap: Record<string, Record<string, { type: number; value: unknown }>> = {};
    for (const rec of params.records) {
      dataMap[rec.recordId] = toRuntimeCellMap(rec.fields, params.fields);
    }
    const url = this.buildBaseUrl(params.baseToken, params.tableId);
    return this.uiFallback.withPage(url, async (page) => {
      await waitForBitableStore(page, params.tableId);
      const outcome = await page.evaluate(
        async (arg: {
          tableId: string;
          dataMap: Record<string, Record<string, { type: number; value: unknown }>>;
        }) => {
          const ams = (globalThis as any).__plarkBitableStore;
          if (!ams?.operate) return { ok: false, error: 'Bitable store unavailable.' };
          const tbl = ams.base.getTable(arg.tableId);
          const viewId = tbl?.getActiveViewId?.();
          const setRes = await ams.operate.tableOperate.setRecords({
            tableId: arg.tableId,
            viewId,
            data: arg.dataMap,
          });
          if (setRes?.failInfo) {
            return { ok: false, error: `setRecords failed: ${JSON.stringify(setRes.failInfo)}` };
          }
          await new Promise((r) => setTimeout(r, 800));
          return { ok: true };
        },
        { tableId: params.tableId, dataMap },
      );

      if (!outcome.ok) {
        throw new PlarkError(
          outcome.error ?? 'Bitable runtime updateRecords failed.',
          'BITABLE_RUNTIME_ERROR',
          ExitCode.ERROR,
        );
      }
      return params.records.map((r) => ({ recordId: r.recordId }));
    });
  }

  async deleteRecords(params: {
    baseToken: string;
    tableId: string;
    recordIds: string[];
  }): Promise<string[]> {
    if (params.recordIds.length === 0) return [];
    const url = this.buildBaseUrl(params.baseToken, params.tableId);
    return this.uiFallback.withPage(url, async (page) => {
      await waitForBitableStore(page, params.tableId);
      const outcome = await page.evaluate(
        async (arg: { tableId: string; recordIds: string[] }) => {
          const ams = (globalThis as any).__plarkBitableStore;
          if (!ams?.operate) return { ok: false, error: 'Bitable store unavailable.' };
          const delRes = await ams.operate.tableOperate.delRecords({
            tableId: arg.tableId,
            recordIds: arg.recordIds,
          });
          if (delRes?.failInfo) {
            return { ok: false, error: `delRecords failed: ${JSON.stringify(delRes.failInfo)}` };
          }
          await new Promise((r) => setTimeout(r, 800));
          return { ok: true };
        },
        { tableId: params.tableId, recordIds: params.recordIds },
      );

      if (!outcome.ok) {
        throw new PlarkError(
          outcome.error ?? 'Bitable runtime deleteRecords failed.',
          'BITABLE_RUNTIME_ERROR',
          ExitCode.ERROR,
        );
      }
      return params.recordIds;
    });
  }
}
