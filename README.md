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
  <a href="#install"><strong>Install</strong></a> ·
  <a href="docs/GETTING_STARTED.md"><strong>Getting started</strong></a> ·
  <a href="#documentation"><strong>Docs</strong></a> ·
  <a href="https://wiki.twestbrook.com/en/public/stepforge-examples/set-up-onlyoffice-in-seafile-with-coolify"><strong>See an example</strong></a> ·
  <a href="https://stepforge.dev"><strong>Website</strong></a>
</p>

<p align="center">
  <a href="docs/media/stepforge-demo.mp4"><img src="docs/media/stepforge-demo.gif" alt="StepForge demo: four clicks in a web app become steps in the StepForge editor, get annotated with callouts, and export to a PDF guide" width="800"></a><br>
  <sub><a href="docs/media/stepforge-demo.mp4">Watch the full-quality video (MP4)</a></sub>
</p>

---

Start a recording and do the task. Each click becomes a step: a screenshot
taken at the moment you clicked, a marker on the spot, and a title read off
what you clicked ("Click Save"). Tidy the steps up, then export or publish.

It's a free, open-source replacement for the deprecated Windows Steps Recorder
(`psr.exe`), and an alternative to Scribe, Tango and Folge.

## Install

| System | Install with | Guide |
| --- | --- | --- |
| Windows 10 / 11, 64-bit | Microsoft Store | [Store](docs/windows/microsoft-store.md) · [Chocolatey](docs/windows/chocolatey.md) · [`.exe`](docs/windows_installation.md) |
| Ubuntu 26.04 / 26.10, Kubuntu 26.04 | APT | [Ubuntu](docs/linux/apt.md) |
| Fedora 44 Workstation / KDE | DNF | [Fedora](docs/linux/dnf.md) |
| Other Linux | Portable `.tar.gz` | [Linux](docs/linux/linux_install.md) |
| macOS 12 or later (beta) | Homebrew | [Mac](docs/macos/homebrew.md) |

**Windows:** click **Get it from Microsoft** above, then **Get**. The Store
version is signed by Microsoft, needs no admin rights and updates itself. If
your PC blocks the Store, use [Chocolatey](docs/windows/chocolatey.md) or the
[`.exe` installer](docs/windows_installation.md).

**Ubuntu:**

```bash
sudo mkdir -p /etc/apt/keyrings
sudo curl -fsSL -o /etc/apt/keyrings/stepforge.gpg \
  https://packages.twestbrook.com/debian/stepforge/keys/stepforge.gpg
echo "deb [arch=amd64 signed-by=/etc/apt/keyrings/stepforge.gpg] https://packages.twestbrook.com/debian/stepforge/ resolute main" \
  | sudo tee /etc/apt/sources.list.d/stepforge.list
sudo apt update && sudo apt install stepforge
```

**Fedora:**

```bash
sudo tee /etc/yum.repos.d/stepforge-rpm.repo > /dev/null <<'EOF'
[stepforge-rpm]
name=StepForge RPM Repository
baseurl=https://packages.twestbrook.com/rpm/stepforge-rpm/
enabled=1
gpgcheck=0
EOF
sudo dnf makecache --refresh && sudo dnf install stepforge
```

On Linux, log out and back in before your first recording so GNOME loads the
StepForge extension.

**macOS:**

```bash
brew install --cask twest2/stepforge/stepforge
```

The first time you record, allow **Screen Recording** and **Accessibility**
for StepForge in **System Settings → Privacy & Security**.

## Record your first guide

1. Open StepForge and choose **New recording**.
2. Choose **Start recording** at the top right, then **Continue**. StepForge
   hides.
3. Do the task, clicking as you normally would.
4. Stop the recording:
   - **Windows:** click **Finish** on the floating recording bar.
   - **Linux:** click **● StepForge REC** at the top right of the screen, then
     **Stop recording**.
5. Fix up titles, add arrows or blurs, then choose **Export**.

[Getting started](docs/GETTING_STARTED.md) covers each part in more detail.

## What it does

**Record**

- One click, one step, with the screenshot from the moment of the click.
  Fast clicks aren't dropped.
- Step titles come from on-device text recognition ("Right-click
  Report.xlsx").
- Retake or swap a screenshot later and keep the step's text and annotations.

**Edit**

- Steps, screenshot and text side by side. Drag to reorder, nest substeps,
  select many steps at once.
- Annotations: boxes, arrows, numbered badges, tooltips, highlights,
  magnifiers, spotlights and blur.
- **Find private details** blurs email addresses, card numbers, passwords and
  API keys it finds in your screenshots.
- Notes, warnings, code blocks, tables and flowcharts in any step.
- Placeholders (`[[Product]]`), export templates and brand profiles keep a set
  of guides consistent.

**Share**

- Export to PDF, Word, PowerPoint, Markdown, HTML, an interactive checklist
  page, GIF, Confluence, Wiki.js, JSON or a folder of images.
- Publish to a web page on your own GitHub Pages site that removes itself
  after 1, 7 or 30 days.
- Publish to Confluence (beta), Wiki.js, Notion, SharePoint, BookStack,
  GitLab Pages or Zendesk, and update the same page on the next publish.
- Copy a whole guide, screenshots included, into an email or chat.

**Optional, off until you turn it on**

- Sync between computers with Google Drive, OneDrive, Dropbox or Nextcloud.
- AI that writes your step text, with a model on your own computer (Ollama)
  or with Claude or Codex.

The interface is in English, French, Spanish, Russian, Simplified Chinese and
Japanese (translations are beta).

## Privacy

Everything runs on your computer. There's no account, no telemetry and no
license check. Recording, editing, text recognition and export all work
offline.

StepForge asks GitHub whether a new version is out when it starts. Turn that
off in **Settings → About**. Sync, publishing and AI only connect once you set
them up. The [privacy policy](docs/PRIVACY.md) lists what each one sends.

## Documentation

| I want to... | Read |
| --- | --- |
| Record, edit and export my first guide | [Getting started](docs/GETTING_STARTED.md) |
| Learn the editor: annotations, flowcharts, shortcuts | [Editing guides](docs/EDITING.md) |
| Pick an export format and its options | [Exporting](docs/EXPORTING.md) |
| Send someone a link to a guide | [Share with GitHub Pages](docs/GITHUB_PAGES.md) |
| Publish to our wiki | [Confluence](docs/CONFLUENCE.md) · [Wiki.js](docs/WIKIJS.md) · [Notion, SharePoint, BookStack, GitLab, Zendesk](docs/PUBLISHING.md) |
| Put our logo and colors on exports | [Branding](docs/BRANDING.md) |
| Keep guides the same on two computers | [Sync](docs/CLOUD_ACCOUNTS.md) |
| Let AI write the step text | [AI writing](docs/getting_started_with_ai.md) |
| Fix screen sharing on Linux | [Linux screen sharing](docs/LINUX_PORTAL_TROUBLESHOOTING.md) |
| Know what's stored and sent | [Privacy](docs/PRIVACY.md) · [Security](docs/SECURITY.md) |
| Work on StepForge itself | [Contributing](docs/CONTRIBUTING.md) · [Architecture](docs/ARCHITECTURE.md) |

## Getting help

- **Bug or idea:** [open an issue](https://github.com/Twest2/StepForge/issues/new/choose)
  with your OS, StepForge version (**Settings → About**) and what you expected.
- **Security problem:** email `tyler@stepforge.dev` instead of opening an
  issue. See [SECURITY.md](docs/SECURITY.md).

## Contributing

Every pull request links an issue and comes with tests. The
[contributing guide](docs/CONTRIBUTING.md) covers running from source and the
test suite (`bash tests/run_test.sh`).

## License

StepForge is released under the [Apache License 2.0](LICENSE). You can use,
change and share it for any purpose, including commercial use, as long as you
keep the copyright and license notices.

StepForge is an independent project. It isn't affiliated with Microsoft,
Scribe, Tango or Folge, and contains no code, branding or assets from any
commercial documentation tool.
