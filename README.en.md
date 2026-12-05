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

The panel: you confirm first, then the model runs, then the draft is written back.

![Enhance panel](docs/images/enhance-panel.png)

The plugin settings page, opened from the gear in the panel footer and also mounted in DSH Settings.

![Plugin settings](docs/images/settings.png)

## Features

| | |
| --- | --- |
| **Two-step confirm, no wasted tokens** | The chip only opens a confirm view (original draft + `Cancel` / `Start`). The model runs only after you click Start. Cancel, `Esc`, or clicking outside costs nothing. |
| **LLM by default** | The host half registers a same-origin route and rewrites with the current default model (`agentDefaultModel`). When no model is usable it falls back to local rules and says so in the panel. |
| **Model picker** | The panel's top-right corner lists available models; the first entry is "follow default". Switching affects only the next request and never triggers one. The choice is stored in `localStorage` and falls back automatically when a model disappears. |
| **Works with prefixes** | When the draft starts with a `/goal` or `/plan` command, or leading `@file` reference chips, only the body after them is rewritten and written back; the command and references stay exactly as they were. |
| **Never covers the input** | The panel floats **outside** the composer card (below it when there is room, above otherwise), so it never covers the draft you are typing. |
| **Follows the theme** | Light/dark, body font size, and control sizing follow the DSH appearance settings; `color-scheme` is mirrored when the panel portals to `body`. |
| **Language aware / EN-CN** | Follows the DSH language by default; the settings page can pin EN or CN, which also switches the model's system prompt language. |
| **Settings page** | The gear at the panel's bottom-left opens the plugin settings page, which is also mounted in the DSH Settings sidebar (`settings.section`). |
| **Safe write-back** | Conflicts compare only the body text; write-back uses detect-space coordinates (chips count as one character) plus a revision check, and reports the real reason on failure instead of faking a conflict. Undo is available for 5 seconds after applying. |

## Requirements

- DeepSeek Harness (desktop or web) with the plugin system available; the host half needs the `webServer` service.
- Node.js 18+ to run the tests (ESM and built-in test scripts, no third-party packages).

## Install

1. **npm (recommended)**: `dsh plugin add @mealsea/dsh-prompt-enhance@1.0.1` ([package page](https://www.npmjs.com/package/@mealsea/dsh-prompt-enhance)).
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
- The **host half** exposes a same-origin route with `ctx.webServer.register` (primary `/api/prompt-enhance/enhance`, backup `/x-prompt-enhance/enhance` that bypasses the gateway prefix routes) and calls `ctx.llm.stream` inside it.
- The client probes channels in order: Remote -> `host.call` -> same-origin HTTP -> local rules; the first failure falls back and labels the result.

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

Current assertion counts: `host` 56, `smoke` 201. The tests never touch a real browser or the network. CI runs the same two commands on Node 20 / 22 / 24 ([workflow](.github/workflows/ci.yml)).

## Known limits

- The panel portals to `body`, so it is not clipped by the composer card; the cost is manual positioning (see development document section 5.2).
- A reference chip sitting in the *middle* of the body is not supported: only contiguous leading prefixes are rewritten, and the button explains why.
- The model channel needs a default model configured in DSH; without one you only get rule results, labelled "local rules".
- The plugin settings page cannot replace DSH's own settings dialog (there is no public API to open it); use the gear or the Settings sidebar.

## Privacy

- The plugin collects and reports nothing; there is no telemetry.
- Rewrite requests go only to the DSH host's same-origin route, and DSH performs them with the model you configured. Draft text never leaves the existing DSH path.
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

> The repository manifest stays `@local/prompt-enhance` with `private: true` because it is also installed as a local path bundle; `scripts/publish.mjs` produces the npm-shaped artifact under `@mealsea/dsh-prompt-enhance` and rewrites the bundle patch to that name. npm currently has `1.0.1` published (2026-12-05); it carries identical runtime files to `1.0.0` plus the latest docs.

## Changelog

See [CHANGELOG.md](CHANGELOG.md).

## License

[MIT License](LICENSE) (c) 2026 MEALSEA. Third-party icon and trademark notes: [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md).

Unofficial extension; not affiliated with DeepSeek.
