> [!CAUTION]
> **Delete this file before merging.** It exists only to test this pull request
> on Windows.

# Test the Windows helpers (#463)

Recording on Windows used to run C# through PowerShell. It now uses
`stepforge-hook.exe` and `stepforge-vault.exe`. This branch was written on
Linux: **the C# has never been compiled or run**, so start with part 1.

Use a personal Windows 10 or 11 PC, 64-bit. **Don't test on a DoD or work PC.**
An unsigned test build there can raise a real security incident, and you need
approval before installing StepForge on one at all.

## Set up

Run these in PowerShell. You need Git and Node 22.12 or later.

```powershell
git clone https://github.com/Twest2/StepForge
cd StepForge
git fetch origin
git checkout feat/463-windows-capture-helper
npm ci
npm run build:windows-helpers
```

The last command must print `Built ...` twice. If it prints `error CS` or
`warning CS`, that's the first thing to fix.

## Rules for the AI agent

- Read `AGENTS.md` first. Do part 1 in order, then help with part 2.
- Use a test library: `$env:STEPFORGE_DATA_DIR = "$env:TEMP\sf-test"`.
- Never turn off, pause or add exclusions to security software, and don't
  change code only to make a detection go away. If something is flagged, stop
  and report the exact alert name, file and command line.
- Don't read, print or delete existing values under `HKCU\Software\StepForge`.
- Ask before anything that needs administrator rights.
- Stop only the processes you started.
- Record each result in the table at the end with the output that proves it.
- Fix what fails, rerun the check, and commit with a one-line title and no AI
  attribution. Don't push unless asked.

## Part 1: what an AI agent can test

### 1. Build and unit tests

- [ ] `npm run build:windows-helpers` succeeds with no warnings.
- [ ] `node --test tests/unit/windows-helpers.test.js` passes, and **the real
  helpers** is not skipped.
- [ ] `npm test` passes.
### 2. Helper files

- [ ] `(Get-Item build\windows\*.exe).VersionInfo | Format-List FileDescription, ProductName, CompanyName, FileVersion`
  shows StepForge's details for both.
- [ ] `build\windows\stepforge-hook.exe active-window` prints four numbers and
  a process ID.
- [ ] `build\windows\stepforge-hook.exe context 200 200` prints `windowTitle`
  and `appName` lines. Decode the base64 and check they match the active window.
- [ ] `build\windows\stepforge-hook.exe` alone prints that it's part of
  StepForge and exits with code 2.

### 3. The hook by hand

```powershell
build\windows\stepforge-hook.exe watch 0
```

- [ ] Type `record` and press Enter: it prints `READY`.
- [ ] Left, right and middle clicks each print `CTX`, `WIN` and `CLICK`, with
  the right position and button. Hovering a button for a second before you
  click it also prints `ELEM`.
- [ ] Pressing keys in another window prints nothing.
- [ ] Type `pause`: clicks print nothing. Type `record`: they print again.
- [ ] Ctrl+Z then Enter ends it, and `Get-Process stepforge-hook` finds nothing.
### 4. No PowerShell while recording

Start this in a second window as administrator, then start the app with
`npm start`, record five clicks in different apps, pause, resume, record two
more and finish:

```powershell
Register-CimIndicationEvent -Query "SELECT * FROM Win32_ProcessStartTrace" -SourceIdentifier sf
# after recording:
Get-Event -SourceIdentifier sf | ForEach-Object { $_.SourceEventArgs.NewEvent } |
  Where-Object ProcessName -match 'powershell|csc|cvtres|conhost|stepforge|reg.exe' |
  Select-Object ProcessName, ProcessID, ParentProcessID
Unregister-Event sf
```

- [ ] StepForge starts no `powershell.exe`, `csc.exe` or `cvtres.exe`. Match
  parent process IDs: your own terminal is PowerShell too.
- [ ] One `stepforge-hook.exe` stays for the whole recording. Note how many
  short ones run besides it.
- [ ] No console window flashes.

### 5. Crash and failure

- [ ] While recording, end StepForge's main process with
  `Stop-Process -Id 1234 -Force`, with its process ID (the parent of
  `stepforge-hook.exe`) for 1234. `stepforge-hook.exe` exits by itself
  within a few seconds.
- [ ] Rename `build\windows\stepforge-hook.exe` and start a recording.
  StepForge shows the message about `stepforge-hook.exe`, the capture shortcut
  still takes a step, and no PowerShell starts. Rename it back.
- [ ] While recording, stop only `stepforge-hook.exe`. StepForge pauses, its
  window comes back and shows the same message.

### 6. Automatic capture tests

- [ ] `$env:STEPFORGE_CLICK_SELFTEST = '1'; npm start` reports no `FAIL`.
  Remove the variable afterwards.
- [ ] `npx electron tests/integration/windows/recording-controls.js` passes.

### 7. Packages

- [ ] `npm run package:windows`, `npm run package:windows:portable` and
  `npm run package:windows:store:test` each write a file to `releases\`.
- [ ] Each package has `resources\stepforge-hook.exe` and
  `resources\stepforge-vault.exe`, and the installer has no
  `resources\elevate.exe`.
- [ ] Signing reaches the helpers. Build once with a throwaway certificate and
  check each `stepforge-*.exe` in the package has a `SignerCertificate`. The
  status isn't `Valid`, because nothing trusts that certificate.

  ```powershell
  $cert = New-SelfSignedCertificate -Type CodeSigningCert -Subject 'CN=StepForge test' -CertStoreLocation Cert:\CurrentUser\My
  $pw = ConvertTo-SecureString 'test' -AsPlainText -Force
  Export-PfxCertificate -Cert $cert -FilePath "$env:TEMP\sf-test.pfx" -Password $pw
  $env:WIN_CSC_LINK = "$env:TEMP\sf-test.pfx"; $env:WIN_CSC_KEY_PASSWORD = 'test'
  npm run package:windows
  Remove-Item Env:WIN_CSC_LINK, Env:WIN_CSC_KEY_PASSWORD, "$env:TEMP\sf-test.pfx"
  Remove-Item "Cert:\CurrentUser\My\$($cert.Thumbprint)"
  ```

- [ ] Rename `build\windows` and run `node scripts/package-windows.js`. It must
  fail with "stepforge-hook.exe is missing". Rename it back.

- [ ] The Store package runs. Turn on Developer Mode in Windows settings, then
  register the unsigned test package:

  ```powershell
  Copy-Item releases\*.appx "$env:TEMP\sf-store.zip"
  Expand-Archive "$env:TEMP\sf-store.zip" "$env:TEMP\sf-store"
  Add-AppxPackage -Register "$env:TEMP\sf-store\AppxManifest.xml"
  ```

  Open **StepForge** from the Start menu. Record ten clicks, pause and resume,
  then connect a cloud account and restart the app. Clicks become steps, the
  account stays connected, and no PowerShell starts. Then remove it:

  ```powershell
  Get-AppxPackage StepForge.BuildCheck | Remove-AppxPackage
  Remove-Item "$env:TEMP\sf-store*" -Recurse
  ```

### 8. Security scan

- [ ] Scan the results with the PC's own antivirus. For Defender:

  ```powershell
  Start-MpScan -ScanType CustomScan -ScanPath "$PWD\releases"
  Start-MpScan -ScanType CustomScan -ScanPath "$PWD\build\windows"
  Get-MpThreatDetection | Sort-Object InitialDetectionTime -Descending | Select-Object -First 5
  ```

- [ ] Ask before uploading anything to VirusTotal. Uploads are shared with
  security vendors and can't be taken back.

## Part 2: what needs a person

### 9. Recording quality

- [ ] Set `capture.clickDebounceMs` to `0` in the settings file, or StepForge
  skips clicks less than 200 ms apart. Record ten fast clicks across a browser, File Explorer, Settings and
  Office. There is one step per click, the marker is on the click, and each
  screenshot shows the screen before the click took effect.
- [ ] Step titles name the button or link you clicked, and the app.
- [ ] **Window** mode crops to the clicked window, including the first click
  into another app, and clicks in a menu or dropdown.
- [ ] **Region** mode records only clicks inside the region.
- [ ] Clicking a password field gives the title "Password" and never its
  contents.
- [ ] With two monitors at different scaling, such as 100% and 150%, markers
  and window crops are right on both.
- [ ] Right after **Start recording** and after a resume, the first click is
  recorded.
- [ ] The recording bar shows during recording and never appears in a
  screenshot. Clicking it doesn't add a step.
- [ ] **Hide cursor** on and off both work.
- [ ] On battery with power saver on, 20 clicks give 20 steps.

### 10. Keyboard

- [ ] Press Ctrl+T, type a word, then click. The step is named from the click,
  and the guide's files contain neither the word nor "Ctrl+T" unless they were
  on screen.
- [ ] Add `"captureTypedText": true` under `capture` in the settings file and
  restart. Nothing changes: the setting no longer exists.
- [ ] The capture and pause shortcuts still work.

### 11. Sign-ins

Use a packaged build: checkouts don't back up sign-ins.

- [ ] Install the current release, connect a cloud account, then install this
  build over it. You're still signed in.
- [ ] A backup made by v1.8.7 can still be read. Use a spare Windows account,
  because this removes its saved sign-in. Install v1.8.7, connect Google Drive
  and close StepForge. Delete `google-drive.credentials` from the library's
  `settings` folder, install this build and open it. Google Drive is still
  connected. Repeat with Notion or another publishing service.
- [ ] Disconnect and connect again. No PowerShell starts and there's no alert.

### 12. Installer and updates

- [ ] Install the new `.exe` over a running StepForge. After about 10 seconds it
  asks you to close StepForge and press **Retry**. It never closes StepForge
  itself. Try it for one user and for all users.
- [ ] Do the same while a portable StepForge runs. The portable copy stays open
  and keeps its guides.
- [ ] Watch for PowerShell while this build installs over itself. There is
  none. Installing over v1.8.7 or older still starts it once, because the old
  version's uninstaller runs.
- [ ] The installer has no **Updates** page, and nothing mentions Chocolatey.
- [ ] Silent install works for one user and for all users.
- [ ] Silent install and uninstall with StepForge running stop with exit code 2
  after about 10 seconds, and StepForge keeps working.
- [ ] Uninstall asks you to close StepForge if it's running, then works. Without
  Chocolatey there's no extra administrator prompt.
- [ ] With a Chocolatey install, uninstall from **Apps & Features**. A visible
  `choco.exe` window opens after you approve it, and `choco list` no longer shows
  StepForge. Repeat and decline the prompt: StepForge still uninstalls.
- [ ] With a Chocolatey install older than the latest release, **Check for
  updates** shows `choco upgrade stepforge -y`. **Copy** copies it, and nothing
  opens. Close StepForge and run it in an administrator PowerShell: it updates.
- [ ] The portable `.exe` records, and its temporary folder is gone after you
  close it.

### 13. Bitdefender

- [ ] With Bitdefender at its default settings, install StepForge, record a
  guide with ten clicks, and connect a cloud account. Write down any alert's
  exact name.
- [ ] Compare with v1.8.7 on the same PC, so you know what changed.

### 14. Before a DoD or other managed PC

Passing these tests doesn't approve StepForge for any managed PC.

- [ ] The release is signed. The v1.8.7 `.exe` isn't. The release workflow
  signs only when `WIN_CSC_LINK` and `WIN_CSC_KEY_PASSWORD` are set.
- [ ] `Get-AuthenticodeSignature` says `Valid` for `StepForge.exe` and both
  helpers.
- [ ] Your ISSM, ISSO or IT team approved it in writing. Give them
  `docs/windows/security-software.md`.

## Results

Windows 11 Home 10.0.26300, Microsoft Defender with real-time protection on,
Node 24.16, commit 8b2f36a plus the fixes noted below, 2026-12-19.

| Check | Pass, fail or skipped | Windows build, antivirus and notes |
| --- | --- | --- |
| 1. Build and unit tests | Pass | Both helpers build with no warnings. Real helpers test passes; its vault part is CI only and passed in CI. `npm test`: 1,826 pass, 22 skipped, 0 fail. It needs `sh` on PATH, or `publishers.test.js` fails. |
| 2. Helper files | Pass | Details, `active-window`, `context` and exit code 2 are as expected. |
| 3. The hook by hand | Pass | Left, right and middle clicks, hover `ELEM`, pause and record. Typing printed nothing. A password field gave "Password". 10 of 10 fast clicks. Exited 11 ms after stdin closed. |
| 4. No PowerShell while recording | Pass | No `powershell`, `csc` or `cvtres`, and no console window. 13 clicks in two recordings: one `watch` helper per recording, kept through a pause, and 10 short ones. Checked by polling processes every 10 ms, not with the administrator trace, and in one test window, not five apps. |
| 5. Crash and failure | Pass | Helper exits 163 ms after StepForge is killed. Missing helper: message shown, shortcut takes a step, no PowerShell. Helper killed: pauses, window comes back, same message. |
| 6. Automatic capture tests | Pass after a fix | `recording-controls.js` failed on and off, on `main` too: another app could come in front of the test's backdrop. The backdrop now stays on top. With another app focused, it passed 3 of 3 runs. |
| 7. Packages | Pass after two fixes | All three packages build and contain both helpers, and a test certificate signs them. Fixed: the portable build still had `elevate.exe`, and a failed build, such as one with a missing helper, ended with exit code 0. |
| 7. Store package runs | Skipped | It would open the real library and sign-in backup on this PC. |
| 8. Security scan | Pass | Defender: nothing found in `releases` or `build\windows`. Nothing uploaded to VirusTotal. |
| 9. Recording quality | Partly tested | 7 of 7 clicks, markers exact, every screenshot from before its click. Window and Region modes work. Clicking an item in a classic dropdown list crops to the list only (300x59), as on `main`. Not tested: real apps, markers on a second monitor, power saver, Hide cursor. |
| 10. Keyboard | Partly tested | A typed word and Ctrl+T are not in the guide. The capture shortcut works. |
| 12. Portable build | Pass | Records without PowerShell, and its temporary folder is gone afterwards. |
| 11, rest of 12, 13, 14 | Not tested | Need a person, a spare account, an administrator, Chocolatey or Bitdefender. |
