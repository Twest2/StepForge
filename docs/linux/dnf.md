# Install StepForge on Fedora

StepForge provides an RPM package for **Fedora 44 Workstation (GNOME 50) and KDE Plasma Desktop (Plasma 6) on
x86_64**.

The recommended way to install is the StepForge DNF repository, so StepForge
updates with the rest of your system. On Ubuntu, see the [Ubuntu guide](apt.md).

For KDE recording, see [KDE Plasma setup](kde-plasma.md).

## Install from the StepForge repository

Open a terminal and run these commands. They add the StepForge repository and
install the app.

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

> [!IMPORTANT]
> **Log out and back in** before your first recording so GNOME loads the
> StepForge extension. See [Recording on GNOME Wayland](linux_install.md#recording-on-gnome-wayland).

Launch **StepForge** from Activities, then follow
[Getting Started](../GETTING_STARTED.md) to record your first guide.

To check the installed version:

```bash
rpm -q stepforge
```

## Update

StepForge updates with your normal system updates:

```bash
sudo dnf upgrade --refresh
```

To update only StepForge:

```bash
sudo dnf upgrade --refresh stepforge
```

When a new version is out, **Settings → About → Check for updates** shows this
command with a **Copy** button.

## Alternative: install a downloaded RPM

You can also download
`StepForge.v<version>.linux-x64.rpm` and its `.sha256` file from the
[latest release](https://github.com/Twest2/StepForge/releases/latest). From the
folder you saved them to, verify the download and install it:

```bash
sha256sum --check StepForge.v<version>.linux-x64.rpm.sha256
sudo dnf install ./StepForge.v<version>.linux-x64.rpm
```

Use `dnf install` rather than `rpm -i` so DNF installs the dependencies too.

The package adds the StepForge repository for you at
`/etc/yum.repos.d/stepforge-rpm.repo`, so from then on StepForge updates with
`sudo dnf upgrade` like a repository install. It leaves your repository files
alone if StepForge's repository is already set up.

## Uninstall

```bash
sudo dnf remove stepforge
```

If you installed a downloaded RPM, this also removes the repository the
package added. If you added the repository yourself, remove it with:

```bash
sudo rm /etc/yum.repos.d/stepforge-rpm.repo
sudo dnf clean metadata
```

Your guides and settings in `~/.local/share/stepforge` are kept.

## Troubleshooting

**Clicks don't create steps.** Log out and back in, confirm you're on a
Wayland session (`echo $XDG_SESSION_TYPE`), and accept the extension prompt
when recording starts. More in [Recording on GNOME Wayland](linux_install.md#recording-on-gnome-wayland).

**`dnf` can't find `stepforge`.** Check that the repository file exists at
`/etc/yum.repos.d/stepforge-rpm.repo`, then run `sudo dnf makecache --refresh`
and try again.
