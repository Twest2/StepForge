# Privacy

**Short version:** StepForge keeps your guides on your computer. It has no
accounts and collects no analytics. It only goes online when you use one of
these optional features:

- syncing with Google Drive, OneDrive, Dropbox or Nextcloud
- sharing a guide on GitHub Pages or GitLab Pages, or publishing it to
  Confluence, Wiki.js, Notion, SharePoint, BookStack or Zendesk
- AI, if you point it at a server on another computer
- checking GitHub for a newer version when StepForge starts (turn it off in
  **Settings → About**), or when you press **Check for updates**

If you connect an AI agent such as Claude or Codex, that agent sends what it
reads to its AI provider.

## What StepForge never does

- No telemetry, analytics, or crash reporting.
- No license checks or "phoning home" beyond the update check.
- No uploads, except by the optional features listed above.
- No downloading code or components while it runs.

## What StepForge stores on your computer

When you capture a step, StepForge saves the following in your
[data folder](#where-your-data-lives) to build the step and suggest its title:

| Item | Why |
| --- | --- |
| The screenshot | It's the step. |
| The text you clicked, read with on-device OCR (not when you click in a text field) | To title the step, e.g. *Click Save*. OCR runs locally with the bundled Tesseract engine. |
| The active window's title and application name | Context for the title. |
| The clicked element's accessibility label and role (Windows) | A more precise title. |

On Windows, the screenshot of each click passes through a temporary file in
your temp folder (`stepforge-shots-…`) on its way into the step. StepForge
deletes it right after reading it, deletes the folder when recording stops
(or, after a crash, when you next record),
and takes these screenshots only while recording is running, not while it's
paused.

### Settings files

[Exporting your settings](IT_ADMINS.md) saves the ones you choose in a file
wherever you pick. Nothing is uploaded. Your AI API key is left out unless you
include it; it's then plain text in that file. Imported locks are kept in
`settings/settings-locks.json`, without the key.

An administrator can also put `settings-managed.json` in your `settings` folder.
StepForge reads it at every start and uses its settings instead of yours. If it
holds an API key, the key stays plain text in that file.

### The review and star popup

After your first export or publish, StepForge asks once whether you'd like to
leave a Store review or a GitHub star. **Maybe later** asks one last time on the
fourth, and **No thanks** ends it. The buttons stay in **Settings → About**.
StepForge keeps the count and your answer in its settings on this computer and
sends neither anywhere.

### Your keyboard is never recorded

StepForge doesn't record the keys you press, including shortcuts. Windows,
macOS and Linux tell it when you press its own capture and pause shortcuts.
Steps are named from what you click, and you can type your own title. Text
that's on screen can still appear in a screenshot or a suggested title.

On Linux with X11, the system tool that reports clicks (`xinput`) reports key
presses too. StepForge throws those away without saving them.

Version 1.8.7 and earlier could save shortcuts, and typed text if you turned
that on. Guides from those versions keep what they saved, but StepForge no
longer uses it or shares it with AI or agents.

> [!TIP]
> Screenshots show whatever was on screen. Use the **Blur** tool to hide
> anything sensitive before you share a guide.

## Finding private details

**Find private details** and the check before publishing or copying a guide
to the clipboard read your screenshots with the same built-in text recognition
StepForge uses for step titles. It runs entirely on your computer and sends nothing anywhere. It
doesn't keep the text it reads. For a blur you mark "not private", it keeps
only a one-way fingerprint (a SHA-256 hash), so it won't be suggested again.
The words you list under **Settings → Privacy** are stored in StepForge's
settings on this computer.

## Checking for updates

When it starts, and when you press **Settings → About → Check for updates**,
StepForge asks GitHub whether a newer version has been released. If one has,
**Update available** appears next to StepForge at the top left. To stop the
check at startup, turn off **Check for updates automatically** in
**Settings → About**. StepForge sends a single request to GitHub containing
only its version number (as the browser-style "User-Agent"); GitHub sees your
IP address as with any website visit. Microsoft Store installs ask Microsoft
instead (see below). See the
[GitHub Privacy Statement](https://docs.github.com/site-policy/privacy-policies/github-general-privacy-statement).

If you update with Chocolatey, it downloads the new version from the StepForge
package feed and its configured sources. StepForge shows the command but
doesn't run it.

If you installed StepForge from the Microsoft Store, the Store downloads and
installs updates, under the
[Microsoft Privacy Statement](https://privacy.microsoft.com/privacystatement),
as it does for every Store app. To check for updates, StepForge asks the
Store's public catalog (`displaycatalog.mp.microsoft.com`) which version of
StepForge it has, so **Update available** only appears once the Store can
install it. That request contains StepForge's Store ID and its version number
(as the "User-Agent"); Microsoft sees your IP address. Only when the Store has
a newer version does StepForge also ask GitHub for that version's release
notes. **Open Microsoft Store** opens StepForge's page in the Store app.

The Ubuntu `.deb` and Fedora `.rpm` add the StepForge APT or DNF repository
(`packages.twestbrook.com`) to your system's software sources, as installing
from the repository does. That traffic comes from your package manager, not
StepForge: your system downloads the repository's package list whenever it
refreshes software sources (`apt update` / `dnf upgrade`, or the desktop's
software updater on its usual schedule), and the server sees your IP address
and the package manager's version. Uninstalling StepForge removes the
repository again; see the [Ubuntu](linux/apt.md#uninstall) or
[Fedora](linux/dnf.md#uninstall) guide.

## Optional AI

AI descriptions are **off by default**. When you enable them
([setup guide](getting_started_with_ai.md)):

- StepForge sends the step's text and capture details, and for image-capable
  models the screenshot, to the server you configure: [Ollama](https://ollama.com)
  (by default on your own computer, `127.0.0.1`) or an OpenAI-compatible server.
- If that server is on another computer, your screenshots and text go to it,
  and StepForge can't control what it does with them. Only use a server you trust.
- Screenshots are sent with your blurs filled in, so the model never sees
  what you hid, and the text read near a click is left out for steps that
  have blurs.
- Screenshots can be left out entirely by turning off **Settings → AI → Let
  the model see screenshots**.
- Every request has a timeout and is cancelled when you close the guide.
- **Test connection** on an OpenAI-compatible server sends a short test
  message and asks the server for its list of models. Neither includes any
  guide content.

## Optional AI agents

Agent access is **off by default**. When you turn on **Settings → AI → Let AI
agents edit your guides** and connect an agent such as Claude Code or Codex
([setup guide](getting_started_with_ai.md#claude-or-codex)):

- The agent starts StepForge with `--mcp`. StepForge then reads and writes your
  library for that agent, on your computer. StepForge itself sends nothing over
  the network.
- **The agent sends what it reads to its own AI provider**, such as Anthropic
  or OpenAI, under that provider's terms. That includes guide and step text
  and, unless you turn off **Agents can see screenshots**, the screenshots.
- For each step, agents also get the app, window and tab title, the name of
  what you clicked, and where and how you clicked it. For password fields,
  they don't get the tab title.
  Window and tab titles, and the step titles StepForge suggests, can contain a
  search you typed or text from the screen.
- Screenshots are shared with your blurs filled in. Agents never get StepForge's
  record of what you typed, field values, or the text it read from the screen.
- Agents can rewrite text, add placeholders, draw annotations, create guides
  and steps, reorder steps, replace or remove screenshots, delete steps,
  blocks and annotations, and move guides to the Trash. StepForge snapshots a
  guide before an agent's first change to it, and again if you edit it in
  between, and keeps those snapshots in the guide's folder. Agents can't change
  or delete placeholders, or delete blurs.
- To use a PNG file as a screenshot, an agent names it by its full path, and
  StepForge copies it into the guide. StepForge reads no other file outside
  your library for an agent, apart from brand files (below).
- With **Let AI agents edit brand profiles** on (it's off by default), agents
  can also read and change brand profiles, see the logo, and add an image or
  font file they name on your computer to a profile. They can't delete a
  profile.
- Turning agent access off takes effect at the agent's next request.

## Optional Google Drive sync

Drive sync is **off by default**. When you sign in
([how it works](CLOUD_ACCOUNTS.md)):

- Sign-in happens in your browser on Google's site. StepForge never sees your
  password.
- StepForge requests one permission, `drive.appdata`, which only covers the
  files it creates in its own hidden folder in your Drive. It can't see your
  other Drive files.
- **Your whole library is uploaded**: screenshots, text, annotations,
  placeholders, and the capture details listed above, along with your global
  placeholders, brand profiles (with their logos, banners and fonts), interface
  language, and configured Capture and Pause/resume keyboard shortcuts, and
  your library folders (their names, which folder is inside which, and which
  folder each guide is in). It goes to that private folder in *your* Google
  Drive, not to StepForge or anyone else. The rest of Settings isn't uploaded.
  Screenshots are stored once and shared between versions, labelled with a
  fingerprint (SHA-256 hash) of their contents so each is only uploaded once.
- StepForge also reads your Google account's email address, profile photo, and
  Drive storage usage to show which account is connected and how much space
  it's using.
- Data travels over HTTPS. It isn't additionally encrypted by StepForge.
- To combine edits made on different computers, StepForge keeps the text of
  each synced guide as it was last synced, with screenshot fingerprints but no
  screenshots, in the `cloud` folder of your [data folder](#where-your-data-lives),
  and the synced settings the same way, without their logos, banners or fonts.
  Before it combines unsynced edits, it saves your version as one of the
  guide's local backups.
- Your Google token is stored encrypted with your operating system's
  credential storage.
- **Test connection** uploads, downloads, and deletes a small random file; it
  never uploads a guide.
- Turning sync off stops transfers. **Disconnect** also removes the saved
  sign-in. Neither deletes guides from your computer or from Drive. Deleting a
  synced guide removes its versions from Drive and moves it to the Trash on
  your other computers; one recovery copy stays in Drive until you delete it
  under **Recently deleted**.
- To remove everything StepForge stored in Drive, revoke its access in your
  [Google Account](https://myaccount.google.com/connections), then in Google
  Drive open **Settings → Manage apps**, find StepForge, and choose
  **Delete hidden app data**.
- StepForge's use of information received from Google APIs adheres to the
  [Google API Services User Data Policy](https://developers.google.com/terms/api-services-user-data-policy),
  including the Limited Use requirements.

## Optional OneDrive, Dropbox and Nextcloud sync

These work like Google Drive sync above: off by default, your whole library
and the same settings are uploaded to *your* account and nowhere else, screenshots are stored once
by SHA-256 fingerprint, and sign-in details are stored encrypted with your
operating system's credential storage. StepForge syncs with one service at a
time. [How it works](CLOUD_ACCOUNTS.md).

- **OneDrive:** you sign in on Microsoft's site. StepForge asks for
  `Files.ReadWrite.AppFolder`, which only covers its own `Apps/StepForge`
  folder, plus your name and email address (`User.Read`) to show which account
  is connected, and storage usage.
- **Dropbox:** you sign in on Dropbox's site. StepForge is an "App folder" app,
  so it can only use `Apps/StepForge`. It reads your name, email address and
  storage usage.
- **Nextcloud:** you log in on your own server's page and it gives StepForge an
  app password. **Other WebDAV servers:** you enter a user name and password,
  which StepForge only sends over HTTPS unless the server is on your own
  network. Everything goes to the server you entered and nowhere else.

## Optional GitHub Pages sharing

Sharing is **off by default**. When you connect GitHub
([how it works](GITHUB_PAGES.md)):

- Sign-in happens on GitHub's website with a short code. StepForge never sees
  your GitHub password. To save typing, StepForge copies that one-time code
  to your clipboard when you choose **Sign in with GitHub**.
- StepForge acts through its GitHub App, which can only reach the
  repositories **you install it on**, with access to their contents, Pages
  settings, and workflows. It can't see or change your other repositories.
- StepForge reads your GitHub username and the list of repositories the App is
  installed on.
- **Only guides you publish are uploaded**, one at a time, when you choose
  **Publish**. A published guide contains its visible steps, screenshots with
  annotations, and text, the same as an Interactive HTML export. It's stored
  in *your* repository, not with StepForge.
- **A published guide is public.** Anyone with its link can open it, and
  anyone who browses a public repository can find it. Published pages ask
  search engines not to index them, but that isn't access control.
- The repository also holds a list of shared guides (titles, StepForge guide
  IDs, and publish and expiry times), a placeholder page, a clean-up
  workflow, and, in a new empty repository, a README. If you use an existing
  repository, nothing else in it is changed.
- Guides are removed when they expire by that workflow, which runs on GitHub,
  or by StepForge. Removing a guide rewrites the site branch so the guide
  doesn't stay in its history, but copies may remain in caches, archives, or
  with anyone who saved the page.
- While connected, StepForge contacts GitHub shortly after it starts to remove
  expired guides.
- After you publish, StepForge checks the new link on your GitHub Pages site
  (a request for the page's headers, not its content) every few seconds for up
  to a few minutes, so it can tell you when the link works.
- Data travels over HTTPS. Your GitHub token is stored encrypted with your
  operating system's credential storage.
- **Disconnect** removes the saved sign-in but leaves shared guides online
  until they expire. To revoke access fully, revoke StepForge under
  [GitHub → Settings → Applications](https://github.com/settings/apps/authorizations),
  and uninstall it from your repository. See the
  [GitHub Privacy Statement](https://docs.github.com/site-policy/privacy-policies/github-general-privacy-statement).

## Optional Confluence publishing

Confluence publishing is **off until you connect a site** ([how it works](CONFLUENCE.md)).

- StepForge only talks to the Confluence site you enter. Requests never follow
  redirects, so a token can't be sent anywhere else.
- Your API token or personal access token is stored encrypted with your
  operating system's credential storage. With **Sign in with your browser**,
  the site's cookies are kept in a StepForge browser session used only for
  Confluence.
- When you publish, the guide's text and its screenshots (with private details
  blurred, see above) are sent to the space you choose. Nothing is sent until
  you choose **Publish**.
- To notice edits made in Confluence, StepForge saves each published page's
  address and version number on this computer. When you publish again, it
  asks the site who last edited the page; the name is shown, not saved.
- A smart card is used through your operating system; StepForge never sees
  your PIN or private key. It remembers which certificate you chose for each
  site.
- **Disconnect** removes the saved sign-in and the Confluence cookies. Pages
  you published stay in Confluence.

## Optional Wiki.js publishing

Wiki.js publishing is **off until you connect a wiki** ([how it works](WIKIJS.md)).

- StepForge only talks to the Wiki.js site you enter. Requests never follow
  redirects, so an access token, password or API key can't be sent anywhere else, and no
  cookies are kept.
- Your access token, password or API key is stored encrypted with your
  operating system's credential storage. With a password, the short-lived sign-in token Wiki.js
  sends back is only kept in memory, except with two-step verification: then
  the sign-in token is stored encrypted alongside the password, so you don't
  need a new code from your authenticator app each time. StepForge never
  stores the codes or your authenticator's secret.
- When you publish, the guide's text and its screenshots (with private details
  blurred, see above) are sent to the page path you choose. Nothing is sent
  until you choose **Publish**. New pages are saved **not published** unless
  you change that in the dialog or in **Settings → Accounts → Publishing → Wiki.js**, so
  only people who can edit pages on the wiki can open them.
- To notice edits made on the wiki, StepForge saves each published page's
  address, how it was published (visibility, publishing period and tags) and
  the time Wiki.js last saved it on this computer. When you
  publish again, it asks the wiki who last edited the page; the name is
  shown, not saved.
- **Sign out** removes the saved access token, password or API key. Pages you
  published stay on the wiki.

## Optional Notion, SharePoint, BookStack, GitLab Pages and Zendesk publishing

Each is **off until you connect it** in **Settings → Accounts → Publishing**
([how they work](PUBLISHING.md)).

- StepForge only talks to that service: `api.notion.com`, Microsoft Graph
  and Microsoft's sign-in page, the BookStack or GitLab address you enter, or
  your `<subdomain>.zendesk.com`. Requests never follow redirects and no
  cookies are kept.
- The integration secret, token or Microsoft sign-in is stored encrypted with
  your operating system's credential storage, with a backup in your OS user's
  keyring so an update or reinstall doesn't lose it.
- When you publish, the guide's text and its screenshots (with private details
  blurred, see above) are sent. Nothing is sent until you choose **Publish**.
  GitLab Pages guides are public to anyone with their unguessable link, for
  the 1, 7 or 30 days you choose; the project's files and history are
  members-only, and an hourly rebuild takes expired guides down even while
  StepForge is closed. Zendesk articles start as
  drafts.
- So publishing again updates the same page, StepForge saves each page's id,
  address and title on this computer.
- **Disconnect** removes the saved sign-in. Pages you published stay where
  they are.

## Bundled components

Besides the Electron desktop runtime, StepForge includes the Tesseract OCR
engine and its English language data. All text recognition happens on your
computer.

## Where your data lives

| System | Location |
| --- | --- |
| Windows | `%USERPROFILE%\StepForge` (`C:\Users\<you>\StepForge`) |
| macOS | `~/StepForge` |
| Linux | `~/.local/share/stepforge` (or `$XDG_DATA_HOME/stepforge`) |

You can move your library under **Settings → General → Guide storage**, or
override the location with the `STEPFORGE_DATA_DIR` environment variable.
Uninstalling StepForge leaves this folder in place. Delete it to remove all of
your guides and settings. A Microsoft Store install also keeps a few
computer-specific settings, such as cloud sign-ins, in its app data, which
Windows deletes when you uninstall it.

Older Windows versions kept the library in `%APPDATA%\stepforge`. A new
version copies it to `%USERPROFILE%\StepForge` on its first start, checks the
copy, and keeps the old folder as a backup until you delete it yourself.

The [portable Windows version](windows/portable.md) keeps its library,
settings, sign-ins and Chromium profile in the temporary folder it unpacks to
(`%TEMP%\ns<number>.tmp\app\portable-data`). The portable launcher deletes
that folder when StepForge closes, so only the guides you exported stay on the
computer.
It doesn't check for updates, doesn't back up sign-ins to the Windows registry,
and doesn't read or change an installed StepForge's library.

**Keep the library out of folders that OneDrive, Dropbox, Google Drive or
Nextcloud sync,** such as a Documents folder that OneDrive backs up. Those apps
upload everything in their folders, screenshots included, whether or not you
turned on StepForge's sync. Guide storage warns you when the library, or a
folder you're moving it to, is in one. To find those folders, StepForge reads
the sync apps' own settings on your computer: OneDrive's environment variables,
Dropbox's `info.json`, Nextcloud's `nextcloud.cfg`, and the Linux OneDrive
client's `config`. Google Drive is recognized by its **My Drive** folder name.
Nothing is sent anywhere. To keep guides in step across computers, use
StepForge's own sync instead.

## Questions

Email `tyler@stepforge.dev` with any privacy question.
