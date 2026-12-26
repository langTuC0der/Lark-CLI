---
name: plark-docs
description: Read, search, create, update, delete, comment on, manage media in, and export Lark Docx documents via the `plark` personal CLI over authenticated Lark Web sessions.
---

# `plark docs` — Lark Docx CLI Reference

Operate on personal/workspace Lark Docx documents (including Wiki-mounted docs) using your authenticated Lark Web session (`~/.plark/`).

## Prerequisites & Auth Recovery

- If any command exits with code **`3`** (`AUTH_EXPIRED`) or reports missing/expired session state, run interactive login and retry:
  ```bash
  plark auth login
  ```
- Verify session and daemon state anytime:
  ```bash
  plark auth status
  ```
- Global flags: `--format json|markdown|text` (default `json`; note `+fetch` defaults to `markdown` unless overridden) and `--timeout <ms>`.

## Target Resolution (`--doc`)

All document commands accept `--doc <url-or-token>`:
- Docx URL: `https://acme.larksuite.com/docx/doxcnXXX`
- Wiki URL (`/wiki/`): `https://acme.larksuite.com/wiki/wikXXX` — automatically resolved via Wiki node lookup (`obj_type=22`).
- Bare Docx token: `doxcnXXX`

## Command Reference

### Read, Metadata & Search
```bash
# Fetch as Markdown (default) and optionally download embedded images/media
plark docs +fetch --doc "https://acme.larksuite.com/wiki/wikXXX" [--download-media ./media]

# Fetch structured JSON or raw blocks (note --format on +fetch is scoped to fetch format)
plark docs +fetch --doc doxcnXXX --format json
plark docs +fetch --doc doxcnXXX --format blocks

# Combine root output format with +fetch format
plark --format text docs +fetch --doc doxcnXXX --format blocks

# Document metadata & search
plark docs +meta --doc doxcnXXX
plark docs +search --query "architecture spec" [--limit 20]
```

### Create, Update & Delete (Markdown-first)
Supported Markdown constructs: headings (`#`–`######`), paragraphs, bullet/ordered/todo lists, fenced code blocks, dividers (`---`), blockquotes, GitHub-style callouts (`> [!NOTE]`, `> [!TIP]`, `> [!IMPORTANT]`, `> [!WARNING]`, `> [!CAUTION]`), Markdown tables, `lark-media://<token>` images, and local image paths (`![alt](./diagram.png)` — automatically uploaded relative to `--file` directory).

```bash
# Create a document from Markdown (inline, file, or stdin via --file -)
plark docs +create --title "Design Review" --file ./spec.md [--folder-token <fld>]
plark docs +create --title "Quick Note" --content "# Summary\n\nInitial draft."

# Update an existing document (append | replace | patch)
plark docs +update --doc doxcnXXX --mode append --content "\n## Addendum\nMore details."
plark docs +update --doc doxcnXXX --mode replace --file ./spec.md [--dry-run]
plark docs +update --doc doxcnXXX --mode patch --block-id blk123 --content "Updated paragraph"

# Move document to Trash (preview safely with --dry-run)
plark docs +delete --doc doxcnXXX [--dry-run]
```
Notes:
- `--mode patch` requires `--block-id <id>` and a single top-level Markdown block.
- `+update` and `+fetch` automatically fall back to headless Chromium UI editing/reading if internal API blocks/endpoints are unsupported or rejected (for example embedded sheets/mindnotes).

### Comments
```bash
plark docs +comment-list --doc doxcnXXX
plark docs +comment-create --doc doxcnXXX --content "Looks good!" [--block-id blk123]
plark docs +comment-reply --doc doxcnXXX --comment-id cmt123 --content "Updated."
plark docs +comment-resolve --doc doxcnXXX --comment-id cmt123
```

### Media & Export
```bash
# Upload an image/media asset for a document (returns mediaToken)
plark docs +media-upload --doc doxcnXXX --file ./diagram.png

# Download a Lark Box media asset by token
plark docs +media-download --media-token boxcnXXX --out ./diagram.png

# Export document to md, docx, or pdf (--format on +export is required: md|docx|pdf)
plark docs +export --doc doxcnXXX --format pdf --out ./spec.pdf
plark docs +export --doc "https://acme.larksuite.com/wiki/wikXXX" --format md --out ./spec.md
```

## Exit Codes

- `0`: Success
- `1`: General/runtime/export/UI-fallback failure
- `2`: Usage or validation error (`UsageError`)
- `3`: Session missing or expired (`AUTH_EXPIRED`) — run `plark auth login`
- `4`: Document or resource not found (`NOT_FOUND`)

---

## Agent Speed & Optimization Playbook (Live-Benchmarked)

- **Fast HTTP paths (~0.5–1.1s):** `+fetch` (default Markdown), `+meta`, `+search`, `+comment-list`, `+comment-create`, `+comment-reply`, `+comment-resolve` all run directly over internal HTTP APIs in under 1 second on a warm daemon.
- **Markdown-native creation & updates:** Pass clean Markdown via `--content` or `--file`; `+create` and `+update` fall back to pasting Markdown directly into Lark Docx's editor so headings, lists, code blocks, and GFM tables render natively without hand-crafting OT JSON.
- **Always check `--dry-run` before `+update --mode replace` or `+delete`.**
