# `plark` (Personal Lark CLI for AI Agents) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use `superpowers:subagent-driven-development` (recommended) or `superpowers:executing-plans` to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Build `plark`, a local TypeScript CLI for AI agents that provides full official `lark-cli` parity for **Lark Base** and **Lark Docs** (including `/wiki/` URL resolution and binary attachment/media upload & download) directly over the user's own authenticated Lark Web session with zero Lark Developer App dependency.

**Architecture:** Hybrid browser-session engine using an isolated persistent Playwright Chromium profile (`~/.plark/profile`) managed by an auto-starting local headless CDP daemon (15-minute idle TTL). Domain adapters (`base`, `docs`, shared `/wiki/` URL resolver and `MediaService`) execute internal Lark Web JSON APIs via `page.evaluate(fetch)` with automatic CSRF/cookie inheritance, falling back to targeted Playwright page/editor automation only for complex Docs export/collaborative edit flows.

**Tech Stack:** TypeScript 5+, Node.js 20+, Playwright (Chromium), Commander.js, Vitest.

**Spec:** [2026-12-26-lark-personal-cli-design.md](file:///home/mchinh/.gemini/antigravity/brain/59c5788f-70db-47ac-9071-630563f4c186/2026-12-26-lark-personal-cli-design.md)

## Global Constraints

- Target repository path: `/home/mchinh/lark-personal-cli` (do not write project code into `/home/mchinh/Documents/Xếp TKB`).
- CLI binary name: `plark`; Node.js `>= 20.0.0`; Linux environment.
- Zero Lark Open Platform / Developer App dependency (`App ID` / `App Secret` must never be required).
- Output flag: `--format <json|markdown|text>` (default `json` everywhere except `docs +fetch` which defaults to `markdown`); structured input flags: `--data <json>` or `--file <path>` (supports `-` for stdin).
- Exit codes: `0` OK, `1` Error, `2` Usage/Validation, `3` Auth Expired, `4` Not Found / Permission.
- Local state lives in `~/.plark/` with `0700` directory permissions; secrets/cookies/tokens must never be printed to `stdout`, `stderr`, or probe exports.
- Daemon binds exclusively to `127.0.0.1` with default 15-minute idle timeout.
- Phase 1 splits into **Stage 1A** (Tasks 1–5) → **Live Probe Handoff Gate** → **Stage 1B** (Tasks 6–11).

## Review Focus

1. **Expired session mid-command (HTTP 401/403 or login redirect):** must exit with code `3`, emit structured JSON error telling the user to run `plark auth login`, and never leak cookies (pinned in Task 3).
2. **Stale/crashed daemon metadata (`~/.plark/daemon.json` with dead PID or refused CDP port):** must self-heal by removing stale metadata and starting a fresh daemon transparently (pinned in Task 2).
3. **Malformed or conflicting input payloads (invalid JSON in `--data`, missing `--file`, or both `--data` and `--file` supplied):** must fail fast with exit code `2` before launching browser/network calls (pinned in Task 1).
4. **Partial failure during batch Base mutations (`+record-batch-create/update/delete` across 100-item chunks):** must return per-item/per-chunk success and failure details and exit with code `1` (pinned in Task 9).
5. **Credential leakage in `plark debug probe` captures:** must redact `Cookie`, `Set-Cookie`, `Authorization`, `_csrf_token`, and session headers/tokens to `"[REDACTED]"` before writing fixtures (pinned in Task 4).

---

## File Structure

```text
/home/mchinh/lark-personal-cli/
├── package.json
├── tsconfig.json
├── vitest.config.ts
├── bin/plark.js
├── docs/superpowers/
│   ├── specs/2026-12-26-lark-personal-cli-design.md
│   └── plans/2026-12-26-lark-personal-cli-plan.md
├── src/
│   ├── index.ts                     # Process bootstrap & exit code handler
│   ├── cli.ts                       # Commander root program & global flags
│   ├── core/
│   │   ├── errors.ts                # PlarkError hierarchy & exit codes (0..4)
│   │   ├── output.ts                # formatOutput (json|markdown|text)
│   │   ├── input.ts                 # readStructuredInput (--data/--file/-)
│   │   └── config.ts                # ~/.plark/ (0700) config & daemon metadata
│   ├── session/
│   │   ├── daemon.ts                # Warm Chromium CDP daemon + idle TTL + self-heal
│   │   └── auth.ts                  # Interactive login, status check, logout
│   ├── transport/
│   │   ├── internal-api.ts          # In-context fetch, CSRF injection, retry, error map
│   │   └── ui-fallback.ts           # Playwright UI/editor fallback helpers
│   ├── debug/
│   │   ├── redactor.ts              # Secret/cookie/CSRF redaction for probe output
│   │   └── probe.ts                 # Network XHR/fetch recorder for endpoint discovery
│   ├── shared/
│   │   ├── url-resolver.ts          # Parse /base/, /docx/, resolve /wiki/<token>
│   │   └── media-service.ts         # Internal binary upload & download (Base & Docs)
│   ├── base/
│   │   ├── endpoints.ts             # Isolated Lark Web Bitable internal URL builders
│   │   ├── schema-cache.ts          # Per-table fieldName↔fieldId & optionName↔optId
│   │   ├── filter-translator.ts     # Open-Platform filter/sort DSL → Web query/fallback
│   │   ├── adapter.ts               # App, Table, Field, View, Form, Role operations
│   │   └── records.ts               # Record CRUD + 100-item chunked batch mutations
│   ├── docs/
│   │   ├── endpoints.ts             # Isolated Lark Web Docx internal URL builders
│   │   ├── markdown.ts              # Docx block ↔ Markdown serializer + local image refs
│   │   └── adapter.ts               # Fetch, Meta, Search, Create, Update, Delete, Comments, Export
│   └── commands/
│       ├── auth.ts                  # plark auth login|status|logout
│       ├── daemon.ts                # plark daemon start|stop|status
│       ├── debug.ts                 # plark debug probe
│       ├── base-meta.ts             # plark base +app-*|+table-*|+field-*|+view-*|+form-*|+role-*
│       ├── base-records.ts          # plark base +record-*|+attachment-*
│       └── docs.ts                  # plark docs +fetch|+meta|+search|+create|+update|+delete|+comment-*|+media-*|+export
├── skills/
│   ├── plark-base/SKILL.md
│   └── plark-docs/SKILL.md
└── tests/
    ├── core/{errors,output,input,config}.test.ts
    ├── session/{daemon,auth}.test.ts
    ├── transport/internal-api.test.ts
    ├── debug/redactor.test.ts
    ├── shared/{url-resolver,media-service}.test.ts
    ├── base/{schema-cache,filter-translator,adapter,records}.test.ts
    └── docs/{markdown,adapter}.test.ts
```

---

## Stage 1A — Foundation, Auth, Warm Daemon & Probe

### Task 1: Project Scaffold, Config Store & Core I/O/Error Primitives

**Files:**
- Create: `/home/mchinh/lark-personal-cli/package.json`
- Create: `/home/mchinh/lark-personal-cli/tsconfig.json`
- Create: `/home/mchinh/lark-personal-cli/vitest.config.ts`
- Create: `/home/mchinh/lark-personal-cli/src/core/errors.ts`
- Create: `/home/mchinh/lark-personal-cli/src/core/output.ts`
- Create: `/home/mchinh/lark-personal-cli/src/core/input.ts`
- Create: `/home/mchinh/lark-personal-cli/src/core/config.ts`
- Copy: design spec & this plan into `docs/superpowers/specs/` and `docs/superpowers/plans/`
- Test: `tests/core/errors.test.ts`, `tests/core/input.test.ts`, `tests/core/config.test.ts`

**Interfaces:**
- Produces:
  - `ExitCode = { OK: 0, ERROR: 1, USAGE: 2, AUTH_EXPIRED: 3, NOT_FOUND: 4 }`
  - `class PlarkError extends Error { readonly code: string; readonly exitCode: number; readonly details?: unknown }`
  - `class UsageError extends PlarkError` (`exitCode = 2`), `class AuthExpiredError extends PlarkError` (`exitCode = 3`), `class NotFoundError extends PlarkError` (`exitCode = 4`)
  - `formatOutput(data: unknown, format: 'json' | 'markdown' | 'text'): string`
  - `readStructuredInput(opts: { data?: string; file?: string; stdin?: NodeJS.ReadableStream }): Promise<unknown>`
  - `readTextInput(opts: { content?: string; file?: string; stdin?: NodeJS.ReadableStream }): Promise<string>`
  - `ConfigStore`: `ensureDir(): Promise<void>`, `loadConfig(): Promise<PlarkConfig | null>`, `saveConfig(cfg: PlarkConfig): Promise<void>`, `clearAll(): Promise<void>`, `getPaths(): { rootDir: string; profileDir: string; configPath: string; daemonPath: string }`

- [ ] **Step 1: Initialize repository and copy spec/plan**
  Create `/home/mchinh/lark-personal-cli`, run `git init`, configure `package.json` (`"type": "module"`, `"bin": { "plark": "./bin/plark.js" }`, deps `commander`, `playwright`, devDeps `typescript`, `vitest`, `@types/node`), `tsconfig.json` (ESM/NodeNext, `outDir: "dist"`), `vitest.config.ts`, and copy spec + plan into `docs/superpowers/`. Run `npm install`.

- [ ] **Step 2: Write failing tests for errors, input validation (Review Focus #3), and config permissions**
  In `tests/core/input.test.ts`, assert:
  - `readStructuredInput({ data: '{"a":1}' })` resolves to `{ a: 1 }`.
  - `readStructuredInput({ data: '{bad json' })` rejects with `UsageError` (`exitCode === 2`).
  - `readStructuredInput({ data: '{}', file: 'a.json' })` rejects with `UsageError` (`exitCode === 2`).
  - `readStructuredInput({ file: '/nonexistent/path.json' })` rejects with `UsageError` (`exitCode === 2`).
  In `tests/core/config.test.ts`, assert `ConfigStore` creates temp root dir with mode `0o700`, persists and loads `PlarkConfig` (`tenantOrigin`, `userName`, `updatedAt`), and `clearAll()` removes it.
  In `tests/core/errors.test.ts`, assert exit codes for `PlarkError` (`1`), `UsageError` (`2`), `AuthExpiredError` (`3`), `NotFoundError` (`4`).

- [ ] **Step 3: Run tests to verify they fail**
  Run: `npx vitest run tests/core/`
  Expected: FAIL (modules not found).

- [ ] **Step 4: Implement `errors.ts`, `output.ts`, `input.ts`, and `config.ts`**
  Implement exact exported signatures above; enforce `fs.mkdir(dir, { recursive: true, mode: 0o700 })` and `fs.chmod(dir, 0o700)` in `ConfigStore.ensureDir()`.

- [ ] **Step 5: Run tests to verify they pass**
  Run: `npx vitest run tests/core/`
  Expected: PASS (all core unit tests green).

- [ ] **Step 6: Commit**
  ```bash
  git add package.json tsconfig.json vitest.config.ts docs/ src/core/ tests/core/
  git commit -m "feat: scaffold plark project with core error, I/O, and config primitives"
  ```

---

### Task 2: Session Manager & Warm Browser Daemon (`auth` & `daemon`)

**Files:**
- Create: `src/session/daemon.ts`
- Create: `src/session/auth.ts`
- Create: `src/commands/auth.ts`
- Create: `src/commands/daemon.ts`
- Test: `tests/session/daemon.test.ts`, `tests/session/auth.test.ts`

**Interfaces:**
- Consumes: `ConfigStore`, `AuthExpiredError`, `formatOutput` from Task 1.
- Produces:
  - `interface DaemonMetadata { pid: number; cdpUrl: string; startedAt: string; lastUsedAt: string; idleTimeoutMs: number }`
  - `class DaemonManager`:
    - `constructor(configStore: ConfigStore, launcher?: BrowserLauncher)`
    - `ensureRunning(idleTimeoutMs?: number): Promise<DaemonMetadata>` (connects to existing CDP if healthy; self-heals stale `daemon.json` if PID dead or CDP unreachable; launches headless Chromium bound to `127.0.0.1` with persistent profile)
    - `getStatus(): Promise<{ running: boolean; metadata?: DaemonMetadata }>`
    - `stop(): Promise<boolean>`
  - `class AuthManager`:
    - `login(opts?: { url?: string; timeoutMs?: number }): Promise<PlarkConfig>` (opens visible Chromium on `~/.plark/profile`, waits until authenticated Lark workspace page loads, saves `tenantOrigin` + user display name)
    - `status(): Promise<{ authenticated: boolean; tenantOrigin?: string; userName?: string; daemonRunning: boolean }>`
    - `logout(): Promise<void>` (stops daemon + clears `~/.plark/`)
  - `registerAuthCommands(program: Command, deps: AppDeps): void`
  - `registerDaemonCommands(program: Command, deps: AppDeps): void`

- [ ] **Step 1: Write failing tests for daemon self-healing (Review Focus #2) and auth lifecycle**
  In `tests/session/daemon.test.ts`, using a mocked `BrowserLauncher` and temp `ConfigStore`:
  - Assert `ensureRunning()` reuses an active healthy daemon without relaunching.
  - Assert `ensureRunning()` detects a stale `daemon.json` (dead PID `999999` or failed CDP health check), deletes it, launches a fresh daemon, and writes valid new `daemon.json`.
  - Assert `stop()` terminates the running daemon and removes `daemon.json`.
  In `tests/session/auth.test.ts`, assert `logout()` stops daemon and wipes config dir, and `status()` returns `authenticated: false` when no config exists.

- [ ] **Step 2: Run tests to verify they fail**
  Run: `npx vitest run tests/session/`
  Expected: FAIL.

- [ ] **Step 3: Implement `daemon.ts`, `auth.ts`, `commands/auth.ts`, and `commands/daemon.ts`**
  Bind Chromium `--remote-debugging-address=127.0.0.1 --remote-debugging-port=0`, default `idleTimeoutMs = 15 * 60 * 1000`, and verify live CDP endpoint via `http://127.0.0.1:<port>/json/version` before reusing.

- [ ] **Step 4: Run tests to verify they pass**
  Run: `npx vitest run tests/session/`
  Expected: PASS.

- [ ] **Step 5: Commit**
  ```bash
  git add src/session/ src/commands/auth.ts src/commands/daemon.ts tests/session/
  git commit -m "feat: add warm browser daemon with self-healing and auth commands"
  ```

---

### Task 3: Hybrid Transport Layer (`InternalApiClient` & `UiFallbackRunner`)

**Files:**
- Create: `src/transport/internal-api.ts`
- Create: `src/transport/ui-fallback.ts`
- Test: `tests/transport/internal-api.test.ts`

**Interfaces:**
- Consumes: `DaemonManager`, `ConfigStore`, `PlarkError`, `AuthExpiredError`, `NotFoundError` from Tasks 1–2.
- Produces:
  - `interface ApiRequest { method: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE'; path: string; query?: Record<string, string | number | boolean | undefined>; body?: unknown; headers?: Record<string, string>; rawResponse?: boolean }`
  - `interface ApiResponse<T = unknown> { status: number; data: T; headers: Record<string, string> }`
  - `class InternalApiClient`:
    - `request<T = unknown>(req: ApiRequest): Promise<ApiResponse<T>>` (executes `fetch` inside authenticated Playwright page at `tenantOrigin`, extracts `_csrf_token` cookie into `x-csrftoken` header, retries HTTP `429`/`5xx` up to 3 times with exponential backoff)
    - `uploadBinary<T = unknown>(path: string, formFields: Record<string, string>, fileField: { name: string; filePath: string; contentType?: string }): Promise<ApiResponse<T>>`
    - `downloadBinary(urlOrPath: string, outPath: string): Promise<{ path: string; bytes: number }>`
  - `class UiFallbackRunner`:
    - `withPage<T>(url: string, fn: (page: Page) => Promise<T>): Promise<T>`

- [ ] **Step 1: Write failing tests for CSRF injection, retries, and AuthExpiredError (Review Focus #1)**
  In `tests/transport/internal-api.test.ts`, with a fake Playwright `Page` evaluator:
  - Assert `_csrf_token` from `document.cookie` is automatically forwarded as `x-csrftoken`.
  - Assert HTTP `401`, HTTP `403`, or a response redirected to `/accounts/page/login` throws `AuthExpiredError` (`exitCode === 3`) and the error message/details contain **no** cookie or token values.
  - Assert HTTP `404` throws `NotFoundError` (`exitCode === 4`).
  - Assert HTTP `429` retries with backoff and succeeds when the subsequent attempt returns `200`.

- [ ] **Step 2: Run tests to verify they fail**
  Run: `npx vitest run tests/transport/`
  Expected: FAIL.

- [ ] **Step 3: Implement `internal-api.ts` and `ui-fallback.ts`**
  Ensure `InternalApiClient` rejects immediately with `AuthExpiredError` if `configStore.loadConfig()` is missing `tenantOrigin`.

- [ ] **Step 4: Run tests to verify they pass**
  Run: `npx vitest run tests/transport/`
  Expected: PASS.

- [ ] **Step 5: Commit**
  ```bash
  git add src/transport/ tests/transport/
  git commit -m "feat: add hybrid internal API client and UI fallback runner"
  ```

---

### Task 4: Endpoint Discovery & Redacted Network Probe (`plark debug probe`)

**Files:**
- Create: `src/debug/redactor.ts`
- Create: `src/debug/probe.ts`
- Create: `src/commands/debug.ts`
- Test: `tests/debug/redactor.test.ts`

**Interfaces:**
- Consumes: `ConfigStore`, `formatOutput` from Task 1.
- Produces:
  - `interface ProbeEntry { timestamp: string; method: string; url: string; status: number; requestHeaders: Record<string, string>; requestBody?: unknown; responseBody?: unknown }`
  - `redactProbeEntry(entry: ProbeEntry): ProbeEntry`
  - `runDebugProbe(opts: { url?: string; outPath: string; configStore: ConfigStore }): Promise<{ count: number; outPath: string }>`
  - `registerDebugCommands(program: Command, deps: AppDeps): void`

- [ ] **Step 1: Write failing test for secret redaction (Review Focus #5)**
  In `tests/debug/redactor.test.ts`, pass a `ProbeEntry` containing `Cookie`, `Set-Cookie`, `Authorization`, `x-csrftoken`, and nested JSON fields `session_token` / `_csrf_token`; assert every sensitive header and nested secret field is replaced with `"[REDACTED]"` while non-sensitive API payload fields (`table_id`, `record_id`, `fields`) remain intact.

- [ ] **Step 2: Run test to verify it fails**
  Run: `npx vitest run tests/debug/redactor.test.ts`
  Expected: FAIL.

- [ ] **Step 3: Implement `redactor.ts`, `probe.ts`, and `commands/debug.ts`**
  `runDebugProbe` launches visible Chromium on `~/.plark/profile`, attaches Playwright `page.on('response')` filtering for `/space/api/` and `/suite/api/` JSON/multipart endpoints, applies `redactProbeEntry` to every record, and flushes to `--out` when the user closes the browser or presses `Ctrl+C`.

- [ ] **Step 4: Run test to verify it passes**
  Run: `npx vitest run tests/debug/`
  Expected: PASS.

- [ ] **Step 5: Commit**
  ```bash
  git add src/debug/ src/commands/debug.ts tests/debug/
  git commit -m "feat: add plark debug probe with automatic credential redaction"
  ```

---

### Task 5: Root CLI Entrypoint (`plark`) & Stage 1A Verification

**Files:**
- Create: `src/cli.ts`
- Create: `src/index.ts`
- Create: `bin/plark.js`

**Interfaces:**
- Consumes: `registerAuthCommands`, `registerDaemonCommands`, `registerDebugCommands`, `PlarkError`, `formatOutput`.
- Produces: `createProgram(deps?: Partial<AppDeps>): Command` and executable `bin/plark.js`.

- [ ] **Step 1: Implement `src/cli.ts`, `src/index.ts`, and `bin/plark.js`**
  Wire global `--format <json|markdown|text>` and `--timeout <ms>`, register `auth`, `daemon`, `debug`, catch `PlarkError` to emit structured JSON error to `stderr` (or `stdout` on `--format json`) and exit with `err.exitCode`. Make `bin/plark.js` executable (`chmod +x`).

- [ ] **Step 2: Build and verify Stage 1A end-to-end**
  Run: `npm run build && npx vitest run && node bin/plark.js --help && node bin/plark.js auth status`
  Expected: Build exits 0, all Stage 1A tests pass, `--help` lists `auth`, `daemon`, `debug`, and `auth status` returns JSON `{ "authenticated": false, ... }`.

- [ ] **Step 3: Commit Stage 1A**
  ```bash
  git add src/cli.ts src/index.ts bin/plark.js
  git commit -m "feat: wire plark CLI entrypoint completing Stage 1A"
  ```

---

> ### ⏸️ Stage 1A → Stage 1B Live Probe Handoff Gate
> Before starting Task 6, run on your machine:
> 1. `plark auth login` (sign in to your Lark workspace once).
> 2. `plark debug probe --out fixtures/probe/base.json` — open a Base (and a Wiki-wrapped Base), list/create/edit a record, edit a field/view, upload an attachment.
> 3. `plark debug probe --out fixtures/probe/docs.json` — open a Docx (and a Wiki-wrapped Docx), edit text, add/reply to a comment, insert an image, and export Markdown.
>
> Stage 1B adapters lock their exact endpoint paths and payload mappers in `src/base/endpoints.ts`, `src/docs/endpoints.ts`, `src/shared/url-resolver.ts`, and `src/shared/media-service.ts` directly against these captured fixtures.

---

## Stage 1B — Verified Shared Services, Base, Docs & Agent Skills

### Task 6: Shared URL Resolver (`/base/`, `/docx/`, `/wiki/`) & Media Service

**Files:**
- Create: `src/shared/url-resolver.ts`
- Create: `src/shared/media-service.ts`
- Test: `tests/shared/url-resolver.test.ts`, `tests/shared/media-service.test.ts`

**Interfaces:**
- Consumes: `InternalApiClient`, `UsageError`, `NotFoundError` from Tasks 1 & 3.
- Produces:
  - `interface ResolvedLarkTarget { kind: 'base' | 'docx'; token: string; tableId?: string; viewId?: string; wikiToken?: string }`
  - `resolveLarkUrl(input: string, api: InternalApiClient, expectedKind?: 'base' | 'docx'): Promise<ResolvedLarkTarget>`
  - `class MediaService`:
    - `uploadForBase(baseToken: string, filePath: string): Promise<{ fileToken: string; name: string; size: number; mimeType: string }>`
    - `uploadForDoc(docToken: string, filePath: string): Promise<{ mediaToken: string; name: string; size: number }>`
    - `downloadMedia(mediaToken: string, outPath: string, extra?: Record<string, string>): Promise<{ path: string; bytes: number }>`

- [ ] **Step 1: Write failing tests for URL parsing, `/wiki/` resolution, and media transfer**
  In `tests/shared/url-resolver.test.ts`, assert:
  - `https://acme.larksuite.com/base/bascn123?table=tbl456&view=vew789` resolves syntactically without API calls.
  - `https://acme.larksuite.com/docx/doxcn999` resolves syntactically to `{ kind: 'docx', token: 'doxcn999' }`.
  - `https://acme.larksuite.com/wiki/wikcn777` calls the mocked Wiki node endpoint and resolves to `{ kind: 'base', token: 'bascn123', wikiToken: 'wikcn777' }` (and rejects with `UsageError` if `expectedKind` mismatches).
  In `tests/shared/media-service.test.ts`, assert `uploadForBase`, `uploadForDoc`, and `downloadMedia` call `InternalApiClient.uploadBinary`/`downloadBinary` with verified endpoint paths and return normalized token metadata.

- [ ] **Step 2: Run tests to verify they fail**
  Run: `npx vitest run tests/shared/`
  Expected: FAIL.

- [ ] **Step 3: Implement `url-resolver.ts` and `media-service.ts`**
  Lock endpoint paths from Stage 1A probe fixtures.

- [ ] **Step 4: Run tests to verify they pass**
  Run: `npx vitest run tests/shared/`
  Expected: PASS.

- [ ] **Step 5: Commit**
  ```bash
  git add src/shared/ tests/shared/
  git commit -m "feat: add shared /wiki/ URL resolver and binary media service"
  ```

---

### Task 7: Base Schema Cache, Field Mapper & Filter Translator

**Files:**
- Create: `src/base/schema-cache.ts`
- Create: `src/base/filter-translator.ts`
- Test: `tests/base/schema-cache.test.ts`, `tests/base/filter-translator.test.ts`

**Interfaces:**
- Consumes: `InternalApiClient`, `UsageError`.
- Produces:
  - `interface BaseFieldDef { fieldId: string; fieldName: string; type: number; options?: Array<{ id: string; name: string }> }`
  - `class BaseSchemaCache`:
    - `getFields(baseToken: string, tableId: string, forceRefresh?: boolean): Promise<BaseFieldDef[]>`
    - `toInternalFields(baseToken: string, tableId: string, namedFields: Record<string, unknown>): Promise<Record<string, unknown>>`
    - `toPublicFields(baseToken: string, tableId: string, internalFields: Record<string, unknown>): Promise<Record<string, unknown>>`
  - `translateFilterSort(spec: unknown, fields: BaseFieldDef[]): { serverPayload?: unknown; clientFilter?: (record: Record<string, unknown>) => boolean; clientSort?: (a: Record<string, unknown>, b: Record<string, unknown>) => number }`

- [ ] **Step 1: Write failing tests for bidirectional name↔ID mapping and filter translation**
  In `tests/base/schema-cache.test.ts`, assert Single Select (`"Done"` ↔ `"opt_1"`), Multi Select, Text, Number, DateTime, Checkbox, Person, URL, and Attachment fields map cleanly both directions, and unknown field names throw `UsageError`.
  In `tests/base/filter-translator.test.ts`, assert Open-Platform filter specs (`is`, `isNot`, `contains`, `isGreater`, `isEmpty`) translate to native payload or accurate `clientFilter` fallback.

- [ ] **Step 2: Run tests to verify they fail**
  Run: `npx vitest run tests/base/schema-cache.test.ts tests/base/filter-translator.test.ts`
  Expected: FAIL.

- [ ] **Step 3: Implement `schema-cache.ts` and `filter-translator.ts`**

- [ ] **Step 4: Run tests to verify they pass**
  Run: `npx vitest run tests/base/schema-cache.test.ts tests/base/filter-translator.test.ts`
  Expected: PASS.

- [ ] **Step 5: Commit**
  ```bash
  git add src/base/schema-cache.ts src/base/filter-translator.ts tests/base/
  git commit -m "feat: add Base schema cache and filter/sort DSL translator"
  ```

---

### Task 8: Lark Base Adapter & Commands — Apps, Tables, Fields, Views, Forms & Roles

**Files:**
- Create: `src/base/endpoints.ts`
- Create: `src/base/adapter.ts`
- Create: `src/commands/base-meta.ts`
- Test: `tests/base/adapter.test.ts`

**Interfaces:**
- Consumes: `InternalApiClient`, `resolveLarkUrl`, `BaseSchemaCache`, `readStructuredInput`, `formatOutput`.
- Produces:
  - `class BaseAdapter` methods: `getApp`, `createApp`, `copyApp`, `listTables`, `createTable`, `updateTable`, `deleteTable`, `listFields`, `createField`, `updateField`, `deleteField`, `listViews`, `getView`, `createView`, `updateView`, `setViewVisibleFields`, `deleteView`, `listForms`, `getForm`, `listRoles`.
  - `registerBaseMetaCommands(baseCmd: Command, deps: AppDeps): void` (wires `+app-get/create/copy`, `+table-list/create/update/delete`, `+field-list/create/update/delete`, `+view-list/get/create/update/set-visible-fields/delete`, `+form-list/get`, `+role-list`; supports `--dry-run` on deletes).

- [ ] **Step 1: Write failing tests for Base metadata adapter and `--dry-run`**
  In `tests/base/adapter.test.ts`, test against mocked Stage 1A fixture responses: app get/create/copy, table/field/view CRUD, `setViewVisibleFields`, form/role listing, and verify `--dry-run` returns a preview object without invoking DELETE endpoints.

- [ ] **Step 2: Run tests to verify they fail**
  Run: `npx vitest run tests/base/adapter.test.ts`
  Expected: FAIL.

- [ ] **Step 3: Implement `endpoints.ts`, `adapter.ts`, and `commands/base-meta.ts`**

- [ ] **Step 4: Run tests to verify they pass**
  Run: `npx vitest run tests/base/adapter.test.ts`
  Expected: PASS.

- [ ] **Step 5: Commit**
  ```bash
  git add src/base/endpoints.ts src/base/adapter.ts src/commands/base-meta.ts tests/base/adapter.test.ts
  git commit -m "feat: add Lark Base app, table, field, view, form, and role commands"
  ```

---

### Task 9: Lark Base Records, Chunked Batch Mutations & Attachments

**Files:**
- Create: `src/base/records.ts`
- Create: `src/commands/base-records.ts`
- Test: `tests/base/records.test.ts`

**Interfaces:**
- Consumes: `InternalApiClient`, `BaseSchemaCache`, `translateFilterSort`, `MediaService`, `resolveLarkUrl`, `readStructuredInput`, `PlarkError`.
- Produces:
  - `class BaseRecordService`:
    - `listRecords(opts: { baseToken: string; tableId: string; viewId?: string; limit?: number; pageToken?: string; all?: boolean }): Promise<{ items: PublicRecord[]; hasMore: boolean; pageToken?: string }>`
    - `getRecord`, `searchRecords`, `createRecord`, `updateRecord`, `deleteRecord`
    - `batchCreate`, `batchUpdate`, `batchDelete` (auto-chunks at 100 items, returns `{ succeeded: ..., failed: ..., partialFailure: boolean }`)
    - `uploadAttachment(baseToken: string, filePath: string)`, `downloadAttachments(baseToken: string, tableId: string, recordId: string, fieldName: string, outPath: string)`
  - `registerBaseRecordCommands(baseCmd: Command, deps: AppDeps): void` (wires `+record-list/get/search/create/update/delete/batch-create/batch-update/batch-delete`, `+attachment-upload/download`).

- [ ] **Step 1: Write failing tests for pagination, attachments, and batch partial failure (Review Focus #4)**
  In `tests/base/records.test.ts`, assert:
  - `listRecords({ all: true })` follows `pageToken` across 3 pages and returns public field names.
  - `batchCreate` with 250 items splits into 3 chunks (`100, 100, 50`).
  - When chunk 2 fails on 1 item, `batchCreate` reports exact `succeeded` and `failed` arrays and throws/exits with code `1` (never silently succeeds).
  - `uploadAttachment` and `downloadAttachments` delegate properly to `MediaService`.

- [ ] **Step 2: Run tests to verify they fail**
  Run: `npx vitest run tests/base/records.test.ts`
  Expected: FAIL.

- [ ] **Step 3: Implement `records.ts` and `commands/base-records.ts`**

- [ ] **Step 4: Run tests to verify they pass**
  Run: `npx vitest run tests/base/records.test.ts`
  Expected: PASS.

- [ ] **Step 5: Commit**
  ```bash
  git add src/base/records.ts src/commands/base-records.ts tests/base/records.test.ts
  git commit -m "feat: add Lark Base record CRUD, chunked batch operations, and attachments"
  ```

---

### Task 10: Lark Docs Adapter, Markdown↔Block Serializer & Commands (`plark docs ...`)

**Files:**
- Create: `src/docs/endpoints.ts`
- Create: `src/docs/markdown.ts`
- Create: `src/docs/adapter.ts`
- Create: `src/commands/docs.ts`
- Test: `tests/docs/markdown.test.ts`, `tests/docs/adapter.test.ts`

**Interfaces:**
- Consumes: `InternalApiClient`, `UiFallbackRunner`, `resolveLarkUrl`, `MediaService`, `readTextInput`, `formatOutput`.
- Produces:
  - `blocksToMarkdown(blocks: DocxBlock[]): { markdown: string; mediaTokens: string[]; hasUnsupportedNodes: boolean }`
  - `markdownToBlocks(markdown: string): { blocks: DocxBlock[]; localImagePaths: string[] }`
  - `class DocsAdapter`:
    - `fetch(docInput: string, opts: { format: 'markdown' | 'json' | 'blocks'; downloadMediaDir?: string }): Promise<string | unknown>` (uses internal block API → `blocksToMarkdown`, falls back to `UiFallbackRunner` Markdown export if `hasUnsupportedNodes` is true)
    - `getMeta`, `search`, `create` (auto-uploads local Markdown images via `MediaService`), `update` (`mode: 'append' | 'replace' | 'patch'`, internal HTTP first with `UiFallbackRunner` editor fallback), `delete`
    - `listComments`, `createComment`, `replyComment`, `resolveComment`
    - `uploadMedia`, `downloadMedia`, `exportDoc(docInput: string, format: 'md' | 'docx' | 'pdf', outPath: string)`
  - `registerDocsCommands(program: Command, deps: AppDeps): void` (wires `+fetch`, `+meta`, `+search`, `+create`, `+update`, `+delete`, `+comment-list/create/reply/resolve`, `+media-upload/download`, `+export`).

- [ ] **Step 1: Write failing tests for Markdown↔Block conversion and Docs adapter fallbacks**
  In `tests/docs/markdown.test.ts`, assert headings (`#..###`), paragraphs, bullet/ordered lists, code blocks, quotes, callouts, tables, and image tokens round-trip cleanly, and local image paths `![alt](./img.png)` are extracted.
  In `tests/docs/adapter.test.ts`, assert `+fetch` resolves `/wiki/` URLs, triggers `UiFallbackRunner` when `hasUnsupportedNodes` is true, `+create` uploads local images before inserting blocks, and `--dry-run` on `+update`/`+delete` performs no write calls.

- [ ] **Step 2: Run tests to verify they fail**
  Run: `npx vitest run tests/docs/`
  Expected: FAIL.

- [ ] **Step 3: Implement `endpoints.ts`, `markdown.ts`, `adapter.ts`, and `commands/docs.ts`**

- [ ] **Step 4: Run tests to verify they pass**
  Run: `npx vitest run tests/docs/`
  Expected: PASS.

- [ ] **Step 5: Commit**
  ```bash
  git add src/docs/ src/commands/docs.ts tests/docs/
  git commit -m "feat: add Lark Docs adapter, Markdown serializer, media, and comments commands"
  ```

---

### Task 11: Wire Base & Docs into `plark`, Bundle AI Agent Skills & Final Verification

**Files:**
- Modify: `src/cli.ts`
- Create: `skills/plark-base/SKILL.md`
- Create: `skills/plark-docs/SKILL.md`

**Interfaces:**
- Consumes: `registerBaseMetaCommands`, `registerBaseRecordCommands`, `registerDocsCommands` from Tasks 8–10.
- Produces: Complete `plark` binary with `auth`, `daemon`, `debug`, `base`, `docs` domains and agent skill files.

- [ ] **Step 1: Register `base` and `docs` command trees in `src/cli.ts`**
  Wire `base` (`registerBaseMetaCommands` + `registerBaseRecordCommands`) and `docs` (`registerDocsCommands`) into `createProgram()`.

- [ ] **Step 2: Author `skills/plark-base/SKILL.md` and `skills/plark-docs/SKILL.md`**
  Document command syntax, `/wiki/` URL support, `--format`/`--data`/`--file`/`--dry-run` conventions, Base field types & filter JSON examples, Docs Markdown/media/comment recipes, and exit code `3` re-login recovery for AI agents.

- [ ] **Step 3: Run full build, test suite, and CLI help smoke checks**
  Run: `npm run build && npx vitest run && node bin/plark.js --help && node bin/plark.js base --help && node bin/plark.js docs --help`
  Expected: Zero TypeScript errors, 100% tests passing, and all Base/Docs `+` subcommands listed accurately.

- [ ] **Step 4: Commit**
  ```bash
  git add src/cli.ts skills/
  git commit -m "feat: wire base and docs commands into plark CLI and add AI agent skills"
  ```
