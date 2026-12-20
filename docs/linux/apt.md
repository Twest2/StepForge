# Install StepForge on Ubuntu

StepForge provides a `.deb` package for **Ubuntu 26.04 and 26.10 (GNOME 50 and 51) and Kubuntu 26.04 (Plasma 6) on amd64**.

The recommended way to install is the StepForge APT repository, so StepForge
updates with the rest of your system. On Fedora, see the [Fedora guide](dnf.md).

For KDE recording, see [KDE Plasma setup](kde-plasma.md).

## Install from the StepForge repository

Open a terminal and run these commands. They add StepForge's signing key and
repository, then install the app.

```bash
sudo mkdir -p /etc/apt/keyrings

sudo curl -fsSL -o /etc/apt/keyrings/stepforge.gpg \
  https://packages.twestbrook.com/debian/stepforge/keys/stepforge.gpg

echo "deb [arch=amd64 signed-by=/etc/apt/keyrings/stepforge.gpg] https://packages.twestbrook.com/debian/stepforge/ resolute main" \
  | sudo tee /etc/apt/sources.list.d/stepforge.list

sudo apt update
sudo apt install stepforge
```

> [!IMPORTANT]
> **Log out and back in** before your first recording so GNOME loads the
> StepForge extension. See [Recording on GNOME Wayland](linux_install.md#recording-on-gnome-wayland).

Launch **StepForge** from the app grid, then follow
[Getting Started](../GETTING_STARTED.md) to record your first guide.

## Update

StepForge updates with your normal system updates:

```bash
sudo apt update
sudo apt upgrade
```

To update only StepForge:

```bash
sudo apt update
sudo apt install --only-upgrade stepforge
```

When a new version is out, **Settings → About → Check for updates** shows this
command with a **Copy** button.

## Alternative: install a downloaded `.deb`

You can also download `StepForge.v<version>.linux-x64.deb` from the
[latest release](https://github.com/Twest2/StepForge/releases/latest) and
install it from the folder you saved it to:

```bash
sudo apt install ./StepForge.v<version>.linux-x64.deb
```

Use `apt install` rather than `dpkg -i` so APT installs the dependencies too.

The package adds the StepForge repository for you, signed by a key it
installs at `/usr/share/keyrings/stepforge-archive-keyring.gpg`, so from then
on StepForge updates with `sudo apt update && sudo apt upgrade` like a
repository install. It leaves your sources alone if StepForge's repository or
PPA is already set up.

## Uninstall

```bash
sudo apt remove stepforge
```

If you installed a downloaded `.deb`, this also removes the repository the
package added. If you added the repository yourself, remove it and its
signing key with:

```bash
sudo rm /etc/apt/sources.list.d/stepforge.list /etc/apt/keyrings/stepforge.gpg
sudo apt update
```

Your guides and settings in `~/.local/share/stepforge` are kept.

## Troubleshooting

**`apt update` says the StepForge repository "is not signed" or the key "is
not signing capable".** StepForge changed its repository signing key in
November 2026. Download the key again, then update:

```bash
sudo curl -fsSL -o /etc/apt/keyrings/stepforge.gpg \
  https://packages.twestbrook.com/debian/stepforge/keys/stepforge.gpg
sudo apt update
```

If you installed a downloaded `.deb`, install the latest `.deb` from the
[releases page](https://github.com/Twest2/StepForge/releases/latest) instead.
It brings the new key.

**StepForge reports a sandbox error at launch.** StepForge always runs with
Chromium's security sandbox enabled and refuses to start without it rather
than quietly running unprotected. On a standard Ubuntu install this works
automatically; the package also configures a fallback helper. If you see the
error, make sure the package installed completely (`sudo apt install --reinstall stepforge`)
and [open an issue](https://github.com/Twest2/StepForge/issues/new/choose)
with the message shown.

**Clicks don't create steps.** Log out and back in, confirm you're on a
Wayland session (`echo $XDG_SESSION_TYPE`), and accept the extension prompt
when recording starts. More in [Recording on GNOME Wayland](linux_install.md#recording-on-gnome-wayland).
