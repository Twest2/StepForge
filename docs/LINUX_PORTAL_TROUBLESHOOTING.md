# Linux screen sharing troubleshooting

On GNOME and KDE Plasma Wayland, StepForge asks for screen access through
`xdg-desktop-portal` and reads the screen through PipeWire. If that fails,
StepForge stops and tells you. It never captures a different screen instead.

## Find your message

| Message | Fix |
| --- | --- |
| Sharing was cancelled | Start recording again and select the monitors to share. |
| Sharing timed out | Look for the sharing dialog behind other windows, then retry. If it never appears, [check the services](#check-the-services). |
| Portal is unavailable | Install `xdg-desktop-portal` plus `xdg-desktop-portal-gnome` (GNOME) or `xdg-desktop-portal-kde` (Plasma), then log out and back in. |
| Screen stream stopped | Reconnect any unplugged monitor, [check the services](#check-the-services), then start a new recording. |
| Sharing ended | Start a new recording and share every monitor. Steps already recorded are saved. |
| Monitor was not shared | Restart recording and select that monitor too. |
| Capture helper could not run | Install Python 3, PyGObject, GStreamer and its PipeWire plugin. From source or the tarball, run the [dependency script](#from-source-or-the-tarball). |

If the error names the GNOME **extension** rather than screen sharing, log
out and back in so GNOME loads it.

## Check the services

Run these in a terminal inside your desktop session:

```bash
echo "$XDG_SESSION_TYPE / $XDG_CURRENT_DESKTOP"
systemctl --user status xdg-desktop-portal.service pipewire.service wireplumber.service
systemctl --user list-units --all '*portal*'
journalctl --user -b -u xdg-desktop-portal.service --no-pager -n 80
```

The first line should say `wayland`. Every service should be `active
(running)`. Unit names vary between distributions, so a missing one is a
clue, not a reason to install every desktop's portal. If packages are
installed but services keep failing, save your work and log out and back in.

### From source or the tarball

These scripts install the right packages for the current desktop:

```bash
bash scripts/linux/apt/install-runtime-deps.sh   # Ubuntu / Debian
bash scripts/linux/dnf/install-runtime-deps.sh   # Fedora
```

## Diagnostic log

Capture failures are logged to `logs/linux-capture.jsonl` in StepForge's data
folder (`~/.local/share/stepforge`). The error message shows the full path.

Each line has a timestamp, your desktop, the failure type and the portal step
that failed. It holds no screenshots, window titles, guide content or account
details, and is never uploaded. It stays under about 512 KB and is safe to
delete while StepForge is closed.

## Reporting a problem

[Open an issue](https://github.com/Twest2/StepForge/issues/new/choose) with
the message shown, your desktop and session type (the first command above),
and the relevant log lines. Read `journalctl` output before sharing it: system
logs can include more than StepForge's own log.
