# Run StepForge on Windows without installing it

The portable version is one file, `StepForge.v<version>.portable.exe`. Copy it
to a PC, double-click it, make a guide, export it, and close StepForge. It
doesn't install anything, it doesn't need administrator rights, and when it
closes it deletes everything it wrote except the guides you exported.

It's made for making a guide on someone else's PC. For example, a technician
helping a customer over remote access can copy it across with the remote
tool's file transfer, record the steps the customer is stuck on, and leave the
guide on the customer's desktop.

> [!NOTE]
> To use StepForge on your own PC, install it from the
> [Microsoft Store](microsoft-store.md) instead. Your guides stay between
> sessions, and it updates itself.

Requires Windows 10 or 11, 64-bit.

## Download

Open the [latest release](https://github.com/Twest2/StepForge/releases/latest)
and, under **Assets**, download `StepForge.v<version>.portable.exe`.

## Use it

1. **Double-click `StepForge.v<version>.portable.exe`.** It takes a few seconds
   to open, because it unpacks StepForge to a temporary folder first.

   If Windows shows **Windows protected your PC**, click **More info**, then
   **Run anyway**. The portable version isn't signed, so Windows doesn't
   recognize it yet.

2. **Record the guide** the same way as in the installed StepForge: click
   **New recording**, then **Start recording**, and click through the steps.
   See [Getting started](../GETTING_STARTED.md).

3. **Export the guide.** In the guide, click **Export** and pick a format.
   PDF or HTML are easiest for most people to open. Exports are saved to the
   desktop unless you choose another folder.

4. **Close StepForge.** If there are still guides in it, StepForge asks before
   it closes, because closing deletes them. Click **Cancel** to go back and
   export one, or **Close and delete**.

When StepForge closes, Windows deletes the temporary folder it ran from, with
its guides, settings and screenshots in it. You can delete the `.exe` too.

## What's different from the installed StepForge

- **Nothing is kept between sessions.** Every time it starts, the library is
  empty and the settings are the defaults.
- **No AI agents (MCP).** Claude, Codex and other MCP apps can't connect to
  it. The **Write with AI** features still work if you set them up.
- **No updates.** It doesn't check for updates. Download the newest
  `.portable.exe` from the releases page when you want it.
- **Cloud accounts aren't remembered.** You can still sign in to publish or
  sync, but the sign-in is deleted when StepForge closes, and StepForge
  doesn't keep a copy of it anywhere else on the PC.
- **It leaves an installed StepForge alone.** If the PC already has
  StepForge installed, the portable version doesn't open, move or change its
  guides, settings or updates. Close the installed one first, so the two
  don't both try to use the same recording shortcuts.

> [!WARNING]
> If StepForge crashes, its guides are deleted with the temporary folder, just
> as if you had closed it. Export a guide as soon as it's finished.
>
> If the PC restarts or StepForge's launcher is ended while StepForge is open,
> the temporary folder is left behind in `%TEMP%`, in a folder named like
> `ns1234.tmp`. Delete it, or let Windows clean up temporary files.
