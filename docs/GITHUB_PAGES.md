# Share guides on the web with GitHub Pages

Publish a guide as a web page for 1, 7 or 30 days and send someone the link.
The page is hosted free by [GitHub Pages](https://pages.github.com) in a
repository you own. StepForge has no server and never hosts your guides.

> [!WARNING]
> **Shared guides are public.** Anyone with the link can open one, and anyone
> who looks at your repository can find it. StepForge blurs the private
> details it finds before publishing ([how](GETTING_STARTED.md#find-private-details)),
> but it can miss some. Check every screenshot first. Removing a guide takes
> it down, but someone may already have saved a copy.

You need a free GitHub account.

## Setup (one time)

Open **Settings → Accounts → Publishing → GitHub**. The panel has a button
for each step and ticks it off when done.

1. **Sign in to GitHub.** Choose **Sign in with GitHub**. StepForge copies a
   one-time code and opens `github.com/login/device`. Paste the code and
   approve. You never type your GitHub password into StepForge.
2. **Make a repository for shared guides.** Choose **Create a repository**.
   GitHub opens with `stepforge-guides` filled in. Keep it **Public** and
   select **Create repository**.
3. **Install StepForge on it.** Choose **Install StepForge on GitHub**, pick
   **Only select repositories**, select `stepforge-guides`, and **Install**.
   StepForge asks for that repository's contents, Pages and workflows only.
4. **Use it.** Back in StepForge, pick the repository and choose **Use this
   repository**.

StepForge then adds a short `README.md` (if the repository is empty), adds a
clean-up workflow `.github/workflows/stepforge-expire.yml`, creates a
`gh-pages` branch, and turns on GitHub Pages. The **Your site** card shows the
address and whether everything is on. If a step didn't finish, it says what to
do and has **Check again**.

### Use an existing repository

You can use a repository that already has other work in it. StepForge shows
what it will add and waits for you to confirm:

- `.github/workflows/stepforge-expire.yml` on the default branch
- a `gh-pages` branch with GitHub Pages turned on

Nothing else changes. StepForge refuses a repository that already publishes
a Pages site, or has a `gh-pages` branch it didn't create, because it would
replace that site.

> [!NOTE]
> The GitHub App can technically change any file in a repository it's
> installed on. It only touches the two things above, but a separate
> repository keeps your other work out of reach.

## Publish a guide

1. Open the guide and choose **Share → Publish to GitHub Pages**.
2. Pick **1 day**, **7 days** or **30 days**.
3. Tick **I understand this guide will be public on the internet** and choose
   **Publish**.
4. Choose **Copy link** and send it.

You can copy the link straight away. GitHub usually puts the page online
within a minute: the dialog shows **Going live**, then **Live**. You can close
the window while it publishes.

Readers get the interactive HTML page: all visible steps, a contents sidebar,
and a checklist they can tick off in their browser.

To pick the page's look, publish from **Export** instead: choose **HTML** or
**Interactive HTML**, set your options, turn on **Publish on the web**, and
choose **Export and publish**. The file is saved even if publishing fails.

### Update, extend or remove

| To | Do this |
| --- | --- |
| Update the page | **Publish again**. Same link, and the timer restarts. |
| Keep it up longer | **Extend** in **Settings → Accounts → Publishing → GitHub → Shared guides**. Only the date changes; edits aren't uploaded. |
| Take it down now | **Remove from the web** in the publish dialog, or **Remove** in **Shared guides**. Gone within a few minutes. |

**Shared guides** lists everything online with its removal date. Guides you've
changed since sharing are marked **Edited since you shared it**.

## How expiry works

An expired guide is removed by whichever comes first: the clean-up workflow
in your repository (about every six hours, even with StepForge closed), or
StepForge itself shortly after it starts. A guide can stay up a few hours
past its date.

GitHub pauses scheduled workflows in repositories with no activity for 60
days. Every publish counts as activity, so this won't affect you, but if the
workflow ever shows as disabled in **Actions**, select **Enable workflow**.

## What's in the repository

StepForge rewrites the `gh-pages` branch as a single commit every time, so
removed guides don't linger in history. Don't put your own files there.

| Path | What it is |
| --- | --- |
| `index.html` | A placeholder. It never lists your guides. |
| `g/<random id>/index.html` | One shared guide. The random id makes the link hard to guess. |
| `_stepforge.json` | The list of guides and expiry dates. Not published. |

Pages ask search engines not to index them. That keeps them out of search
results, but **anyone with the link can still open the page**.

## Use your own domain

Set a custom domain such as `guides.example.com` in the repository's
**Settings → Pages → Custom domain**, as GitHub describes in
[Configuring a custom domain](https://docs.github.com/en/pages/configuring-a-custom-domain-for-your-github-pages-site).
StepForge picks it up the next time you publish or open the GitHub settings,
and uses it for every link, including guides already shared. Old `github.io`
links redirect.

Turn on **Enforce HTTPS** in the Pages settings once GitHub offers it.

## Private repositories

GitHub Pages sites are public even from a private repository, and the free
plan can't publish Pages from one. Use a public repository unless you have a
paid plan and a reason.

## Disconnect

**Disconnect** signs this computer out. **Shared guides stay online until
they expire**, so remove them first if you want them gone now.

To revoke access fully, revoke StepForge under
[GitHub → Settings → Applications](https://github.com/settings/apps/authorizations),
or uninstall the app from the repository. To switch repositories, use
**Advanced → Change repository**.

## Troubleshooting

| Problem | Fix |
| --- | --- |
| Lost the sign-in code | **Copy code**, **Open GitHub again**, or **Get a new code**. Codes last 15 minutes. |
| "Your GitHub sign-in has expired or was revoked" | **Sign in again**. Your repository and shared guides are untouched. |
| "isn't connected to a StepForge GitHub App" | You're running from source. Install an official release, or see the [maintainer guide](cloud_accounts_init_setup/GITHUB_PAGES_RELEASE.md#signing-in-from-a-development-checkout). |
| "already publishes a GitHub Pages site" / "has a gh-pages branch that StepForge didn't create" | Use a new repository. |
| Setup keeps waiting for StepForge to be installed | Install it on the repository on GitHub, then **Check again**. |
| "StepForge can't change *owner/repo*" | In the repository, **Settings → GitHub Apps → Configure** StepForge, select the repository and accept every permission. |
| **GitHub Pages off** | Repository **Settings → Pages**: **Deploy from a branch**, `gh-pages`, `/ (root)`, save. Then **Check again**. |
| **Removed only while StepForge is open** | Accept the **Workflows** permission for StepForge on GitHub, then **Check again**. |
| The link shows 404 | GitHub is still publishing. Wait a few minutes. If it never appears, check **Actions** for a failed "pages build and deployment" run. |

See the [privacy policy](PRIVACY.md#optional-github-pages-sharing) for what
is sent to GitHub.

---

*Maintainers: see [GitHub App release configuration](cloud_accounts_init_setup/GITHUB_PAGES_RELEASE.md).*
