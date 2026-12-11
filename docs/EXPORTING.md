# Exporting

Every format StepForge exports to, the options that matter, and how to keep
a set of guides looking the same. To publish straight to a site instead of
saving a file, see [Share with GitHub Pages](GITHUB_PAGES.md) or
[Publish to other sites](PUBLISHING.md).

## Export a guide

1. Open the guide and choose **Export**.
2. Pick a format and set its options. The right side previews the whole guide
   as it will look, including Word pages and PowerPoint slides.
3. Choose **Export** and pick where to save. **Open in its own app** opens
   the real file.

Anything unfinished, such as a step with no title or a placeholder with no
value, is listed at the top of the dialog. Click it to fix it, or export
anyway.

## Formats

| Format | Best for |
| --- | --- |
| **PDF** | Emailing or printing. Page sizes A3, A4, A5, US Letter, US Legal and Tabloid, portrait or landscape. |
| **DOCX** | Editing further in Word or Google Docs. A4, portrait or landscape. |
| **PPTX** | Training sessions. One slide per step. |
| **Markdown** | Git repos, READMEs and docs sites |
| **HTML** | One web page. *Rich* adds a contents sidebar and done-checkboxes. |
| **Confluence** (beta) | Confluence's Word importer. [Publishing](CONFLUENCE.md) is usually better. |
| **Wiki.js** | Uploading to Wiki.js by hand. [Publishing](WIKIJS.md) is usually better. |
| **GIF** | A short animated walkthrough |
| **Image bundle** | Numbered, annotated PNGs |
| **JSON** | Feeding guides into your own tools |

**Share → Copy to clipboard** copies the whole guide, screenshots included,
for pasting into an email, Teams, Slack, Google Docs, Word or Notion.
Screenshots are scaled to 800 pixels wide and checked for private details
first.

### Markdown

Set **Write for** under *Compatibility* to match where the file will live:

| Write for | Callouts become |
| --- | --- |
| **Standard Markdown** | Styled HTML |
| **GitHub** | GitHub alerts (`> [!NOTE]`) |
| **Obsidian** | Obsidian callouts, with step links Obsidian can follow |
| **Azure DevOps wiki** | Styled HTML, with images sized the way Azure DevOps expects |
| **MkDocs** | `!!!` admonitions, title in front matter |
| **Docusaurus** | `:::` admonitions, front matter, MDX-safe text |

Standard Markdown, Azure DevOps and Wiki.js show screenshots at most 800
pixels wide. Change **Maximum screenshot width**, or set it to 0 for full
size.

A pipe inside a table cell (typed as `\|` in the editor) stays in that cell
in Markdown exports.

### PowerPoint

Each step gets a slide with its number, title, text, callouts and code, laid
out so nothing overlaps. Text that doesn't fit carries on to a "(continued)"
slide.

- **Screenshot position** puts the screenshot right, left or below the text,
  or across the whole slide with the text in the speaker notes.
  **Automatic** picks beside or below, whichever shows it larger.
- **Add speaker notes** copies each step's full text into its slide's notes.

## Templates

Each format has options such as page size, margins, table of contents and
screenshot size. Save the ones you like as a template so every guide exports
the same way. Share a template with teammates as a `.sfglt` file.

## Branding

A brand profile puts your logo, colors, fonts, cover, header and footer on
every export. Set one up in **Settings → Branding → Manage**. See
[Branding](BRANDING.md).

## Other languages

PDF exports handle any language using fonts already on your computer, and the
text stays searchable.

> [!NOTE]
> On Linux, Chinese, Japanese and Korean need a TrueType font, or those
> characters show as `?`. Arabic and Hebrew appear, but aren't joined or
> ordered right to left yet.

```bash
sudo apt install fonts-wqy-zenhei     # Ubuntu
sudo dnf install wqy-zenhei-fonts     # Fedora
```

Files are named after the guide in its own language, such as `重置密码.pdf`.

## Accessibility

Screenshots in HTML, Word, PowerPoint, Markdown and Confluence exports get
alt text from the step title, such as "Screenshot for step 3: Click Save".
PDFs aren't tagged for screen readers.
