# Install StepForge on a Mac with Homebrew

[Homebrew](https://brew.sh) installs StepForge on **macOS 12 Monterey or
later**, on Apple silicon and Intel Macs. One command installs it, and
`brew upgrade` keeps it up to date.

## Before you start

If `brew --version` doesn't work in Terminal, install Homebrew first with the
command on [brew.sh](https://brew.sh).

## Install

```bash
brew install --cask twest2/stepforge/stepforge
```

If Homebrew answers `Unexpected method 'postflight_steps'`, it's out of
date: run `brew update`, then the install command again.

StepForge is now in your **Applications** folder. Open it from there or from
Launchpad, then head to [Getting Started](../GETTING_STARTED.md) to record
your first guide.

## Allow screen recording and clicks

The first time you record, macOS asks to let StepForge use two things.
Both stay on your Mac; StepForge sends nothing anywhere.

- **Screen Recording**, for the screenshots.
- **Accessibility**, to see your clicks and the names of the buttons you
  click, which become the step titles.

Turn on **StepForge** for both in **System Settings > Privacy & Security**,
then quit and reopen StepForge.

You only do this once. Updates keep the permissions.

## Update

Close StepForge, then run:

```bash
brew update && brew upgrade --cask stepforge
```

When a new version is out, **Settings → About → Check for updates** shows this
command with a **Copy** button.

## Uninstall

```bash
brew uninstall --cask stepforge
```

Your guides stay in the **StepForge** folder in your home folder. To also
remove StepForge's settings, use `brew uninstall --zap --cask stepforge`
instead. That still keeps your guides.

## Without Homebrew

Every release also has disk images on the
[Releases page](https://github.com/Twest2/StepForge/releases/latest):
`StepForge.v<version>.mac-arm64.dmg` for Apple silicon (M1 and later) and
`StepForge.v<version>.mac-x64.dmg` for Intel Macs. Drag StepForge into **Applications**.

StepForge isn't notarized by Apple, so macOS refuses to open a downloaded copy
the first time. Open **System Settings > Privacy & Security**, scroll down to
the message about StepForge and click **Open Anyway**. Homebrew does this for
you, so it's the easier way.
