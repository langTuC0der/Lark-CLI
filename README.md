# `plark` — Personal Lark CLI for AI Agents

`plark` is a local TypeScript CLI that lets **AI agents** (Antigravity, Claude Code, Cursor, Codex, etc.) and personal scripts interact directly with **Lark Base (Bitable)** and **Lark Docs (Docx)** using **your own authenticated Lark Web session** — with **zero Lark Open Platform / Developer App registration** and no organization admin approval required.

It mirrors the ergonomics of the official `lark-cli` (`+` shortcut commands, compact JSON for Base, clean Markdown for Docs, deterministic exit codes, and bundled `SKILL.md` guides), backed by a hybrid Playwright Chromium session daemon + in-context Lark Web internal API engine.

---

## 1. Quick Start & Packaging

### Prerequisites
- Node.js `>= 20.0.0` (Linux)
- A Lark / Feishu account (supports QR code, SSO, and 2FA)

### Install & Link Globally
```bash
git clone https://github.com/langTuC0der/Lark-CLI.git
cd Lark-CLI

npm install
npm run build
npx playwright install chromium

# Optional: expose `plark` globally in PATH
npm link
```

*(Without `npm link`, invoke as `node bin/plark.js ...`.)*

### Authenticate Once
```bash
plark auth login
plark auth status
```
`plark auth login` opens a real Chromium window with an isolated profile (`~/.plark/profile`, mode `0700`). Sign in normally; `plark` detects the authenticated Lark workspace, saves your `tenantOrigin` in `~/.plark/config.json` (`0600`), and closes the window.

### Install Bundled AI Agent Skills
Copy the bundled skill folders into your agent's skills directory (for example `~/.gemini/config/skills/`):
```bash
cp -r skills/plark-base ~/.gemini/config/skills/
cp -r skills/plark-docs ~/.gemini/config/skills/
```

---

## 2. AI Agent Operating Rules & Conventions

### Global Flags
| Flag | Description |
|---|---|
| `--format <json\|markdown\|text>` | Output format. Defaults to compact `json` on every command **except** `docs +fetch` (defaults to `markdown`). |
| `--data '<json>'` | Inline JSON payload for structured Base inputs (`+record-create`, `+record-search`, `+field-create`, etc.). |
| `--file <path\|->` | Read JSON or Markdown payload from a local file, or `-` for `stdin`. Mutually exclusive with `--data` / `--content`. |
| `--dry-run` | Preview destructive or batch write operations without mutating Lark. |
| `--timeout <ms>` | Global command deadline in milliseconds. |

### Standardized Exit Codes
| Code | Meaning | Recommended Agent Action |
|---:|---|---|
| `0` | Success | Parse `stdout` (JSON or Markdown). |
| `1` | Runtime / API / Partial Batch Error | Inspect `stderr` JSON `{ error: { code, message, details } }`. On batch partial failure, inspect `succeeded` vs `failed`. |
| `2` | Usage / Validation Error | Fix invalid flags, JSON syntax, or unknown field/option names before retrying. |
| `3` | Session Expired (`AUTH_EXPIRED`) | Stop and ask the user to re-run `plark auth login`. |
| `4` | Not Found / Permission Denied | Verify the URL/token and account access to the Base/Doc. |

### Seamless `/wiki/` URL Support
Both `plark base` and `plark docs` accept full Lark Wiki URLs (`https://<tenant>/wiki/<token>?table=...&view=...`). `plark` automatically resolves `/wiki/<token>` to the underlying `base_token` (`obj_type=8`) or `doc_token` (`obj_type=22`) and extracts `tableId` / `viewId` from query parameters.

### Agent Speed Playbook (Live-Benchmarked)
- **Leave the warm daemon running:** Reads (`+app-get`, `+table-list`, `+field-list`, `+record-list`, `+record-search`, `docs +fetch`, `+meta`, `+search`, `+comment-*`) execute over HTTP in **~0.5–1.1s** once the headless daemon is warm. Do **not** run `plark daemon stop` between commands; it shuts itself down automatically after **15 minutes** idle.
- **Batch instead of looping on Base writes:** Single-record mutations open Lark's in-page Bitable runtime (~4.5–5.5s). Writing **100 rows with `+record-batch-create`** takes the **same ~5s total** (~50ms/row).
- **Use `--dry-run` first** before `+delete`, `+update --mode replace`, or large `+record-batch-*` mutations.

---

## 3. Complete Command Reference for AI Agents

### 3.1 Auth, Daemon & Debug (`plark auth`, `plark daemon`, `plark debug`)
```bash
# Authentication
plark auth login [--url https://<your-tenant>.larksuite.com]
plark auth status
plark auth logout

# Warm headless Chromium CDP daemon (127.0.0.1, 15-min idle TTL)
plark daemon start [--idle-timeout <ms>]
plark daemon status
plark daemon stop

# Capture redacted Lark Web internal API traffic for troubleshooting
plark debug probe [--url <page-url>] [--out fixtures/probe/capture.json]
```

---

### 3.2 Lark Base (`plark base +*`)

Every Base command accepts either `--base-token <token>` or `--url <base-or-wiki-url>`.

#### Base App Meta
```bash
plark base +app-get --url "https://<tenant>/wiki/<wiki-token>"
plark base +app-create --name "Exam Schedule Q1" [--folder-token <parent-wiki-token>]
plark base +app-copy --base-token <token> --name "Exam Schedule Copy"
```

#### Tables
```bash
plark base +table-list --base-token <token>
plark base +table-create --base-token <token> --name "Students"
plark base +table-update --base-token <token> --table-id <tbl> --name "Students 2026"
plark base +table-delete --base-token <token> --table-id <tbl> [--dry-run]
```

#### Fields (Schema)
```bash
plark base +field-list --base-token <token> --table-id <tbl>

# Text / Number / DateTime / Checkbox / URL / SingleSelect / MultiSelect
plark base +field-create --base-token <token> --table-id <tbl> \
  --data '{"name":"Status","type":"single_select","property":{"options":[{"name":"Ready"},{"name":"Done"}]}}'

plark base +field-update --base-token <token> --table-id <tbl> --field-id <fld> \
  --data '{"name":"Exam Status"}'

plark base +field-delete --base-token <token> --table-id <tbl> --field-id <fld> [--dry-run]
```

#### Views, Forms & Roles
```bash
plark base +view-list --base-token <token> --table-id <tbl>
plark base +view-get --base-token <token> --table-id <tbl> --view-id <vew>
plark base +view-create --base-token <token> --table-id <tbl> --name "Grid View" --type grid
plark base +view-update --base-token <token> --table-id <tbl> --view-id <vew> --data '{"name":"Main Grid"}'
plark base +view-set-visible-fields --base-token <token> --table-id <tbl> --view-id <vew> \
  --data '{"visible_fields":["MSSV","Họ và tên","Điểm"]}'
plark base +view-delete --base-token <token> --table-id <tbl> --view-id <vew> [--dry-run]

plark base +form-list --base-token <token> --table-id <tbl>
plark base +form-get --base-token <token> --table-id <tbl> --view-id <form-view-id>
plark base +role-list --base-token <token>
```

#### Records (Read, Search, Single CRUD & 100-Item Chunked Batch)
`plark base` automatically translates **human-readable field names** and **Select option names** to/from internal Lark IDs.

```bash
# List & Get
plark base +record-list --url "<url>" [--limit 100] [--page-token <t>] [--all]
plark base +record-get --url "<url>" --record-id <rec>

# Search with Open-Platform-style Filter & Sort DSL
plark base +record-search --url "<url>" \
  --data '{"filter":{"conjunction":"and","conditions":[{"field_name":"Đợt thi","operator":"is","value":["Đợt 9"]}]},"sort":[{"field_name":"Điểm","desc":true}]}'

# Single Create / Update / Delete
plark base +record-create --url "<url>" \
  --data '{"fields":{"MSSV":"B25DCCN001","Họ và tên":"Nguyễn Văn A","Điểm":9.0,"Trạng thái":"Đã thi"}}'

plark base +record-update --url "<url>" --record-id <rec> \
  --data '{"fields":{"Điểm":9.5}}'

plark base +record-delete --url "<url>" --record-id <rec> [--dry-run]

# Batch Create / Update / Delete (auto-chunked at 100 items)
plark base +record-batch-create --url "<url>" --file ./records.json [--dry-run]
plark base +record-batch-update --url "<url>" --file ./updates.json [--dry-run]
plark base +record-batch-delete --url "<url>" --data '["rec1","rec2"]' [--dry-run]
```

Supported filter operators: `is`, `isNot`, `contains`, `doesNotContain`, `isEmpty`, `isNotEmpty`, `isGreater`, `isGreaterEqual`, `isLess`, `isLessEqual`.

#### Attachments (Binary Upload & Download)
```bash
# Upload local file -> returns { fileToken, name, size, mimeType }
plark base +attachment-upload --base-token <token> --file ./report.pdf

# Download all attachments in a record's Attachment field
plark base +attachment-download --url "<url>" --record-id <rec> --field "Tài liệu" --out ./downloads/
```

---

### 3.3 Lark Docs (`plark docs +*`)

Every `--doc` flag accepts a raw `doc_token`, a `/docx/<token>` URL, or a `/wiki/<token>` URL.

#### Read, Metadata & Search
```bash
# Fetch clean Markdown (default), or --format json | blocks
plark docs +fetch --doc "https://<tenant>/docx/<token>" [--format markdown|json|blocks] [--download-media ./media]

plark docs +meta --doc "<url-or-token>"
plark docs +search --query "Khảo thí" [--limit 20]
```

#### Create, Update & Delete
```bash
# Create Doc from Markdown (local ![alt](./img.png) images are auto-uploaded)
plark docs +create --title "Weekly Sync" --content "# Agenda\n\n- Item 1\n- Item 2"
plark docs +create --title "Spec" --file ./spec.md [--folder-token <parent-wiki-token>]

# Update Doc (append | replace | patch)
plark docs +update --doc "<url-or-token>" --mode append --content "## Notes\n\nUpdated via CLI."
plark docs +update --doc "<url-or-token>" --mode replace --file ./new.md [--dry-run]
plark docs +update --doc "<url-or-token>" --mode patch --block-id <blk> --content "Updated text"

# Move Doc to Trash
plark docs +delete --doc "<url-or-token>" [--dry-run]
```

#### Comments
```bash
plark docs +comment-list --doc "<url-or-token>"
plark docs +comment-create --doc "<url-or-token>" --content "Please review section 2" [--block-id <blk>]
plark docs +comment-reply --doc "<url-or-token>" --comment-id <cid> --content "Fixed!"
plark docs +comment-resolve --doc "<url-or-token>" --comment-id <cid>
```

#### Media & Export
```bash
plark docs +media-upload --doc "<url-or-token>" --file ./diagram.png
plark docs +media-download --token <media-token> --out ./diagram.png
plark docs +export --doc "<url-or-token>" --format <md|docx|pdf> --out ./output.docx
```

---

## 4. Architecture & Project Status

- **Phase 1 (Complete & Live-Verified — 19 test suites, 156/156 tests passing):**
  - Core session/daemon (`auth`, `daemon`, `debug probe`), Hybrid `InternalApiClient` + `UiFallbackRunner`, `/wiki/` URL resolver, binary `MediaService` (Adler-32 `merge_block` upload), full **Lark Base** (31 `+` commands + in-page Bitable runtime bridge), full **Lark Docs** (13 `+` commands), and bundled AI Agent Skills (`skills/plark-base/`, `skills/plark-docs/`).
- **Planned Future Phases:**
  - **Phase 2:** `drive` (folder tree, permissions), `wiki` (space & node tree CRUD), `sheets` (range read/write).
  - **Phase 3:** `im` (chat history/search/send), `calendar`, `task`, `mail`, `approval`, `minutes`.

## 5. Development & Testing
```bash
npm run build       # Compile TypeScript -> dist/
npm run typecheck   # Strict tsc --noEmit
npm test            # Run all Vitest unit & contract tests (156 tests)
npm pack --dry-run  # Preview packaged tarball contents
```
