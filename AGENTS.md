# AGENTS.md

Guidance for AI coding agents working in this repository. Read this first,
then the relevant code and tests. `docs/ARCHITECTURE.md` gives broader
context, but some capture details there are stale; the implementation and
workflow tests are the source of truth for current behavior.

If you're an agent using StepForge over MCP to edit guides, read
[docs/AI_AGENTS.md](docs/AI_AGENTS.md) instead.

## What StepForge is

A local-first desktop app for Windows, Linux and macOS that records
clicks as step-by-step guides: accepted clicks become screenshots with a
marker and suggested title (see capture constraints below). Users edit steps
in a three-pane editor, export to PDF, DOCX, PPTX, Markdown, HTML, GIF, JSON
and more, and can publish to Confluence, Wiki.js, GitHub Pages and other
services.

Stack: plain JavaScript (CommonJS in Node; browser scripts in the renderer),
Node ≥ 22.12 (`.nvmrc` pins 22.17.0, `engine-strict=true`), Electron 44. No
TypeScript, no bundler, no frontend framework, no linter config.

## Layout

```text
app/              Electron shell (main process, preload bridge, renderer UI, capture)
  main.js         IPC handlers, registered with h('channel', fn)
  preload.js      Main-window privileged API (window.stepforge / `api.*`)
  renderer/       Plain <script> files loaded in order by index.html; strict CSP
  capture.js      Base OS click hooks + capture session
  platform/       Capture service selection and OS code (linux/, macos/, windows/)
  security.js     IPC sender/input validation and privileged resource access
  export-runner.js Forks core/export-worker.js to keep exports off the UI thread
  mcp.js          MCP server entry (`--mcp`); tools are in core/agent-tools.js
core/             Domain logic: schema, store, archive (.sfgz), zip/png/gif/pdf
                  primitives, raster, renderast, search, sanitize, placeholders,
                  settings, cloud-sync, text-intel, i18n and locales
exporters/        One module per format; all consume the Render AST
                  index.js = EXPORTERS / FORMAT_INFO / FORMAT_ORDER registry
gnome-extension/  GNOME Shell extension for click capture on Wayland
packaging/        linux (deb, rpm, Launchpad), windows (Store, Chocolatey), macos (input hook)
scripts/          start/test/build/package/sample/icon scripts
tests/
  run_test.sh     full suite: runs every tests/checks/test_*.sh
  checks/         shell checks (unit runner, startup smoke, click self-test, packaging)
  unit/           node:test suites (*.test.js); helpers.js, fixture-guide.js
  integration/    packaging + headless GNOME Shell tests
docs/             user, install, and contributor docs
```

## Commands

```bash
npm ci                                     # install the locked dependency graph
npm test                                   # all unit suites
node --test tests/unit/store.test.js       # a single suite
bash tests/run_test.sh                     # shell checks + unit suites; needs platform tools
npm start                                  # run the app
STEPFORGE_DATA_DIR=/tmp/sf-dev npm start   # run against a throwaway library
npm run translations                       # list interface text missing from each language
npm run sample                             # write a sample guide and exports to examples/
```

Handy env vars: `STEPFORGE_DATA_DIR` (data root), `STEPFORGE_CAPTURE_LOG=1`
(one log line per click decision), `STEPFORGE_CLICK_SELFTEST=1` (end-to-end
click→step self-test in a real Electron session).

Use `npm ci` for setup; intentional dependency changes must update both
`package.json` and `package-lock.json`. Capture unit tests require Electron
to be installed even though they run under Node. On Linux, app launch also
needs system libraries; see `docs/CONTRIBUTING.md` for distro setup scripts.
On macOS, click capture needs `bash scripts/build-macos-hook.sh` (Xcode
Command Line Tools) once. On Windows it needs
`npm run build:windows-helpers` once, and again after changing
`packaging/windows/*.cs`.

## Storage and navigation

- `GuideStore` in `core/store.js` owns folder-based storage. Under its data
  root, guides live at `library/guides/<guide-id>/guide.json`; steps live at
  `steps/<step-id>/step.json` within each guide directory, beside the step's
  original and working images. `stepsOrder` controls ordering; `parentStepId`
  expresses nesting.
- Settings and export templates live under `settings/`; the search index is
  under `library/index/`. Guide deletion moves data to `library/trash/`;
  unreadable guides can be preserved in `library/quarantine/`.
- Default storage is `%APPDATA%/stepforge` on Windows or
  `$XDG_DATA_HOME/stepforge` (default `~/.local/share/stepforge`) on Linux;
  `app/data-dir.js` has the rules. `core/library-location.js` supports moving
  storage. `STEPFORGE_DATA_DIR` overrides the location for a session; use a
  disposable root for testing.
- `.sfgz` files are guide ZIP archives (`core/archive.js`); `.sfglt` files
  are export-template ZIP archives (`core/templates.js`). Preserve archive
  validation, linked-file locks, snapshots, and recovery behavior when
  changing storage. Never test migrations or imports against real user data.
- UI changes usually start in `app/renderer/app.js` (library/app wiring),
  `editor.js` (step editing), `canvas.js` (annotations), or `dialogs.js`
  (dialogs/settings), with styling in `style.css`.
- OCR and AI: `app/text-intel.js`, `core/text-intel.js`,
  `app/openai-compatible.js` and `core/ai-*.js`. Cloud accounts:
  `app/cloud-account.js`, one module per service (`google-drive.js`,
  `onedrive.js`, `dropbox.js`, `webdav.js`) and `app/credential-vault.js`;
  sync state/conflicts: `core/cloud-sync.js` and `core/cloud-parts.js`.
  Publishing targets have one module each in `app/` (`confluence.js`,
  `wikijs.js`, `github-pages.js`, …).

## Architecture rules that matter when changing code

- **Core is headless.** Product logic belongs in `core/` or `exporters/`, uses
  Node built-ins (plus the few production dependencies), and must be testable
  with plain `node --test`. `app/` is a thin shell over it.
- **Renderer never touches the filesystem or network.** It runs sandboxed
  (`contextIsolation`, no `nodeIntegration`). To add a capability:
  1. add the handler in `app/main.js` with `h('group:action', ...)`,
     including field validation and a suitable payload budget for risky inputs
     (see `app/security.js` and neighboring handlers),
  2. expose it in `app/preload.js` under the `api` object
     (`action: invoke('group:action')`), keeping the two-space
     `group: {` / four-space `member:` formatting,
  3. call it from the renderer as `api.group.action(...)`.
  `tests/unit/ipc-surface.test.js` checks invoke channels and calls in
  `app.js`, `editor.js`, and `dialogs.js`; it is not exhaustive coverage of
  every renderer file, event subscription, or runtime argument contract.
  Auxiliary capture/region windows have their own preload bridges.
- **Exporters take the Render AST, not the store.** `core/renderast.js`
  resolves placeholders, numbering, and hidden-step filtering. A new
  format means a new `exporters/<name>.js`, plus entries in `EXPORTERS`,
  `FORMAT_INFO` (with `OPTION_INFO` if it has options), and `FORMAT_ORDER` in
  `exporters/index.js`, and `FORMATS` / `FORMAT_LABELS` in
  `core/templates.js`. Keep exports headless and use the existing worker path
  for app-triggered exports.
- **Annotations are normalized vector JSON** (coordinates are 0..1 fractions
  of the image). The original image is never mutated. The editor canvas
  (`app/renderer/canvas.js`) and the export rasterizer (`core/raster.js`)
  must render the same geometry.
- **Writes are atomic** (`atomicWriteFileSync` / `writeJsonSync` in
  `core/util.js`). `saveGuide` / `saveStep` support optional
  `expectedRevision` checks (`RevisionConflictError`); these are not automatic
  for every writer. AI step updates use them. Background read-modify-write
  work must protect newer edits; preserve sync's separate conflict handling.
- **Sanitize HTML.** Description HTML goes through `core/sanitize.js` on
  save, render, and export.
- **Interface text goes through `t()`.** Write it in English as one whole
  sentence per string literal, with values in `{placeholders}`, and add the
  translations to `core/locales/`. `docs/CONTRIBUTING.md` has the rules.
- **Settings defaults** live in `DEFAULT_SETTINGS` in `core/settings.js`.
  Add new settings there with a comment.
- **Schema changes**: `guide.json` / `step.json` shapes are in
  `core/schema.js` (`SCHEMA_VERSION`). Keep them documented in
  `docs/ARCHITECTURE.md`.
- **Click capture is fragile.** Start at `app/platform/capture-service.js`.
  GNOME Wayland uses `app/platform/linux/gnome-capture.js` with the GNOME
  extension and `portal-backend.js` / `portal_capture.py`. KDE Plasma Wayland
  uses `kde-capture.js` and the KWin script in `app/platform/linux/kwin/`.
  macOS uses the Swift hook (`packaging/macos/stepforge-hook.swift`,
  loaded by `app/platform/macos/hook.js`). Windows uses
  `stepforge-hook.exe` (`packaging/windows/stepforge-hook.cs`); never run
  capture code through PowerShell, which security software reports. Windows
  and other sessions use `app/capture.js`; its stream worker is `app/stream-backend.js` plus
  `app/renderer/capture-worker.js`. Read those paths and their tests before
  changing timing or coordinates.
  - Pair accepted clicks with a frame at or before the event timestamp on
    the correct monitor. Strict mode is on by default: without a qualifying
    frame, skip/report the capture rather than save a post-click screenshot.
    The base service permits a fresh-shot fallback when strict mode is off.
  - Respect configurable click debounce; “one click → one step” does not
    mean every raw mouse event becomes a step. GNOME button polling also has
    limits (see `docs/CONTRIBUTING.md`).
  - Preserve worker selection acknowledgments, queued frame encoding, and
    draining on stop/pause. Do not treat slow PNG delivery as a dead worker
    or substitute another monitor's frame.

## Hard constraints

- **No new runtime dependencies** without the maintainer agreeing first.
  The production deps are in `package.json` (`tesseract.js` and its English
  data, `sharp`, `markdown-it`, `highlight.js`). Electron is a dev dependency
  but is bundled into releases. Linux capture also depends on system
  components. Prefer Node built-ins.
- **No new network calls.** No telemetry, license checks, remote fonts, or
  CDN references in exports. Discuss new network features with the maintainer
  first. Existing ones are listed in `docs/PRIVACY.md`; apart from the update
  check (which the user can turn off), they are opt-in, off by default, and
  run only in the main process.
- **Clean-room.** Never use names, logos, UI text, or doc wording from
  commercial documentation-capture products.
- **Never commit local credential files** (`google-oauth.local.json`,
  `github-app.local.json`, `cloud-apps.local.json`) or OAuth tokens. Stage
  files by name, not with `git add -A` / `git add .`, and check
  `git diff --cached --name-only` before committing.
- The license is Apache-2.0. `tests/unit/license.test.js` checks the license
  files and `package.json`.

## Tests

- Write tests that run real workflows and assert on real output: build a
  guide with `buildFixtureGuide()` (`tests/unit/fixture-guide.js`) in a
  `makeTmpDir()` directory, export it, then parse the bytes. **Don't write
  tests that grep source code.** (`ipc-surface.test.js` is the deliberate
  exception.)
- Clean up temp dirs with `t.after(() => rmrf(dir))`.
- Any exporter or storage change needs tests. Changes to export output also
  need updated fixtures in `tests/fixtures/`.
- The shell runner also builds/checks artifacts; it is not just unit tests.
  On Linux, startup/click checks launch the app on a private Xvfb display
  and D-Bus session (`tests/lib/headless.sh`), never the developer's desktop,
  and skip only when that tooling is missing. On GNOME Wayland, the click
  check delegates to the private GNOME integration test, which requires
  GNOME/PipeWire tooling. Report skips and missing prerequisites; passing
  headless unit tests does not verify desktop capture.
- CI (`.github/workflows/ci.yml`) runs units on Ubuntu, Windows and macOS,
  plus macOS app, Ubuntu and Fedora package, and real-UI jobs;
  `kde-integration.yml` tests Plasma. Check the workflows for the actual
  matrix.
- Run `npm test` before committing. Run `bash tests/run_test.sh` before
  opening a PR.

## Git workflow

- Every change starts from an issue. One issue per branch, named with the
  issue number: `feat/<N>-short-name`, `fix/<N>-short-name` or
  `docs/<N>-short-name`.
- Commit titles are imperative sentences describing the change (e.g. "Add a
  GitHub Markdown option that writes callouts as GitHub alerts"). Use a single
  title line, with no body, AI co-author, or "generated with" trailers.
- Commit locally as work is completed. Don't push or open pull requests unless
  your user asks.
- PRs use `.github/PULL_REQUEST_TEMPLATE.md` and link the issue
  (`Closes #N`). Pull requests from forks that leave out the Issue, Summary,
  Changes, Testing or Checklist sections, or that don't allow edits by
  maintainers, are closed automatically (`scripts/pr-policy.js`).
- Update user-facing docs (`README.md`, `docs/*.md`) when behavior users
  will notice changes. Update `docs/PRIVACY.md` / `docs/SECURITY.md` for
  anything that touches the network or stored data.

## Screenshots for UI changes

Every PR that changes the UI shows screenshots of it in the **Screenshots or
recordings** section of the PR description.

1. Take them with the app's screenshot hook. It starts StepForge, runs
   `STEPFORGE_SCREENSHOT_JS` in the window, saves a PNG and quits.
   `XDG_CONFIG_HOME` and `STEPFORGE_DATA_DIR` keep it apart from the user's
   own StepForge, which may be running (the app is single-instance).

   ```bash
   shots="$(mktemp -d)"
   node scripts/make-sample-guide.js --root "$shots"
   XDG_CONFIG_HOME="$shots/config" STEPFORGE_DATA_DIR="$shots/sample-data" \
   STEPFORGE_SCREENSHOT="$shots/editor.png" \
   STEPFORGE_SCREENSHOT_JS="void stepforgeApp.openGuide('guide-sample-reset-password')" \
   node scripts/start-electron.js
   ```

   - `window.stepforgeApp` is the app object in `app/renderer/app.js`. Use its
     methods to reach the screen you changed, for example
     `void stepforgeApp.openSettings('capture')`.
   - Start the JS with `void` when it opens a dialog. Otherwise the hook waits
     for the dialog's promise and never takes the screenshot.
   - If Electron aborts about `chrome-sandbox` in a fresh checkout, add
     `ELECTRON_DISABLE_SANDBOX=1`.

   Look at each PNG before using it.

2. Open the PR first to get its number, then host the images on an orphan
   branch `pr-assets/<PR number>` that holds only the PNGs. Push it to the
   repo you opened the PR from (your fork, if you don't have write access).

   ```bash
   repo="$(git remote get-url origin)"
   git init -q "$shots/assets" && cp "$shots"/*.png "$shots/assets/"
   git -C "$shots/assets" add . && git -C "$shots/assets" commit -qm "Screenshots for #<PR number>"
   git -C "$shots/assets" push -q "$repo" HEAD:pr-assets/<PR number>
   git -C "$shots/assets" rev-parse HEAD    # the commit for the links
   ```

3. Link each image in the PR description by commit, so the link keeps working:
   `![Editor](https://raw.githubusercontent.com/<owner>/StepForge/<commit>/editor.png)`

   If `gh pr edit` fails with a "Projects (classic)" error, update the
   description with
   `gh api -X PATCH repos/<owner>/StepForge/pulls/<N> -F body=@<file>`.
