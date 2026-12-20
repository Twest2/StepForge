# Install StepForge with the .exe installer

The `.exe` installer is for PCs that can't use the Microsoft Store, such as a
work PC where the Store is turned off. It takes about two minutes.

> [!NOTE]
> If your PC has the Store, use [the Microsoft Store](windows/microsoft-store.md)
> instead. It's signed by Microsoft, so there's no SmartScreen warning, it
> needs no admin rights, and it updates itself. PCs managed with Chocolatey
> can use [Chocolatey](windows/chocolatey.md).
>
> To make a guide on someone else's PC without installing StepForge there,
> use the [portable version](windows/portable.md).
>
> On a work PC, ask your IT team first. [StepForge and security
> software](windows/security-software.md) has what they need to review it.

Requires Windows 10 or 11, 64-bit.

| | Store | Chocolatey | `.exe` (this page) |
| --- | --- | --- | --- |
| Updates | Automatic | **Update now** in Settings → About | Download the new installer, or **Update now** if you tick the Chocolatey option |
| Windows warning | None | None | **Windows protected your PC**, the first time |
| Admin rights | Not needed | Needed | Needed for all-users installs or Chocolatey updates |

*The steps below were recorded and exported with StepForge. Red circles mark
where to click.*

## 1. Download the installer

**1.1** Open the [StepForge repository on GitHub](https://github.com/Twest2/StepForge).

![The StepForge repository on GitHub](steps-windows_installation/001-navigate-to-the-git-repo..png)

**1.2** In the right-hand sidebar, click **Releases**.

![The Releases link in the repository sidebar](steps-windows_installation/002-click-on-releases.png)

**1.3** Open the release marked **Latest** and, under **Assets**, download
the file named `StepForge.v<version>.exe`.

![The installer in the release's assets list](steps-windows_installation/003-select-the-latest-release-for-stepforge.png)

> [!NOTE]
> Or skip straight to the [latest release](https://github.com/Twest2/StepForge/releases/latest).

## 2. Run the installer

**2.1** Open the file you downloaded.

![Opening the downloaded installer](steps-windows_installation/004-run-the-installer..png)

**2.2** If Windows shows **Windows protected your PC**, click **More info**.

![The SmartScreen warning with More info highlighted](steps-windows_installation/005-click-more-info.png)

> [!IMPORTANT]
> Microsoft Defender SmartScreen shows this warning for new applications that
> haven't yet built up download reputation. It doesn't mean a problem was found
> with StepForge. Only continue if you downloaded the installer from the
> official GitHub Releases page.

**2.3** Click **Run anyway**.

![The Run anyway button](steps-windows_installation/006-select-run-anyway.png)

**2.4** Choose whether to install StepForge **only for you** or **for all
users** of this computer. Installing for all users needs administrator rights.

![Choosing who StepForge is installed for](steps-windows_installation/007-select-install-for-me-or-install-for-all-users.png)

**2.5** Click **Next** to keep the default install location.

![The install location page](steps-windows_installation/008-select-next.png)

**2.6** On the **Desktop Icon** page, click **Next**. On the **Updates**
page, tick the Chocolatey option if you want to update later with one click, then click **Install**. The option needs administrator
approval and runs PowerShell, so leave it off on a work PC
([more about this option](windows/chocolatey.md#already-installed-from-the-exe)).

![The Install button](steps-windows_installation/009-select-install.png)

**2.7** Click **Finish**. StepForge opens and is ready to use.

![The final page of the installer](steps-windows_installation/010-select-finish.png)

## Next steps

- Record your first guide with the [Getting Started guide](GETTING_STARTED.md).
- StepForge appears in the Start menu as **StepForge**.

## Updating and uninstalling

These are for the `.exe` installer. For the Store version, see
[Updates](windows/microsoft-store.md#updates) and
[Uninstall](windows/microsoft-store.md#uninstall).

**To update,** open **Settings → About** and press **Check for updates**.
If you ticked the Chocolatey option during setup, press **Update now** and
approve the administrator prompt; StepForge updates and opens again (see
[Update](windows/chocolatey.md#update)). Otherwise, download and run the
newest installer from
[Releases](https://github.com/Twest2/StepForge/releases/latest). Your guides
and settings are kept either way.

Earlier versions kept guides in `%APPDATA%\stepforge`. A new version moves
them to `%USERPROFILE%\StepForge` by itself and leaves the old folder as a
backup until you delete it.

**To uninstall,** open **Settings → Apps → Installed apps**, find
**StepForge**, and choose **Uninstall**. Your guides stay in
`%USERPROFILE%\StepForge` in case you reinstall. Delete that folder if you
want them gone too.
