# Contributing to StepForge

How to run StepForge from source, make a change, and open a pull request.
Bug reports and docs fixes are welcome too.

> [!TIP]
> New to pull requests? Do the [first-contributions](https://github.com/firstcontributions/first-contributions)
> tutorial first. It walks you through forking, cloning, branching and opening
> a pull request in about ten minutes.

## Run StepForge from source

You need [Git](https://git-scm.com/downloads) and Node.js 22.12 or newer. The
exact version is in `.nvmrc`, and `npm` refuses older versions.

1. Fork [Twest2/StepForge](https://github.com/Twest2/StepForge) on GitHub, then clone your fork.

   ```bash
   git clone https://github.com/<your-username>/StepForge.git
   cd StepForge
   git remote add upstream https://github.com/Twest2/StepForge.git
   ```

2. Install Node. With [nvm](https://github.com/nvm-sh/nvm) on Linux or macOS:

   ```bash
   nvm install && nvm use
   ```

   On Windows, install Node 22 LTS from [nodejs.org](https://nodejs.org/) and check `node -v` prints 22.12 or newer.

3. **Linux only:** install the system libraries and turn on click capture.

   ```bash
   # Ubuntu / Debian (GNOME)
   bash scripts/linux/apt/install-runtime-deps.sh
   bash scripts/linux/install-gnome-extension.sh    # then log out and back in

   # Fedora (GNOME)
   bash scripts/linux/dnf/install-runtime-deps.sh
   bash scripts/linux/install-gnome-extension.sh    # then log out and back in

   # KDE Plasma (after the runtime deps above)
   bash scripts/linux/enable-click-capture.sh
   ```

4. **macOS only:** build the click hook. It needs the Xcode Command Line Tools.

   ```bash
   xcode-select --install
   bash scripts/build-macos-hook.sh
   ```

   Allow the Screen Recording and Accessibility prompts the first time you record.

5. Install dependencies and start the app. On Windows, run
   `npm run build:windows-helpers` before `npm start`.

   ```bash
   npm ci
   npm start
   ```

   Use `npm ci`, not `npm install`. It installs exactly what's in `package-lock.json`.

6. Optional: keep your test guides out of your real library.

   ```bash
   STEPFORGE_DATA_DIR="$HOME/.local/share/stepforge-dev" npm start
   ```

   On Windows PowerShell: `$env:STEPFORGE_DATA_DIR="$HOME\stepforge-dev"; npm start`

## Make a pull request

1. Find an [issue](https://github.com/Twest2/StepForge/issues) or [open one](https://github.com/Twest2/StepForge/issues/new/choose). Every pull request links an issue.

2. Make a branch named with the issue number.

   ```bash
   git fetch upstream
   git switch -c fix/123-short-name upstream/main    # or feat/123-… or docs/123-…
   ```

3. Make your change and add tests for it. See [Tests](#tests).

4. Run the tests.

   ```bash
   npm test                  # unit tests, a few minutes
   bash tests/run_test.sh    # full suite, run before opening the pull request
   ```

5. Commit and push. Use one short title line that says what changed.

   ```bash
   git add <the files you changed>
   git commit -m "Fix the click marker position on scaled screens"
   git push -u origin fix/123-short-name
   ```

6. Open a pull request from your branch into the newest `release/vX.Y.Z` branch, such as `release/v1.8.4`, not `main`. `main` only gets finished releases. Fill in the template and tick **Allow edits by maintainers**.

7. If you changed the UI, add screenshots of it under **Screenshots or recordings**. Drag the images into the description on GitHub, or follow [Screenshots for UI changes](../AGENTS.md#screenshots-for-ui-changes) to take them with the app's screenshot hook.

> [!WARNING]
> A pull request is closed automatically if it doesn't allow edits by
> maintainers, doesn't link an issue, or leaves out the template's Issue,
> Summary, Changes, Testing or Checklist sections. Your branch isn't touched,
> so fix the description and open a new one.

CI runs the full test suite on every pull request. To update your branch with
the latest `main`:

```bash
git fetch upstream
git rebase upstream/main
git push --force-with-lease
```

If you use an AI coding agent, point it at [AGENTS.md](../AGENTS.md). It
covers the code layout and the rules below.

## Ground rules

### Offline first

- Core features must work offline. No telemetry, license checks, or remote
  fonts. The only update check is `app/update-check.js`, at startup (unless
  turned off in **Settings → About**) and from **Check for updates**.
- Optional integrations (AI, cloud sync, sharing and publishing) stay **off by
  default**, need explicit opt-in, and follow the [privacy policy](PRIVACY.md).
  Discuss any new network feature with the maintainer before building it.

### No new runtime dependencies

Don't add runtime dependencies without the maintainer agreeing first. Use
Node's standard library or a small internal implementation. Every dependency
is supply-chain risk.

### Clean-room rules

StepForge is an independent implementation of publicly described
guide-capture workflows. To keep it that way:

- Don't use the names, logos, icons, screenshots, or UI text of commercial
  documentation products in code, assets, or docs.
- Don't copy wording from other products' documentation.
- Don't decompile or inspect proprietary software to work out its behavior.
- Keep file formats (`.sfgz`, `.sfglt`, guide and step JSON) documented and
  versioned in [ARCHITECTURE.md](ARCHITECTURE.md).

### License

StepForge is licensed under the [Apache License 2.0](../LICENSE). By
contributing, you agree your contribution is released under the same license.

## Tests

- Test real workflows and check real output: create a guide, export it, and
  parse the bytes that come out.
- Never write a test that just greps the source code.
- Every exporter or storage change needs tests. Changes to output also need
  updated fixtures in `tests/fixtures/`.
- Name tests so whoever breaks one later knows what it protects.

Put `node --test` suites in `tests/unit/` and shell checks in `tests/checks/`.
`bash tests/run_test.sh` picks both up. On Linux, checks that launch the app
use a private Xvfb display and D-Bus session, so nothing appears on your
desktop. They need `xvfb-run`, `xauth` and `dbus-run-session` (installed by
`scripts/linux/*/install-build-deps.sh`) and are skipped without them.

How CI splits the work is in [ARCHITECTURE.md](ARCHITECTURE.md#tests-and-ci).

## Interface text and translations

The interface is in English, German, French, Spanish, Brazilian Portuguese,
Russian, Simplified Chinese and Japanese. `core/i18n.js` explains how it works.

- Write interface text in English inside `t('…')`, with values in
  placeholders: `t('Move to {folder}', { folder: name })`. Text that changes
  with a number uses `tn(count, '{count} step', '{count} steps')`.
- Keep each message one whole sentence in one string literal. Word order
  differs between languages, and `npm run translations` only finds literals.
- `npm run translations` lists the text each language in `core/locales/` is
  missing. Missing text shows in English, but add translations before a release.
- Product names (StepForge, GitHub, Confluence, Wiki.js, Ollama), key names
  and file extensions stay as they are.
- Titles for new captures ("Click {target}") are in `CAPTURE_TITLE_TEXT` in
  `core/text-intel.js`.

To add a language, add it to `LANGUAGES` in `core/i18n.js`, add its catalog to
`core/locales/` and `core/locales/index.js`, and load it with a script tag in
`app/renderer/index.html`.

## Useful scripts

| Command | What it does |
| --- | --- |
| `npm start` | Run the app |
| `npm test` | Run the unit tests |
| `bash tests/run_test.sh` | Run the full test suite |
| `npm run translations` | List missing translations |
| `npm run sample` | Write a sample guide and its exports to `examples/` |
| `npm run icons` | Regenerate app and package icons from `assets/images/` |

To try Google Drive from a source checkout, see
[Signing in from a development checkout](cloud_accounts_init_setup/GOOGLE_DRIVE_RELEASE.md#signing-in-from-a-development-checkout).

## Build installable packages

| Target | Command | Output |
| --- | --- | --- |
| Windows installer | `npm run package:windows` | `releases/` |
| Microsoft Store `.appx` (Windows only) | `npm run package:windows:store`, or `npm run package:windows:store:test` for a test identity | `releases/` |
| macOS disk image | `npm run package:macos` | `releases/` |
| Ubuntu `.deb` + portable `.tar.gz` | `npm run package:linux:deb` | `build/artifacts/` |
| Fedora `.rpm` | `npm run package:linux:rpm` | `build/artifacts/x86_64/` |

Linux builds need the build tools first:

```bash
bash scripts/linux/apt/install-build-deps.sh    # Ubuntu
bash scripts/linux/dnf/install-build-deps.sh    # Fedora
```

## Testing on Ubuntu and GNOME Wayland

The main Linux target is Ubuntu 26.04 (GNOME Shell 50) on Wayland; Ubuntu
26.10 (GNOME Shell 51) is also supported. Click recording uses the StepForge
GNOME extension, which the `.deb` bundles.

1. Get a `.deb` from the pull request's `ubuntu-26.04-gnome-test-package` CI artifact, or build one with `npm run package:linux:deb`.

2. Close StepForge and replace any installed copy. `apt remove` keeps your guides and settings; `apt purge` deletes them.

   ```bash
   sudo apt remove stepforge
   sudo apt install ./StepForge.v<version>.linux-x64.deb
   ```

3. Log out and back in after the first install so GNOME loads the extension.

Then record a guide across native Wayland and XWayland apps and check:

- [ ] Each normal click creates one step, with the pre-click screenshot and a
      correctly placed marker.
- [ ] Pause and resume work.
- [ ] Guides save, reopen and export correctly.
- [ ] Cancelling the screen-share prompt is handled cleanly.
- [ ] Clicking on a monitor that wasn't shared shows a clear error and never
      captures the wrong screen.

The automated GNOME test runs a private headless GNOME Shell and never touches
your desktop:

```bash
bash tests/integration/linux/gnome-shell.test.sh
```

> [!NOTE]
> GNOME click capture samples the button state every 4 ms. It isn't a
> hardware-level hook, so an extremely short click or a GNOME Shell stall can
> be missed.

When reporting a capture problem, include the Ubuntu and GNOME Shell versions,
your monitor layout and scaling, the app you clicked in, and any error shown.

## Releases (maintainer only)

1. Create a `release/<tag>` branch, such as `release/v1.9.0`, and point the release's pull requests at it.
2. Open a pull request from that branch into `main`, with the release text under `## What's new` (use `###` inside it) and a `Closes #N` line for each issue. GitHub doesn't close issues from pull requests into other branches. If the owner opens it with a title starting `Release/v` or `Release v`, CI comments with links to test builds for Windows, macOS, Ubuntu and Fedora, and updates them on each push.
3. Merge it, then run **Actions → Release → Run workflow** with the same tag.

Without a `## What's new` section, the release gets GitHub's generated notes.

## Review checklist

Before requesting review, make sure:

- [ ] The pull request links the right issue.
- [ ] `bash tests/run_test.sh` passes locally.
- [ ] New behavior has tests that check real output.
- [ ] Docs are updated for anything users will notice.
- [ ] New interface text is in `t()`, and `npm run translations` lists nothing missing.
- [ ] The change stays within the issue's scope.
- [ ] Anything that still needs manual verification is listed in the PR.
- [ ] No new network calls, dependencies, or third-party branding.

## Troubleshooting

- **`npm ci` fails with `EBADENGINE`:** your Node is too old. Run `nvm use`, or install Node 22.12+.
- **The app won't start on Linux:** run the runtime-deps script from step 3.
- **Clicks aren't recorded on GNOME:** log out and back in after installing the extension, then check `gnome-extensions info tyler@stepforge.dev` says `ENABLED`.
- **Clicks aren't recorded on Windows:** run `npm run build:windows-helpers`.
- **Clicks aren't recorded on macOS:** run `bash scripts/build-macos-hook.sh` and allow Accessibility for your terminal in System Settings.

Please follow the [code of conduct](CODE_OF_CONDUCT.md) in all project spaces.
