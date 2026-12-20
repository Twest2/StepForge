# StepForge and security software

StepForge watches mouse clicks and takes screenshots while you record. Security
software may ask about that. This page lists what runs on Windows so an IT team
can review it.

> [!IMPORTANT]
> On a work or government PC, get approval from your IT or security team before
> you install StepForge. No antivirus alert doesn't mean it's approved.
>
> The `.exe` installer and the portable version may be unsigned. Check
> **Properties → Digital Signatures** before you approve them. The Microsoft
> Store signs the Store version.

## What StepForge runs

StepForge itself is `StepForge.exe`. It starts these programs:

| Program | When | What it does |
| --- | --- | --- |
| `resources\stepforge-hook.exe` | While a recording session is open | Installs a low-level mouse hook. For each click it reads the position, the window and control under it, and takes a screenshot. It removes the hook while you pause and exits when you finish. |
| `resources\stepforge-hook.exe` | For a moment, around a recording | Reads the active window, checks the recording bar is left out of screenshots, and raises the priority of StepForge's own processes. |
| `resources\stepforge-vault.exe` | When you connect an account, and at most about once a week after | Encrypts StepForge's own cloud and publishing sign-ins with DPAPI, or reads them back after a reinstall. |
| `reg.exe` | At startup and when you connect or disconnect an account | Reads and deletes values under `HKCU\Software\StepForge`. |
| `powershell.exe` | Only when you press **Update now** on a Chocolatey install | Asks for administrator approval and runs `choco upgrade stepforge -y` in a visible window. |

Recording doesn't use PowerShell, and nothing is compiled on your PC. Neither
helper uses the network or asks for administrator rights. They run with the
same rights as StepForge, so don't start StepForge as administrator.

The `.exe` installer runs a hidden PowerShell script as administrator only if
you tick the Chocolatey option on its **Updates** page, or pass `/chocolatey` to
a silent install. If Chocolatey is missing, that option downloads and installs
it. Uninstalling a StepForge registered with Chocolatey
runs PowerShell once to unregister it.

## Keyboard

StepForge doesn't install a keyboard hook unless `capture.captureTypedText` is
set to `true` in its settings file. It's `false` by default, and the app has no
switch for it.

## For IT teams

1. Use the [Microsoft Store version](microsoft-store.md), or the `.exe`
   installer for all users. Both install to a folder that standard users can't
   change. The portable version runs from `%TEMP%`, which many policies block.

2. Record what you're approving.

   ```powershell
   $dir = "$env:ProgramFiles\StepForge"
   Get-ChildItem "$dir\StepForge.exe", "$dir\resources\stepforge-*.exe" |
     ForEach-Object { Get-AuthenticodeSignature $_; Get-FileHash $_ } |
     Format-List Path, Status, SignerCertificate, Hash
   ```

3. If you allow-list, allow those three files by publisher when they're signed,
   or by hash when they're not. Don't exclude a whole folder or
   `powershell.exe`.

4. Turn off what you don't need. [Privacy](../PRIVACY.md) lists every network
   connection. Only the startup update check is on by default.

If a policy blocks `stepforge-hook.exe`, StepForge says so and doesn't try
another way to watch clicks. You can still take each step with the capture
shortcut.

The source is in
[`packaging/windows`](https://github.com/Twest2/StepForge/tree/main/packaging/windows).
`npm run build:windows-helpers` builds both helpers with the C# compiler that
comes with Windows.

## If you get an alert

Don't turn off your security software. Send your IT team this page, then
[open an issue](https://github.com/Twest2/StepForge/issues) with:

- the exact name of the alert and the file or command it shows
- how you installed StepForge, and its version from **Settings → About**
- what you were doing when the alert appeared
