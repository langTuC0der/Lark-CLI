---
name: plark-base
description: Read, search, create, update, delete, and manage Lark Base (Bitable) apps, tables, fields, views, forms, roles, records, and attachments via the `plark` personal CLI over authenticated Lark Web sessions.
---

# `plark base` — Lark Base (Bitable) CLI Reference

Operate on personal/workspace Lark Base apps, schemas, views, records, and file attachments using your authenticated Lark Web session (`~/.plark/`).

## Prerequisites & Auth Recovery

- If any command exits with code **`3`** (`AUTH_EXPIRED`) or reports missing/expired session state, run interactive login and retry:
  ```bash
  plark auth login
  ```
- Verify session and daemon state anytime:
  ```bash
  plark auth status
  ```
- Global flags (can be placed before or after the subcommand):
  - `--format json|markdown|text` (default `json`)
  - `--timeout <ms>`

## Target Resolution (`--base-token` vs `--url`)

Every table/record/view command accepts **either** `--base-token <token>` **or** `--url <base-or-wiki-url>` (never both):

- Direct Base URL: `https://acme.larksuite.com/base/appXXX?table=tblYYY&view=vewZZZ`
- Wiki-mounted Base URL (`/wiki/`): `https://acme.larksuite.com/wiki/wikXXX?table=tblYYY&view=vewZZZ` — automatically resolved via Wiki node lookup (`obj_type=8`).
- When `?table=...` or `?view=...` is present in `--url`, `--table-id` and `--view-id` are extracted automatically unless explicitly overridden.

## Input & Safety Conventions

- `--data '<json>'`: inline JSON payload.
- `--file <path>`: JSON file path, or `-` to read JSON from `stdin`.
- `--dry-run`: supported on destructive commands (`+table-delete`, `+field-delete`, `+view-delete`, `+record-delete`, `+record-batch-create`, `+record-batch-update`, `+record-batch-delete`) to validate and preview without mutating data.
- Batch record operations automatically chunk into groups of **100** records; partial failures exit with code `1` (`BATCH_PARTIAL_FAILURE`) while reporting succeeded/failed items.

## Command Reference

### Apps & Roles
```bash
plark base +app-get --base-token <token>
plark base +app-create --name "Project Tracker" [--folder-token <fld>]
plark base +app-copy --url "https://.../base/appXXX" --name "Copy" [--folder-token <fld>]
plark base +role-list --base-token <token>
```

### Tables
```bash
plark base +table-list --base-token <token>
plark base +table-create --base-token <token> --name "Tasks" [--data '[{"name":"Title","type":"text"}]']
plark base +table-update --base-token <token> --table-id <tbl> --name "Tasks v2"
plark base +table-delete --base-token <token> --table-id <tbl> [--dry-run]
```

### Fields
```bash
plark base +field-list --base-token <token> --table-id <tbl>
plark base +field-create --base-token <token> --table-id <tbl> --data '{"name":"Priority","type":"single_select","property":{"options":[{"name":"High"},{"name":"Low"}]}}'
plark base +field-update --base-token <token> --table-id <tbl> --field-id <fld> --data '{"name":"Severity"}'
plark base +field-delete --base-token <token> --table-id <tbl> --field-id <fld> [--dry-run]
```
For `single_select` / `multi_select` fields on `+field-create` or `+field-update`, pass options under `"property":{"options":[{"name":"..."}]}`.

Common field `type` names (numeric Bitable type codes are also accepted):
- `text` (1), `number` (2), `single_select` (3), `multi_select` (4), `datetime` / `date` (5), `checkbox` (7)
- `person` / `user` (11), `phone` (13), `url` (15), `attachment` (17)
- `link` / `single_link` (18), `lookup` (19), `formula` (20), `duplex_link` (21)
- `created_time` (1001), `modified_time` (1002), `created_user` (1003), `modified_user` (1004), `auto_number` (1005), `rating` (22), `progress` (23), `currency` (24)

### Views & Forms
```bash
plark base +view-list --base-token <token> --table-id <tbl>
plark base +view-get --base-token <token> --table-id <tbl> --view-id <vew>
plark base +view-create --base-token <token> --table-id <tbl> --name "Kanban" --type kanban
plark base +view-update --base-token <token> --table-id <tbl> --view-id <vew> --data '{"name":"Board"}'
plark base +view-set-visible-fields --base-token <token> --table-id <tbl> --view-id <vew> --data '{"visible_fields":["fldA","fldB"]}'
plark base +view-delete --base-token <token> --table-id <tbl> --view-id <vew> [--dry-run]
plark base +form-list --base-token <token> --table-id <tbl>
plark base +form-get --base-token <token> --table-id <tbl> --form-id <vew>
```
Supported view types: `grid`, `kanban`, `gallery`, `gantt`, `form`, `calendar`.

### Records (CRUD, Search & Batch)
```bash
plark base +record-list --url "https://.../wiki/wikXXX?table=tblYYY" [--view-id <vew>] [--limit 50] [--page-token <tok>] [--all]
plark base +record-get --base-token <token> --table-id <tbl> --record-id <rec>
plark base +record-create --base-token <token> --table-id <tbl> --data '{"fields":{"Title":"Ship v1","Status":"Todo"}}'
plark base +record-update --base-token <token> --table-id <tbl> --record-id <rec> --data '{"Status":"Done"}'
plark base +record-delete --base-token <token> --table-id <tbl> --record-id <rec> [--dry-run]

plark base +record-batch-create --base-token <token> --table-id <tbl> --file records.json [--dry-run]
plark base +record-batch-update --base-token <token> --table-id <tbl> --data '[{"recordId":"rec1","fields":{"Status":"Done"}}]' [--dry-run]
plark base +record-batch-delete --base-token <token> --table-id <tbl> --data '["rec1","rec2"]' [--dry-run]
```

### Filter & Sort (`+record-search`)
`plark` translates Open-Platform filter/sort DSL specs using cached table field schemas (resolving `field_name` -> `field_id` and select option names -> option IDs):
```bash
plark base +record-search \
  --base-token <token> \
  --table-id <tbl> \
  --limit 25 \
  --data '{
    "filter": {
      "conjunction": "and",
      "conditions": [
        { "field_name": "Status", "operator": "is", "value": ["In Progress"] },
        { "field_name": "Score", "operator": "isGreaterEqual", "value": [80] },
        { "field_name": "Assignee", "operator": "isNotEmpty" }
      ]
    },
    "sort": [
      { "field_name": "Score", "desc": true }
    ]
  }'
```
Supported operators: `is`, `isNot`, `contains`, `doesNotContain`, `isEmpty`, `isNotEmpty`, `isGreater`, `isGreaterEqual`, `isLess`, `isLessEqual`.

### Attachments
```bash
# 1. Upload file to obtain { fileToken, name, size, mimeType }
plark base +attachment-upload --base-token <token> --file ./report.pdf

# 2. Attach uploaded fileToken to a record's Attachment field
plark base +record-create --base-token <token> --table-id <tbl> --data '{"Title":"Q4 Report","Files":[{"file_token":"boxcnXXX","name":"report.pdf"}]}'

# 3. Download attachments from a record field
plark base +attachment-download --base-token <token> --table-id <tbl> --record-id <rec> --field "Files" --out ./downloads/
```

## Exit Codes

- `0`: Success
- `1`: General/runtime/batch partial failure
- `2`: Usage or validation error (`UsageError`)
- `3`: Session missing or expired (`AUTH_EXPIRED`) — run `plark auth login`
- `4`: Resource not found or no permission (`NOT_FOUND`)

---

## Agent Speed & Optimization Playbook (Live-Benchmarked)

- **Keep the warm daemon running across multi-step tasks:** Reads (`+app-get`, `+table-list`, `+field-list`, `+record-list`, `+record-search`) run in **~0.5–0.9s** over HTTP `clientvars`/`records` once the daemon is warm. Do not call `plark daemon stop` between commands; it auto-shuts down after 15 minutes idle.
- **Prefer batch over loops:** Single-record writes (`+record-create/update/delete`) open Lark's in-page Bitable runtime (~4.5–5.5s per call). Writing **100 records with `+record-batch-create`** takes the **same ~5s total** (~50ms/row) instead of 500s!
- **Pass `--url <wiki-or-base-url>` directly:** `plark` resolves `/wiki/<token>` and extracts `?table=` / `?view=` automatically in one step.
- **Attachments:** Upload once with `plark base +attachment-upload --base-token <t> --file <path>` (~1.3s via raw `merge_block` + Adler-32), then attach the returned `fileToken` in `+record-create` / `+record-update`.
