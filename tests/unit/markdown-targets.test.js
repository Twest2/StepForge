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
    assert.ok(md.includes('> [!WARNING]\n> **Access**\n> Admins only.'));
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

test('Other targets write contents entries with the step title as typed', (t) => {
  const root = makeTmpDir('mdcontents');
  t.after(() => rmrf(root));
  const { store, guide } = buildFixtureGuide(path.join(root, 'data'));
  const ast = buildRenderAst(store, guide.guideId);
  const title = 'Run `npm` in my_dir <here> | #1';
  ast.steps[0].title = title;
  const entry = `- [1. ${title}](#step-1)`;
  for (const target of ['standard', 'github', 'azure', 'mkdocs', 'docusaurus']) {
    const { file } = exportMarkdown(ast, path.join(root, target), { target });
    // MDX still needs its own escape for <.
    const expected = target === 'docusaurus' ? mdxSafe(entry) : entry;
    assert.ok(fs.readFileSync(file, 'utf8').includes(expected), target);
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
