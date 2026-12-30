# StepForge for IT admins

Set up StepForge for many people: deploy settings and branding with a file, lock settings, and keep guides on a network share. This works on Windows, macOS and Linux.

> [!WARNING]
> If you include an API key in a settings export file, it is stored as plain text. Anyone who can open the file can use it. It is highly recommended that you do not include an API key in your settings export, but you're allowed to do it if you wish.

## Deploy settings

1. Set up StepForge on your own computer the way you want it.
2. Open **Settings → General → Import and export settings** and choose **Export**.
3. Set each setting you want to manage to **Included** or **Locked**, and the rest to **Left out**. Then save the file.
4. Rename the file to `settings-managed.json`.
5. Optional: to deploy a brand, export it in **Settings → Branding** and rename it to `settings-managed.sfbrand`.
6. Copy the files to each person's `settings` folder:

   | System | Folder |
   | --- | --- |
   | Windows | `%USERPROFILE%\StepForge\settings` |
   | macOS | `~/StepForge/settings` |
   | Linux | `~/.local/share/stepforge/settings` (or `$XDG_DATA_HOME/stepforge/settings`) |
   | With `STEPFORGE_DATA_DIR` set | The `settings` folder inside that folder |
   | Guides moved in **Settings → General → Guide storage** | The `settings` folder inside the folder shown there |

7. Restart StepForge. Managed settings are greyed out and say "Managed by your organization".

Everything in `settings-managed.json` is enforced, both **Included** and **Locked**. People keep their own choice for anything that isn't in the file, and importing another file doesn't override it.

People can edit files in their own folder, so this isn't tamper-proof. Redeploy the file regularly, or make it read-only for them.

### Change or remove settings

Replace the file, for example with a new AI endpoint or model. StepForge uses it the next time it starts.

Delete `settings-managed.json` to give people their own settings back. An API key in the file goes with it.

A new or changed `settings-managed.sfbrand` updates the same brand profile and makes it the active one. People can still pick another brand. Deleting the file keeps the profile.

### Windows Group Policy

1. Put `settings-managed.json` on a share that your users can read.
2. In the policy, open **User Configuration → Preferences → Windows Settings → Files** and add a file:
   - Action: **Replace**
   - Source: `\\company.net\share\settings-managed.json`
   - Destination: `%USERPROFILE%\StepForge\settings\settings-managed.json`
3. On the **Common** tab, turn on **Run in logged-on user's security context**.

If you're upgrading from a version that kept guides in `%APPDATA%\stepforge`, have people open the new version once before you deploy the file. StepForge only moves the old guides to an empty folder.

## Keep guides on a network share

`STEPFORGE_DATA_DIR` sets the folder that holds a person's guides and settings. Give each person their own folder that they can write to.

Setting it doesn't move existing guides. Copy the contents of the old StepForge folder to the new one first, with StepForge closed.

### Windows

1. In the policy, open **User Configuration → Preferences → Windows Settings → Environment** and add a user variable:
   - Name: `STEPFORGE_DATA_DIR`
   - Value: `\\company.net\dfs\%LogonUser%\stepforge`
2. Sign out and back in.

Use `%LogonUser%`. `%username%` can turn into `SYSTEM`.

### macOS

Mount the share at login, then save this as `/Library/LaunchAgents/com.company.stepforge-data.plist`, with your own path:

```xml
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key><string>com.company.stepforge-data</string>
  <key>RunAtLoad</key><true/>
  <key>ProgramArguments</key>
  <array>
    <string>/bin/sh</string>
    <string>-c</string>
    <string>launchctl setenv STEPFORGE_DATA_DIR "/Volumes/guides/$(id -un)/stepforge"</string>
  </array>
</dict>
</plist>
```

Sign out and back in.

### Linux

Mount the share, then run this with your own path:

```bash
echo 'export STEPFORGE_DATA_DIR="/mnt/guides/$(id -un)/stepforge"' | sudo tee /etc/profile.d/stepforge.sh
```

Sign out and back in.

### Check it

**Settings → General → Guide storage** shows the folder and "Set by STEPFORGE_DATA_DIR for this session."

## Import a file by hand

People can also import an exported file themselves, under **Settings → General → Import and export settings → Import**. StepForge shows what changes first.

| Choice in the export | What happens on import |
| --- | --- |
| Included | The setting is applied, and people can change it later. |
| Locked | The setting is applied, and people can't change it. |
| Left out | Nothing changes. |

Another import replaces all the earlier locks. To remove every lock, import a file with nothing locked. If the earlier file locked an API key and the new one has none, StepForge removes that key.

An imported API key is saved encrypted. Delete the settings file afterwards.

## What a settings file can't hold

Account sign-ins, the guide storage folder, window sizes and recent folders.

## Troubleshooting

If managed settings don't show up, import the same file by hand to see what's wrong. StepForge ignores the whole file if one value isn't valid. The file is JSON with one setting per line, and you can delete a line to leave that setting out. The last setting can't end with a comma.
