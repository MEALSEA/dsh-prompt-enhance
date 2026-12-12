# dsh-prompt-enhance

[中文](./README.md) · **English**

[![CI](https://github.com/MEALSEA/dsh-prompt-enhance/actions/workflows/ci.yml/badge.svg)](https://github.com/MEALSEA/dsh-prompt-enhance/actions/workflows/ci.yml)
[![npm](https://img.shields.io/npm/v/@mealsea/dsh-prompt-enhance)](https://www.npmjs.com/package/@mealsea/dsh-prompt-enhance)
[![License: MIT](https://img.shields.io/badge/license-MIT-blue.svg)](LICENSE)
[![release](https://img.shields.io/github/v/release/MEALSEA/dsh-prompt-enhance)](https://github.com/MEALSEA/dsh-prompt-enhance/releases)

> Adds an **Improve prompt** chip to the [DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness) composer: one click rewrites your draft into a clearer, more actionable request. **Preview first, write back only after you confirm**, and undo if you change your mind.

Plain JavaScript, a single client file, no build step, no third-party runtime dependencies.

```
Composer tool row:  [+] [permissions] [Sparkles Improve prompt]        [model v] [send]
                                        | click (no model call)
                                        v
        +----------------------------------------------+
        | Sparkles Prompt enhance   model not called yet |
        | Original                                     |
        | fix this error for me                        |
        | The model only runs after you click Start.   |
        |                          [Cancel] [Start]    |
        +----------------------------------------------+
```

## Demo

The entry in the composer tool row: open it, confirm, then the model runs.

![Composer entry](docs/images/chip.png)

The panel: a semantic diff marks what changed, and the list underneath shows the workspace files it read (which file, how many lines, how many tokens, and why anything was skipped).

![Enhance panel](docs/images/enhance-panel.png)

The plugin settings page, opened from the gear in the panel footer and also mounted in DSH Settings.

![Plugin settings](docs/images/settings.png)

## Features

| | |
| --- | --- |
| **Two-step confirm, no wasted tokens** | The chip only opens a confirm view (original draft + `Cancel` / `Start`). The model runs only after you click Start. Cancel, `Esc`, or clicking outside costs nothing. |
| **LLM by default** | The host half registers a same-origin route and rewrites with the current default model (`agentDefaultModel`). When no model is usable it falls back to local rules and says so in the panel. |
| **Model picker** | The panel's top-right corner lists available models; the first entry is "follow default". Switching affects only the next request and never triggers one. The choice is stored in `localStorage` and falls back automatically when a model disappears. |
| **Workspace awareness (read-only, opt-in)** | When **Read workspace context** is enabled in settings, the host half searches the **current session workspace** for paths/keywords from the draft and reads the matching text snippets for that one request. Off by default; while off it makes zero filesystem calls. |
| **Audit list** | Below the result it lists exactly which files were read, each file's line and token counts, the totals, the workspace root, truncation, and skip reasons. |
| **Slash-command semantics** | When the draft starts with `/goal`, `/plan`, etc., the host half reads the command description from the command registry and injects it into the system prompt. If the registry is unavailable, `command.source='fallback'`, the description becomes a generic message, and the local fallback table only feeds command semantics into the system prompt; the command prefix stays untouched. |
| **Semantic diff** | The **Improved** side marks additions/removals with token-level LCS (whitespace collapsed in the output, CJK split per character, very long text downgraded to line level) plus an Added / Removed / Unchanged legend. |
| **Hover position hints** | Function, class, and variable names that came from workspace files are underlined in the improved text; hovering shows `≈ file:line (±3 lines)` so you can check the source. |
| **Works with prefixes** | When the draft starts with a `/goal` or `/plan` command, or leading `@file` reference chips, only the body after them is rewritten and written back; the command and references stay exactly as they were. |
| **Never covers the input** | The panel floats **outside** the composer card (below it when there is room, above otherwise), so it never covers the draft you are typing. |
| **Follows the theme** | Light/dark, body font size, and control sizing follow the DSH appearance settings; `color-scheme` is mirrored when the panel portals to `body`. |
| **Language aware / EN-CN** | Follows the DSH language by default; the settings page can pin EN or CN, which also switches the model's system prompt language. |
| **Settings page** | The gear at the panel's bottom-left opens the plugin settings page, which is also mounted in the DSH Settings sidebar (`settings.section`). |
| **Safe write-back** | Conflicts compare only the body text; write-back uses detect-space coordinates (chips count as one character) plus a revision check, and reports the real reason on failure instead of faking a conflict. Undo is available for 5 seconds after applying. |

## Requirements

- DeepSeek Harness >= 0.2.2-rc.5 (desktop or web) with the plugin system available; the host half needs the `webServer` and `connection` services (see [docs/COMPATIBILITY.md](docs/COMPATIBILITY.md)).
- Node.js 18+ to run the tests (ESM and built-in test scripts, no third-party packages).

## Install

1. **npm (recommended)**: `dsh plugin add @mealsea/dsh-prompt-enhance@1.1.0` ([package page](https://www.npmjs.com/package/@mealsea/dsh-prompt-enhance)).
   - The same artifact is mirrored to [GitHub Packages](https://github.com/MEALSEA/dsh-prompt-enhance/pkgs/npm/dsh-prompt-enhance) (installing from there needs a GitHub token; npmjs is the everyday path).
2. Grab the prebuilt `prompt-enhance-*.tgz` from the [latest release](https://github.com/MEALSEA/dsh-prompt-enhance/releases/latest) and run `dsh plugin add ./prompt-enhance-*.tgz`; or extract it and point `install_bundle` at the extracted directory.
3. Or place this repository anywhere on disk (called `<repo>` below) and install the bundle from the DSH Plugin Manager: `install_bundle` with the **absolute path** of `<repo>` (needs approval; affects the whole profile).
   - You can also download a release asset (`prompt-enhance-*.tgz` or the source zip) and pass the extracted directory's absolute path to `install_bundle`.
   - Editing the profile's bundle dependency by hand works too, but Plugin Manager is the supported path.
4. Refresh the page and the **Improve prompt** chip appears in the composer tool row.
5. If you only change `index.js` (the host half) afterwards, disable and re-enable `include:prompt-enhance` in the Plugin Manager to reload it; a full DSH restart is not required.

## Usage

1. Type a draft in the composer (a `/goal` prefix or `@file` reference is fine).
2. Click **Improve prompt**. The panel shows your original text; **no model call has happened yet**.
3. Click **Start**. The panel shows original vs. enhanced text plus what changed; you can switch the model in the top-right and retry.
4. Click **Apply** to write the result back into the draft; undo is available for 5 seconds.

## Settings

Gear at the panel's bottom-left, or DSH Settings -> Prompt enhance:

- **Appearance**: font size (follow UI / compact / standard), language (CN / EN, plus "follow DSH language").
- **Details**: enhancement mode (auto / model only / rules only), request timeout (10 / 20 / 30 s), show debug information, reset to defaults.
- **Workspace context** (off by default): only after enabling it does the host read files from the current session workspace. Three parameters appear only while it is on: max files **3 / 5 / 8** (default **5**), lines per file **40 / 80 / 160** (default **80**), total token budget **400 / 800 / 1200** (default **800**). The host also enforces hard caps (8 files, 160 lines, 1200 tokens) and clamps anything above them. This capability is **read-only**: it never writes to or modifies the workspace. If a whole page exceeds the token budget, it is trimmed to a whole-line prefix that fits (at least 8 lines); only if it still does not fit is the file skipped and the next candidate tried, and the result is marked `truncated`.

Settings live in `localStorage` under `prompt-enhance:settings`; the model choice lives under `prompt-enhance:model`.

## How it works

```
Client (client.js)                      Host (index.js)
  conversation.input.left slot
  chip / panel / settings  --- POST /api/prompt-enhance/enhance --->  validate, timeout, cancel
                                                                      ctx.llm.stream(...)
  rule engine (fallback)   <--- { text } --------------------------  clean output
```

- The **client half** only uses the slot service and `InputActions` (`insertText` / `setDraft`); it cannot reach a model directly.
- The **host half** exposes a same-origin route with `ctx.webServer.register` (primary `/api/prompt-enhance/enhance`, backup `/x-prompt-enhance/enhance` that bypasses the gateway prefix routes). Every request first passes `connection.requestRejection` (host/origin fence plus browser login state; rejected with 401/403) and only then calls `ctx.llm.stream`.
- The client probes channels in order: Remote -> `host.call` -> same-origin HTTP -> local rules; the first failure falls back and labels the result.
- With workspace awareness enabled, before calling the model the host half collects context **read-only** through `workspaceFiles` / `fs` (workspace double fencing, a separate 2.5 s timeout, three budgets); if a page exceeds the budget it is trimmed to a whole-line prefix (minimum 8 lines), and only when it still does not fit is the file skipped for the next candidate. Any read failure becomes an audit field only; it never changes the rewrite result or the HTTP status.
- When awareness is off, the host response contains **no** `context` field at all (rather than `context.enabled=false`); the client treats `context === undefined` as "awareness not enabled". With the switch on but no matching files, it returns an audit object with `context.enabled=false`.

Design notes, per-round field notes, and code excerpts live in the [development document](docs/prompt-enhance-plugin-dev.md); installation details and limits in [docs/DETAIL.md](docs/DETAIL.md).

## Repository layout

```
package.json            # bundle metadata (dsh.bundle.patch / dsh.client)
cordis.patch.yml        # plugin insert patch
index.js                # host half: same-origin route + ctx.llm.stream
client.js               # client half: chip + panel + engines (model/HTTP/rules)
locale/{zh,en}.json     # plugin list display metadata
icon.svg                # icon
docs/                   # development document and detail page
test/host.mjs           # host-half unit tests (fake ctx/req/res)
test/smoke.mjs          # browser-free smoke tests
```

## Develop and test

```bash
# all green before committing
node test/host.mjs      # host half: routes, auth, limits, timeout, cancel, model catalog/selection
node test/smoke.mjs     # client half: package metadata, slot registration, rendering, positioning, engines, settings
```

Current assertion counts: `host` 140, `smoke` 271. The tests never touch a real browser or the network. CI runs the same two commands on Node 20 / 22 / 24 ([workflow](.github/workflows/ci.yml)).

## Known limits

- The panel portals to `body`, so it is not clipped by the composer card; the cost is manual positioning (see development document section 5.2).
- A reference chip sitting in the *middle* of the body is not supported: only contiguous leading prefixes are rewritten, and the button explains why.
- Workspace awareness covers text files inside the current session workspace only: it matches paths and keywords from the draft (at most 6 hints); files that are outside the workspace, binary, too large, or under excluded directories (`node_modules`, `dist`, etc.) are skipped and counted in the audit list. A failed read degrades to "no context" and never blocks the rewrite.
- Command descriptions come from the command registry. When the registry is unavailable, `command.source='fallback'` and the description is the generic "Command description unavailable"; the local fallback table is only used to inject command semantics into the system prompt, never displayed in the panel.
- The model channel needs a default model configured in DSH; without one you only get rule results, labelled "local rules".
- The plugin settings page cannot replace DSH's own settings dialog (there is no public API to open it); use the gear or the Settings sidebar.

## Privacy

- The plugin collects and reports nothing; there is no telemetry.
- Rewrite requests go only to the DSH host's same-origin route, and DSH performs them with the model you configured. Draft text never leaves the existing DSH path.
- Both routes run `connection.requestRejection` first: cross-origin pages and unauthenticated calls are rejected (401/403), and the host fence stops DNS rebinding and cross-site calls. Requires DSH >= 0.2.2-rc.5 (`engines.dsh`; that release ships `connection.requestRejection`).
- **What is sent to the model**: the draft body; when workspace awareness is on and files match, the **matching file snippets and their relative paths** (for example lines 12–91 of `src/app.js`), plus the command name (such as `goal`) and its description. Never the whole workspace, and never unmatched files.
- **Workspace awareness is off by default**: while off it reads no files and makes zero filesystem calls. When on, access is read-only (`fs.resolve` / `fs.contains` + `workspaceFiles.read/search`); it never writes, modifies, or deletes anything in the workspace.
- Settings and the model choice stay in local `localStorage`.

## Publishing a new version (maintainers)

1. Bump `version` in `package.json` (and the staged manifest used for npm) and add a `CHANGELOG.md` section.
2. Run `node test/host.mjs` and `node test/smoke.mjs` locally; make sure CI is green.
3. Commit, then tag: `git tag -a v<version> -m "v<version>"` and `git push origin v<version>`.
4. Build the release artifacts:

   ```bash
   rm -rf .stage dist && mkdir -p .stage/package dist
   # copy the files listed in package.json "files" into .stage/package
   tar -czf dist/prompt-enhance-<version>.tgz -C .stage package
   git archive --format=zip --prefix=prompt-enhance-<version>/ -o dist/prompt-enhance-<version>.zip HEAD
   ```

5. Publish the GitHub release: `gh release create v<version> dist/prompt-enhance-<version>.tgz dist/prompt-enhance-<version>.zip --notes-file <notes>`.
6. Publish to npm with staged publishing (no 2FA token flag needed for the upload; approval needs 2FA):

   ```bash
   node scripts/publish.mjs check          # preflight: manifest, patch name, files, secrets
   node scripts/publish.mjs stage          # optional: inspect the tarball in dist/
   npm stage publish .pkg --access public --tag latest
   npm stage approve <stage-id>            # needs OTP or the browser link npm prints
   node scripts/publish.mjs verify         # registry metadata + tarball integrity
   ```

   Staged versions expire; approve promptly after staging.

> The repository manifest stays `@local/prompt-enhance` with `private: true` because it is also installed as a local path bundle; `scripts/publish.mjs` produces the npm-shaped artifact under `@mealsea/dsh-prompt-enhance` and rewrites the bundle patch to that name. npm currently has `1.1.0` (2026-12-06), which adds read-only workspace awareness, `/` command semantics, semantic diff and hover positions.

## Changelog

See [CHANGELOG.md](CHANGELOG.md).

## License

[MIT License](LICENSE) (c) 2026 MEALSEA. Third-party icon and trademark notes: [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md).

Unofficial extension; not affiliated with DeepSeek.
