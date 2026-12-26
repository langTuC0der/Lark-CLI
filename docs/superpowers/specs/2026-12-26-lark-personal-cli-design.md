# Design Document: `plark` — Personal Lark CLI for AI Agents

**Date:** 2026-12-26  
**Status:** Ready for Approval  
**Target Repository Path (upon approval):** `/home/mchinh/lark-personal-cli`

---

## 1. Intent & Why

The user wants a personal command-line interface (`plark`) that enables AI agents (and personal scripts) to interact directly with their Lark workspace — starting with **Lark Base (Bitable)** and **Lark Docs** — **without creating or registering an app on Lark Open Platform (Developer)**.

Official `lark-cli` (`github.com/larksuite/cli`) provides an excellent AI-agent-friendly command design (structured JSON/Markdown output, `+` shortcut verbs, and built-in Agent Skills), but it requires `lark-cli config init --new` with a Developer `App ID / App Secret` and Open Platform permission scopes (often gated by organization admins). `plark` bridges this gap by replicating the official `lark-cli` command ergonomics while executing directly through the user's own authenticated Lark Web session.

---

## 2. Goals, Non-Goals, and Anti-Goals

### Goals
- **Zero Developer App dependency:** Operate entirely on the user's personal Lark account session (supports QR code, SSO, 2FA login via real browser).
- **Full Phase 1 parity with official `lark-cli` for Base & Docs:** Support both read and write operations across Base (apps, tables, fields, views, records, batch operations, attachments upload/download, forms/roles where accessible) and Docs (fetch to Markdown/JSON, metadata, search, create, update, delete, comments, media/images upload/download, export).
- **Seamless `/wiki/` URL support in Phase 1:** Automatically resolve Lark Wiki URLs (`https://<tenant>/wiki/<token>`) that wrap a Base or Docx into their underlying `base_token` or `doc_token`.
- **AI-Agent-first ergonomics:** Predictable CLI syntax modeled after `lark-cli`, compact JSON output by default (clean Markdown for `docs +fetch`), human-readable field/option names for Base, deterministic exit codes, `--dry-run` support on destructive/batch operations, and bundled `SKILL.md` reference files for AI agents.
- **Extensible domain architecture:** Clean separation between the shared session/transport layer and domain modules so Phase 2 (Drive, Wiki tree, Sheets) and Phase 3 (IM/Chat, Calendar, Tasks, Mail, Approval, Minutes) plug in without rewriting core infrastructure.

### Non-Goals (Phase 1)
- Open Platform OAuth / Developer App integration.
- Real-time push WebSocket / Protobuf streaming (e.g., live Chat message listeners).
- Legacy deprecated Lark `doc` (`/docs/...`) format support (Phase 1 targets modern `docx` `/docx/...` and Wiki-wrapped `docx` — *builder/designer call*).
- Multi-user or server-hosted deployment (this is a single-user local CLI).
- Bypassing authentication, MFA, SSO, or CAPTCHAs (the user logs in legitimately in a real browser window).

### Anti-Goals
- **DOM scraping for Lark Base tables:** Lark Base uses virtualized canvas/grid rendering; scraping DOM fails on large tables and breaks on minor UI changes. Base data must always be fetched/mutated via internal JSON APIs.
- **Token-bloated output:** Dumping raw Lark HTML, noisy debug logs, or unformatted internal payloads to `stdout` ruins AI agent context windows.
- **Interfering with the user's daily browser/Lark Desktop app:** `plark` must use its own isolated persistent browser profile, never hijacking or locking the user's personal Chrome profile.
- **Silent partial writes:** Batch mutations must report per-item results and exit non-zero on partial/full failure.

---

## 3. Constraints & Delivery Model

- **Operating environment:** Linux (`/home/mchinh`), Node.js 20+ + Playwright Chromium.
- **Tenant & domain flexibility:** Must support international Lark (`*.larksuite.com`, `*.larkoffice.com`, custom enterprise subdomains) and Feishu (`*.feishu.cn`) by recording the user's authenticated base origin during `plark auth login`.
- **Two-stage Phase 1 delivery around `plark debug probe` *(designer call)*:** Because Lark Web's internal endpoints (`space/api/bitable/...`, `space/api/docx/...`, `space/api/wiki/...`, `space/api/box/...`) are undocumented and vary slightly across tenants, Phase 1 is explicitly split into two stages:
  - **Stage 1A (Foundation & Probe):** Build CLI core, `auth`, warm `daemon`, `InternalApiClient`, and `plark debug probe`. Pause at a clean handoff gate for the user to run `plark auth login` and capture sanitized endpoint fixtures on their real Base, Docs, Wiki-wrapped URLs, and file uploads.
  - **Stage 1B (Verified Adapters & Skills):** Implement and verify the `base`, `docs`, `/wiki/` resolver, and media upload/download adapters against those captured fixtures, plus bundled `SKILL.md` files and unit/contract tests.
- **Security of local session:** Persistent browser profile and session metadata live under `~/.plark/` with `0700` permissions; tokens/cookies are never printed to `stdout`, logs, or `debug probe` exports (sensitive headers/cookies are auto-redacted).

---

## 4. Approaches Considered

| Approach | How It Works | Trade-offs | Verdict |
|---|---|---|---|
| **1. Direct HTTP + Extracted Session Cookies** | User logs in once, cookies + `_csrf_token` are extracted, CLI calls internal APIs with plain HTTP client. | Very fast & lightweight, but cookies/CSRF expire frequently, TLS/header fingerprinting is stricter on write endpoints, and complex Docs operations have no fallback. | Rejected |
| **2. Hybrid: Persistent Browser Session + In-Context Internal API + UI Fallback** | Maintain an isolated Playwright Chromium persistent profile (managed by an auto-starting local daemon over CDP). CLI executes internal Lark Web API `fetch` calls inside the authenticated browser context for Base, Docs, Wiki resolution, and media transfer, falling back to UI/page-runtime actions only when an internal Docs write API requires a live collaborative editor session. | Fast (~200–600ms via warm daemon), clean JSON/Markdown output, authentic browser fingerprint & automatic cookie refresh, resilient fallback for tricky Docs operations. Slightly heavier runtime (needs Chromium/Playwright). | **Selected (by user)** |
| **3. Pure Browser UI Automation (DOM/Click)** | Playwright opens pages and clicks/scrolls/reads rendered DOM. | Slow (seconds per action) and fundamentally broken for Lark Base's virtualized grids. | Rejected |

---

## 5. System Architecture

### 5.1 Layered Design

```
┌──────────────────────────────────────────────────────────┐
│ CLI Layer (Commander) — `plark <domain> <+action>`       │
│  • Output: compact JSON default (`--format json|md|text`)│
│  • Input: `--data <json>` or `--file <path>`             │
│  • Safety: `--dry-run`, `--timeout`                      │
│  • Exit codes: 0 OK, 1 Error, 2 Usage, 3 Auth, 4 NotFound│
└─────────────────────────┬────────────────────────────────┘
                          ▼
┌──────────────────────────────────────────────────────────┐
│ Shared Resolvers & Domain Modules (Pluggable)            │
│  • UrlResolver: /base/, /docx/, /wiki/ -> object token   │
│  • MediaService: internal upload/download (Base & Docs)  │
│  • BaseSchemaCache: fieldName↔fieldId, optionName↔optId  │
│  Phase 1: [auth] [base] [docs] [debug]                   │
│  Phase 2: [drive] [wiki] [sheets]                        │
│  Phase 3: [im] [calendar] [task] [mail] [approval]       │
└─────────────────────────┬────────────────────────────────┘
                          ▼
┌──────────────────────────────────────────────────────────┐
│ Transport Layer (Hybrid)                                 │
│  • InternalApiClient: page.evaluate(fetch) with CSRF,    │
│    cookies, tenant origin, retry/backoff, rate-limit     │
│  • UiFallbackRunner: targeted Playwright page/editor     │
│    flows (Docs export / collaborative edit fallback)     │
└─────────────────────────┬────────────────────────────────┘
                          ▼
┌──────────────────────────────────────────────────────────┐
│ Session & Daemon Layer (~/.plark/)                       │
│  • Persistent Chromium profile (~/.plark/profile)        │
│  • Auto-started headless daemon (CDP socket, idle TTL)   │
│  • Session metadata (~/.plark/config.json: tenantOrigin) │
└──────────────────────────────────────────────────────────┘
```

### 5.2 Key Contracts *(Designer Calls)*
- **CLI Flag Convention (no `--json` collision):**
  - Output formatting uses `--format <json|markdown|text>`. Default is `json` across all commands **except** `docs +fetch`, which defaults to `markdown`.
  - Structured JSON input payloads use `--data '<json>'` or `--file <path>` (reads JSON or Markdown from file, or `-` for `stdin`).
- **Base Public Schema Contract:**
  - `plark base` accepts and emits **human/agent-friendly field names and Select option names** (matching official `lark-cli`), rather than raw internal `fld...` / `opt...` IDs.
  - A per-table in-memory/short-TTL `BaseSchemaCache` translates `fieldName ↔ fieldId` and `optionName ↔ optionId` bidirectionally, and translates Open-Platform-style filter/sort specs into Lark Web's native query payload (with client-side filter fallback if an operator isn't natively supported).
- **Docs Write-Path Fallback Policy:**
  - Prioritize stateless internal HTTP APIs (including Lark Web's native Markdown import/export endpoints) for `+fetch`, `+meta`, `+search`, `+create`, `+export`, `+delete`, and `+comment-*`.
  - For `+update` (`--mode append|replace|patch`): use internal HTTP mutation endpoints if confirmed during Stage 1A `debug probe`; if Lark Web requires an active collaborative session for block edits, execute via the authenticated Playwright page/editor runtime (and clearly report if fine-grained `--block-id` patching falls back to section/document-level update).
- **Session Lifecycle & Warm Daemon:**
  - `plark auth login [--url <tenant-url>]` opens a visible Chromium window (`~/.plark/profile`), waits for authenticated workspace load, saves `tenantOrigin` + user profile to `~/.plark/config.json`, and closes cleanly.
  - CLI commands connect to a local background headless Chromium daemon (bound to `127.0.0.1`, ephemeral port in `~/.plark/daemon.json`), auto-starting on demand and shutting down after **15 minutes** idle.
  - HTTP 401/403 or login redirect exits with code `3` and a structured error instructing `plark auth login`.

---

## 6. Lark App Feature Analysis & Command Surface

### 6.1 Phase 1 — Core Auth, Daemon & Diagnostics
- `plark auth login [--url <tenant-url>]`
- `plark auth status [--format json|text]`
- `plark auth logout`
- `plark daemon start | stop | status`
- `plark debug probe [--url <page-url>] [--out <file.json>]` — Records sanitized XHR/fetch endpoints & payloads while user interacts with Base/Docs/Wiki/Uploads.

### 6.2 Phase 1 — Lark Base (`plark base ...`)
Full functional parity with official `lark-cli` Base domain. Every command accepts `--base-token <token>` or `--url <base-or-wiki-url>` (automatically resolves `/wiki/<token>` to `base_token` and extracts `table_id` / `view_id` when present).

- **Base App Meta:**
  - `plark base +app-get (--base-token <t> | --url <u...>)`
  - `plark base +app-create --name <name> [--folder-token <token>]`
  - `plark base +app-copy (--base-token <t> | --url <u...>) --name <name>`
- **Tables:**
  - `plark base +table-list`
  - `plark base +table-create --name <name> [--data <fields-json> | --file <path>]`
  - `plark base +table-update --table-id <id> --name <new-name>`
  - `plark base +table-delete --table-id <id> [--dry-run]`
- **Fields (Schema):**
  - `plark base +field-list --table-id <id>`
  - `plark base +field-create --table-id <id> (--data <spec> | --file <path>)`
  - `plark base +field-update --table-id <id> --field-id <id> (--data <spec> | --file <path>)`
  - `plark base +field-delete --table-id <id> --field-id <id> [--dry-run]`
  - *Supported field types:* Text, Number, Single Select, Multi Select, DateTime, Checkbox, Person, Phone, URL, Attachment (with real binary upload/download), Rating, Progress, Currency; plus read support for Formula, Lookup, AutoNumber, Created/Modified Time & User, Link/Relation.
- **Views:**
  - `plark base +view-list --table-id <id>`
  - `plark base +view-get --table-id <id> --view-id <id>`
  - `plark base +view-create --table-id <id> --name <name> --type <grid|kanban|gallery|gantt|form>`
  - `plark base +view-update --table-id <id> --view-id <id> (--data <spec> | --file <path>)`
  - `plark base +view-set-visible-fields --table-id <id> --view-id <id> --data '{"visible_fields":[...]}'`
  - `plark base +view-delete --table-id <id> --view-id <id> [--dry-run]`
- **Records (Single & Batch):**
  - `plark base +record-list --table-id <id> [--view-id <id>] [--limit <n>] [--page-token <t>] [--all]`
  - `plark base +record-get --table-id <id> --record-id <id>`
  - `plark base +record-search --table-id <id> (--data <filter-sort-spec> | --file <path>)`
  - `plark base +record-create --table-id <id> (--data '{"fields":{...}}' | --file <path>)`
  - `plark base +record-update --table-id <id> --record-id <id> (--data '{"fields":{...}}' | --file <path>)`
  - `plark base +record-delete --table-id <id> --record-id <id> [--dry-run]`
  - `plark base +record-batch-create --table-id <id> (--data <json> | --file <path>) [--dry-run]`
  - `plark base +record-batch-update --table-id <id> (--data <json> | --file <path>) [--dry-run]`
  - `plark base +record-batch-delete --table-id <id> (--data <ids> | --file <path>) [--dry-run]`
- **Attachments (Binary Upload & Download):**
  - `plark base +attachment-upload --table-id <id> --file <local-path>` (returns file token usable in record create/update)
  - `plark base +attachment-download --table-id <id> --record-id <id> --field <name> --out <dir-or-file>`
- **Forms & Roles (where exposed by web session):**
  - `plark base +form-list`, `plark base +form-get`, `plark base +role-list`

### 6.3 Phase 1 — Lark Docs (`plark docs ...`)
Full functional parity with official `lark-cli` Docs domain. Accepts `--doc <url-or-token>` (supports `/docx/<token>` and `/wiki/<token>` URLs).

- **Read & Search:**
  - `plark docs +fetch --doc <url-or-token> [--format markdown|json|blocks] [--download-media <dir>]`
  - `plark docs +meta --doc <url-or-token>`
  - `plark docs +search --query <text> [--limit <n>]`
- **Create, Update & Delete:**
  - `plark docs +create --title <title> [--content <md> | --file <path>] [--folder-token <token>]` (auto-uploads local Markdown images referenced in `--file` via `MediaService`)
  - `plark docs +update --doc <url-or-token> --mode <append|replace|patch> (--content <md> | --file <path>) [--block-id <id>] [--dry-run]`
  - `plark docs +delete --doc <url-or-token> [--dry-run]`
- **Comments:**
  - `plark docs +comment-list --doc <url-or-token>`
  - `plark docs +comment-create --doc <url-or-token> --content <text> [--block-id <id>]`
  - `plark docs +comment-reply --doc <url-or-token> --comment-id <id> --content <text>`
  - `plark docs +comment-resolve --doc <url-or-token> --comment-id <id>`
- **Media & Export:**
  - `plark docs +media-upload --doc <url-or-token> --file <local-path>`
  - `plark docs +media-download --token <media-token> --out <path>`
  - `plark docs +export --doc <url-or-token> --format <md|docx|pdf> --out <path>`

### 6.4 Phase 1 — AI Agent Skills Bundle
Ship ready-to-install skill documents inside `skills/` (modeled on `larksuite/cli/cli/skills/`):
- `skills/plark-base/SKILL.md`
- `skills/plark-docs/SKILL.md`

### 6.5 Future Phases (Architectural Roadmap — Not Built in Phase 1)
- **Phase 2 (Knowledge & Files):** `drive` (folder tree, full file management, permissions), `wiki` (spaces, full node tree CRUD), `sheets` (sheet list, range read/write).
- **Phase 3 (Personal Comms & Ops):** `im` (chat list, message history/search, send message — on-demand HTTP first, WebSocket push later), `calendar`, `task`, `mail`, `approval`, `minutes`.

---

## 7. Decisions Made vs. Left to the Builder

### Decided by User
- Personal CLI for AI agents operating directly on the user's own Lark account without Lark Developer Open Platform.
- **Approach 2 (Hybrid):** Persistent browser session + in-context Internal Web API + UI fallback.
- **Phase 1 scope:** Full parity with official `lark-cli` for **Lark Base** and **Lark Docs** (read & write), including **`/wiki/` URL resolution** and **full Attachment/media binary upload & download**.

### Designer Calls (User May Override Before Approval)
1. **Stack & Packaging:** TypeScript (Node.js 20+), Playwright (Chromium), Commander.js; binary name `plark`; repo at `/home/mchinh/lark-personal-cli`.
2. **Two-stage Phase 1 delivery:** Stage 1A (`auth`, `daemon`, `debug probe`, CLI core) → user captures live endpoint fixtures on their tenant → Stage 1B (`base`, `docs`, `/wiki/` resolver, media upload/download, Skills).
3. **CLI flag contract:** `--format <json|markdown|text>` for output (default `json`, except `docs +fetch` defaults to `markdown`) and `--data <json>` / `--file <path>` for structured input (avoiding `--json` conflict).
4. **Base schema contract:** Human/agent-friendly field names & Select option names via automatic `BaseSchemaCache` (`fieldName ↔ fieldId`, `optionName ↔ optionId`).
5. **Docs scope & write fallback:** Modern `docx` only (legacy `/docs/` out of scope); HTTP internal APIs first with Playwright page/editor runtime fallback for collaborative block edits.
6. **Daemon & safety defaults:** 15-minute daemon idle timeout, `--dry-run` on destructive/batch writes, automatic chunking for batch record mutations.

### Left to the Builder
- Internal folder structure, TypeScript build config, and unit/contract test framework (e.g., Vitest with fixture mocks).
- Exact retry/backoff intervals and HTTP timeout defaults.
- Exact Lark Web internal API endpoint paths and payload mappers (captured and locked down via Stage 1A `plark debug probe`).
- Markdown ↔ Docx block serializer implementation details.
