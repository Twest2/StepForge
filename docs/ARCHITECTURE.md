# Architecture

StepForge is split into a **dependency-free Node.js core** and a thin
**Electron desktop shell**. All product logic lives in `core/` and
`exporters/` and runs (and is tested) headlessly with plain `node`. The shell
in `app/` only provides the window, the canvas UI, screen capture, hotkeys,
and the clipboard.

## Repository Layout

```text
app/              Electron shell: main process, preload bridge, renderer UI,
                  capture, Google Drive client, AI (Ollama) client
core/             Dependency-free domain logic (schema, store, archive, search,
                  placeholders, render AST, png/gif/pdf/zip primitives, locks,
                  snapshots, settings, cloud sync engine, interface
                  languages: i18n.js and the translations in locales/)
exporters/        One module per output format, all consuming the Render AST
gnome-extension/  GNOME Shell extension used for click capture on Wayland
packaging/        Windows (NSIS, Chocolatey) and Linux (deb, rpm, Launchpad)
scripts/          bootstrap / verify / build / package scripts (sh + ps1)
tests/
  run_test.sh     entrypoint — runs every tests/checks/test_*.sh by default; --skip delegates named checks
  checks/         shell wrappers that invoke the node test suites
  unit/           node:test workflow suites
  integration/    packaging and headless GNOME Shell tests
  fixtures/       test images and guides
examples/         sample guide + sample exports (npm run sample)
assets/           source app artwork (npm run icons regenerates the rest)
build/            installer includes; generated build reports (gitignored)
docs/             user, install, and contributor documentation
```

## Data Model

Internal working storage is **folder-based**; sharing/backups use a
**single-file zip archive** (`.sfgz`).

```text
<data root>/                      (~/.local/share/stepforge, %USERPROFILE%/StepForge,
  settings/                        or $STEPFORGE_DATA_DIR; older Windows versions
                                   used %APPDATA%/stepforge, see library-location.js)
    app-settings.json             the user's own settings
    settings-locks.json           locked values from an imported settings file
                                  (core/settings-file.js); they win over the above
    settings-managed.json         an administrator's settings, read at every start;
                                  they win over both
    settings-managed.sfbrand      an administrator's brand profile, imported when it changes
    settings-export.json          the last choices in Export settings
    placeholders.json             global placeholders
    templates/<format>/<name>.template.json
  library/
    folders.json                  folder tree + guide->folder mapping
    guides/<guide-id>/
      guide.json                  guide metadata (schema below)
      steps/<step-id>/
        step.json
        original.png              never mutated after capture
        working.png               only once cropped; annotations stay vector JSON
      history/snapshots/*.snapshot  automated, manual and agent backups:
                                  gzipped manifests listing each file by
                                  SHA-256. Agent ones (*-before_agent_*) are
                                  pruned apart from the rest, to the newest 50
      history/snapshot-files/<sha>  screenshots, stored once and shared by
                                  every snapshot that contains them
    index/search-index.json       inverted full-text index
  temp/                           previews; cleaned on close
  shared-links/                   linked-guide registry
```

- `guide.json` — schemaVersion, guideId, title, descriptionHtml,
  placeholders, flags (focusedViewDefault, ...), stepsOrder, favorite,
  linkedSource, exportProfiles, createdAt/updatedAt.
- `step.json` — stepId, parentStepId, kind (`image | empty | content`),
  status (`todo | in-progress | done`), title, descriptionHtml, hidden,
  skipped, focusedView {enabled, zoom, panX, panY}, image paths + size
  (`workingPath` equals `originalPath` until the screenshot is cropped, so an
  uncropped screenshot is stored once; the store owns these paths and keeps
  them when a caller saves an older copy of the step),
  `annotations[]` (normalized scene graph, coordinates in 0..1 fractions of
  the image), textBlocks[], codeBlocks[], tableBlocks[], links[].

All writes are **atomic** (write to `*.tmp`, fsync, rename). Deleting a guide
moves it to `library/trash/<guideId>-<ms>` first. The main process deletes
trashed guides older than `library.trashDays` (default 30, 0 = never), counting
from deletion or from `library.trashEmptyingSince`, whichever is later, so
guides already in the trash when emptying is turned on get the full time.

## Annotation Scene Graph

Annotations are stored as normalized JSON, never as an editor-library blob.
Coordinates are fractions of the image (resolution-independent). Types:
`rect, oval, line, pen, arrow, curvedArrow, text, tooltip, number, blur,
highlight, magnify, cursor, spotlight`. A `pen` stroke keeps `points` as fractions of its
own box; the editor thins them as you draw, and the stroke is drawn as a
smooth curve through their midpoints. A `curvedArrow` runs from (x, y) to
(x + w, y + h) like an arrow, with `bend` placing its curve's control point
relative to that line, so moving or resizing either keeps its shape
(`core/annotation-shapes.js`). The same geometry is rendered by the editor
canvas (HTML5 canvas) and by the export rasterizer (`core/raster.js`), so what you see is what
exports. `style.fill` is a `#RRGGBB` color or `transparent`. The editor's Fill
picker offers Transparent for rectangles and ovals only. A tooltip with no
fill is drawn `#1F2937`, so its text stays readable. A `text` box wraps its text at
`style.fontSize`; if it doesn't all fit, the last line that fits ends in "…".
Resizing the box never changes the font size. The editor lays out box text in
screenshot pixels, like exports, so zoom never changes the line breaks. A spotlight keeps
`style.shape` (`rect` or `oval`), `style.darkness` (0 to 1, default 0.55) and
`style.cornerRadius` (pixels on a 1000px-wide image, like `strokeWidth`). All
spotlights on a step share one overlay, as dark as the darkest of them, with
every spotlight cut out of it (`spotlightAreas` in
`core/annotation-properties.js`).

## Render Pipeline

```text
guide.json + step.json + settings
        │ core/renderast.js  (placeholder expansion, numbering, filtering
        ▼                     hidden steps, focused-view geometry)
   Render AST  ──► exporters/json.js        .json + steps-<title>/ images
               ──► exporters/markdown.js    .md  + steps-<title>/ images
               ──► exporters/wikijs.js      Wiki.js .md + steps-<title>/ images
               ──► exporters/html.js        self-contained .html (simple, or
                                            rich: sidebar, done toggles, zoom)
               ──► exporters/confluence.js  <title>-confluence/: .docx for the
                                            website's Word import; optional
                                            rest-api/ (storage format + bodies)
               ──► exporters/pdf.js         native PDF writer (core/pdf.js)
               ──► exporters/gif.js         GIF89a encoder (core/gif.js)
               ──► exporters/image-bundle.js <title>-images/: numbered PNGs +
                                            index.json, optional .zip
               ──► exporters/docx.js        zip+XML (core/zip.js)
               ──► exporters/pptx.js        zip+XML (core/zip.js)
               ──► exporters/clipboard.js   Share → Copy to clipboard: inline-
                                            styled HTML with ≤800 px data: URL
                                            screenshots, plus plain text; the
                                            main process swaps in JPEG where
                                            smaller and writes both formats
```

PDF text uses the built-in Helvetica, Times and Courier where they can show
it (WinAnsiEncoding, so Western PDFs are byte-for-byte what they always were).
Any other character is drawn from an installed TrueType font:
`core/pdf-fonts.js` lists candidates (Windows font folder by script, with
Chinese, Japanese or Korean first depending on the guide's text; fontconfig's
`fc-match -s` on Linux) and loads each only when an earlier one lacks a
character. `core/ttf.js` reads `.ttf`/`.ttc` files (glyf outlines only for
PDFs; CFF fonts are skipped there) and writes a subset that keeps glyph ids, which
`core/pdf.js` embeds as a Type0/CIDFontType2 font with `/CIDToGIDMap
/Identity`, real widths, and a ToUnicode CMap so viewers can copy and search
the text. Lines may break between Chinese, Japanese and Korean characters
(`breakChunks`), and those characters count two columns in code blocks.
Not handled: right-to-left order and Arabic or Indic shaping. Export file
names use `fileNameSlug` (letters of every script); step screenshots keep
ASCII `slugify` names because Wiki.js and Confluence upload them by name.

Image-bearing exporters rasterize annotations with `core/raster.js` on top of
PNG pixels decoded by `core/png.js`. Before building the AST, export workers
prepare referenced WebP screenshots as PNG through `core/image-format.js`;
preview preparation follows guide order and the preview step limit. Text in rasterized images (annotation
labels, GIF captions) is anti-aliased from the glyph atlases in `core/fonts/`
(rendered from Lato by `scripts/make-font-atlas.js`; SIL Open Font License).
Characters outside the atlas (Chinese, Cyrillic, Thai, ...) are filled from
installed-font outlines in `core/text-raster.js`, using the same
`core/pdf-fonts.js` candidates plus CFF fonts such as Noto Sans CJK
(`core/cff.js` reads their charstrings); right-to-left order and shaping are
not handled there either. Every exporter accepts a template object
(per-format settings persisted under `settings/templates/`, shareable as
`.sfglt` zip files).

Brand profiles (`core/branding.js`, under `settings/branding/`, shareable as
`.sfbrand` zip files) hold a logo, banner, colors, fonts, cover style,
header/footer text, watermark and HTML CSS. The main process resolves the
active one (or the one the Export dialog picked) to file paths, and
`core/renderast.js` loads it onto the AST as `ast.branding`; exporters use the
helpers in `exporters/branding.js` and render exactly as before when it is
null. Uploaded images are sniffed by content and SVGs rebuilt from an
allowlist (`core/svg-sanitize.js`); the renderer draws SVG and JPG images to a
PNG once at upload, so branding continues to use the PNG rendering path.
Option precedence is exporter defaults, then the brand, then the template or
Export dialog choice. In the profile editor, **Pick from logo** runs
`core/brand-palette.js` on a small canvas drawing of the logo, and **Write
with AI** asks Ollama for CSS (`core/ai-brand-css.js`, which also strips
`@import` and remote `url()`s); it's shown only when `ai:status` reports AI on
and the model installed.

## AI Agents (MCP)

`stepforge --mcp` runs an MCP server over stdio for agents such as Claude Code
and Codex, gated by `ai.agents` (re-read on every request).

- Guide tools live in `core/agent-tools.js`. Every change to a guide
  calls `snapshotBefore` first and `changed` after. That takes one
  `createAgentSnapshot` (`core/snapshots.js`) for a run of changes, and another
  only when the guide's revision shows something else saved it since.
- The click marker isn't tagged in `step.json`. `clickForAgent` finds it by
  its shape (a circle, 4 px line, no fill), so keep the two in step when
  changing how `app/capture.js` draws it.
- Agents can't delete blurs or existing placeholders. A screenshot an agent
  imports must come from outside the library, so raw originals, Trash and
  snapshot files can't be used to get around blurs, and a replaced screenshot
  keeps its blurs, including those from Find private details.
- When an agent deletes a guide, the snapshot and Trash copy hold the saved
  content only, not unsaved edits in an open editor. If the editor has the
  step an agent deleted, it drops that step's pending save instead of
  recreating it; for surviving steps, edits to different fields combine and
  the user's edit wins a field both changed.
- Profiles are reached through `core/agent-brand-tools.js`, behind
  `ai.agents.branding`. The `--mcp` process records each change in
  `agent-changes.json`; the running app saves an agent's choice of active
  profile itself (it holds Settings in memory) and has the renderer draw PNG
  copies of SVG or JPG images agents added (`branding:pendingRasters`).

## Shell / Core Boundary

The renderer never touches the filesystem. `app/preload.js` exposes a typed
IPC API (`stepforge.*`), and `app/main.js` routes calls into `core/`. Screen
capture uses Electron's `desktopCapturer` (full screen, and the window on
X11; see [Window mode](#window-mode)) and an overlay window for region
selection; hotkeys use `globalShortcut`.

## Click-Capture Pipeline

On Windows, `capture.recordingControls` selects `floating` (default) or
`tray`; Linux always uses the existing tray behavior. The floating window
(`app/recording-controls.js`) is non-focusable, shown with `showInactive`,
has no taskbar entry, and uses the screen-saver always-on-top level. Its
buttons call the same session methods as the tray. Pause/Resume leave the
user's app focused; Finish explicitly restores and focuses the editor,
including when it is minimized or was not hidden by the session. State updates follow pause/resume and stored
steps. Theme updates come from `nativeTheme`; all text uses the UI locale.
The editor's stopped-session Start recording action creates and resumes a
session in one interaction, with controls disabled until both requests
settle. Merely opening a guide still arms a paused session. Preparing this
session allocates only the floating-controls controller; its native window
is created on the first resume. Starting the controller is idempotent, so
pause/resume keeps one bar even when no steps have been recorded. Finish
destroys it; opening another guide leaves its bar unstarted. Tray mode,
including Linux, retains its existing session-preparation behavior.
Stream startup discovers screen IDs with a zero thumbnail size. Even a 1×1
thumbnail starts a screen grab and can add several seconds on Windows;
zero skips that work before the actual stream opens. The three-second
warmup cap is a fallback, not a fixed delay: the editor hides as soon as
the stream is ready. Run the hidden Windows check with
`npx electron tests/integration/windows/recording-startup.js` to measure
readiness and verify that the first strict pre-click frame is available.

The bar enables `setContentProtection(true)` before its first show. Chromium
applies affinity on show, so the initial window is fully transparent and
click-through until native verification succeeds; only then is it revealed.
Windows builds before 19041 are rejected: Electron uses `WDA_EXCLUDEFROMCAPTURE`, but
older Windows treats it as `WDA_MONITOR` (a black rectangle in captures).
`windows-capture-exclusion.js` also checks the real window affinity is 0x11
and desktop composition is enabled; a failed check, timeout, or renderer
failure logs why and falls back to the tray. Electron's
`isContentProtected()` alone cannot confirm that Windows applied exclusion.
The check runs `stepforge-hook.exe capture-excluded`. It gets 15 seconds
(an antivirus scan can slow the helper's first run), and a success is remembered for the rest of the process: later recordings show the
bar at once. Quitting calls `closeRecordingControls()` first, so the bar
closing with every other window is not mistaken for a failure.

Capture exclusion applies to the desktop media stream in `stream-backend.js`,
the in-process `desktopCapturer.getSources` frame loop, and fresh captures
used by Capture now and the capture hotkey. Retake (`retakeFrame`) refuses
an active session, so its captures never coexist with the bar.
Region capture takes the same protected full-screen frame, then suspends the
bar for the entire region-picker lifetime, including cancellation and errors.
No capture backend draws or composites the bar into its image. Run
`npx electron tests/integration/windows/recording-controls.js` on Windows to
compare each capture path against a hidden-bar reference and exercise the
real region overlay. Screenshots and results go in `tests/.tmp/recording-controls`.

The Windows hook rejects windows owned by the main process at button-down,
including the non-focusable bar, before sending click or window context.
This also covers drags whose original bounds have moved by delivery time.
The hook's physical click coordinates go through `osPointToDip` before the
bar hit test, before debounce or frame queueing. The existing cursor-over
skip also includes the bar, and bar buttons call `noteUiStopGesture` as a
second guard. This avoids relying on window focus and keeps control clicks
out of delayed capture queues. The bar's bounds and saved position are DIP,
as are Electron display work areas; display changes revalidate the full bar
and move it to the primary display when necessary. Position is local and
does not sync. Destroying the session removes IPC, theme and screen listeners.

Workflow recording must behave like one click → one step, with the
screenshot showing the screen *at* the click and the marker on the exact
click position. Three pieces make that hold:

1. **OS click events** (`app/capture.js`): a low-level mouse hook on Windows,
   in `stepforge-hook.exe` (see [Windows helpers](#windows-helpers))
   (`CLICK x y button unixMs` lines, each after a `WIN` line naming the
   clicked window's area), an `xinput test-xi2 --root` watcher on
   X11, and on macOS an event tap (`packaging/macos/stepforge-hook.swift`,
   built by `scripts/build-macos-hook.sh` and shipped in the app's
   Resources) that prints the Windows hook's `CTX`/`ELEM`/`CLICK`
   lines without `WIN` and `SHOT`. Its coordinates are already display
   points, so `osPointToDip` passes them through. The legacy Linux/X11 parser carries event-time `root:` coordinates and merges
   raw/regular twin blocks structurally — there is no time-based debounce
   that could drop fast clicks, only suppression of identical duplicate
   deliveries. Physical coordinates convert to DIP via
   `screen.screenToDipPoint` on Windows or display-geometry math in
   `app/coords.js` elsewhere (multi-monitor and scale-factor aware). On
   Windows the geometry check uses each monitor's real physical rectangle
   (`screen.dipToScreenRect`): Chromium keeps a scaled monitor's DIP origin
   at its physical edge, so scaling the origin put clicks on a scaled
   monitor right of the primary onto the primary.

2. **Frame recorders**: while recording, a hidden worker window
   (`app/stream-backend.js` + `app/renderer/capture-worker.js`) samples a
   desktop media stream per display into a timestamped ring buffer —
   entirely off the main process, so click delivery is never delayed by
   capture work, and PNG encoding happens in the worker. If streams can't
   start (portal-less Wayland), or the worker stops answering, the service
   degrades to the legacy in-process `desktopCapturer` loop.

3. **Click ↔ frame pairing** (`app/click-frames.js`, shared by the main
   process, the worker, and tests): each click is paired *at event time*
   with the newest frame captured at or before its hook timestamp. In strict
   mode (`capture.strictClickFrames`, default on) a frame whose grab started
   after the click is never used — when nothing qualifies, the service takes
   an explicit fresh shot instead of passing a post-click frame off as the
   click-time screen. Pairing happens at the click; so does preparing the
   step (`prepareStep`: reading the text around the click for its title, and
   encoding the screenshot), up to four clicks side by side. Only adding the
   step to the guide waits for earlier clicks, so steps keep their click
   order and slow encodes never skew later clicks. Click titles are read by
   a pool of up to four text-recognition workers.

   While recording, screenshots are saved as PNG even when the format
   setting is WebP: lossless WebP takes ~1 s at 2880×1800, PNG ~50 ms. When
   the recording ends and its queued clicks are stored, its PNG steps are
   converted to WebP several at once (`convertStepsToWebp` in
   `core/image-optimize.js`). Each swap goes through `rewriteStepImages`,
   which only replaces a file that is unchanged since it was read; a step
   edited meanwhile is read again, and a deleted one is skipped. The image
   keeps the replaced file names as `reencodedFrom`, so an editor still
   holding them saves its edits as edits to the same picture
   (`saveStepFromEditor`), and a redaction check of the old file carries
   over to the new one. The editor isn't reloaded: it shows screenshots by
   step, and its next save of a step merges with the stored one, so the
   conversion can't interrupt someone already editing. A capture outside a
   recording is saved in its
   final format at once, its lossless WebP encoded from the frame's pixels
   alongside its PNG (`bitmapToWebp`).

4. **The pointer is drawn on the click point.** A stream frame's pointer is
   wherever the mouse was when the frame was sampled, a little off the click
   marker. On Windows the hook screenshots the clicked monitor itself at the
   button-down (`SFHook.Shot`): a GDI copy has no pointer, so the cursor
   showing is drawn with its hotspot on the click. The raw BGRA goes through
   a temp file named by a `SHOT unixMs left top width height file` line after
   the `CLICK` (`app/hook-shots.js` pairs them); the hook is only
   installed while recording runs, not paused, and a click without a
   usable shot takes the stream frame. The GNOME/KDE portal stream hides the
   pointer and `portal_capture.py` draws an arrow on the frame request's
   `pointer` (the click, or the mouse for a plain capture; none for a region).
   X11 and other Wayland sessions keep the stream's own pointer.

5. **The title names what was clicked, or says where the click was.** The
   accessibility name comes first: on Windows `SFElement` goes from the text or
   icon under the click up to its button, link, field or row, and a field is
   never named after its text. Without a name, `ocrAroundClick`
   (`app/text-intel.js`) reads a small area at the click and `textAtPoint`
   (`core/text-intel.js`) takes only the words under or beside it. The Windows
   `SHOT` file also holds the pixels under the pointer, and the line ends with
   their `x y width height`, so this text is read without the pointer over it.
   An empty spot gives *Click in "<window>"*.

Reliability rules that keep "one click → one step" true under load:

- **The worker reply is two-stage.** It acknowledges frame *selection*
  within milliseconds (proving liveness and pinning the pairing), then
  ships the PNG whenever the encode finishes — seconds later on
  software-rendered hosts. A slow payload is never mistaken for a dead
  worker; only a missing ack degrades the backend.
- **Stopping drains.** Finishing or pausing a recording keeps the worker
  alive until frames already selected for queued clicks finish encoding.
  Without this, ending a session right after a fast click burst cancelled
  every still-encoding frame and those clicks vanished (the "I clicked ten
  times but only got two screenshots" bug).
- **Queued clicks outlive the session.** A click registered while recording
  carries its guide id and still becomes a step if the session ends while it
  waits in the store queue. The lone exception is the tray gesture that
  stopped the session, discarded by matching its recorded screen position.
- **A click is never served another monitor's frame.** If the clicked
  display has no ready stream the backend returns null and the caller
  fresh-shots the correct screen, rather than circling a point on the wrong
  one.

`STEPFORGE_CLICK_SELFTEST=1 npm start` exercises the whole pipeline in a
real Electron session across four scenarios — marker accuracy (0.00%
offset), a fast-burst-then-finish that must save every click, the
warm-before-arm first click, and the ~200ms debounce. It runs automatically
as `tests/checks/test_click_capture_selftest.sh` (skipped only when the host
has no capture environment), so a regression in click→screenshot→step
behavior fails the suite. `STEPFORGE_CAPTURE_LOG=1` prints one diagnostic
line per click decision.

### Window mode

A Window step is the window the user clicked, as it looked just before the
click.

- **Windows** and **GNOME** cut the window out of the full-screen frame, so
  both use the stream backend, keep the pre-click frame, and set
  `captureBounds` (click marker, automatic focus). On Windows the hook's
  `SFWindows` class (`app/platform/windows/window-bounds.js`) finds the
  window from the click point: `WindowFromPoint`, then its top-level
  window. A menu, dropdown or tooltip widens the area and hands over to its
  owner; an unowned window that never takes focus (an input method's
  toolbar) stands for the active window instead. Bounds are DWM's extended
  frame bounds in physical pixels, converted to DIP around the click so the
  crop and the marker agree. Captures without a click (Capture window,
  Retake, the hotkey) read the active window with `stepforge-hook.exe active-window`
  after StepForge hides itself. Asking `desktopCapturer` for "the window"
  returned the top of the window stack, which is any always-on-top window,
  such as an input method's toolbar (#203).
- **X11** still grabs a `desktopCapturer` window source with the frame loop.
- **Other Wayland desktops** can't, and record the full screen with a note.

When there's no window to show (a click on the desktop or taskbar, or the
active window can't be read), the step keeps the full screen and the user
is told once per recording.

## Windows helpers

Node can't call the Windows APIs that recording needs, so two small C# programs
do. `scripts/build-windows-helpers.js` builds them with the compiler that is
part of Windows, and every Windows package ships them in `resources`.

| Helper | Source | Started by |
| --- | --- | --- |
| `stepforge-hook.exe` | `packaging/windows/stepforge-hook.cs` | `capture.js`, `win-power.js`, `windows-capture-exclusion.js`, `platform/windows/` |
| `stepforge-vault.exe` | `packaging/windows/stepforge-vault.cs` | `credential-vault.js` |

StepForge used to compile this code through PowerShell while recording, which
security software reports. Don't add a PowerShell fallback. The vault is a
separate program so that nothing both watches input and reads sign-ins. Neither
hook reads the keyboard, because security software treats that as a keylogger.

`capture.js` writes `record` and `pause` to the hook's stdin. It exits when
stdin closes, which also happens if StepForge crashes.

## Network Boundary

Core capture, editing, and export have no network code paths: no telemetry,
no license checks, and no remote fonts or CDN references in exports. The
only network features are the update check and features that are
user-initiated or opt-in and off by default:

- **Check for updates** (`app/update-check.js`) runs once at startup
  (`checkUpdatesOnStart` in `app:info`; not in source checkouts or Microsoft Store installs,
  and not when Settings → About → Check for updates automatically is off) and
  when the user presses the button in Settings → About: one GET to GitHub's latest-release
  API with redirects refused, a 10-second deadline, and a 1 MB response cap.
  Only a release URL under the StepForge releases page is ever offered to the
  user. On Windows installs registered with Chocolatey
  (`app/windows-update.js`) the notice shows `choco upgrade stepforge -y` to
  copy. StepForge never runs it, because an app that starts an administrator
  PowerShell gets reported by security software. The `.deb`, the `.rpm`
  (`app/linux-update.js`) and the Homebrew cask get their own command the same
  way. A Microsoft Store install
  (`app/windows-store.js`) doesn't get the command: the Store updates it, and
  **Open Microsoft Store** opens an `ms-windows-store:` URL built in the main
  process.

- **AI** (`app/text-intel.js`, `core/text-intel.js`, `app/openai-compatible.js`)
  talks to the user-configured server: Ollama, or an OpenAI-compatible
  `/chat/completions` API, on this computer or another. Requests have
  timeouts, bounded concurrency, refuse redirects, and are cancelled when the
  guide closes. An API key is encrypted with `safeStorage` and only sent to
  the server URL it was saved for.
- **Google Drive sync** (`app/google-drive.js`, `core/cloud-sync.js`) stores
  complete `.sfgz` snapshots in the `appDataFolder`. Each upload is an
  immutable version linked to its parent, so concurrent devices never
  overwrite each other. Divergent edits and concurrent branches are combined
  by a three-way merge (`core/guide-merge.js`) against the newest common
  version, or the content this computer last synced (`cloud/bases/`). Guide
  fields, steps, and id-keyed lists (annotations, blocks, links) merge
  separately; a step's screenshots move as one unit; and a value changed on
  both sides goes to the side with the later `updatedAt`. The merge is
  deterministic, and the merged version names the branches it absorbed in a
  `merged` property, so the cloud returns to one head. Unsynced local edits
  are saved as a `before-sync-merge` backup before they're merged. Downloads are
  untrusted and pass archive validation before a journaled, staged
  replacement that keeps a local backup. Archive compression runs one job at a
  time in a background worker shared with linked-archive writes and
  automatic backups. See [CLOUD_ACCOUNTS.md](CLOUD_ACCOUNTS.md) and
  [SECURITY.md](SECURITY.md).
- **Library folders** (`core/cloud-parts.js`, the folder phase of
  `core/cloud-sync.js`): folder names, parents and each guide's folder travel
  as one `folders-v1` version per account, a gzipped table with a hash, parent
  and `merged` property like the others. Every field carries the time it last
  changed here (the `library/folders.json` mtime, for changes since the last
  applied state), so the newest change wins a conflict. Deletions are
  tombstones; a folder deleted on another computer moves its guides and
  sub-folders to the root, as `deleteFolder` does, and never removes a guide.
  Accounts without folders store no version, and older StepForge versions
  ignore the `folders-v1` objects. The state is `sync-<account>.json`'s
  `folders` entry: the merged table, the guide folders written to
  `folders.json`, and the head. Before their first upload, new folders receive
  deterministic ids derived from their parent id, exact name and sibling
  occurrence. Known ids and tombstones are preserved, and guide membership is
  remapped together with the folder tree. This prevents concurrent creation
  from adding duplicate cloud identities without adding remote metadata.
- **Synced settings** (`core/shared-settings.js`): global placeholders, brand
  profiles with the assets they use, the active profile, the language and
  configurable recording shortcuts
  travel as one `settings-v1` archive per version, versioned and pruned like
  a guide, with the same parents, heads and `merged` property. Placeholders,
  settings and profile fields merge three ways by key (newest edit wins a
  conflict, and an edit beats a deletion); assets are content-addressed, so
  they follow the profiles. Untouched default settings aren't stored, so a
  new computer's defaults never win a merge.
  Per-value edit times travel in `settings.json.modifiedAt`; their local
  copy is `settings/shared-settings-times.json`, updated only when that value
  changes, so editing one value never makes another look newer. Older
  archives fall back to their version time. Profile field conflicts compare
  the profile's `updatedAt`. A settings version that is damaged or needs a
  newer StepForge stops settings sync with an error rather than being
  skipped, because a merge published without it could discard values this
  build couldn't read; guide sync carries on.
  The base is `cloud/settings-base.json`. Incoming settings wait while the
  Settings dialog is open. Incoming recording shortcuts re-register the running
  app’s global hotkeys immediately. Every image and font is re-checked by
  `BrandingStore.addAsset`.
- **OneDrive, Dropbox and Nextcloud/WebDAV** (`app/onedrive.js`,
  `app/dropbox.js`, `app/webdav.js` on `app/cloud-account.js`) plug into the
  same `CloudSync`. These services have no per-file properties, so
  `core/folder-storage.js` keeps each version's details in a small
  `objects/<id>.json` beside its data and names shared parts by their hash.
  `settings.cloud.provider` picks the one service that syncs.
- **Unused parts** are garbage-collected after a sync and by **Free up
  space**, except parts uploaded in the last hour, which another computer may
  still be committing a version for.

The sandboxed renderer never makes network requests or sees tokens; all of
these run in the main process.

## Security Rules

- Archive imports validate every entry name against path traversal and
  absolute paths before extraction (`core/zip.js`).
- Linked guides use sidecar `*.lock-sfgz` lock files that record who is
  saving, not who has the guide open. Saving while another client holds the
  lock is refused unless the user saves anyway; conflicts surface a
  keep-editing / discard dialog. A linked save re-reads the shared file under
  the lock and three-way merges it (`core/guide-merge.js`) with the version
  this library last saved or opened, kept in `history/linked-base.json`. A
  value both sides changed goes to the more recent edit, the toast reports
  the conflict count, and a backup is taken before each merge.
- Renderer runs with `contextIsolation: true`, `nodeIntegration: false`,
  and `sandbox` enabled; only the preload API is exposed.
- Description HTML is sanitized against an allowlist on save and again on
  render and export (`core/sanitize.js`).

## Tests and CI

1. Change core/exporter logic together with its workflow tests in
   `tests/unit/`.
2. Put shell checks in `tests/checks/` so the shared runner picks them up.
3. Run `bash tests/run_test.sh` locally.
4. Open a pull request linked to an issue; CI runs the same suite.

CI is `.github/workflows/ci.yml`. The runner accepts repeatable
`--skip test_name.sh` options for checks delegated to other jobs; an unknown
name fails before any check runs. Fedora CI delegates the Debian release
build to the pinned Ubuntu package job and units to the Linux/Windows unit
jobs. Ubuntu builds the Debian package once while verifying the release
report and sample manifest, then uploads those same artifacts. Locally, the
default command still runs the complete suite.

The Fedora build-deps installer includes Electron's system libraries for
repository checks. Its optional `--rpm-only` argument omits `dpkg` for jobs
that do not build Debian artifacts; contributor setup includes it by default.

Fedora CI builds test RPMs with `STEPFORGE_RPM_FAST=1`, selecting level-3
Zstandard compression with two threads. These packages contain the same
runtime files but can be larger. Normal RPM builds retain the distro's
compression defaults. A small real-RPM fixture checks both compression paths
on every Fedora PR run.

The `macOS app` jobs build the disk image on Apple silicon and Intel
runners, sign it with a throwaway certificate, and run
`tests/checks/test_macos.sh`: posted clicks and keys through the hook, a
Homebrew cask install from a local tap, opening through Launch Services, and
the click and hotkey capture self-tests in `app/main.js`. The runners allow
writing the TCC database, which grants the permissions a person would.
Before pushing Mac changes from Linux, `bash scripts/check-macos-local.sh`
runs everything that doesn't need a Mac in about two minutes: the Mac unit
tests, the cask through current Homebrew's style check and strict audit
(Docker), shellcheck and actionlint.

Releases sign the Mac app with StepForge's own certificate
(`MACOS_SIGNING_P12`, from `scripts/make-macos-signing-cert.sh`), not
Apple's. It keeps the app's code identity stable, so the Screen Recording and
Accessibility grants survive updates. The cask's postflight clears the
quarantine, since the app isn't notarized. `publish-homebrew` writes
`Casks/stepforge.rb` (`scripts/homebrew-cask.js`) to `Twest2/homebrew-stepforge`
with the `HOMEBREW_TAP_DEPLOY_KEY` deploy key.

The full contributor process is in [CONTRIBUTING.md](CONTRIBUTING.md).

### Screenshot storage optimization

`core/image-codec.js` lazily loads Sharp (Apache-2.0, with platform-specific
Node-API/libvips runtime dependencies) in Electron, export workers and headless
MCP. Packagers must include its production optional platform packages.
New capture/import paths prefer lossless WebP only when smaller; existing WebP
is never recompressed. Optional lossy mode uses quality 95–100 and preserves
alpha exactly, falling back to lossless above a channel error of 8 or RMS color
error of 1.5/255. Unsupported bit depths and multi-frame inputs remain PNG.

Manual optimization first estimates without writes. Its token binds image
bytes, guide/step revisions and codec options; apply rejects stale estimates.
Both passes read, hash and encode screenshots several at a time
(`defaultConcurrency()`: half the hardware threads, at most 8 and one per GB of
memory) and tally the results in step order.
A snapshot precedes content-addressed image writes, and step revisions are
checked before retiring old files. PNG-only guides remain supported. Cloud sync
transfers stored bytes unchanged. Long Windows preview paths use content-typed
data URLs to avoid the Chromium file decoder path limit.

On Linux Electron, image operations use one `/usr/bin/node` helper per process
(`core/image-codec-worker.js`, over Node IPC). It starts on demand, is replaced
if it crashes, and exits after a minute without work. This isolates libvips from
Electron GLib symbol collisions. Linux packages require Node >=22.12.0. Plain
Node MCP/tests and Windows Electron use the native module directly.
