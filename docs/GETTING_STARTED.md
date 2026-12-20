# Getting started

Record a task, tidy up the steps, and export a finished guide. This takes
about five minutes the first time.

Not installed yet? See [Install](../README.md#install).

> [!IMPORTANT]
> On Linux, log out and back in once after installing, before your first
> recording. GNOME only loads the StepForge extension, which reports your
> clicks, at login.

## 1. Record

1. Open StepForge and choose **New recording**. An empty guide opens.
2. Choose **Start recording** at the top right, then **Continue**. StepForge
   hides.
3. Do the task. Each click becomes a step.
4. [Stop recording](#stop-recording). StepForge comes back with your steps.

To record only part of the screen, choose **Capture → Record an area** and
drag a rectangle. A blue line marks the area while you record (on GNOME,
log out and back in after updating StepForge first). Only clicks
inside it become steps, and each screenshot shows just that area. To switch to a
different area, choose **Record an area** again. To do this every time, set **Settings → Capture → Default
mode** to **Region**; **Start recording** then asks for the area first.

On Linux, the first recording asks which monitors to share. Pick every
monitor you'll click on. Clicks on a monitor you didn't share are reported as
an error, not captured from the wrong screen.

### Stop recording

| System | How to stop |
| --- | --- |
| Windows | Click **Finish** on the floating bar. **Pause** takes a break. |
| Windows, tray icon | If you chose **Tray icon (red dot)** in **Settings → Capture → Recording controls**, right-click the red dot beside the clock and choose **Finish session**. It may be behind the **^** arrow. |
| Linux, GNOME | Click **● StepForge REC** at the top right of the screen, then **Stop recording**. |
| Linux, KDE Plasma | Use **Finish** in StepForge's tray menu. |
| Any | Press **Ctrl+Shift+2** to pause or resume (**Ctrl+Alt+P** on KDE). |

The click that stops recording never becomes a step. Clicks you made looking
for it can, so delete any extras in the editor. To record more, choose
**Start recording** again in the same guide.

### Other ways to add steps

| To | Do this |
| --- | --- |
| Take one screenshot | **Capture → Full-screen**, **Window** or **Region screenshot** |
| Capture with a key | **Ctrl+Shift+1** (change it in **Settings → Capture → Hotkeys**) |
| Use an image you have | Paste it with **Ctrl+V**, or **Capture → Import images** |
| Add a step by hand | **Add** in the steps list |

## 2. Edit

The editor has three panes: **steps** on the left, the **screenshot** in the
middle, and the step's **details** on the right.

- **Fix the title.** StepForge reads the text you clicked, so most steps
  arrive titled like *Click Save*. A click on an empty spot is titled like
  *Click in "Team files"*. Change it in the details pane.
- **Add a description** if the title isn't enough.
- **Reorder** by dragging a step, or with **Alt+↑ / Alt+↓**. Drag sideways to
  make it a substep.
- **Delete** a step with **Ctrl+Delete**. **Ctrl+Z** brings it back.

[Editing guides](EDITING.md) covers descriptions, callouts, code blocks,
flowcharts, working with many steps and every shortcut.

## 3. Annotate

Pick a tool above the screenshot and drag on the image. The ones you'll use
most:

| Tool | Key | Use it to |
| --- | --- | --- |
| Rectangle | `R` | Frame a button or area |
| Arrow | `A` | Point at something easy to miss |
| Number | `N` | Number several things on one screen |
| Blur | `B` | Hide passwords, emails and other private data |

Annotations stay editable, and the original screenshot is never changed. The
[full tool list](EDITING.md#annotations) is in Editing guides.

### Find private details

Before you share a guide, choose **More → Find private details**. StepForge
reads every screenshot on your computer and blurs what looks private:

- email addresses, phone and card numbers, Social Security numbers and IP
  addresses
- passwords, API keys, tokens, and links that contain a token

Each blur it adds has a dashed outline. Choose **Accept** to keep it or **Not
private** to remove it. To blur names or project codes too, add them under
**Settings → Privacy → Always hide these words**.

Publishing to the web, Confluence, Wiki.js or any other site runs this check
first.

> [!IMPORTANT]
> It can miss things, such as names it wasn't told about or text that's hard
> to read. Look over every screenshot before you share a guide, and blur
> anything it missed.

## 4. Export

1. Choose **Export**.
2. Pick a format. The right side previews the whole guide as it will look.
3. Choose **Export** and pick where to save.

If a step has no screenshot or title, or a placeholder has no value, the
dialog lists it at the top. Click it to go to that step.

| Send it as | Pick |
| --- | --- |
| A document to email or print | **PDF** |
| A file others will edit | **DOCX** |
| Training slides | **PPTX** |
| A page in a Git repo or docs site | **Markdown** |
| A web link | **Share → Publish to GitHub Pages** ([setup](GITHUB_PAGES.md)) |

[Exporting](EXPORTING.md) covers every format and its options, templates,
placeholders and branding.

## Where your guides are

| System | Folder |
| --- | --- |
| Windows | `%USERPROFILE%\StepForge` |
| macOS | `~/StepForge` |
| Linux | `~/.local/share/stepforge` |

**Settings → About** shows the exact folder. To move it, use **Settings →
General → Guide storage**.

Don't put this folder inside OneDrive, Dropbox, Google Drive or Nextcloud:
their apps would upload every guide and screenshot whether or not you turned
on sync. Use StepForge's own [sync](CLOUD_ACCOUNTS.md) instead.

## Troubleshooting

| Problem | Fix |
| --- | --- |
| Can't find how to stop recording | See [Stop recording](#stop-recording). |
| Clicks don't create steps on GNOME | Check you're on Wayland (`echo $XDG_SESSION_TYPE`), that you logged out and back in after installing, and that you allowed the StepForge extension. |
| Clicks don't create steps on KDE | See [KDE Plasma](linux/kde-plasma.md). |
| Your desktop can't report clicks at all | **Settings → Capture → When clicks can't be detected** lets you capture with the hotkey or on a timer. |
| Screen sharing fails on Linux | See [Linux screen sharing](LINUX_PORTAL_TROUBLESHOOTING.md). |
| Screenshots show the wrong moment | Add a delay in **Settings → Capture → Delay** for apps that animate slowly. |

Still stuck? [Open an issue](https://github.com/Twest2/StepForge/issues/new/choose)
with your OS, StepForge version (**Settings → About**) and what you expected.
