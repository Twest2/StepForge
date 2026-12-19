# Editing guides

Everything you can do to a guide after recording it: text, callouts,
annotations, flowcharts, screenshots and the library. For the first-run
basics, start with [Getting started](GETTING_STARTED.md).

- [Steps](#steps)
- [Step text](#step-text)
- [Annotations](#annotations)
- [Flowcharts](#flowcharts)
- [Replace a screenshot](#replace-a-screenshot)
- [Work with many steps](#work-with-many-steps)
- [Library, backups and sharing files](#library-backups-and-sharing-files)
- [Keyboard shortcuts](#keyboard-shortcuts)

## Steps

| To | Do this |
| --- | --- |
| Move a step | Drag it. The line shows where it lands. Or **Alt+↑ / Alt+↓**, or right-click → **Move to**. Substeps move with it. |
| Make a substep | Drag it sideways, or right-click → **Make substep of**. Substeps are numbered 1.1, 1.2. |
| Fold substeps away | Click the thin line under a step, or right-click → **Collapse step**. Folded steps still export. |
| Track review | Right-click → **Status** → *Todo*, *In progress* or *Done*. |
| Leave a step out of exports | Right-click → **Hide**. It stays in the editor. |
| Mark a step skipped | Right-click → **Skip**. It exports with a "Skipped" label. GIFs and image bundles show it beside the step title, if titles or captions are on. |
| Start a new page here | Use **New page** on the step (PDF and other paged formats). |
| Zoom the exported screenshot to the click | Turn on **Focused** view, then set **Zoom**, **Pan X** and **Pan Y**. |

Deleting steps doesn't ask first. A notice with **Undo** appears, and
**Ctrl+Z** works too. Deleting a whole guide always asks.

Drag the divider beside either side pane to resize it. StepForge remembers the
widths.

## Step text

### Descriptions

The description box takes bold, italics, lists, quotes and links. Type
`example.com` followed by a space and it becomes a link. **Ctrl+click** a link
to open it.

The menu beside **Description** switches between **Rich text** and
**Markdown**. You can switch back and forth without losing anything.
Markdown supports headings, tables, task lists (`- [x]`), code,
strikethrough and HTML such as `<kbd>`, `<details>` and `<mark>`. Scripts,
styles and images are left out. **Preview** shows how it looks. Markdown
exports keep your Markdown exactly as written.

**Link to a step** (last button above the description) inserts a link like
"Step 3". The number follows the step when you move it.

### Blocks

**Blocks** in the details pane add content that isn't a screenshot:

- **Text block:** a Note, Tip, Important or Warning callout.
- **Code:** a command or snippet, with a language label. Exports
  syntax-highlight it in the **Code theme** from **Settings → General → Exports**.
- **Table:** settings, values or comparisons.

Each block can go before or after the title, the description or the
screenshot.

In a table, type one row per line with `|` between cells. To put a pipe
inside a cell, type `\|`.

Table cells take Markdown, the same as a description: `**bold**`, `*italic*`,
`` `code` ``, `~~strikethrough~~` and `[text](https://…)` links. To show a
Markdown character such as `*` as is, type `\` before it.

### Guide information

**More → Guide information** sets the author, a version such as `1.1`, and a
short description shown at the top of exports. The description takes the
same Markdown as step descriptions, and **Preview** shows how it will look.
GIF and PowerPoint leave it off the title card.

**Estimated time** is filled in from how long you spent recording the guide
(paused time doesn't count), rounded up to the next 5 minutes: 12 minutes of
recording shows as 15 min. It appears next to the step count and in exports.
Type your own number of minutes to replace it, or empty the field to leave it
out. Once you change it, recording the guide again leaves your value alone.

### Placeholders

Define a placeholder in **Settings → Placeholders**, for example `Product` →
`Admin Portal`, then type `[[Product]]` in any title, description or table
cell. Exports and publishing replace it. Code blocks are left as written. For
values that only apply to one guide, use **More → Guide placeholders**.

In Settings, **Preview** on a placeholder shows its content as it will appear
in a guide. If you remove a placeholder by mistake, **Ctrl+Z** brings it back.

### Find and replace

**Ctrl+H** finds and replaces across the whole guide. One **Ctrl+Z** undoes
the lot.

## Annotations

Pick a tool from the toolbar above the screenshot and drag on the image. With
no tool picked, click an annotation to move, resize or restyle it. **Esc**
puts a tool down.

| Tool | Key | Use it to |
| --- | --- | --- |
| Rectangle / Oval | `R` / `O` | Frame a button or area |
| Line | `L` | Connect two things |
| Pen | `P` | Circle an irregular area by hand |
| Arrow | `A` | Point from one thing to another |
| Curved arrow | `J` | Point around something. Drag the middle handle to bend it. |
| Text / Tooltip | `T` / `G` | Label something. Tooltips grow as you type. |
| Number | `N` | Add numbered badges that count up |
| Blur | `B` | Hide private data |
| Highlight | `H` | Draw attention without covering anything |
| Magnify | `M` | Enlarge small text or icons |
| Cursor | `U` | Add a mouse pointer |
| Spotlight | `K` | Darken everything except one area |
| Crop | `C` | Trim the screenshot |

After each annotation the tool is put down, with the new annotation selected.
To draw several in a row, turn off **Settings → Editor → Go back to Select
after each use**.

**Blur** replaces what's under it with the surrounding colors instead of
softening it, so nothing it covers can be recovered from exported or
published images. To blur private details automatically, see
[Find private details](GETTING_STARTED.md#find-private-details).

The **Stroke** and **Fill** pickers offer default colors, recent colors, and
your brand colors when a [brand profile](BRANDING.md) is active.

## Flowcharts

For procedures that branch ("Already have an account?"), a step can hold a
flowchart.

1. Pick **Flowchart** in the menu at the right end of the canvas toolbar, or
   **+ Flowchart** under Blocks.
2. Pick **Step box**, **Decision** or **Start or end**, click the canvas, and
   type the text. **More shapes** has 30 shapes and every line style.
3. Pick **Connect** and drag from one shape to another to draw an arrow.
   Arrows out of a decision ask for a label such as *Yes*.
4. Choose **Arrange** to lay the chart out top to bottom.

Select a shape to change its colors, link it to a step ("→ Step 3"), or fill
it with a picture. The menu beside **Background** sets where the flowchart
goes in exports: **Main visual** shows it instead of the screenshot (which is
kept), and **Block** adds it as a block.

**Mermaid** in the toolbar shows the chart as
[Mermaid](https://mermaid.js.org/syntax/flowchart.html) text. Edit either side
and the other follows.

With [AI](getting_started_with_ai.md) on, **AI → Create a flowchart** drafts
one for the whole guide.

## Replace a screenshot

When the software you documented changes, right-click the step:

- **Retake screenshot** (**Full screen**, **Window** or **Region**). StepForge
  hides for 3 seconds so you can get the app ready.
- **Choose image** uses an image file. This also adds a screenshot to a step
  without one.

The step keeps its text and annotations, so check arrows and boxes still line
up. **Ctrl+Z** brings the old screenshot back.

## Work with many steps

1. Choose **Select**.
2. Click a step, then **Shift-click** another to select everything between.
   A normal click toggles one step.
3. Right-click a selected step for **Copy**, **Copy to another guide**,
   **Duplicate**, **Move to**, **Status**, **Hide**, **Skip** or **Delete**.

After **Copy**, right-click any step, in this guide or another, and choose
**Paste after this step**.

## Library, backups and sharing files

- **Folders** group guides. Right-click a guide to move it.
- **Favorites** (★) pin the guides you use most.
- **Search** in the top bar looks through every guide's text.
- **Trash** keeps deleted guides for 30 days. Change that in **Settings →
  General → Trash**.
- **Snapshots** are automatic backups of each guide. **More → Backups &
  snapshots** lets you make one or roll back. **Settings → Editor → Snapshots
  to keep** sets how many.
- **Share → Share this guide as a .sfgz file** packs a guide and its images
  into one file. Others open it with **Import → Import a copy of a guide
  (.sfgz)**.
- **Linked guides** let several people work from one `.sfgz` on a shared
  folder. If someone else saved it in the meantime, StepForge merges their
  changes with yours.
- **More → Optimize guide images** shrinks an existing guide's screenshots.
  It shows the savings first and snapshots the guide before changing anything.

## Keyboard shortcuts

Press **Ctrl+/** for the quick-actions palette, or open **More → Keyboard
shortcuts** for the full list.

| Shortcut | Action |
| --- | --- |
| `Ctrl+Shift+1` | Capture a step (works anywhere) |
| `Ctrl+Shift+2` | Pause or resume recording (works anywhere) |
| `Ctrl+S` | Save |
| `Ctrl+/` | Quick actions |
| `Ctrl+H` | Find and replace in the guide |
| `PageUp` / `PageDown` | Previous / next step |
| `Alt+↑` / `Alt+↓` | Move step up / down |
| `Ctrl+Z` / `Ctrl+Shift+Z` | Undo / redo |
| `Ctrl+V` | Paste an annotation, or an image as a new step |
| `Ctrl+Delete` | Delete the current step |
| `Ctrl+=` / `Ctrl+-` / `Ctrl+0` | Zoom in / out / fit |

On KDE Plasma, the recording shortcuts are **Ctrl+Alt+C** and **Ctrl+Alt+P**.
See [KDE Plasma](linux/kde-plasma.md) for why.

**Without a mouse:** Tab reaches every control. Use the arrow keys in lists
and menus, Enter or Space to choose, **Shift+F10** for a right-click menu, and
**Esc** to close.
