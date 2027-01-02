'use strict';

// Export → Markdown → Compatibility → "Write for": GitHub, Azure DevOps,
// MkDocs and Docusaurus output, and templates saved with the old switches.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const { buildRenderAst } = require('../../core/renderast');
const { exportWikiJs } = require('../../exporters/wikijs');
const { exportMarkdown, OPTION_INFO, markdownTarget } = require('../../exporters/markdown');
const { mdxSafe } = require('../../exporters/markdown-guide');
const markdownDescription = require('../../core/markdown-description');
const { sanitizeHtml } = require('../../core/sanitize');
const { TemplateManager } = require('../../core/templates');
const { buildFixtureGuide } = require('./fixture-guide');
const { makeTmpDir, rmrf } = require('./helpers');

function exportAs(t, options) {
  const root = makeTmpDir('mdtarget');
  t.after(() => rmrf(root));
  const { store, guide } = buildFixtureGuide(path.join(root, 'data'));
  const ast = buildRenderAst(store, guide.guideId);
  const outDir = path.join(root, 'out');
  const { file } = exportMarkdown(ast, outDir, options);
  return { md: fs.readFileSync(file, 'utf8'), outDir };
}

test('Write for: a dropdown of the five targets, Standard Markdown by default', () => {
  assert.deepEqual(OPTION_INFO.target.choices.map((c) => c.value), ['standard', 'github', 'obsidian', 'azure', 'mkdocs', 'docusaurus']);
  assert.equal(OPTION_INFO.target.group, 'Compatibility');
  // The width only shows where it's written: Standard and Azure DevOps.
  assert.equal(OPTION_INFO.imageMaxWidth.dependsOn, 'target');
  assert.deepEqual(OPTION_INFO.imageMaxWidth.dependsOnValue, ['standard', 'azure']);
  assert.equal(OPTION_INFO.githubAlerts, undefined);
  assert.equal(OPTION_INFO.azureWiki, undefined);
});

test('Standard Markdown is unchanged: styled HTML callouts and an accent bar, no front matter', (t) => {
  const { md } = exportAs(t, {});
  assert.ok(md.startsWith('# Configure AcmeSync backups\n'));
  assert.ok(md.includes('<div class="sf-callout sf-callout-warning"'));
  assert.ok(md.includes('<div style="height:4px;'));
});

test('GitHub writes alerts, also for options saved as githubAlerts', (t) => {
  for (const options of [{ target: 'github' }, { githubAlerts: true }]) {
    const { md } = exportAs(t, options);
    assert.ok(!md.includes('<div'), 'no styled HTML');
    assert.ok(md.includes('> [!WARNING]\n> **Access**  \n> Admins only.'));
  }
});

test('Obsidian writes the alerts Obsidian shows as callouts, with screenshots beside the note', (t) => {
  const { md } = exportAs(t, { target: 'obsidian' });
  assert.ok(!md.includes('<div'), 'no styled HTML');
  assert.ok(md.includes('> [!WARNING]\n> **Access**\n> Admins only.'));
  assert.match(md, /!\[[^\]]*\]\(steps-[^)]+\.png\)/);
});

test('Obsidian writes Important as a purple example callout titled Important, not [!IMPORTANT] (a Tip there)', (t) => {
  const root = makeTmpDir('mdobsidiancallout');
  t.after(() => rmrf(root));
  const { store, guide } = buildFixtureGuide(path.join(root, 'data'));
  const ast = buildRenderAst(store, guide.guideId);
  ast.steps[0].blocks.push({ kind: 'text', level: 'error', title: 'Back up first', descriptionHtml: '<p>It overwrites.</p>' });
  const { file } = exportMarkdown(ast, path.join(root, 'out'), { target: 'obsidian' });
  const md = fs.readFileSync(file, 'utf8');
  assert.ok(md.includes('> [!example] Important\n> **Back up first**\n> It overwrites.'));
  assert.ok(!md.includes('[!IMPORTANT]'));
  assert.ok(md.includes('> [!WARNING]\n> **Access**'), 'other callouts unchanged');
  // GitHub keeps its own Important alert.
  const gh = exportMarkdown(ast, path.join(root, 'gh'), { target: 'github' });
  assert.ok(fs.readFileSync(gh.file, 'utf8').includes('> [!IMPORTANT]\n> **Back up first**'));
});

test('Obsidian links steps by heading text, with no <a id> anchors', (t) => {
  const root = makeTmpDir('mdobsidian');
  t.after(() => rmrf(root));
  const { store, guide } = buildFixtureGuide(path.join(root, 'data'));
  const ast = buildRenderAst(store, guide.guideId);
  const [first, , last] = ast.steps;
  last.title = 'Save: [all] | done';
  first.descriptionMarkdown = `See [Step \\[3\\]](step:${last.stepId}) and [docs](#other).`;
  const { file } = exportMarkdown(ast, path.join(root, 'out'), { target: 'obsidian', toc: true });
  const md = fs.readFileSync(file, 'utf8');
  assert.ok(!md.includes('<a id='), 'no HTML anchors');
  assert.doesNotMatch(md, /\]\(#step-/, 'no Markdown step links');
  assert.ok(md.includes('- [[#1. Open AcmeSync settings|1. Open AcmeSync settings]]'), 'contents entry');
  assert.ok(md.includes('## 2. Save: [all] | done'), 'heading keeps its title');
  assert.ok(md.includes('- [[#2. Save all done|2. Save: all  done]]'), 'contents entry with [ ] | in the title');
  assert.ok(md.includes('See [[#2. Save all done|Step 3]] and [docs](#other).'), 'description link, other links untouched');
});

test('Other targets write contents entries with the step title as typed, except a tag, which a page would hide', (t) => {
  const root = makeTmpDir('mdcontents');
  t.after(() => rmrf(root));
  const { store, guide } = buildFixtureGuide(path.join(root, 'data'));
  const ast = buildRenderAst(store, guide.guideId);
  const title = 'Run `npm` in my_dir <here> | #1';
  ast.steps[0].title = title;
  const entry = `- [1. ${title.replace('<', '&lt;')}](#step-1)`;
  for (const target of ['standard', 'github', 'azure', 'mkdocs', 'docusaurus']) {
    const { file } = exportMarkdown(ast, path.join(root, target), { target });
    const md = fs.readFileSync(file, 'utf8');
    assert.ok(md.includes(entry), target);
    assert.ok(md.includes(`## 1. ${title.replace('<', '&lt;')}`), `${target} heading`);
  }
  const wiki = exportWikiJs(ast, path.join(root, 'wiki'), { toc: true });
  assert.ok(fs.readFileSync(wiki.file, 'utf8').includes(entry), 'wikijs');
});

test('A title with an unmatched bracket still links in every Markdown export', (t) => {
  const root = makeTmpDir('mdbrackets');
  t.after(() => rmrf(root));
  const { store, guide } = buildFixtureGuide(path.join(root, 'data'));
  const ast = buildRenderAst(store, guide.guideId);
  const cases = [
    ['Press ] to zoom', 'Press \\] to zoom'],
    ['Press [ to zoom', 'Press \\[ to zoom'],
    ['[OK] then ]', '[OK] then \\]'],
    ['Type `a]` [', 'Type `a]` \\['],
    ['Press [OK] \\] now', 'Press [OK] \\] now'],
  ];
  for (const [title, written] of cases) {
    ast.steps[0].title = title;
    for (const target of ['standard', 'github', 'azure', 'mkdocs', 'docusaurus']) {
      const { file } = exportMarkdown(ast, path.join(root, target), { target });
      assert.ok(fs.readFileSync(file, 'utf8').includes(`- [1. ${written}](#step-1)`), `${target}: ${title}`);
    }
    const wiki = exportWikiJs(ast, path.join(root, 'wiki'), { toc: true });
    assert.ok(fs.readFileSync(wiki.file, 'utf8').includes(`- [1. ${written}](#step-1)`), `wikijs: ${title}`);
  }
});

test('Azure DevOps sizes screenshots with =WIDTHx, never wider than they are, 0 for their own size', (t) => {
  // The fixture's screenshots are 320px wide.
  assert.match(exportAs(t, { target: 'azure', imageMaxWidth: 200 }).md, /!\[[^\]]*\]\(steps-[^)]+\.png =200x\)/);
  assert.match(exportAs(t, { azureWiki: true, imageMaxWidth: 150 }).md, / =150x\)/);
  assert.doesNotMatch(exportAs(t, { target: 'azure' }).md, / =\d+x\)/, '800 by default, wider than the screenshots');
  assert.doesNotMatch(exportAs(t, { target: 'azure', imageMaxWidth: 0 }).md, / =\d+x\)/);
  // Other targets ignore a leftover width.
  assert.doesNotMatch(exportAs(t, { target: 'mkdocs', imageMaxWidth: 200 }).md, / =\d+x\)|<img src="steps-/);
});

test('Standard Markdown caps wide screenshots with <img width>', (t) => {
  assert.match(exportAs(t, { imageMaxWidth: 200 }).md, /<img src="steps-[^"]+\.png" alt="[^"]*" width="200">/);
  assert.match(exportAs(t, {}).md, /!\[[^\]]*\]\(steps-[^)]+\.png\)/);
});

test('Wiki.js caps wide screenshots with =WIDTHx', (t) => {
  const root = makeTmpDir('mdwikiwidth');
  t.after(() => rmrf(root));
  const { store, guide } = buildFixtureGuide(path.join(root, 'data'));
  const ast = buildRenderAst(store, guide.guideId);
  const md = (options) => fs.readFileSync(exportWikiJs(ast, path.join(root, 'out'), options).file, 'utf8');
  assert.match(md({ imageMaxWidth: 200 }), /!\[[^\]]*\]\(steps-[^)]+\.png =200x\)/);
  assert.doesNotMatch(md({}), / =\d+x\)/);
});

test('MkDocs: title front matter and !!! admonitions with an indented body', (t) => {
  const { md } = exportAs(t, { target: 'mkdocs' });
  assert.ok(md.startsWith('---\ntitle: "Configure AcmeSync backups"\n---\n\n# Configure AcmeSync backups\n'));
  assert.ok(md.includes('!!! warning "Access"\n    Admins only.\n'), md);
  assert.ok(!md.includes('<div'), 'no styled HTML');
  assert.ok(md.includes('```'), 'code blocks stay fenced');
});

test('Docusaurus: front matter, ::: admonitions, ./ image links, no HTML that MDX rejects', (t) => {
  const { md } = exportAs(t, { target: 'docusaurus' });
  assert.ok(md.startsWith('---\ntitle: "Configure AcmeSync backups"\n---\n'));
  assert.ok(md.includes(':::warning[Access]\n\nAdmins only.\n\n:::'), md);
  assert.match(md, /!\[[^\]]*\]\(\.\/steps-[^)]+\.png\)/);
  assert.ok(!md.includes('<div'));
  assert.ok(!/<img|style="/.test(md), 'no <img> or style strings');
  // Only the step anchors remain as tags.
  for (const tag of md.match(/<[a-z][^>]*>/g) || []) assert.match(tag, /^<a id="step-[\w-]+">$/);
});

test('mdxSafe escapes { } < outside code and keeps anchors, fences and inline code', () => {
  const src = [
    '<a id="step-1"></a>',
    'Set {name} to <value> and a\\<b',
    'Run `echo {x} <y>` now',
    '```json',
    '{ "a": "<b>" }',
    '```',
    '> quote',
  ].join('\n');
  assert.equal(mdxSafe(src), [
    '<a id="step-1"></a>',
    'Set \\{name\\} to \\<value> and a\\<b',
    'Run `echo {x} <y>` now',
    '```json',
    '{ "a": "<b>" }',
    '```',
    '> quote',
  ].join('\n'));
});

const TARGETS = OPTION_INFO.target.choices.map((c) => c.value);

/** The fixture guide with its first step's fields replaced, exported for every target: { target: markdown }. */
function exportStep(t, fields) {
  const root = makeTmpDir('mdstep');
  t.after(() => rmrf(root));
  const { store, guide, s1 } = buildFixtureGuide(path.join(root, 'data'));
  store.saveStep(guide.guideId, { ...store.getStep(guide.guideId, s1.stepId), ...fields });
  const ast = buildRenderAst(store, guide.guideId);
  return Object.fromEntries(TARGETS.map((target) => [target,
    fs.readFileSync(exportMarkdown(ast, path.join(root, target), { target }).file, 'utf8')]));
}

test('literal text in a description stays text, and line breaks stay, in every target', (t) => {
  const MarkdownIt = require('markdown-it');
  const typed = ['5 * 3 * 2 and *.log', '__init__ in snake_case', 'Enter <name> & &copy;', '# not a heading', '- not a list', '1. not a number',
    '> not a quote', '`tick` [x](y', 'C:\\dir\\*', 'C:\\<user>\\$x\\', '<script>alert(1)</script>', '===', '~~kept~~'];
  const esc = (s) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
  const out = exportStep(t, { descriptionHtml: `${typed.map((s) => `<p>${esc(s)}</p>`).join('')}<p>one<br>two</p>` });
  for (const target of TARGETS) {
    const html = new MarkdownIt({ html: true }).render(out[target]);
    for (const s of typed) assert.ok(html.includes(`<p>${esc(s)}</p>`), `${target}: ${s}`);
    assert.match(html, /<p>one<br>\ntwo<\/p>/, target);
  }
  const { docusaurus } = exportStep(t, { descriptionHtml: '<p>Type `{` or \\{</p>' });
  assert.ok(docusaurus.includes('Type \\`\\{\\` or \\\\\\{\n'), 'every { is escaped, or the Docusaurus build fails');
  assert.match(out.github, /snake_case/, 'no escape where none is needed');
});

test('MkDocs: nested lists indent by four, lists next to each other stay apart, code is indented in lists and callouts', (t) => {
  const code = '<pre><code>a\n\n  b</code></pre>';
  const { mkdocs, github } = exportStep(t, {
    descriptionHtml: `<ol><li>One<ul><li>Sub</li></ul></li><li>Two${code}</li><li>Three</li></ol><ul><li>Other</li></ul><p><s>old</s></p>`,
    textBlocks: [{ position: 'after-description', level: 'info', title: 'T', descriptionHtml: `<ul><li>x</li></ul>${code}` }],
  });
  assert.ok(mkdocs.includes('1. One\n    - Sub\n2. Two\n\n        a\n\n          b\n\n3. Three\n\n<!-- -->\n\n- Other'), mkdocs);
  assert.ok(mkdocs.includes('!!! note "T"\n    - x\n\n    <!-- -->\n\n        a\n\n          b\n'), mkdocs);
  assert.ok(mkdocs.includes('<del>old</del>'));
  const two = exportStep(t, { textBlocks: [{ level: 'info', title: 'T', descriptionHtml: '<pre>x</pre><p>text</p><pre>y</pre>' }] }).mkdocs;
  assert.match(two, /!!! note "T"\n\n? {8}x\n\n {4}text\n\n {8}y\n/);
  assert.match(mkdocs, /\n {4}- \[1\.1\. /, 'contents');
  assert.ok(github.includes('1. One\n   - Sub\n2. Two\n   ```\n   a\n\n     b\n   ```\n3. Three'), github);
});

test('MkDocs rewrites a Markdown description for Python-Markdown; other targets keep the source', (t) => {
  const source = 'Steps:\n- one\n  - sub\n\n```js\nlet a;\n```\n\n~~old~~';
  const descriptionHtml = sanitizeHtml(markdownDescription.render(source));
  const { mkdocs, github } = exportStep(t, { descriptionMarkdown: source, descriptionHtml });
  assert.ok(mkdocs.includes('Steps:\n\n- one\n    - sub\n\n```js\nlet a;\n```\n\n<del>old</del>'), mkdocs);
  assert.ok(github.includes(source));
  const more = '[Setup](../setup.md), [next](next.md#a) and [site](example.com)\n\n> ```js\n> let b;\n> ```\n\n![shot](a.png)';
  const out = exportStep(t, { descriptionMarkdown: more, descriptionHtml: sanitizeHtml(markdownDescription.render(more)) }).mkdocs;
  assert.ok(out.includes('[Setup](../setup.md), [next](./next.md#a) and [site](https://example.com)\n\n>     let b;\n\n[shot](./a.png)'), out);
  assert.ok(!out.includes('\u0001'));
});

test('Standard Markdown callouts: step links work and code keeps its blank lines', (t) => {
  const root = makeTmpDir('mdcallout');
  t.after(() => rmrf(root));
  const { store, guide, s1, s2 } = buildFixtureGuide(path.join(root, 'data'));
  const step = store.getStep(guide.guideId, s1.stepId);
  step.textBlocks = [{ level: 'info', title: '', descriptionHtml: `<p><a href="step:${s2.stepId}" data-step-id="${s2.stepId}">Step 2</a></p><pre><code>a\n\n  b</code></pre>` }];
  store.saveStep(guide.guideId, step);
  const md = fs.readFileSync(exportMarkdown(buildRenderAst(store, guide.guideId), path.join(root, 'out')).file, 'utf8');
  assert.ok(md.includes('<a href="#step-2">Step 2</a>'));
  assert.ok(!md.includes('step:'));
  assert.ok(md.includes('<pre><code>a\n&#10;  b</code></pre>'), 'no blank line, which would end the HTML block');
});

test('mdxSafe keeps simple tags MDX can read, and lines starting with import or export', () => {
  assert.equal(mdxSafe('a<br>b H<sub>2</sub>O <kbd>x `<br>`'), 'a<br />b H<sub>2</sub>O \\<kbd>x `<br>`');
  assert.equal(mdxSafe('import the file\nexport it\nimportant'), '&#105;mport the file\n&#101;xport it\nimportant');
});

test('templates saved with the old switches load as the matching choice', (t) => {
  const root = makeTmpDir('mdtpl');
  t.after(() => rmrf(root));
  const templates = new TemplateManager(root);
  templates.save('markdown', 'Gh', { toc: false, githubAlerts: true, azureWiki: false });
  templates.save('markdown', 'Az', { githubAlerts: false, azureWiki: true, imageMaxWidth: 500 });
  templates.save('markdown', 'Plain', { githubAlerts: false, azureWiki: false });
  templates.save('markdown', 'New', { target: 'docusaurus' });
  assert.deepEqual(templates.load('markdown', 'Gh'), { toc: false, target: 'github' });
  assert.deepEqual(templates.load('markdown', 'Az'), { imageMaxWidth: 500, target: 'azure' });
  assert.deepEqual(templates.load('markdown', 'Plain'), { target: 'standard' });
  assert.deepEqual(templates.load('markdown', 'New'), { target: 'docusaurus' });
  assert.equal(markdownTarget({ target: 'nonsense' }), 'standard');
});
