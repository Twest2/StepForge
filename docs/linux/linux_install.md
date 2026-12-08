# StepForge on Linux

StepForge has packages for Ubuntu, Kubuntu and Fedora, and a portable build
for everything else.

> [!NOTE]
> Click recording is supported on **GNOME 50/51 or KDE Plasma 6, on Wayland**,
> on 64-bit Intel/AMD: Ubuntu 26.04 and 26.10, Kubuntu 26.04, and Fedora 44
> Workstation or KDE. X11 sessions work too, using `xinput`.

## Choose how to install

| Method | Use it for | Guide |
| --- | --- | --- |
| APT repository | Ubuntu and Kubuntu | [Ubuntu](apt.md) |
| DNF repository | Fedora | [Fedora](dnf.md) |
| `.deb` / `.rpm` from Releases | A specific version, or an offline machine | [Ubuntu](apt.md#alternative-install-a-downloaded-deb) · [Fedora](dnf.md#alternative-install-a-downloaded-rpm) |
| Portable `.tar.gz` | Trying it without installing | [Below](#portable-archive) |
| From source | Contributing | [Contributing](../CONTRIBUTING.md#run-stepforge-from-source) |

Use a package if you can. It updates with your system and installs the
pieces click recording needs on Wayland. For KDE, also read
[KDE Plasma](kde-plasma.md).

## Recording on GNOME Wayland

Wayland stops apps from watching the screen or mouse without permission, so
StepForge uses three pieces, all installed by the package:

- **XDG Desktop Portal** asks you which screens StepForge may capture.
- **PipeWire** delivers the screen images.
- **The StepForge GNOME extension** reports where you clicked.

1. Log out and back in after installing, and after any update that changes
   the extension, so GNOME loads it.
2. Start a recording. If GNOME asks, allow the StepForge extension.
3. Pick every monitor you'll click on.
4. Click through your task. **● StepForge REC** shows at the top right.
5. Click **● StepForge REC → Stop recording** to finish.

Good to know:

- A click on a monitor you didn't share is reported as an error, never
  captured from the wrong screen.
- GNOME reports button state every few milliseconds, so a very quick tap, or
  one while GNOME Shell is frozen, can be missed.
- If your desktop can't report clicks, use **Settings → Capture → When clicks
  can't be detected** to capture by hotkey or timer.

## Portable archive

Download `StepForge.v<version>.linux-x64.tar.gz` from the
[latest release](https://github.com/Twest2/StepForge/releases/latest), then:

```bash
tar -xzf StepForge.v<version>.linux-x64.tar.gz
./usr/bin/stepforge
```

It bundles StepForge's runtime but not system libraries or the GNOME
extension, so Wayland click recording needs the real package.

## Uninstall

| | Remove StepForge | Also remove the repository |
| --- | --- | --- |
| Ubuntu | `sudo apt remove stepforge` | [Ubuntu guide](apt.md#uninstall) |
| Fedora | `sudo dnf remove stepforge` | [Fedora guide](dnf.md#uninstall) |

Your guides stay in `~/.local/share/stepforge`. Delete that folder to remove
them too.

## Troubleshooting

Screen sharing errors: see [Linux screen sharing](../LINUX_PORTAL_TROUBLESHOOTING.md).
Building packages yourself: see [Contributing](../CONTRIBUTING.md#build-installable-packages).
