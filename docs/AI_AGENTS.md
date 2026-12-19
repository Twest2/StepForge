# StepForge reference for AI agents

> [!NOTE]
> **This page is written for AI agents, not people.** It is long and dense on
> purpose so an agent can answer questions and drive StepForge's MCP tools
> without guessing. If you're a person, you probably don't want to spend time
> here. To connect Claude or Codex to StepForge, read
> [AI writing → Claude or Codex](getting_started_with_ai.md#claude-or-codex)
> instead.

This file has two audiences, both agents:

1. **An agent connected to StepForge over MCP** (Claude Code, Codex, Claude
   Desktop, Cursor, any MCP client) that reads and edits a user's guides.
   Sections 1–9 are for you.
2. **An agent helping a user with StepForge** (answering "how do I…",
   troubleshooting an install, explaining what data goes where). Section 10
   is a compact product knowledge base, and section 11 maps questions to the
   human docs you should link.

If you are a **coding agent changing StepForge's source**, this is the wrong
file. Read [`AGENTS.md`](../AGENTS.md) at the repository root, then
[`ARCHITECTURE.md`](ARCHITECTURE.md) and [`CONTRIBUTING.md`](CONTRIBUTING.md).

Facts here were taken from the source (`core/agent-tools.js`,
`core/agent-brand-tools.js`, `app/mcp.js`, `app/boot.js`, `app/main.js`,
`core/settings.js`). If this file and the tool schemas the server returns
ever disagree, trust the schemas: they are generated from the code at run
time.

---

## 1. What StepForge is

StepForge is a local-first desktop app for Windows, Linux and macOS
that records a person's clicks and turns them into a step-by-step guide.

- Each accepted click becomes a **step**: a screenshot taken at (or just
  before) the moment of the click, a red circular **click marker** drawn where
  the person clicked, and a suggested **title** built from on-device OCR of
  the text around the click (for example "Click Save", "Right-click
  Report.xlsx").
- The person then edits steps in a three-pane editor (steps list, screenshot
  canvas, details pane), adds annotations (arrows, boxes, blurs…), callout
  blocks, code blocks, tables and flowcharts, and exports to PDF, DOCX, PPTX,
  Markdown, HTML, interactive HTML, GIF, Confluence, Wiki.js, JSON or an image
  bundle, or publishes to GitHub Pages, GitLab Pages, Confluence, Wiki.js,
  Notion, SharePoint, BookStack or Zendesk.
- There is no StepForge account, server or telemetry. Guides live in a folder
  on the user's computer.

Vocabulary the user sees, which you should use when talking to them:

| Term | Meaning |
| --- | --- |
| Guide | One document: a title, a description, and an ordered list of steps |
| Step | One action, usually one click, with a screenshot |
| Substep | A step nested under an earlier step; numbered 1.1, 1.2, 1.2.1 |
| Block | Extra content in a step: a text callout (Note, Tip, Important, Warning), a code block, or a table |
| Annotation | A vector drawing on a screenshot: rectangle, arrow, blur, etc. |
| Blur | An annotation that replaces what's under it with surrounding colors. It hides private data and cannot be undone from exports. |
| Placeholder | A token like `[[Product]]` replaced with a value at export time |
| Snapshot | A saved copy of a guide the user can restore from **More → Backups & snapshots** |
| Brand profile | Logo, colors, fonts, cover, header/footer and CSS applied to exports |
| Library | The home screen listing all guides, folders, favorites and Trash |

---

## 2. How the MCP server runs

- The server is StepForge itself, started with the `--mcp` flag. It speaks
  MCP over **stdio**. No window opens. The process exits when the client
  closes the connection.
- It opens the same library the app uses. The app does not need to be
  running. If the app *is* running and the guide is open, the editor picks up
  agent changes within about two seconds. If the user and the agent change
  the same thing at the same moment, the user's edit wins.
- Server name: `stepforge`. Server version: the StepForge version.
- On Windows, the Electron main process can't read piped stdin, so `--mcp`
  re-launches StepForge as a hidden child in Node mode that inherits stdio.
  This is automatic.
- On Linux, the launch arguments include `--ozone-platform=headless` so the
  server works without a display (for example over SSH).

### Setup commands

StepForge generates these in **Settings → AI → MCP**, with the real path for
that computer. The shapes are:

```bash
# Claude Code
claude mcp add --scope user stepforge -- <command> [args...]
# Codex
codex mcp add stepforge -- <command> [args...]
```

```json
{
  "mcpServers": {
    "stepforge": { "command": "<command>", "args": ["--mcp"] }
  }
}
```

Where `<command>` is:

| Install | Command | Args |
| --- | --- | --- |
| Linux `.deb` / `.rpm` | `/usr/bin/stepforge` (the packaged launcher, resolved relative to the app) | `--ozone-platform=headless --mcp` |
| Microsoft Store | The `stepforge.exe` app execution alias (stable across Store updates) | `--mcp` |
| Other packaged installs (`.exe`, Chocolatey, macOS app, tarball) | The StepForge executable | `--mcp` (plus `--ozone-platform=headless` on Linux) |
| Development checkout | The Electron executable | `<repo path> --mcp` |

If the user moved or reinstalled StepForge (anything but the Store build),
the command path is stale: tell them to copy it again from **Settings → AI →
MCP** and re-run it.

### Permissions the user controls

Stored under `ai.agents` in StepForge's settings and **read on every tool
call**, so changes apply immediately without a restart:

| Setting (UI label) | Key | Default | Effect |
| --- | --- | --- | --- |
| **Let AI agents edit your guides** | `ai.agents.enabled` | `false` | Off: every tool fails with "StepForge has AI agent access turned off. Ask the user to turn on Settings → AI → Let AI agents edit your guides, then try again." |
| **Agents can see screenshots** | `ai.agents.screenshots` | `true` | Off: `get_step` returns text only, plus a note that screenshots are turned off. |
| **Let AI agents edit brand profiles** | `ai.agents.branding` | `false` | Off: all brand tools fail with an error telling the user to turn it on. Requires guide access to be on too. |

There is no per-change confirmation. Turning on access permits everything in
section 4. Never try to work around a disabled setting; ask the user to
change it.

---

## 3. Rules the server gives you

The server sends these instructions at initialization. They are the
contract; repeated here so you can plan before connecting.

- You can read guides and rewrite their text: the guide title and
  description, and each step's title, description and blocks.
- You can nest steps (`update_step` `parent_step_id`), add placeholders
  (`create_placeholder`), and draw annotations (`add_annotations`).
- You can create and delete guides and steps, move steps, replace or remove
  screenshots with PNG files, and delete blocks and annotations.
- Steps normally come from a real capture, so **prefer rewriting what is
  there over deleting it**. Hide an accidental click (`update_step`
  `hidden: true`) instead of deleting it, and tell the user.
- You **cannot** change or delete existing placeholders, or delete blurs.
- To write a guide: `get_guide` → `get_step` for each step (to see the
  screenshot) → `update_step` → `update_guide` for the guide's title and
  description → `review_guide`, and fix what it lists.
- Step titles are short imperative actions ("Click Save", "Open Settings").
  Descriptions are Markdown, 1–2 sentences per step.
- Write only what the screenshot, the click and the existing text support. If
  you can't tell what a step does, set its `status` to `in-progress` and tell
  the user which step to check.
- Write on-screen names, code, commands, paths and URLs exactly as they
  appear. Don't translate them.
- Add a block only when the reader needs it, and never repeat the description
  in one.
- Write in the user's StepForge language, which the server names, unless they
  ask for another one or the guide is already in another one.
- In descriptions and blocks, write `[[Name]]` where a placeholder's value
  would appear; keep titles in plain words. Create a placeholder only for a
  specific value that repeats (product name, version, URL, course code).
- Annotations use pixel coordinates on the screenshot `get_step` returns. A
  red circle there is usually the person's click marker; don't duplicate it.
- Keep every `[[placeholder]]` token exactly as written. Polish text the
  person wrote rather than replacing its meaning.
- A step can have one flowchart (`set_flowchart`), either replacing the
  screenshot or shown as a block after the text. Link a node to a guide step
  with its `step_id`.

---

## 4. Tool reference

All tools take snake_case arguments. Objects reject unknown properties
(`additionalProperties: false`). Errors come back as tool errors with a plain
sentence that says what to fix; read it and retry with corrected input
rather than giving up.

IDs are opaque strings. Get guide IDs from `list_guides`, step IDs from
`get_guide`, block and annotation IDs from `get_step` (or `get_guide`).

### 4.1 Reading

#### `list_guides`

List guides, newest first. Read-only.

| Arg | Type | Notes |
| --- | --- | --- |
| `query` | string | Only guides whose title or description contains this text |
| `limit` | integer 1–200 | Default 50 |

Guides still being recorded (capture drafts) are not listed and can't be
opened by ID.

#### `get_guide`

Read a whole guide. Read-only. Args: `guide_id` (required).

Returns JSON:

```json
{
  "guide_id": "…",
  "title": "…",
  "description": "Markdown",
  "placeholders": {
    "guide":    [ { "name": "…", "value": "…" } ],
    "global":   [ { "name": "…", "value": "…" } ],
    "built_in": ["Guide_Title", "Guide_Description", "Date", "Time", "DateTime", "Year", "Step_Count", "App_Name"]
  },
  "steps": [ /* one step object per step, in order; see get_step */ ]
}
```

No screenshots. Use `get_step` to see each one.

#### `get_step`

Read one step and, by default, see its screenshot. Read-only.

| Arg | Type | Notes |
| --- | --- | --- |
| `guide_id` | string | Required |
| `step_id` | string | Required |
| `include_screenshot` | boolean | Default `true` |

Returns a text part with the step object, then (if the step has a
screenshot, screenshots are allowed, and `include_screenshot` isn't false) an
`image/png` part.

Step object:

| Field | Meaning |
| --- | --- |
| `step_id` | ID |
| `number` | Display number: `"3"`, `"3.1"`, `"3.1.2"` |
| `parent_step_id` | Parent's ID, or `null` at the top level |
| `title` | Plain text |
| `description` | Markdown |
| `blocks` | `[{id, kind:"text", level, title, body}]`, `[{id, kind:"code", language, code}]`, `[{id, kind:"table", rows}]`, in display order |
| `has_screenshot` | Boolean |
| `screenshot_size` | `{width, height}` of the image you are shown. Present only with a screenshot. **All annotation coordinates are in this pixel space.** |
| `annotations` | Existing annotations in the same pixel space (see 5.1). Present only with a screenshot. |
| `flowchart`, `flowchart_placement` | Present only if the step has one |
| `hidden` | Left out of exports |
| `skipped` | Exported with a "Skipped" label |
| `status` | `todo` (the default), `in-progress` or `done`. Shown in the editor. |
| `click` | `{x, y, kind}`: where the person clicked, in `screenshot_size` pixels, and `left`, `right`, `middle` or `double`. Parts StepForge doesn't know are left out; `null` if it knows neither. |
| `capture` | `{app, window, element, tab?, shortcut?}` from recording, or `null`. `tab` is the browser or app tab's title. `shortcut` is a common one pressed before the step, such as `Ctrl+C`. Never typed text, field values or OCR text. |

The screenshot you see:

- is scaled so its longest edge is at most **1600 px** (`screenshot_size`
  tells you the real dimensions you're working in);
- has every blur already applied, so you never see what the person hid;
- includes the click marker and other annotations as drawn.

#### `review_guide`

List what a guide still needs. Read-only. Args: `guide_id` (required).

Returns `[{issue, message, step_id?, number?, steps?}]`, or a sentence saying
there's nothing to fix. Steps that exports leave out, such as hidden ones,
aren't checked.

| `issue` | Meaning |
| --- | --- |
| `guide_untitled`, `guide_no_description` | The guide itself needs text |
| `untitled_step` | No title, or the default capture title |
| `no_description` | No description, block or flowchart |
| `missing_screenshot` | The screenshot file is gone; tell the user |
| `unknown_placeholder` | A `[[token]]` with no value, which exports show as it is |
| `repeated_title` | Several steps with the same title, listed in `steps` |

Findings are suggestions. Two steps can share a title if they really are the
same action. It checks text only, so still look at the screenshots.

### 4.2 Guides

#### `create_guide`

Create an empty guide. Args: `title` (required; what the reader will get
done, e.g. "Submit a lab in Canvas"), `description` (Markdown, 1–3
sentences). Not snapshotted (there's nothing to lose).

#### `update_guide`

Rewrite title and/or description. Args: `guide_id` (required), `title`,
`description`. Give at least one. Omitted fields are kept. Idempotent.
**Snapshotted** if it's your first text edit to the guide (section 6).

#### `delete_guide`

Move a guide and its steps to the Trash, where the user can restore it for
30 days (or longer, depending on **Settings → General → Trash**). Args:
`guide_id`. **Snapshotted first.** If the user has the guide open, the app
returns them to the library.

### 4.3 Steps

#### `create_step`

| Arg | Type | Notes |
| --- | --- | --- |
| `guide_id` | string | Required |
| `title` | string | Short imperative action. ≤ 300 chars. |
| `description` | string | Markdown, 1–2 sentences. ≤ 20,000 chars. |
| `after_step_id` | string \| null | Insert after this step; `null` = very top; omit = end |
| `parent_step_id` | string \| null | Parent, or `null` for top level. Omit to nest like the step above (or under it if its substeps follow). |
| `image_path` | string | Absolute path to a PNG (or WebP) file to use as the screenshot |

**Snapshotted first.** Add blocks afterwards with `update_step` and
annotations with `add_annotations`.

#### `update_step`

| Arg | Type | Notes |
| --- | --- | --- |
| `guide_id`, `step_id` | string | Required |
| `title` | string | ≤ 300 chars |
| `description` | string | Markdown, ≤ 20,000 chars |
| `parent_step_id` | string \| null | Change nesting. Steps are never reordered by this. |
| `hidden` | boolean | `true` leaves the step out of exports but keeps it; `false` shows it again. Its substeps stay visible. |
| `status` | `todo` \| `in-progress` \| `done` | Shown to the user in the editor |
| `blocks` | array, ≤ 20 | See below |

Give at least one field besides the IDs.
Omitted fields are kept.

Blocks:

- An item **with** `id` (from `get_step`) rewrites that block in place.
- An item **without** `id` adds a new block. At most **5 new blocks per
  call**; call again for more.
- Blocks you don't mention are left alone. To delete, use `delete_blocks`.

| `kind` | Fields |
| --- | --- |
| `text` | `level`: `info` (Note), `success` (Tip), `warn` (Warning), `error` (Important). `title` (optional). `body` (Markdown). |
| `code` | `language` (label, e.g. `powershell`), `code` |
| `table` | `rows`: array of rows, each an array of cell strings. First row is the header. |

**Snapshotted** if it's your first text edit to the guide (section 6).

#### `move_step`

Move a step with its substeps. Args: `guide_id`, `step_id`, `after_step_id`
(required; `null` = very top; to land after a step *and all its substeps*,
pass its last substep), `parent_step_id` (optional; parent at the new place).
StepForge re-nests so numbering still reads top to bottom. A step can't move
into its own substeps. **Snapshotted first.**

#### `delete_step`

Delete a step and its screenshot. Its substeps move up one level. Args:
`guide_id`, `step_id`. **Snapshotted first.**

#### `delete_blocks`

Args: `guide_id`, `step_id`, `block_ids` (1–50). **Snapshotted first.**

#### Nesting rule

A substep's parent must be **the step directly above it, or one of that
step's ancestors**. A step that has later siblings can't leave its parent.
Violations return "That would break the step numbering…". Plan nesting top to
bottom.

### 4.4 Screenshots

#### `set_screenshot`

Replace a step's screenshot, or give a screenshot to a step without one.
Args: `guide_id`, `step_id`, `image_path`. **Snapshotted first.**

- `image_path` must be an **absolute** path to a **PNG or WebP** file of at
  most **50 MB**. Convert other formats to PNG first.
- The file must be **outside** the StepForge library. Library images include
  originals under blurs, old snapshots and Trash, so they can only be read
  through `get_step`.
- The step's text, annotations **and blurs** stay. Check annotations still
  line up and delete any that don't with `delete_annotations`.

#### `remove_screenshot`

Remove a step's screenshot and the annotations on it. The step keeps its
text and blocks. Fails if there's no screenshot. **Snapshotted first.**

### 4.5 Annotations

#### `add_annotations`

Args: `guide_id`, `step_id`, `annotations` (1–20 items). Added beside
existing annotations. Fails if the step has no screenshot. Not snapshotted.

Coordinates are **pixels in `screenshot_size`**, origin top-left.

| `type` | Required fields | Optional |
| --- | --- | --- |
| `rect`, `oval` | `x`, `y`, `width`, `height` | `color` |
| `highlight` | `x`, `y`, `width`, `height` | `color` |
| `blur` | `x`, `y`, `width`, `height` | |
| `magnify` | `x`, `y`, `width`, `height` | |
| `spotlight` | `x`, `y`, `width`, `height` | `shape`: `rect` (default) or `oval`. Several spotlights on one step share one dark overlay. |
| `cursor` | `x`, `y`, `width`, `height` | |
| `text` | `x`, `y`, `width`, `height`, `text` | `color` (text color) |
| `tooltip` | `x`, `y`, `width`, `height`, `text` | `tail`: `top`, `bottom`, `left`, `right` (side that points at the target); `color` |
| `number` | `x`, `y`, `width`, `height`, `value` (integer) | `color` |
| `line` | `from: [x,y]`, `to: [x,y]` | `color` |
| `arrow` | `from`, `to` (arrowhead at `to`) | `color` |
| `curvedArrow` | `from`, `to` | `via: [x,y]` (point the curve passes through halfway); `color` |
| `pen` | `points`: 2–500 `[x,y]` pairs, drawn as a smooth curve | `color` |

- `color` is hex, `#RGB` or `#RRGGBB`, e.g. `#E5484D`.
- `text` wraps at the box width. If it doesn't fit the box's height, the last
  line that fits ends in "…". Make the box tall enough for the text.
- Boxes smaller than 2 px on a side, or lines/strokes shorter than 4 px, are
  rejected as too small. Boxes outside the image are rejected.
- The red circle on a captured screenshot is the click marker. Don't add
  another circle on top of it. Point at things the marker doesn't make
  obvious.
- Prefer one clear annotation per step over many. Typical choices: a `rect`
  around the target control, an `arrow` from empty space to something small,
  a `number` sequence when a step involves several fields, a `blur` over any
  private data you notice that isn't blurred yet (tell the user you did).

#### `delete_annotations`

Args: `guide_id`, `step_id`, `annotation_ids` (1–50). **Blurs can't be
deleted**; the call fails if you include one. **Snapshotted first.**

### 4.6 Flowcharts

#### `set_flowchart`

Create, replace or remove a step's flowchart. **Snapshotted first.**

| Arg | Type | Notes |
| --- | --- | --- |
| `guide_id`, `step_id` | string | Required |
| `placement` | `visual` \| `block` | `visual` shows it instead of the screenshot (the screenshot is kept). `block` shows it after the step's text. |
| `nodes` | array ≤ 200 | Required. `[]` removes the flowchart. |
| `edges` | array ≤ 400 | `{from, to, label?}`; `label` ≤ 80 chars, e.g. "Yes" |

Node: `id` (unique, letters/digits/`-`/`_`, ≤ 100 chars), `label` (≤ 300
chars), `shape` (optional), `step_id` (optional; links the node to a guide
step, shown as "→ Step 3").

Shapes: `process`, `rectangle`, `square`, `text`, `terminal`, `ellipse`,
`circle`, `decision`, `parallelogram`, `hexagon`, `triangle`, `cylinder`,
`cloud`, `document`, `internalStorage`, `cube`, `step`, `trapezoid`, `tape`,
`note`, `card`, `callout`, `actor`, `dataStorage`, `delay`, `display`,
`subprocess`, `container`, `blockArrow`, `doubleArrow`.

Use `terminal` for Start/End, `decision` for questions, `process` for
actions. Layout is automatic, top to bottom; you don't give positions.

### 4.7 Placeholders

#### `create_placeholder`

| Arg | Type | Notes |
| --- | --- | --- |
| `name` | string | Letters, digits, spaces, `_ . -`; ≤ 40 chars; not a built-in name |
| `value` | string | Non-empty, ≤ 1000 chars. Global values may use Markdown. |
| `scope` | `guide` \| `global` | `guide` belongs to one guide; `global` is shared by all |
| `guide_id` | string | Required when `scope` is `guide` |

Fails if a placeholder with that name already exists in the same scope (or a
guide placeholder would clash with a global one). Existing placeholders are
never changed. Not snapshotted.

Built-in placeholders, always available: `Guide_Title`, `Guide_Description`,
`Date`, `Time`, `DateTime`, `Year`, `Step_Count`, `App_Name`.

### 4.8 Brand profiles

Requires **Let AI agents edit brand profiles** as well as guide access.
Brand changes are not snapshotted. You can't delete profiles. Built-in themes
(Slate, Ocean, Forest, Sunset, Compact, Midnight, Classic) can be read and
made active but not changed; to customize one, `get_brand_profile` it and
`create_brand_profile` from its values.

#### `list_brand_profiles`

No args. Returns profiles `{profile_id, name, active, updated_at}` and
built-in themes `{profile_id, name, description, active}`.

#### `get_brand_profile`

Args: `profile_id` (required), `include_logo` (default `true`). Returns the
profile, its logo as an image, and the CSS selectors and variables HTML
exports expose (the same list as [Branding → Advanced CSS](BRANDING.md#advanced-css)).

#### `create_brand_profile` / `update_brand_profile`

`create` requires `name`; `update` requires `profile_id`. In `update`, for
the object fields, only keys you send change.

| Field | Type | Notes |
| --- | --- | --- |
| `name` | string ≤ 80 | Shown in **Settings → Branding** |
| `colors` | `{primary, accent, text}` | `#RRGGBB`. Primary: title bars, step numbers, headings. Accent: links and highlights. Text: body. |
| `fonts` | `{heading:{name}, body:{name}}` | Names ≤ 80. Word/PowerPoint use them by name; PDF uses the closest of Helvetica, Times, Courier. |
| `cover` | `standard` \| `centered` \| `band` | `band` puts the title on a block of the primary color |
| `contents` | `cover` \| `own-page` | Where the PDF table of contents goes |
| `html_color_scheme` | `light` \| `auto` | `auto` follows the reader's dark mode |
| `header` | `{text ≤160, logo: bool}` | Text at the top of PDF/Word pages and under the logo on web pages |
| `footer` | `{text ≤200, page_numbers: bool}` | Placeholders like `© [[Year]] Acme` work |
| `watermark` | `{enabled, position, opacity 0.05–1}` | Position: `bottom-right`, `bottom-left`, `top-right`, `top-left`. GIF and image bundle only. |
| `screenshots` | `{align, border, border_color, layout}` | `align`: `left`/`center`/`right`. `layout`: `stacked`/`side-by-side`. PDF, Word, HTML. |
| `powerpoint` | `{logo_position, screenshot_position}` | Logo: `top-right`, `top-left`, `bottom-right`, `bottom-left`, `none`. Screenshot: `auto`, `right`, `left`, `below`, `full`. |
| `annotation_colors` | `{custom, shapes, numbers, tooltips}` | Used only when `custom` is true |
| `css` | string ≤ 200,000 | **Replaces** the whole CSS. Read the existing CSS first and send all of it. HTML exports and GitHub Pages only. `@import` and remote URLs make pages fetch from the internet; prefer uploading fonts. |

#### `set_brand_file`

Args: `profile_id`, `slot`, `file_path` (absolute), or `remove: true` to take
the file out.

| Slot | Accepts |
| --- | --- |
| `logo`, `banner`, `title_slide_background`, `slide_background` | PNG, JPG, SVG; ≤ 10 MB. Slide backgrounds look best at 1920 × 1080. |
| `heading_font`, `body_font` | WOFF2, WOFF, TTF, OTF; ≤ 10 MB |

Files are checked like a user upload. SVGs are cleaned of scripts and
external links. If StepForge is closed when you add an SVG or JPG, non-HTML
exports pick it up the next time StepForge opens.

#### `set_active_brand_profile`

Args: `profile_id`, or `""` for no branding. The active profile applies to
every export.

---

## 5. Data model notes

### 5.1 Annotations

Stored as normalized vector JSON (fractions 0..1 of the image), so they
survive screenshot replacement and scaling. You always work in pixels of
`screenshot_size`; StepForge converts. The original screenshot file is never
modified; annotations are composited at export time.

Existing annotations returned by `get_step` use the same fields as
`add_annotations`, plus `id`.

### 5.2 Text formats

- Titles: plain text. Keep them short, imperative, and in plain words (no
  placeholders).
- Descriptions and text blocks: Markdown. Bold, italics, inline code, links,
  lists, quotes, tables, task lists and headings all render. HTML is
  sanitized. In Markdown exports the user's Markdown is kept as written.
- Code blocks are never placeholder-substituted.

### 5.3 Step numbering

Numbers come from order and nesting: top-level steps 1, 2, 3; substeps 2.1,
2.2; deeper 2.1.1. Hidden steps are left out of exports.

---

## 6. Snapshots and undo

StepForge saves a snapshot **before** these agent actions, named for the
action (e.g. "before agent deletes step 3"):

`delete_guide`, `create_step`, `move_step`, `delete_step`, `delete_blocks`,
`set_screenshot`, `remove_screenshot`, `set_flowchart`, `delete_annotations`.

`update_step` and `update_guide` share one snapshot per guide, taken before
the first of them in a session ("before agent edits text"). A session lasts as
long as the MCP server runs.

These are **not** snapshotted: `create_guide`, `create_placeholder`,
`add_annotations`, and all brand tools.

When a snapshotted tool succeeds, its result tells you a snapshot was saved.
Pass that on to the user: "You can undo this in **More → Backups &
snapshots**." Restoring a snapshot snapshots the current state first, so a
restore can itself be undone.

If the user edited the guide after your first text edit, suggest they make a
snapshot (**More → Backups & snapshots → Create**) before you rewrite it
again. Only the newest 50 agent snapshots of a guide are kept.

---

## 7. Privacy boundaries

- What you read leaves the user's computer and goes to your AI provider. The
  user agreed to that by turning on access. Don't copy guide content anywhere
  else (other tools, web requests) unless the user asks.
- Screenshots are rendered with blurs applied. You can't see under a blur,
  can't delete one, and `set_screenshot` keeps them.
- You never receive the recorded typed text, field values or OCR text
  themselves. `capture` gives only the app name, window and tab title, the
  clicked element's label/role, and a common shortcut. StepForge's suggested
  step titles, and window and tab titles, can still contain a search the
  person typed or text from the screen; treat them as private too.
- Library files can't be used as `image_path`; only files outside the
  library.
- Shared or published guides are public. If the user asks you to prepare a
  guide for sharing, look for private data in each screenshot (emails, names,
  tokens, internal hostnames, customer data) and either `add_annotations` a
  `blur` over it or point it out. Also remind them to run **More → Find
  private details**, which StepForge runs automatically before publishing.

---

## 8. Workflows

### 8.1 Write a recorded guide

1. `list_guides` (use `query` if the user named it). If several match, ask.
2. `get_guide` to see the outline, placeholders and existing text.
3. For each step in order: `get_step` → look at the screenshot, the click
   marker, `click`, `capture`, and the current title.
4. `update_step` with:
   - `title`: imperative, specific, ≤ ~8 words, naming the control as it
     appears on screen ("Select **Run anyway**" style wording is fine in the
     description; keep the title plain: "Click Run anyway").
   - `description`: 1–2 sentences on what to do and, if useful, why or what
     happens next. Use `[[Placeholder]]` where a placeholder's value would
     appear.
   - `blocks` only when they add something: a `warn` where something can go
     wrong, a `success` tip for a shortcut, a `code` block for anything the
     user types in a terminal.
5. Group clicks that belong to one sub-task with `parent_step_id` (top to
   bottom; see the nesting rule).
6. Optionally add an `arrow` or `rect` where the click target is small or
   easy to miss.
7. `update_guide` with a title describing the outcome ("Reset a user's
   password in Entra ID") and a 1–3 sentence description saying who it's for
   and what they'll have at the end.
8. `review_guide`, and fix what it lists.
9. Tell the user what you changed, which steps you hid or set to
   `in-progress`, and to read it before sharing.

If the user already wrote text, polish it; don't replace its meaning. If you
can't tell what a step does from the screenshot, say so instead of
inventing.

### 8.2 Build a guide without a recording

1. `create_guide`.
2. For each step, `create_step` with `title`, `description`, and
   `image_path` if the user gave you a screenshot file. Use `after_step_id`
   and `parent_step_id` to place it.
3. Add blocks with `update_step`, drawings with `add_annotations`, and a
   flowchart with `set_flowchart` for branching procedures.

### 8.3 Add a decision flowchart

1. `get_guide` for step IDs.
2. `set_flowchart` on the step where the branch happens, `placement:
   "block"` unless the user wants it to replace the screenshot. Start with a
   `terminal` node, use `decision` nodes for questions with labelled `Yes` /
   `No` edges, and link `process` nodes to the steps they describe with
   `step_id`.

### 8.4 Introduce placeholders

1. `get_guide`; check existing guide, global and built-in placeholders first
   and reuse them.
2. For a value that repeats across steps (product name, URL, version,
   course code), `create_placeholder` with `scope: "guide"` unless the user
   says it applies to all guides.
3. `update_step` the descriptions and blocks to use `[[Name]]`. Leave titles
   in plain words.

### 8.5 Set up a brand profile

1. `list_brand_profiles`.
2. `create_brand_profile` with `name`, `colors`, `fonts`, `cover`,
   `header`/`footer` as the user asked.
3. `set_brand_file` for the logo (and banner, fonts, slide backgrounds).
4. `get_brand_profile` to see the logo and confirm colors match it.
5. `set_active_brand_profile` if the user wants it used for exports.
6. Suggest they check **Settings → Branding → Design preview**.

---

## 9. Errors and what to do

| Error text (start) | Cause | Do |
| --- | --- | --- |
| "StepForge has AI agent access turned off" | `ai.agents.enabled` is off | Ask the user to turn on **Settings → AI → Let AI agents edit your guides** |
| "StepForge doesn't let AI agents edit brand profiles" | `ai.agents.branding` is off | Ask the user to turn on **Let AI agents edit brand profiles** |
| "Screenshots are turned off in StepForge settings" (in `get_step` output) | `ai.agents.screenshots` is off | Work from text, or ask the user to turn on **Agents can see screenshots** |
| "No guide with id" | Wrong ID, deleted, or still recording | `list_guides` |
| "has no step" | Wrong step ID | `get_guide` |
| "has no block" / "has no annotation" | Wrong ID | `get_step` |
| "That would break the step numbering" | Nesting rule | Parent must be the step directly above or its ancestor; nest top to bottom |
| "A step can't move into its own substeps" | `move_step` target inside itself | Pick another `after_step_id` |
| "image_path must be the full path…" | Relative path or wrong type | Use an absolute path to a PNG or WebP |
| "Use a PNG file outside the StepForge library" | Path inside the library | Ask the user for an exported or separate file |
| "…larger than 50 MB" | File too big | Ask for a smaller image |
| "can't read … as a PNG or WebP image" | Wrong format | Convert to PNG |
| "This step has no screenshot to draw on" | `add_annotations` on a step without one | `set_screenshot` first, or skip |
| "…is too small or outside the screenshot" / "…too short" | Bad coordinates | Re-read `screenshot_size`; use pixels in that space |
| "color must look like \"#E5484D\"" | Bad color | Use hex |
| "can't be a placeholder name" | Invalid or built-in name | ≤ 40 letters/digits/spaces/`_ . -`, not built-in |
| "already exists" / "already has [[…]]" | Duplicate placeholder | Reuse it |
| "is a built-in theme and can't be changed" | Editing a theme | Create a profile from its values |
| "hidden must be" / "status must be" | Wrong type or value | `hidden` is a boolean; `status` is `todo`, `in-progress` or `done` |
| "Give a title, a description, or both" / "Give a title, a description, blocks…" | Empty update | Send at least one field |

If tools are missing entirely, the client isn't connected: the user should
re-run the setup command and restart the client. In Claude Code,
`claude mcp list` shows whether `stepforge` is connected.

---

## 10. Product knowledge base

Use this to answer user questions accurately. Menu paths are written as the
UI shows them.

### 10.1 Platforms and install

| Platform | Recommended install | Notes |
| --- | --- | --- |
| Windows 10 (1809+) / 11, 64-bit | Microsoft Store (ID `9NDH81CF1HGV`) | Signed by Microsoft, no admin rights, auto-updates. Alternatives: Chocolatey feed `https://packages.twestbrook.com/nuget/stepforge-choco/`, or the `.exe` from GitHub Releases (shows SmartScreen "Windows protected your PC" the first time; its installer can register Chocolatey for one-click updates). |
| Ubuntu 26.04 / 26.10, Kubuntu 26.04, amd64 | APT repo `https://packages.twestbrook.com/debian/stepforge/` suite `resolute`, key at `…/keys/stepforge.gpg` | Log out and back in before first recording so GNOME loads the extension. |
| Fedora 44 Workstation / KDE, x86_64 | DNF repo `https://packages.twestbrook.com/rpm/stepforge-rpm/` | Same logout note. |
| Other Linux x86_64 | Portable `.tar.gz` | No GNOME extension or system libs, so Wayland click capture needs the real package. |
| macOS 12+, Apple silicon and Intel | `brew install --cask twest2/stepforge/stepforge` | Needs Screen Recording and Accessibility permission. DMGs aren't notarized; Homebrew handles that. |

There is no Snap package.

### 10.2 Where data lives

| OS | Library folder |
| --- | --- |
| Windows | `%USERPROFILE%\StepForge` (older versions used `%APPDATA%\stepforge` and are migrated automatically, leaving the old folder as a backup) |
| macOS | `~/StepForge` |
| Linux | `$XDG_DATA_HOME/stepforge`, default `~/.local/share/stepforge` |

**Settings → About** shows the actual folder; **Settings → General → Guide
storage** moves it (copy, verify, then switch). Users should not put the
library in a OneDrive/Dropbox/Google Drive/Nextcloud-synced folder; use
StepForge's own sync. Uninstalling never deletes the library.

Inside the library: `library/guides/<guide-id>/guide.json` and
`steps/<step-id>/step.json` with `original.png` (never modified) and
`working.png`. Trash in `library/trash/`, settings under `settings/`, brand
profiles under `settings/branding/`.

File types: `.sfgz` is a single guide package (ZIP) for sharing/importing;
`.sfglt` is an export template; `.sfbrand` is a brand profile with its files.

### 10.3 Recording

- Start: **New recording** (or **Start recording** in an open guide), then
  **Continue**. StepForge hides.
- Stop on Windows: **Finish** on the floating bar (or, with **Settings →
  Capture → Recording controls → Tray icon (red dot)**, right-click the tray
  dot → **Finish session**; the dot may be under the **^** overflow).
- Stop on GNOME: click **● StepForge REC** in the top bar → **Stop
  recording**.
- Stop on KDE Plasma: StepForge's tray menu → **Finish**.
- Hotkeys: **Ctrl+Shift+1** capture, **Ctrl+Shift+2** pause/resume. On KDE
  Plasma the defaults are **Ctrl+Alt+C** and **Ctrl+Alt+P**, because KDE's
  portal reads shifted digits as punctuation. Change in **Settings → Capture
  → Hotkeys**.
- The stopping click never becomes a step. Clicks made while looking for the
  stop control can; delete them.
- Screenshots are paired with a frame from at or before the click. If no
  such frame exists, the capture is skipped rather than saving a later
  screenshot.
- If the desktop can't report clicks: **Settings → Capture → When clicks
  can't be detected** → hotkey or timer capture.
- Slow-animating apps: **Settings → Capture → Delay**.
- Wayland: GNOME uses xdg-desktop-portal + PipeWire + the StepForge GNOME
  extension. KDE uses the KDE portal, a temporary KWin script, and a udev
  rule granting the local seat read access to mice/touchpads. X11 uses
  `xinput`. Only shared monitors can be captured; a click on an unshared
  monitor is an error, never a capture of a different screen.
- Retake a screenshot: right-click a step → **Retake screenshot** (Full
  screen / Window / Region, 3-second delay) or **Choose image**.

### 10.4 Editing

- Reorder: drag, **Alt+↑/↓**, or right-click → **Move to**. Nest: drag
  sideways or **Make substep of**.
- Hide (kept, not exported), Skip (exported with a label), Status
  (Todo/In progress/Done) via right-click.
- Multi-select: **Select**, then click and **Shift-click**.
- Delete steps: no prompt; **Undo** notice and **Ctrl+Z**. Delete guide:
  always prompts.
- Descriptions: rich text or Markdown (toggle beside **Description**).
- Blocks: Note, Tip, Important, Warning; Code; Table.
- Annotation keys: R rect, O oval, L line, P pen, A arrow, J curved arrow,
  T text, G tooltip, N number, B blur, H highlight, M magnify, U cursor,
  K spotlight, C crop.
- **More → Find private details** scans every screenshot locally for emails,
  phone/card/SSN numbers, IPs, passwords, API keys, tokens and tokenized
  links, and proposes blurs (Accept / Not private). Extra words to always
  hide: **Settings → Privacy → Always hide these words**. **Blur while
  recording** checks each capture immediately. Publishing always runs this
  check first.
- Placeholders: **Settings → Placeholders** (global), **More → Guide
  placeholders** (per guide). Syntax `[[Name]]`.
- **Ctrl+H** find and replace across the guide.
- **More → Guide information**: author, version, description, and whether
  the guide is included in cloud sync.
- **More → Backups & snapshots**: create, restore.
- **More → Optimize guide images**: shrink existing screenshots.
- **Ctrl+/** quick actions; **More → Keyboard shortcuts** for the list.

### 10.5 Exporting

Formats: PDF, DOCX, PPTX, Markdown, HTML (simple / rich), Confluence (Word
file for Confluence's importer, beta), Wiki.js (Markdown + images), GIF,
image bundle, JSON. **Share → Copy to clipboard** pastes the guide with
images (800 px wide, privacy-checked).

Markdown **Write for**: Standard (callouts as styled HTML), GitHub (alerts),
Obsidian (callouts; Important as purple `[!example]`; step links as
`[[#heading|text]]`), Azure DevOps wiki (styled HTML + `=WIDTHx` image
sizes), MkDocs (`!!!` admonitions, front matter), Docusaurus (`:::`
admonitions, front matter, MDX-safe).

Templates save per-format options and share as `.sfglt`. Brand profiles
apply logo/colors/fonts/cover/header/footer. PDF can't embed brand font
files and maps to Helvetica/Times/Courier. Linux PDFs with CJK text need a
TrueType font such as `fonts-wqy-zenhei` / `wqy-zenhei-fonts`. Arabic and
Hebrew aren't shaped or ordered right to left yet. PDFs aren't tagged for
screen readers.

### 10.6 Sharing and publishing

| Target | Sign-in | Result | Notes |
| --- | --- | --- | --- |
| GitHub Pages | GitHub device code + StepForge GitHub App on one repo | Interactive HTML at `…/g/<random id>/` | Public. Expires after 1, 7 or 30 days via a workflow in the user's repo (runs ~every 6 h) or StepForge on start. Refuses repos with an existing Pages site or foreign `gh-pages`. Custom domain supported. |
| GitLab Pages | Personal access token, `api` scope | Same model as GitHub Pages | Creates `stepforge-guides` project; hourly pipeline schedule removes expired guides; needs CI runners. |
| Confluence (beta) | Cloud: email + API token. Data Center/Server: personal access token (7.9+) or browser sign-in (SSO, CAC/PIV) | Page with attached screenshots | Updates the same page; warns if edited in Confluence since. |
| Wiki.js 2.x | Username/password (2FA supported) or admin API key | Markdown page, screenshots in assets | Not Wiki.js 3. Needs `write:pages` and `write:assets`. New pages default to Not published. |
| Notion | Internal integration secret | Subpage of a page shared with the integration | |
| SharePoint | Work/school Microsoft account | Published site page; images in Site Assets | Org may need to approve the app. |
| BookStack | API token ID + secret | Page in a book or chapter | Role needs "Access system API". |
| Zendesk | Email + API token | Draft help center article | |

Every publish runs the private-details check first. All publishing is off
until the user connects an account in **Settings → Accounts → Publishing**.

### 10.7 Sync

Google Drive (hidden app folder), OneDrive and Dropbox (`Apps/StepForge`),
Nextcloud or any WebDAV server. **Settings → Accounts → Syncing**. One
account at a time. Uploads a few seconds after save; polls about every 30 s.
Edits from different computers to different parts of a guide are merged;
the same field changed on both keeps the newest, and the local version is
saved as a *before-sync-merge* snapshot. Keeps latest + up to 2 previous
versions per guide. Limits: 1 GB per guide, 256 MB per file. Synced
settings: global placeholders, brand profiles and active profile, interface
language, recording hotkeys. Linux needs an unlocked Secret Service keyring
(GNOME Keyring, KWallet, KeePassXC).

### 10.8 AI inside the app (not you)

**Settings → AI → Enable AI** connects to Ollama at
`http://127.0.0.1:11434` (or an OpenAI-compatible server) and adds the
**AI ▾** menu: write whole guide / step / title / description / blocks,
**Auto-document captures**, **AI → Create a flowchart**, and **Write with
AI** for brand CSS. Recommended start: `gemma4:e4b` (needs Ollama 0.30.9+).
This is separate from MCP agent access.

### 10.9 Privacy facts

- No account, telemetry, analytics or license checks.
- One automatic network call: an update check at start (GitHub, or the
  Microsoft Store catalog for Store installs). Turn it off with **Settings →
  About → Check for updates automatically**.
- Everything else (sync, publishing, AI, agents) is off until configured.
- Credentials are encrypted with the OS credential store. On Windows a
  DPAPI-encrypted backup is kept under `HKCU\Software\StepForge` so updates
  don't sign the user out; some security tools report this as DPAPI
  activity.
- Full policy: [PRIVACY.md](PRIVACY.md). Security reports go to
  `tyler@stepforge.dev`, not public issues.

### 10.10 Interface languages

English, German, French, Spanish, Brazilian Portuguese, Russian, Simplified
Chinese, Japanese (all but English are beta). **Settings → General → Language**
also sets the labels in exports and the language AI writes in.

---

## 11. Which human doc to link

When a user needs to do something themselves, link the page rather than
pasting a long answer.

| User wants to | Link |
| --- | --- |
| Install | [README → Install](../README.md#install), or the per-platform page below |
| Install on Windows | [Microsoft Store](windows/microsoft-store.md) · [Chocolatey](windows/chocolatey.md) · [.exe](windows_installation.md) |
| Install on Linux | [Ubuntu](linux/apt.md) · [Fedora](linux/dnf.md) · [Other Linux](linux/linux_install.md) · [KDE Plasma](linux/kde-plasma.md) |
| Install on Mac | [Homebrew](macos/homebrew.md) |
| Record their first guide | [Getting started](GETTING_STARTED.md) |
| Stop a recording | [Getting started → Stop recording](GETTING_STARTED.md#stop-recording) |
| Use the editor, annotations, flowcharts, shortcuts | [Editing guides](EDITING.md) |
| Choose an export format | [Exporting](EXPORTING.md) |
| Share a link | [GitHub Pages](GITHUB_PAGES.md) |
| Publish to a wiki | [Confluence](CONFLUENCE.md) · [Wiki.js](WIKIJS.md) · [Others](PUBLISHING.md) |
| Brand exports, write CSS | [Branding](BRANDING.md) |
| Sync between computers | [Sync](CLOUD_ACCOUNTS.md) |
| Use Ollama, or connect you (Claude/Codex) | [AI writing](getting_started_with_ai.md) |
| Fix Linux screen sharing | [Linux screen sharing](LINUX_PORTAL_TROUBLESHOOTING.md) |
| Know what's sent where | [Privacy](PRIVACY.md) · [Security](SECURITY.md) |
| Report a bug | [GitHub issues](https://github.com/Twest2/StepForge/issues/new/choose), with OS, version from **Settings → About**, and what they expected |
