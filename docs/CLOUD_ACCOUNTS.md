# Sync your guides between computers

Sync keeps your library the same on every computer you use, through Google
Drive, OneDrive, Dropbox, or Nextcloud and other WebDAV servers. It's off by
default, and StepForge works fully offline without it.

> [!IMPORTANT]
> Update StepForge on **every** computer that syncs with the same account.
> Older versions can't read what newer ones upload and show a sync error for
> those guides.

## Setup

1. Open **Settings → Accounts → Syncing** and choose your service.
2. Sign in. For Nextcloud or WebDAV, type your server's address first
   ([details](#nextcloud-and-other-webdav-servers)).
3. Allow StepForge in the browser. StepForge comes back, shows the account,
   and starts syncing.
4. On each other computer, install StepForge and sign in to the **same**
   account.

If the browser doesn't open, choose **Open it again** or **copy the sign-in
link** under the sign-in button.

| Service | Sign in | Where files go |
| --- | --- | --- |
| [Google Drive](#google-drive) | Google, in your browser | A hidden app folder only StepForge can see |
| [OneDrive](#onedrive-and-dropbox) | Microsoft (personal, work or school), in your browser | `Apps/StepForge` |
| [Dropbox](#onedrive-and-dropbox) | Dropbox, in your browser | `Apps/StepForge` |
| [Nextcloud or WebDAV](#nextcloud-and-other-webdav-servers) | Nextcloud's login page, or a user name and app password | A `StepForge` folder |

StepForge only gets access to its own folder, never the rest of your account.

> [!NOTE]
> On Linux, sign-ins are kept in your desktop keyring (GNOME Keyring,
> KWallet, KeePassXC). If sign-in says it needs a credential store, install
> and unlock one, then restart StepForge.

## Everyday use

There's nothing to do. A guide uploads a few seconds after you save it, and
StepForge checks for changes from your other computers about every 30
seconds.

The **sync indicator** in the top bar shows what's happening, with a live
counter while a guide transfers (**Drive: ↓ 3.2 MB / 12.0 MB**). Click it to
open sync settings. Before you switch computers, wait until it says up to
date.

- **Sync now** syncs immediately.
- **Auto-sync** pauses and resumes syncing on this computer.
- To keep one guide off the cloud, open it, choose **More → Guide
  information**, and turn off **Include this guide in cloud sync**.

## How changes are combined

- **Edits on two computers are merged.** Changes to different steps,
  different parts of a step, or different annotations all survive. This isn't
  live co-editing.
- **The same thing changed on both** (say, one step's title): the newest
  change wins. The older local version is saved as a *before-sync-merge*
  snapshot in **More → Backups & snapshots**.
- **Open guides aren't interrupted.** Updates wait until you close the guide
  and stop recording.
- **Deleting a guide deletes it everywhere.** Other computers move it to their
  Trash, and a recovery copy stays in the cloud under
  [Recently deleted](#manage-whats-stored).
- **Offline is fine.** Sync catches up when you're back.
- **Folders sync too.** Deleting a folder never deletes its guides; they move
  to the top of the library.

### Settings that sync

- Global placeholders (**Settings → Placeholders**)
- Brand profiles, their files, and which one is active
- Interface language
- Recording shortcuts (**Settings → Capture → Hotkeys**)

Everything else, such as AI and guide storage, stays per computer. Changes
from another computer wait while **Settings** is open.

### One account at a time

Signing in to a different service switches this computer to it. Your guides
upload to the new service, nothing is deleted from the old one, and your
other computers keep using the old one until you switch them too.

## Manage what's stored

Your service's page in **Settings → Accounts → Syncing** shows what StepForge
stores there:

| Option | What it does |
| --- | --- |
| **Storage** | Space used by latest versions, previous versions and deleted-guide copies |
| **Free up space** | Deletes all previous versions. Latest versions are always kept. Can't be undone. |
| **Guides in …** | Every stored guide. **Versions** restores one of the last two versions, **Download** brings a cloud-only guide to this computer, **Delete from …** removes all its cloud versions. |
| **Recently deleted** | One recovery copy of each deleted guide, to restore or delete for good |

Each guide keeps its latest version plus up to two previous ones. Each
version only stores what changed, so fixing a typo uploads kilobytes, not the
whole guide.

### Make this computer the source of truth

If your computers have drifted and you want this one to win, open **Advanced**
and choose **Replace … with this computer**. StepForge deletes everything it
stored with your service, uploads this computer's guides and settings, and
tells your other computers to match. **Auto-sync** must be on.

> [!WARNING]
> This can't be undone. Check this computer has everything you want to keep.

## Limits

- Up to **1 GB** per guide and **256 MB** per file.
- The first sync of a guide uploads all of it; later syncs only send changes.

## Service details

### Google Drive

Files go in a hidden area of your Drive reserved for StepForge, so they don't
show in your file list. To remove everything, revoke StepForge under
[Google third-party connections](https://myaccount.google.com/connections),
then in Google Drive open **Settings → Manage apps → StepForge → Delete hidden
app data**.

### OneDrive and Dropbox

StepForge only gets `Apps/StepForge`. Leave the files there as they are.

- **OneDrive:** remove StepForge under **Privacy → Apps and services** in your
  Microsoft account, then delete `Apps/StepForge`.
- **Dropbox:** remove StepForge under **Settings → Connected apps**, then
  delete `Apps/StepForge`.

### Nextcloud and other WebDAV servers

Type your server's address, such as `cloud.example.com`, and choose **Sign
in**.

- **Nextcloud** opens its login page and gives StepForge its own app password.
  Revoke it any time in Nextcloud under **Settings → Security**. Two-factor
  sign-in works.
- **Other WebDAV servers** (ownCloud, NAS devices) ask for a user name and
  password. Use the WebDAV folder's address, such as
  `https://nas.example.com/webdav/`, and an app password if the server has
  them.

Passwords only go over `https://`, except to servers on your own network
(`192.168.1.20`, `nas.local`). Leave the `parts` and `objects` folders inside
`StepForge` alone.

## Disconnect

**Disconnect** stops syncing on this computer and removes the saved sign-in.
Your guides stay on this computer and in the cloud. To remove StepForge's
access completely, see your service above.

## Privacy and security

- Google, Microsoft, Dropbox and Nextcloud sign-ins happen on their own site,
  so StepForge never sees your password.
- Sign-ins are encrypted with your operating system's credential store.
- Guides travel over HTTPS but aren't encrypted again by StepForge. Treat them
  like any other file in that account.
- On Windows, StepForge also keeps a DPAPI-encrypted copy of each sign-in
  under `HKEY_CURRENT_USER\Software\StepForge`, so an update doesn't sign you
  out. `stepforge-vault.exe` does this, and some security software may report
  it as [DPAPI activity](windows/security-software.md). Disconnecting removes it.

The [privacy policy](PRIVACY.md#optional-google-drive-sync) lists exactly what
is sent, and the [security overview](SECURITY.md) explains how it's
protected.

## Troubleshooting

| Problem | Fix |
| --- | --- |
| Google sign-in finishes but Drive access wasn't granted | Sign in again and leave the Google Drive permission ticked. |
| "sign-in is unavailable in this build" | You're on a development build. Install an official release. |
| Sign-in needs a credential store (Linux) | Install and unlock GNOME Keyring or KWallet, then restart StepForge. |
| The indicator says *needs attention* | Open your service in **Settings → Accounts → Syncing** to see the error. For sign-in problems, choose **Sign in again**. |
| A guide from another computer hasn't arrived | Check that computer finished syncing, close the guide here, then **Sync now**. |
| Settings sync shows an error | Another computer has a newer StepForge. Update this one. |
| Storage is full | **Free up space**, or clear space in your account. |
| Not sure StepForge can reach your account | **Advanced → Test connection** uploads, downloads and deletes a small test file. It never uploads a guide. |

---

*Maintainers: see [Google sign-in](cloud_accounts_init_setup/GOOGLE_DRIVE_RELEASE.md)
and [OneDrive and Dropbox sign-in](cloud_accounts_init_setup/CLOUD_ACCOUNTS_RELEASE.md)
release configuration.*
