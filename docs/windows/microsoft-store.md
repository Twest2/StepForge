# Install StepForge from the Microsoft Store
<!-- Eventually will need to update this in later versions to remove this and related sections.

Older versions kept guides in `%APPDATA%\stepforge`. The first time a new
version starts, it copies them to `%USERPROFILE%\StepForge`, checks the copy,
and only then switches over. If anything goes wrong, it keeps using the old
folder, so nothing is lost, and tries again next time. The old folder stays as
a backup until you delete it.

-->
The Microsoft Store is the recommended way to install StepForge on
**Windows 10 (version 1809 or later) and Windows 11, 64-bit**. Microsoft
checks and signs the package, so Windows shows no **Windows protected your
PC** warning, and the Store keeps StepForge up to date for you. You don't need
administrator rights.

<a href="https://apps.microsoft.com/detail/9NDH81CF1HGV"><img src="https://get.microsoft.com/images/en-us%20dark.svg" alt="Get it from Microsoft" width="200"></a>

Can't use the Store, for example on a work PC where it's turned off? See
[Chocolatey](chocolatey.md) or the [Windows installer guide](../windows_installation.md).

## Install

1. Open [StepForge in the Microsoft Store](https://apps.microsoft.com/detail/9NDH81CF1HGV),
   or open the **Microsoft Store** app from the Start menu and search for
   **StepForge**.
2. Click **Get** (or **Install**).
3. Click **Open** when it's done. StepForge also appears in the Start menu.

Head to [Getting Started](../GETTING_STARTED.md) to record your first guide.

## Updates

The Store installs new versions of StepForge automatically, usually within a
day or two of a release, once Microsoft has checked it. An update is installed
while StepForge is closed, or the next time you start it.

To update straight away, open **Settings → About** in StepForge and press
**Check for updates**. If a newer version is out, press **Open Microsoft
Store**, then **Update**. You can also open the Store app and choose
**Library → Get updates**.

Automatic updates can be turned off in the Store app under your profile picture
→ **Settings → App updates**. StepForge is then only updated when you do it
yourself.

## Where your guides are kept

StepForge keeps your guides in a **StepForge** folder in your user folder:
**`C:\Users\<your name>\StepForge`** (`%USERPROFILE%\StepForge`). It's the same
folder whether you install from the Store, with Chocolatey or with the `.exe`,
and it stays when you uninstall StepForge. The exact folder is shown in
**Settings → About**, and you can move it under **Settings → General → Guide
storage**.

The folder isn't in **Documents** on purpose. OneDrive, and the Dropbox and
Google Drive apps, often back up Documents, which would upload every guide and
screenshot to that service whether or not you turned on sync. To keep guides in
step across computers, use StepForge's own sync under **Settings → Accounts**.

Settings that belong to this computer, such as cloud sign-ins, are kept in the
app's own data, and Windows removes them when you uninstall.

## Switching from the .exe installer or Chocolatey

Your guides come with you, and there's nothing to move by hand:

1. Uninstall the StepForge you have now: **Settings → Apps → Installed apps →
   StepForge → Uninstall** in Windows, or `choco uninstall stepforge -y` if you
   installed it with Chocolatey. Your guides stay on your computer.
2. Install StepForge from the Store, as above.

> [!IMPORTANT]
> Keep only one of the two installed. Having both gives you two StepForge
> entries in the Start menu, each updating separately, and only one of them can
> move your guides to the new folder.

Older versions kept guides in `%APPDATA%\stepforge`. The first time a new
version starts, it copies them to `%USERPROFILE%\StepForge`, checks the copy,
and only then switches over. If anything goes wrong, it keeps using the old
folder, so nothing is lost, and tries again next time. The old folder stays as
a backup until you delete it.

<details>
<summary>Deleting the old <code>%APPDATA%\stepforge</code> folder</summary>

First make sure no other StepForge installation still uses it. Then delete only
its `library`, `settings`, `cloud` and `shared-links` folders. Leave
`library-location.json` and Electron's own files in place.

</details>

## AI agents

The Store version adds a `stepforge.exe` command to your PATH, and the setup in
**Settings → AI → MCP** uses it, so agents stay connected after each
update. See [AI writing → Claude or Codex](../getting_started_with_ai.md#claude-or-codex).

## Uninstall

Open **Settings → Apps → Installed apps** in Windows, find **StepForge**, and
choose **Uninstall** (or right-click StepForge in the Start menu and choose
**Uninstall**). Your guides stay in `%USERPROFILE%\StepForge`. Delete that
folder if you want them gone too.

## Troubleshooting

| Problem | What to do |
| --- | --- |
| StepForge isn't found in the Store | Check that you're on Windows 10 version 1809 or later, 64-bit. On a work or school PC, the Store may be turned off by your organization; use the [Windows installer](../windows_installation.md) instead. |
| **Check for updates** shows a newer version, but the Store has no update yet | Microsoft checks each release before the Store offers it, which can take a day or two. Try again later. |
| **Settings → General → Guide storage** says your guides are still in `%APPDATA%\stepforge` | StepForge couldn't move them, so it keeps using that folder and nothing is lost. The message says why, and StepForge tries again at the next start when it safely can. If `C:\Users\<your name>\StepForge` already holds guides from another StepForge install, uninstall one of the two, and [open an issue](https://github.com/Twest2/StepForge/issues/new/choose) if you need both libraries combined. |
