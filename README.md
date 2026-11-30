<p align="center">
  <img src="assets/images/StepForge_logo.png" alt="StepForge" width="128">
</p>

<h1 align="center">StepForge</h1>

<p align="center">
  <strong>Do the task once. Get the step-by-step guide forever.</strong><br>
  Record your clicks, polish the steps, then export to PDF, Word, PowerPoint or Markdown,<br>
  or publish it as a web page and just send the link.<br>
  Free and open source for Windows, Linux and macOS. No account, no cloud, no telemetry.
</p>

<p align="center">
  <a href="https://github.com/Twest2/StepForge/releases/latest"><img alt="Latest release" src="https://img.shields.io/github/v/release/Twest2/StepForge?label=release"></a>
  <a href="LICENSE"><img alt="License: Apache 2.0" src="https://img.shields.io/badge/license-Apache%202.0-blue"></a>
  <img alt="Platforms" src="https://img.shields.io/badge/platforms-Windows%20%7C%20Ubuntu%20%7C%20Fedora%20%7C%20macOS-informational">
</p>

<!-- download-badges:start (kept sorted by count; see scripts/sort-download-badges.js) -->
<p align="center">
  <a href="https://github.com/Twest2/StepForge/releases"><img alt="GitHub downloads" src="https://img.shields.io/github/downloads/Twest2/StepForge/total?label=GitHub%20downloads&color=blue"></a>
  <a href="docs/windows/chocolatey.md"><img alt="Chocolatey downloads" src="https://img.shields.io/endpoint?url=https%3A%2F%2Fraw.githubusercontent.com%2FTwest2%2FStepForge%2Fbadges%2Fchocolatey-downloads.json&cacheSeconds=3600"></a>
  <a href="docs/linux/apt.md"><img alt="APT downloads" src="https://img.shields.io/endpoint?url=https%3A%2F%2Fraw.githubusercontent.com%2FTwest2%2FStepForge%2Fbadges%2Fapt-downloads.json&cacheSeconds=3600"></a>
  <a href="docs/windows/microsoft-store.md"><img alt="Microsoft Store downloads" src="https://img.shields.io/endpoint?url=https%3A%2F%2Fraw.githubusercontent.com%2FTwest2%2FStepForge%2Fbadges%2Fmicrosoft-store-downloads.json&cacheSeconds=3600"></a>
  <a href="docs/linux/dnf.md"><img alt="DNF downloads" src="https://img.shields.io/endpoint?url=https%3A%2F%2Fraw.githubusercontent.com%2FTwest2%2FStepForge%2Fbadges%2Fdnf-downloads.json&cacheSeconds=3600"></a>
</p>
<!-- download-badges:end -->

<p align="center">
  <img alt="Total downloads" src="https://img.shields.io/endpoint?url=https%3A%2F%2Fraw.githubusercontent.com%2FTwest2%2FStepForge%2Fbadges%2Ftotal-downloads.json&cacheSeconds=3600">
</p>

<p align="center">
  <a href="https://apps.microsoft.com/detail/9NDH81CF1HGV"><img src="https://get.microsoft.com/images/en-us%20dark.svg" alt="Get it from Microsoft" width="200"></a>
</p>

<p align="center">
  <a href="#install"><strong>Download</strong></a> ·
  <a href="docs/GETTING_STARTED.md"><strong>Getting started</strong></a> ·
  <a href="#share-a-guide-with-a-web-link"><strong>Share with a link</strong></a> ·
  <a href="#see-a-real-guide"><strong>See an example</strong></a> ·
  <a href="https://stepforge.dev"><strong>Website</strong></a>
</p>

<p align="center">
  <a href="docs/media/stepforge-demo.mp4"><img src="docs/media/stepforge-demo.gif" alt="StepForge demo: four clicks in a web app become steps in the StepForge editor, get annotated with callouts, and export to a PDF guide" width="800"></a><br>
  <sub><a href="docs/media/stepforge-demo.mp4">Watch the full-quality video (MP4)</a></sub>
</p>

---

Writing a how-to guide usually means doing the task, stopping to take a
screenshot, cropping it, pasting it into a document, typing "click here", and
repeating that twenty times.

**StepForge does that part for you.** Start a recording and work normally.
Every click becomes a step: a screenshot of the screen at the moment you
clicked, a marker on exactly where you clicked, and a title it reads off the
button or menu you clicked ("Click Save"). When you're done, tidy up the steps
in the editor and export a finished guide.

It's built for anyone who explains anything to other people: IT and help desk
teams writing SOPs and runbooks, trainers and teachers, support teams answering
"how do I…?", and developers documenting setup steps.

> **Looking for a Steps Recorder replacement?** Microsoft has deprecated the
> Windows Steps Recorder (`psr.exe`). StepForge records the same way, click by
> click, and turns the result into a guide you can edit and share instead of a
> zipped web page. It's also a free, open-source alternative to tools like
> Scribe, Tango and Folge.

## See a real guide

**[Set up ONLYOFFICE in Seafile with Coolify](https://wiki.twestbrook.com/en/public/stepforge-examples/set-up-onlyoffice-in-seafile-with-coolify)** is a 29-step guide
made with StepForge and published on a Wiki.js site. Open it to see what your
readers get: Step-by-step documentation that's easy to understand and follow.

## Why StepForge

- **Free, for real.** No trial, no seat limits, no watermark, no paid tier.
  Apache 2.0, including for commercial use.
- **Your screenshots stay on your computer.** No account, no upload, no
  telemetry. Recording, editing, OCR and export all work offline.
- **Private details get blurred.** Before you publish, StepForge checks every
  screenshot for email addresses, card numbers, passwords, API keys and more,
  and blurs them.
- **Send a link, not a file.** Publish any guide as a web page in one click,
  hosted free on your own GitHub. [More below](#share-a-guide-with-a-web-link).
- **Export to what your team already uses.** PDF, Word, PowerPoint, Markdown,
  HTML, Confluence, Wiki.js and more, so a guide lands where people will read it.

## Share a guide with a web link

Nobody wants a 40-page PDF attachment. Choose **Share → Publish to GitHub Pages**,
pick how long it should stay up, and StepForge turns the guide into a live web
page and hands you a link to send. It's usually online in under a minute.

- **Free hosting you own.** Guides are published with
  [GitHub Pages](https://pages.github.com) to a repository in *your* GitHub
  account. StepForge doesn't run a server and never hosts your guides, so
  there's no subscription and nothing to shut down.
- **It cleans up after itself.** Every shared guide expires after 1, 7 or 30
  days and is removed automatically, even if StepForge is closed. Need it
  longer? **Extend** it. Done early? **Remove** it.
- **A page people actually follow.** Readers get an interactive checklist: a
  contents sidebar, steps they can tick off as they go (saved in their
  browser), and screenshots that zoom to full size with a click.
- **The same link, always up to date.** Changed the guide? Publish again and
  the link stays the same. StepForge marks guides you've **edited since you
  shared them**, so you never send out a stale version.
- **Hard to stumble on.** Every link has a random ID, and pages ask search
  engines not to index them. Want links on `guides.yourdomain.com`? Point a
  [custom domain](docs/GITHUB_PAGES.md#use-your-own-domain) at it and
  StepForge uses it everywhere.
- **Two-minute setup.** Sign in with GitHub and pick a repository. StepForge
  creates the site and the clean-up job for you, and never sees your GitHub
  password.

> [!IMPORTANT]
> Shared guides are **public**: anyone with the link can open them. StepForge
> blurs the private details it finds before publishing, but always look over
> your screenshots yourself. [How sharing works](docs/GITHUB_PAGES.md)

## Install

| Platform | Recommended | Guide |
| --- | --- | --- |
| **Windows 10 / 11** (64-bit) | **Microsoft Store** | [Microsoft Store](docs/windows/microsoft-store.md) |
| **Ubuntu / Kubuntu 26.04** | APT repository | [Ubuntu](docs/linux/apt.md) |
| **Fedora 44 Workstation / KDE** | DNF repository | [Fedora](docs/linux/dnf.md) |
| **Other Linux** | Portable `.tar.gz` | [Linux overview](docs/linux/linux_install.md) |
| **macOS 12 or later** (Apple silicon and Intel, beta) | Homebrew | [Mac](docs/macos/homebrew.md) |

### Windows: get it from the Microsoft Store

<a href="https://apps.microsoft.com/detail/9NDH81CF1HGV"><img src="https://get.microsoft.com/images/en-us%20dark.svg" alt="Get it from Microsoft" width="200"></a>

The Microsoft Store is the safest and easiest way to install StepForge:

- **Checked by Microsoft.** Microsoft reviews and signs every version before
  it reaches the Store, so Windows installs it without any warnings.
- **Updates itself.** The Store keeps StepForge up to date in the background.
- **No administrator rights.** It installs for you alone, even on a PC where
  you can't install regular programs.
- **Removes cleanly.** Uninstall it like any other app. Your guides stay in
  your **StepForge** folder.

Click **Get it from Microsoft** above, or search for **StepForge** in the
Microsoft Store app. [More about the Store version](docs/windows/microsoft-store.md)

<details>
<summary><strong>Can't use the Microsoft Store?</strong></summary>

Some work and school PCs have the Store turned off. On those, use
[Chocolatey](docs/windows/chocolatey.md) if your PC is managed with it, or the
[`.exe` installer](docs/windows_installation.md#or-use-the-exe-installer)
from the Releases page. The installer isn't distributed through Microsoft,
so Windows shows a **Windows protected your PC** warning the first time you
run it.

Chocolatey, from an Administrator PowerShell:

```powershell
choco source add --name=stepforge --source=https://packages.twestbrook.com/nuget/stepforge-choco/
choco install stepforge --source=stepforge -y
```

</details>

### Linux

<details>
<summary><strong>Ubuntu 26.04</strong> commands</summary>

```bash
sudo mkdir -p /etc/apt/keyrings
sudo curl -fsSL -o /etc/apt/keyrings/stepforge.gpg \
  https://packages.twestbrook.com/debian/stepforge/keys/stepforge.gpg
echo "deb [arch=amd64 signed-by=/etc/apt/keyrings/stepforge.gpg] https://packages.twestbrook.com/debian/stepforge/ resolute main" \
  | sudo tee /etc/apt/sources.list.d/stepforge.list
sudo apt update && sudo apt install stepforge
```

</details>

<details>
<summary><strong>Fedora 44</strong> commands</summary>

```bash
sudo tee /etc/yum.repos.d/stepforge-rpm.repo > /dev/null <<'EOF'
[stepforge-rpm]
name=StepForge RPM Repository
baseurl=https://packages.twestbrook.com/rpm/stepforge-rpm/
enabled=1
gpgcheck=0
EOF

sudo dnf makecache --refresh
sudo dnf install stepforge
```

</details>

APT and DNF keep StepForge up to date along with the rest of your system.

### macOS (beta)

The Mac version is new, so expect some rough edges.

```bash
brew install --cask twest2/stepforge/stepforge
```

The first time you record, turn on **Screen Recording** and
**Accessibility** for StepForge in System Settings. `brew upgrade` keeps it up
to date. [More about the Mac version](docs/macos/homebrew.md)

Every build is also on the
[Releases page](https://github.com/Twest2/StepForge/releases/latest), but on
Windows, the Microsoft Store is the better choice, and on a Mac, Homebrew.

## Your first guide in one minute

1. Open StepForge and choose **New recording**. A new guide opens in the editor.
2. Choose **Start recording** at the top right, then **Continue** in the recording
   reminder. StepForge steps out of the way.
3. Do the task you want to document, clicking as you normally would.
4. To stop on **Windows**, click **Finish** on the floating recording bar.
   You can choose **Tray icon (red dot)** in **Settings → Capture → Recording
   controls** instead; the dot may be behind the **^** arrow beside the clock.
   On **Linux**,
   click **● StepForge REC → Stop recording** at the top right of the screen.
   [More help](docs/GETTING_STARTED.md#stop-recording)
5. Tidy up titles, add annotations, then choose **Export**.

The [Getting Started guide](docs/GETTING_STARTED.md) walks through recording,
editing and exporting in more detail. Want to see the result first? The
[Windows installation guide](docs/windows_installation.md) in this repository
was recorded with StepForge.

## Features

**Record**

- **Click-to-step capture.** Each click captures the screen *as it was when you
  clicked* and marks the spot. Fast clicks are never dropped.
- **Smart titles.** Local OCR reads what you clicked, so steps arrive titled
  "Click Save", "Right-click Report.xlsx" or "Double-click Report.xlsx".
- **Retake or swap a screenshot** later when the software changes, keeping the
  step's text and annotations.

**Edit**

- **Three-pane editor.** Steps on the left, the screenshot in the middle, the
  words on the right. Reorder, nest substeps, and mark steps as done.
- **Annotations.** Rectangles, ovals, straight and curved arrows, a freehand
  pen, text, tooltips, numbered badges, highlights, magnifiers, spotlights that
  darken the rest of the screenshot, and **blur** for passwords and personal
  data.
- **Notes, tips, warnings, code blocks and tables** in any step. Code blocks
  are syntax-highlighted on export, in Atom One Dark or seven other themes.
- **Reusable content.** Placeholders (`[[Product]]`) and export templates keep
  a whole set of guides consistent.
- **Your branding.** Brand profiles put your logo, colors, fonts, cover style,
  header and footer on every export: HTML, PDF, Word, PowerPoint and the rest.
- **Organized library.** Folders, favorites, full-text search across every
  guide, snapshots, and a trash you can restore from.

**Share**

- **Export anywhere.** PDF, DOCX, PPTX, Markdown, HTML, an interactive
  checklist page, animated GIF, Confluence, Wiki.js, JSON, or a folder of
  annotated images.
- **Copy to the clipboard.** Paste a whole guide, screenshots included, into
  an email, chat message or document.
- **Share a link.** Publish a guide as an interactive web page on your own
  GitHub Pages site for 1, 7 or 30 days, removed automatically when its time
  is up. [See how it works](#share-a-guide-with-a-web-link).
- **Publish to Confluence** (beta) on Confluence Cloud or your organization's
  Data Center site, including sites that need a smart card (CAC).
- **Publish to Wiki.js**, with the screenshots uploaded to the wiki.
- **Publish to Notion, SharePoint, BookStack, GitLab Pages or Zendesk.**
- **Six languages.** English, plus French, Spanish, Russian, Simplified
  Chinese and Japanese (beta). StepForge follows your system language, or
  pick one in **Settings → General → Language**. Exported guides stay in
  English.

**Optional, and off until you turn them on**

- **Sync** between computers with Google Drive, OneDrive, Dropbox or Nextcloud.
- **AI that writes whole guides** through a model on your own computer with
  [Ollama](https://ollama.com).
- **[Claude or Codex](docs/AI_AGENTS.md)** as guide writers, through MCP.

## Privacy

StepForge works entirely on your computer.

- **No accounts, no telemetry, no analytics,** and no license checks.
  When it starts, StepForge asks GitHub whether a newer version is out
  (turn this off in **Settings → About**).
- Capture, editing, OCR and export all work offline.
- Cloud sync, sharing, publishing and AI are **off by default** and only
  connect when you turn them on. AI talks to a model on your own machine
  unless you explicitly allow a remote host. AI agents such as Claude or Codex
  send what they read to their own provider.

The [privacy policy](docs/PRIVACY.md) lists exactly what is stored and what
each optional feature sends.

## Documentation

**Using StepForge**

- [Getting started](docs/GETTING_STARTED.md): recording, editing and exporting
- [AI-written guides with Ollama](docs/getting_started_with_ai.md)
- [Let Claude or Codex write your guides](docs/AI_AGENTS.md)
- [Sync between computers](docs/CLOUD_ACCOUNTS.md) with Google Drive, OneDrive, Dropbox or Nextcloud
- [Share guides on the web with GitHub Pages](docs/GITHUB_PAGES.md)
- [Publish to Confluence](docs/CONFLUENCE.md) · [Publish to Wiki.js](docs/WIKIJS.md)
- [Publish to Notion, SharePoint, BookStack, GitLab Pages or Zendesk](docs/PUBLISHING.md)
- [Brand your exported guides](docs/BRANDING.md): logos, colors, fonts and Advanced CSS
- [Privacy](docs/PRIVACY.md) and [security](docs/SECURITY.md)

**Installing**

- [Microsoft Store](docs/windows/microsoft-store.md) (recommended for Windows) · [Windows installer](docs/windows_installation.md) · [Chocolatey](docs/windows/chocolatey.md)
- [KDE Plasma 6](docs/linux/kde-plasma.md)
- [Linux overview](docs/linux/linux_install.md) · [Ubuntu](docs/linux/apt.md) · [Fedora](docs/linux/dnf.md)

**Contributing**

- [Contributing guide](docs/CONTRIBUTING.md) · [Architecture](docs/ARCHITECTURE.md) · [Code of conduct](docs/CODE_OF_CONDUCT.md)

## Getting help

- **Found a bug or have an idea?** [Open an issue](https://github.com/Twest2/StepForge/issues/new/choose).
- **Security problem?** Email `tyler@stepforge.dev` privately rather than
  opening a public issue. See [SECURITY.md](docs/SECURITY.md).

## Contributing

Contributions are welcome. Every pull request is linked to an issue and comes
with tests; the [contributing guide](docs/CONTRIBUTING.md) covers the workflow,
how to run StepForge from source, and the test suite (`bash tests/run_test.sh`).

**If StepForge saves you time, a ⭐ on GitHub helps other people find it.**

## License

StepForge is released under the [Apache License 2.0](LICENSE). You can use,
modify and share it for free for any purpose, including commercial use, as
long as you keep the copyright and license notices.

StepForge is an independent project. It isn't affiliated with Microsoft,
Scribe, Tango or Folge, and contains no code, branding or assets from any
commercial documentation tool.
