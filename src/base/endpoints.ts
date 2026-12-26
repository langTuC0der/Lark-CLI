/**
 * Isolated Lark Web Bitable internal API endpoint URL builders and payload constructors.
 * Keeping endpoint paths and changeset schemas here makes tenant/schema updates easy to adjust.
 */

export const BitableObjType = 8;

export interface ClientVarsQuery {
  needBase: boolean;
  tableID?: string;
  recordLimit: number;
  ondemandLimit: number;
  viewLazyLoad: boolean;
}

export interface ViewDetailsPayload {
  token: string;
  tableId: string;
  tableRev: number;
  viewIdList: string[];
  supportRank: boolean;
}

export interface CreateAppPayload {
  title: string;
  ua_type: 'Web';
  scene: 'wiki_create';
  node_type: 0;
  obj_type: number;
  time_zone: string;
  ext_info_str: string;
  parent_wiki_token?: string;
}

export interface CopyAppPayload {
  token: string;
  type: number;
  name: string;
  folder_token: string;
}

export interface BitableChangesetOperation {
  action: string;
  tableId?: string;
  fieldId?: string;
  viewId?: string;
  recordId?: string;
  data?: Record<string, unknown>;
}

export interface BitableChangesetPayload {
  rev?: number;
  operations: BitableChangesetOperation[];
}

/** Endpoint path builders for Lark Web Bitable internal APIs. */
export const BaseEndpoints = {
  clientVars(baseToken: string): string {
    return `/space/api/v1/bitable/${encodeURIComponent(baseToken)}/clientvars`;
  },
  records(baseToken: string): string {
    return `/space/api/v1/bitable/${encodeURIComponent(baseToken)}/records`;
  },
  views(baseToken: string): string {
    void baseToken;
    return '/space/api/bitable/views/';
  },
  viewDetails(): string {
    return '/space/api/bitable/views/';
  },
  createApp(): string {
    return '/space/api/wiki/v2/tree/create_node/';
  },
  copyApp(): string {
    return '/space/api/explorer/v2/file/copy/';
  },
  changeset(baseToken: string): string {
    return `/space/api/bitable/${encodeURIComponent(baseToken)}/changeset`;
  },
} as const;

/** Builds query parameters for `GET .../clientvars`. */
export function buildClientVarsQuery(tableId?: string): Record<string, string | number | boolean> {
  const query: Record<string, string | number | boolean> = {
    needBase: true,
    recordLimit: 1,
    ondemandLimit: 1,
    viewLazyLoad: true,
  };
  if (tableId) {
    query.tableID = tableId;
  }
  return query;
}

/** Builds POST body for `/space/api/bitable/views/`. */
export function buildViewDetailsPayload(params: {
  token: string;
  tableId: string;
  tableRev: number;
  viewIdList: string[];
}): ViewDetailsPayload {
  return {
    token: params.token,
    tableId: params.tableId,
    tableRev: params.tableRev,
    viewIdList: params.viewIdList,
    supportRank: true,
  };
}

/** Builds POST body for `/space/api/wiki/v2/tree/create_node/` (Lark My Document Library / Wiki). */
export function buildCreateAppPayload(params: {
  name: string;
  folderToken?: string;
}): CreateAppPayload {
  return {
    title: params.name,
    ua_type: 'Web',
    scene: 'wiki_create',
    node_type: 0,
    obj_type: BitableObjType,
    time_zone: Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC',
    ext_info_str: '{"platform":"web"}',
    ...(params.folderToken ? { parent_wiki_token: params.folderToken } : {}),
  };
}

/** Builds POST body for `/space/api/explorer/v2/file/copy/`. */
export function buildCopyAppPayload(params: {
  token: string;
  name: string;
  folderToken?: string;
}): CopyAppPayload {
  return {
    token: params.token,
    type: BitableObjType,
    name: params.name,
    folder_token: params.folderToken ?? '',
  };
}

/** Builds changeset payload for creating a Bitable table. */
export function buildCreateTableChangeset(params: {
  name: string;
  fields?: Record<string, unknown>[];
  baseRev?: number;
}): BitableChangesetPayload {
  return {
    ...(params.baseRev !== undefined ? { rev: params.baseRev } : {}),
    operations: [
      {
        action: 'addTable',
        data: {
          name: params.name,
          ...(params.fields !== undefined ? { fields: params.fields } : {}),
        },
      },
    ],
  };
}

/** Builds changeset payload for renaming/updating a Bitable table. */
export function buildUpdateTableChangeset(params: {
  tableId: string;
  name: string;
  baseRev?: number;
}): BitableChangesetPayload {
  return {
    ...(params.baseRev !== undefined ? { rev: params.baseRev } : {}),
    operations: [
      {
        action: 'updateTable',
        tableId: params.tableId,
        data: { name: params.name },
      },
    ],
  };
}

/** Builds changeset payload for deleting a Bitable table. */
export function buildDeleteTableChangeset(params: {
  tableId: string;
  baseRev?: number;
}): BitableChangesetPayload {
  return {
    ...(params.baseRev !== undefined ? { rev: params.baseRev } : {}),
    operations: [
      {
        action: 'deleteTable',
        tableId: params.tableId,
      },
    ],
  };
}

/** Builds changeset payload for creating a field in a Bitable table. */
export function buildCreateFieldChangeset(params: {
  tableId: string;
  field: Record<string, unknown>;
  tableRev?: number;
}): BitableChangesetPayload {
  return {
    ...(params.tableRev !== undefined ? { rev: params.tableRev } : {}),
    operations: [
      {
        action: 'addField',
        tableId: params.tableId,
        data: params.field,
      },
    ],
  };
}

/** Builds changeset payload for updating a field in a Bitable table. */
export function buildUpdateFieldChangeset(params: {
  tableId: string;
  fieldId: string;
  field: Record<string, unknown>;
  tableRev?: number;
}): BitableChangesetPayload {
  return {
    ...(params.tableRev !== undefined ? { rev: params.tableRev } : {}),
    operations: [
      {
        action: 'updateField',
        tableId: params.tableId,
        fieldId: params.fieldId,
        data: params.field,
      },
    ],
  };
}

/** Builds changeset payload for deleting a field from a Bitable table. */
export function buildDeleteFieldChangeset(params: {
  tableId: string;
  fieldId: string;
  tableRev?: number;
}): BitableChangesetPayload {
  return {
    ...(params.tableRev !== undefined ? { rev: params.tableRev } : {}),
    operations: [
      {
        action: 'deleteField',
        tableId: params.tableId,
        fieldId: params.fieldId,
      },
    ],
  };
}

/** Builds changeset payload for creating a view in a Bitable table. */
export function buildCreateViewChangeset(params: {
  tableId: string;
  name: string;
  type: number;
  tableRev?: number;
  property?: Record<string, unknown>;
}): BitableChangesetPayload {
  return {
    ...(params.tableRev !== undefined ? { rev: params.tableRev } : {}),
    operations: [
      {
        action: 'addView',
        tableId: params.tableId,
        data: {
          name: params.name,
          type: params.type,
          ...(params.property ? { property: params.property } : {}),
        },
      },
    ],
  };
}

/** Builds changeset payload for updating a view in a Bitable table. */
export function buildUpdateViewChangeset(params: {
  tableId: string;
  viewId: string;
  spec: Record<string, unknown>;
  tableRev?: number;
}): BitableChangesetPayload {
  return {
    ...(params.tableRev !== undefined ? { rev: params.tableRev } : {}),
    operations: [
      {
        action: 'updateView',
        tableId: params.tableId,
        viewId: params.viewId,
        data: params.spec,
      },
    ],
  };
}

/** Builds changeset payload for setting visible fields on a view. */
export function buildSetViewVisibleFieldsChangeset(params: {
  tableId: string;
  viewId: string;
  visibleFieldIds: string[];
  colInfos: Record<string, { hidden: boolean }>;
  tableRev?: number;
}): BitableChangesetPayload {
  return {
    ...(params.tableRev !== undefined ? { rev: params.tableRev } : {}),
    operations: [
      {
        action: 'setViewVisibleFields',
        tableId: params.tableId,
        viewId: params.viewId,
        data: {
          property: {
            fields: params.visibleFieldIds,
            colInfos: params.colInfos,
          },
        },
      },
    ],
  };
}

/** Builds query parameters for `GET .../records`. */
export function buildRecordsQuery(params: {
  tableId: string;
  viewId?: string;
  offset?: number;
  limit?: number;
  pageToken?: string;
}): Record<string, string | number | boolean> {
  return {
    tableId: params.tableId,
    tableID: params.tableId,
    ...(params.viewId ? { viewId: params.viewId, viewID: params.viewId } : {}),
    offset: params.offset ?? 0,
    limit: params.limit ?? 100,
    ...(params.pageToken ? { pageToken: params.pageToken } : {}),
  };
}

/** Builds changeset payload for deleting a view from a Bitable table. */
export function buildDeleteViewChangeset(params: {
  tableId: string;
  viewId: string;
  tableRev?: number;
}): BitableChangesetPayload {
  return {
    ...(params.tableRev !== undefined ? { rev: params.tableRev } : {}),
    operations: [
      {
        action: 'deleteView',
        tableId: params.tableId,
        viewId: params.viewId,
      },
    ],
  };
}

/** Builds changeset payload for creating one or more records in a Bitable table. */
export function buildCreateRecordsChangeset(params: {
  tableId: string;
  records: Array<{ fields: Record<string, unknown> }>;
  tableRev?: number;
}): BitableChangesetPayload {
  return {
    ...(params.tableRev !== undefined ? { rev: params.tableRev } : {}),
    operations: params.records.map((rec) => ({
      action: 'addRecord',
      tableId: params.tableId,
      data: { fields: rec.fields },
    })),
  };
}

/** Builds changeset payload for updating one or more records in a Bitable table. */
export function buildUpdateRecordsChangeset(params: {
  tableId: string;
  records: Array<{ recordId: string; fields: Record<string, unknown> }>;
  tableRev?: number;
}): BitableChangesetPayload {
  return {
    ...(params.tableRev !== undefined ? { rev: params.tableRev } : {}),
    operations: params.records.map((rec) => ({
      action: 'updateRecord',
      tableId: params.tableId,
      recordId: rec.recordId,
      data: { fields: rec.fields },
    })),
  };
}

/** Builds changeset payload for deleting one or more records from a Bitable table. */
export function buildDeleteRecordsChangeset(params: {
  tableId: string;
  recordIds: string[];
  tableRev?: number;
}): BitableChangesetPayload {
  return {
    ...(params.tableRev !== undefined ? { rev: params.tableRev } : {}),
    operations: params.recordIds.map((recordId) => ({
      action: 'deleteRecord',
      tableId: params.tableId,
      recordId,
    })),
  };
}
