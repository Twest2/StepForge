# Brand your exported guides

A **brand profile** puts your company's look on everything you export: your
logo and banner, colors, fonts, a cover style, header and footer text, and
extra CSS for web pages. Set it up once and every guide uses it.

## Start from a built-in theme

StepForge comes with ready-made themes, so a guide can look finished without
making a profile first. Open **Settings → Branding** and pick one under
**Built-in themes** in the **Active brand profile** list:

| Theme | Looks like |
| --- | --- |
| **Slate** | Quiet grays for internal docs, centered screenshots with a thin border |
| **Ocean** | A blue band across the cover, with blue accents |
| **Forest** | Green accents and a centered cover |
| **Sunset** | A warm orange band across the cover |
| **Compact** | Each screenshot beside its text, for shorter PDF and Word documents |
| **Midnight** | Purple accents; HTML pages follow the reader's dark mode |
| **Classic** | Serif headings and a centered cover, made for printing |

Themes can't be changed. To make one your own, choose **Customize** next to
the list (or in **Manage**). That opens the profile editor with the theme's
settings; add your logo, change colors, and save. The copy is an ordinary
profile you can edit, share and delete, and it becomes the active one.

## Make a brand profile

1. Open **Settings → Branding** and choose **Manage**.
2. Choose **New profile** and fill in what you need. Everything except the
   name is optional:
   - **Profile name**: what the **Active brand profile** list shows.
   - **Company logo** and **Banner**: PNG, JPG or SVG, up to 10 MB each. The
     banner is a wide image across the top of covers and web pages.
   - **Brand colors**: **Primary** (title bars, step numbers, headings and
     accent lines), **Accent** (links and highlights) and **Text** (body text).
     Once the profile has a logo, **Pick from logo** sets all three from the
     logo's own colors, and **Undo** puts yours back. Primary is the logo's
     main color. Accent and Text are darkened if needed so they're easy to
     read on white.
   - **Fonts**: one for headings and one for body text. Type any font name or
     pick a suggestion. **Upload font** adds a font file (WOFF2, WOFF, TTF or
     OTF) that HTML exports carry with them, so the page looks right on
     computers that don't have the font.
   - **Cover style**: **Standard**, **Centered**, or **Brand color band**
     (the title on a block of your primary color).
   - **Contents**: where the table of contents goes in PDF and Word exports.
     **On the cover when it fits** (the default) puts it under the title;
     **On its own page** always gives it a page of its own.
   - **HTML color scheme**: **Always light**, or **Follow light or dark
     mode** to let web pages switch to dark colors when the reader's computer
     is in dark mode.
   - **Header text**, **Logo in page header**, **Footer text** and **Page
     numbers**. Header and footer text can use placeholders, such as
     `© [[Year]] Acme Corp`.
   - **Watermark screenshots with the logo**, with its corner and opacity.
   - **PowerPoint**: background pictures for the title slide and the other
     slides, where the logo goes on slides, and where screenshots go. See
     [PowerPoint](#powerpoint).
   - **Annotation colors**: turn on **Use your own annotation colors** to
     pick colors for **Shapes** (including the click marker), **Number
     badges** and **Tooltips**. New annotations start in these colors;
     ones already drawn keep theirs. Highlights stay yellow.
   - **Advanced CSS**: see [below](#advanced-css).
3. Choose **Preview** at the bottom to see a sample guide with your changes,
   then **Save**.
4. Back in **Settings → Branding**, pick the profile under **Active brand
   profile**.

**Design preview** in Settings → Branding exports a short sample guide with the
chosen profile, in the format you pick, and opens it.

In the **Export** dialog, the **Branding** row uses the active profile. You can
pick another profile, or **No branding**, for one export. Accent and caption
colors in the export options start at the profile's colors. A color you change
there, or one saved in an export template, takes their place.

## Where branding appears

| Export | What it gets |
| --- | --- |
| HTML (simple and rich) | Logo, banner, header text, colors, fonts (uploaded font files are built in), cover style, footer text, [screenshot options](#screenshots) and your [Advanced CSS](#advanced-css) |
| GitHub Pages | Everything the HTML exports get |
| PDF | Logo and banner on the cover in its style, colors, the closest built-in fonts, a header (logo and text) and footer (text and "Page 2 of 9") on every page after the cover, and [screenshot options](#screenshots) |
| Word | Normal and Heading styles in your fonts and colors, logo and banner on the cover, a header and footer with page numbers on every page after the cover, and [screenshot options](#screenshots) |
| PowerPoint | A theme with your colors and fonts, a title slide in your cover style, and the logo, footer text and slide numbers on every slide after it, plus the [PowerPoint options](#powerpoint): slide backgrounds, logo position and screenshot position. **Border around screenshots** sets the screenshot border color |
| Wiki.js, Confluence | Logo, banner, header and footer text. Publishing uploads the images too |
| Markdown | Logo, banner, header and footer text, and the color of the accent line |
| GIF, image bundle | Logo on the GIF title card, your colors, and the logo as a watermark if you turn it on |
| JSON | Nothing. JSON keeps the raw guide data |
| The editor | An annotation's **Fill** list offers the profile's colors. With **Use your own annotation colors** on, it offers those too, and new shapes, number badges, tooltips and click markers start in them |

A few things to know:

- **PDF** can't carry your font files, so it uses the closest of its built-in
  fonts: Helvetica for sans-serif fonts, Times for serif fonts such as Georgia,
  and Courier for monospaced ones.
- **Word and PowerPoint** use your fonts by name. People who open the file
  need those fonts installed; otherwise Office substitutes another.
- **PowerPoint** uses theme colors and fonts, so **Design → Variants** in
  PowerPoint can still change them later.
- A watermark picked in the Export dialog (image bundle) replaces the
  profile's.
- On the **Brand color band** cover, a logo that wouldn't show up on your
  primary color (a dark wordmark on a dark band, say) sits on a white card,
  in every export that has a cover: PDF, Word, HTML, GIF and PowerPoint.

## Screenshots

The **Screenshots** card sets how PDF, Word and HTML exports (and GitHub
Pages) place each step's screenshot. Every option starts at what exports
always did.

- **Alignment**: **Left**, **Center** or **Right**. It moves screenshots and
  flowcharts that are narrower than the page, such as a tall screenshot in a
  PDF or one smaller than the **Screenshot width** in Word.
- **Border around screenshots**: a thin line in the **Border color** around
  each screenshot. HTML pages always draw a light border; this sets its color.
- **Step layout**: **Stacked** puts the screenshot under the step's text.
  **Side by side** puts the screenshot on the left and the description on the
  right (55% and 45% of the width). Callouts keep their place: one placed
  after the description sits under it, one placed before the image sits above
  the screenshot. Steps without a description or a screenshot stay stacked.
  HTML pages go back to one column on narrow screens.

## Advanced CSS

Advanced CSS styles the **HTML exports and GitHub Pages** only. Everything else
ignores it.

It's added after StepForge's own styles, so your rules win when they target
the same thing. The **Custom CSS** option in the Export dialog (or a saved
HTML template) is added after the profile's CSS, which makes it handy for a
one-off change to a single export.

Type CSS in the box or choose **Load .css file**. Use **Preview** in the
profile editor to check it before saving.

### Write CSS with AI

If you use AI on your own computer through Ollama
([setup](getting_started_with_ai.md)), the Advanced CSS card also has
**Write with AI**. It's there only when **Settings → AI → Enable AI** is on
and Ollama has the model you chose.

1. Choose **Write with AI** and describe the change, for example "square
   step numbers, and step titles in the primary color".
2. Choose **Write CSS** (or press Ctrl+Enter). The model is given your brand
   colors and fonts, the CSS you already have, and the
   [variables](#variables-you-can-use) and [selectors](#what-you-can-style)
   below.
3. Read what it wrote. **Add to CSS** adds it to the end of the box, under a
   comment with your request. **Try again** asks for another version, and
   **Discard** drops it.
4. Choose **Preview** to check the result before you save. Small models can
   get CSS wrong.

Your request goes only to your Ollama. StepForge removes `@import` rules and
web addresses from what the model writes, so the page still never reaches
the internet.

### Variables you can use

| Variable | What it is |
| --- | --- |
| `--brand-primary`, `--brand-accent`, `--brand-text` | The profile's three colors |
| `--on-primary` | Black or white, whichever reads better on the primary color |
| `--accent`, `--accent-rgb` | The accent the page uses for step numbers, rules and the Contents highlight: the primary color, unless the Export dialog changed it. `--accent-rgb` is `r, g, b` for `rgba(var(--accent-rgb), .2)` |
| `--link` | Link color (the brand accent) |
| `--text`, `--muted`, `--bg`, `--soft`, `--border` | Body text, secondary text, page background, panel background, lines |
| `--info`, `--success`, `--warn`, `--error` | Note, Tip, Warning and Important callout colors; each has a `-bg` partner such as `--warn-bg` |
| `--code-bg`, `--code-fg` | Code blocks when the code theme is Plain |
| `--font-body`, `--font-heading` | Font lists for body text and headings |

Change a variable in a `:root` rule, for example
`:root { --link: #0B6E4F; }`. The exception is `--accent`: it's set on the
page itself, so change the profile's **Primary** color instead.

### What you can style

Both HTML exports are built the same way. The rich one adds a contents sidebar
with a progress bar, done toggles and a screenshot viewer.

| Selector | What it is |
| --- | --- |
| `.page` (`.page.rich` in the rich export) | The page's column. The rich one is a grid of `nav.toc` and `.content` |
| `.doc-header` | The top of the page; also `.cover-standard`, `.cover-centered` or `.cover-band` |
| `.brand-banner`, `.brand-bar`, `.brand-logo`, `.brand-tagline` | Banner image, the row with the logo and header text, the logo, the header text |
| `.doc-header .rule`, `.doc-header h1`, `.lede`, `.meta` | The accent line above the title, the guide title, its description, the line with the step count and author |
| `nav.contents` (simple), `nav.toc` (rich) | The contents list; entries are `.toc-list li.d0` (top level) to `li.d3`, each `a` holding `.num` and `.label` |
| `.toc-list a.active`, `.toc-list a.done` | Rich: the step being read, and finished steps |
| `.progress`, `.progress .bar`, `.progress .fill` | Rich: the "2 of 5 done" bar |
| `section.step` | One step; also `.depth-1` to `.depth-3` for substeps, `.skipped`, and `.done` once ticked (rich). Its `id` is `step-3`, or `step-3-1` for a substep |
| `.step-head`, `.step-num`, `.step-head h2` | The step's title row, its number badge, its title |
| `.pill` | The "Skipped" label |
| `.done-toggle` | Rich: the Done checkbox |
| `.step-body`, `.desc` | Everything under the title, and the step's description |
| `figure.shot img` | Screenshots |
| `aside.callout` | Notes and tips: `.callout-info` (Note), `.callout-success` (Tip), `.callout-warn` (Warning), `.callout-error` (Important), with `.callout-title` and `.callout-body` |
| `pre.code`, `.code-block`, `.copy-code` | Code blocks, their wrapper, and the copy button |
| `.table-wrap table`, `th`, `td` | Tables |
| `.doc-footer` | The footer line at the end |
| `.lightbox` | Rich: the full-size screenshot viewer |

### Examples

Color step titles with the primary color:

```css
.step-head h2 { color: var(--brand-primary); }
```

Square step numbers instead of round ones:

```css
.step-num { border-radius: 4px; }
```

A larger logo (the default limit is 64 px tall and 260 px wide):

```css
.brand-logo { max-height: 96px; max-width: 360px; }
```

A wider page:

```css
.page { max-width: 1040px; }
.page.rich { max-width: 1360px; }
```

Slightly smaller text:

```css
body { font-size: 15px; }
```

Screenshots without a frame or shadow:

```css
.shot img { border: 0; border-radius: 0; box-shadow: none; }
```

Your own colors for warnings (the callouts and the Skipped label):

```css
:root { --warn: #9A3412; --warn-bg: #FFF7ED; }
```

A plain band cover with square corners:

```css
.doc-header.cover-band { border-radius: 0; }
```

Hide the progress bar in the rich export and the footer line in both:

```css
.progress, .doc-footer { display: none; }
```

Leave the banner off printed copies:

```css
@media print { .brand-banner { display: none; } }
```

With **Follow light or dark mode**, change something only in dark mode:

```css
@media (prefers-color-scheme: dark) {
  .step-head h2 { color: var(--brand-accent); }
}
```

### Good to know

- **Fonts:** prefer **Upload font** to `@import`ing a web font. An uploaded
  font travels inside the page. `@import` and `url(https://…)` make the page
  download from that site every time someone opens it, which needs a
  connection and tells that site the page was viewed. StepForge's own exports
  never reach the internet.
- **No scripts:** CSS is all this box takes. Text that would end the
  `<style>` element early is neutralized, so it can't add markup or scripts to
  the page.
- **Limit:** 200,000 characters.

## PowerPoint

The **PowerPoint** card sets how slide decks look. Every option is optional.

- **Title slide background**: a picture behind the first slide, stretched to
  fill it, so 1920 × 1080 (or any 16:9 size) fits best. It replaces the
  primary color of the **Brand color band** cover. The title and details turn
  white on a dark picture and your **Text** color on a light one. On a busy
  picture with light and dark areas under the title, they sit on a
  see-through panel. A logo that wouldn't show up on the picture sits on a
  white card.
- **Slide background**: a picture behind every other slide, such as a
  letterhead strip or a light pattern. It's the slide master's background, so
  **Format Background** in PowerPoint shows it. Slides with it leave off the
  thin accent bar along the top. Keep it light: step text and screenshots sit
  on top of it. Without a title slide background, the title slide uses this
  one too, unless the cover is a color band.
- **Logo on slides**: **Top right** (the default), **Top left**, **Bottom
  right**, **Bottom left**, or **Title slide only**. A logo at the bottom
  shares the row with the footer text and slide number, which move over to
  make room. At the top left, the step titles start below it.
- **Screenshot position**: where each step's screenshot goes.
  **Automatic** puts it beside long text and under short text, whichever
  shows it larger. **Right of the text**, **Left of the text** and **Below
  the text** always do that. **Whole slide, text in speaker notes** fills the
  slide with the screenshot. The Export dialog's **Screenshot position** can
  change it for one export.

JPG pictures go into the deck as JPG, so photos stay small.

## Let an AI agent set up your brand

AI agents such as Claude Code and Codex ([setup](getting_started_with_ai.md#claude-or-codex)) can make and
change brand profiles too. This is **off by default**, separately from guide
access. To allow it, turn on **Settings → AI → Let AI agents edit your
guides** and **Let AI agents edit brand profiles**.

Then ask your agent, for example:

> Make a StepForge brand profile called "Acme" from the logo at
> C:\Brand\acme.svg. Pick colors that match the logo, use Georgia for
> headings, put "© Acme Corp. Internal use only." in the footer, and make it
> the active profile.

An agent can:

- list and read your profiles, and see the logo
- make a profile and change any of its settings, including Advanced CSS
- add a logo, banner, slide background or font file from your computer,
  checked exactly like a file you upload
- choose the active profile

It can't delete a profile. If StepForge is closed when an agent adds an SVG
or JPG image, exports other than HTML pick it up once StepForge is next open.

## Share a profile

In **Manage**, **Share** saves a profile as a `.sfbrand` file with its logo,
banner and font files. Teammates add it with **Import .sfbrand**. Every image
and font in it is checked again as if it were uploaded, and SVG images are
cleaned of scripts, links and anything else that isn't drawing.

## Where profiles are kept

Profiles live in your data folder under `settings/branding/` (see
**Settings → About → Data folder**). Logos, banners and fonts are kept beside
them. An upload that no profile uses any more is deleted after a day.

With [cloud sync](CLOUD_ACCOUNTS.md#settings-that-sync) on, your profiles, their
files and the active profile follow you to every computer that syncs.
