# KDE Plasma 6

StepForge records on KDE Plasma 6 Wayland using the same `.deb` or `.rpm` as
GNOME. Installing it on Plasma doesn't pull in GNOME.

> [!NOTE]
> Supported on Fedora 44 KDE Plasma Desktop and Kubuntu 26.04. Plasma 5 isn't
> supported.

## Setup

1. Install StepForge with [APT](apt.md) or [DNF](dnf.md).
2. Restart the computer, or unplug and reconnect your mouse. This applies the
   rule that lets StepForge read mouse clicks.
3. Start a recording. When Plasma asks, share **monitors**, not single
   windows, and allow StepForge's global shortcuts.

## Recording on Plasma

| To | Do this |
| --- | --- |
| Capture a step by key | **Ctrl+Alt+C** |
| Pause or resume | **Ctrl+Alt+P**, or StepForge's tray menu |
| Stop | **Finish** in StepForge's tray menu |
| Capture a region | **Capture → Region screenshot** opens Spectacle's area selector |

The shortcuts differ from GNOME and Windows (**Ctrl+Shift+1/2**) because
KDE's portal reads Shift plus a digit as punctuation, so those never fire.
Shortcuts you picked yourself are kept, and sync doesn't copy Plasma's
defaults to your other computers.

- Clicks on the panel can take up to five seconds to become steps, while
  StepForge tells them apart from tray actions.
- Clicking **Pause** or **Finish** in the tray never becomes a step.
- Changing the screen layout or locking the session stops recording. Start a
  new recording and share the monitors again.

## Mouse access

The package installs a udev rule that lets the active local user read mice
and touchpads, never keyboards. It only applies when KDE's compositor
(`/usr/bin/kwin_wayland`) is installed, so a GNOME-only system gets no extra
access. StepForge only reads button presses and taps, and follows Plasma's
tap, click-finger and left-handed settings. You don't need to join the
`input` group.

To turn it off:

```bash
sudo ln -s /dev/null /etc/udev/rules.d/60-stepforge-input.rules
sudo udevadm control --reload-rules
```

## Running from source or the tarball

Run these inside the Plasma session so the KDE portal is picked:

```bash
bash scripts/linux/apt/install-runtime-deps.sh   # Ubuntu / Kubuntu
bash scripts/linux/dnf/install-runtime-deps.sh   # Fedora
bash scripts/linux/enable-click-capture.sh       # installs the mouse access rule
```

## Troubleshooting

| Problem | Fix |
| --- | --- |
| Clicks don't create steps | Restart, or reconnect the mouse. This is needed if Plasma was installed after StepForge. |
| **Ctrl+Shift+1** does nothing | Use **Ctrl+Alt+C**. See above for why. |
| Region capture doesn't open | Install Spectacle: `sudo apt install kde-spectacle` or `sudo dnf install spectacle`. |
| Recording stops with a KWin error | KWin didn't answer. Start a new recording. StepForge reports this instead of quietly switching to timed capture. |
| Screen sharing fails | See [Linux screen sharing](../LINUX_PORTAL_TROUBLESHOOTING.md). |
