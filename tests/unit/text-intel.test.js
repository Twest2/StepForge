'use strict';

const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const assert = require('node:assert/strict');

const { makeTmpDir, rmrf } = require('./helpers');
const { createStep } = require('../../core/schema');
const {
  buildCaptureTitle,
  textAtPoint,
  clickKindOf,
  normalizeMouseButton,
  buildAiPrompt,
  normalizeAiPatch,
  applyAiPatchToStep,
} = require('../../core/text-intel');
const { TextIntelService } = require('../../app/text-intel');
const { encodePng, decodePng } = require('../../core/png');
const { createImage, fillRect } = require('../../core/raster');

function makeSettings(values = {}) {
  const data = {
    ai: {
      enabled: true,
      ollama: {
        host: 'http://127.0.0.1:11434',
        model: 'llama3.2:1b',
      },
    },
    ...values,
  };
  return {
    get(key) {
      return key.split('.').reduce((acc, part) => (acc == null ? undefined : acc[part]), data);
    },
  };
}

test('capture titles prefer semantic metadata before OCR fallback', () => {
  const title = buildCaptureTitle({
    mode: 'fullscreen',
    metadata: { windowTitle: 'Reset user password in admin portal' },
    ocrText: 'Save',
  });
  assert.equal(title, 'Click Save');
});

test('capture titles prefer element metadata before window chrome and OCR', () => {
  const title = buildCaptureTitle({
    mode: 'window',
    metadata: {
      elementLabel: 'Open advanced settings',
      windowTitle: 'Preferences',
    },
    ocrText: 'Cancel',
  });
  assert.equal(title, 'Open advanced settings');
});

test('capture titles ignore browser chrome noise in favor of OCR', () => {
  const title = buildCaptureTitle({
    mode: 'window',
    metadata: {
      windowTitle: 'Google Chrome ** PR reviews ** /chrome/tyler/autodoc',
      appName: 'Google Chrome',
    },
    ocrText: 'New tab',
  });
  // OCR wins over the noisy window title; app name is appended for context.
  assert.equal(title, 'Click New tab in Google Chrome');
});

test('tab-like roles use select when OCR identifies a tab label', () => {
  const title = buildCaptureTitle({
    mode: 'window',
    metadata: {
      elementLabel: 'New tab',
      elementRole: 'tab item',
      windowTitle: 'Google Chrome - PR reviews',
    },
    ocrText: 'New tab',
  });
  assert.equal(title, 'Select New tab');
});

test('capture titles fall back to OCR when metadata is absent', () => {
  const title = buildCaptureTitle({
    mode: 'window',
    metadata: {},
    ocrText: 'Save changes',
  });
  assert.equal(title, 'Click Save changes');
});

test('browser window title strips browser name and falls back to page title', () => {
  // OCR fails; browser window title should give something useful, not "Screen capture".
  const title = buildCaptureTitle({
    mode: 'fullscreen',
    metadata: {
      windowTitle: 'Oracle | Cloud Applications and Cloud Platform - Google Chrome',
      appName: 'chrome',
    },
    ocrText: '',
  });
  // Stripped title "Oracle | Cloud Applications and Cloud Platform" → best fragment
  assert.ok(title !== 'Screen capture', `Expected smart title, got: ${title}`);
  assert.ok(title.toLowerCase().includes('oracle') || title.toLowerCase().includes('cloud'), `Expected oracle/cloud in title, got: ${title}`);
});

test('search results window title produces select-result title', () => {
  const title = buildCaptureTitle({
    mode: 'fullscreen',
    metadata: { windowTitle: 'oracle - Google Search - Google Chrome', appName: 'chrome' },
    ocrText: '',
  });
  assert.equal(title, 'Select a Oracle result in Chrome');
});

test('full link text with pipe separator is preserved in OCR phrases', () => {
  const title = buildCaptureTitle({
    mode: 'fullscreen',
    metadata: { elementRole: 'hyperlink' },
    ocrText: 'Oracle | Cloud Applications and Cloud Platform',
  });
  assert.equal(title, 'Select Oracle | Cloud Applications and Cloud Platform');
});

test('link element role uses Select verb', () => {
  const title = buildCaptureTitle({
    mode: 'fullscreen',
    metadata: { elementLabel: 'Sign in', elementRole: 'hyperlink' },
    ocrText: '',
  });
  assert.equal(title, 'Select Sign in');
});

test('search box element role uses Search for verb', () => {
  const title = buildCaptureTitle({
    mode: 'fullscreen',
    metadata: { elementLabel: 'oracle', elementRole: 'search box' },
    ocrText: '',
  });
  assert.equal(title, 'Search for Oracle');
});

test('existing field values are not copied into input titles', () => {
  const title = buildCaptureTitle({
    mode: 'fullscreen',
    metadata: { elementRole: 'edit', elementValue: 'oracle', appName: 'chrome' },
    ocrText: '',
  });
  assert.equal(title, 'Enter text in Chrome');
});

test('accessible controls win over unrelated OCR, including generic button labels', () => {
  for (const label of ['Profile', 'Continue', 'Cancel', 'OK', 'Submit']) {
    assert.equal(buildCaptureTitle({
      metadata: { elementLabel: label, elementRole: 'button' }, ocrText: 'Delete account',
    }), `Click ${label}`);
  }
  assert.equal(buildCaptureTitle({
    metadata: { elementLabel: 'Docs | StepForge', elementRole: 'hyperlink' }, ocrText: 'Other link',
  }), 'Select Docs | StepForge');
});

test('close controls use tab or title-bar ancestry, never guess a dialog is a window', () => {
  const metadata = { elementLabel: 'Close', elementRole: 'button', appName: 'chrome', windowTitle: 'Active page - Chrome' };
  assert.equal(buildCaptureTitle({ metadata: { ...metadata, parentTabTitle: 'Other website' } }), 'Close "Other website" tab in Chrome');
  assert.equal(buildCaptureTitle({ metadata: { ...metadata, inTitleBar: true } }), 'Close Chrome');
  assert.equal(buildCaptureTitle({ metadata }), 'Click Close in Chrome');
  assert.equal(buildCaptureTitle({ metadata: { ...metadata, elementLabel: 'Schließen', elementAutomationId: 'Close', inTitleBar: true } }), 'Close Chrome');
});

test('input titles describe fields without copying values or adjacent OCR', () => {
  for (const metadata of [
    { elementLabel: 'Username', elementRole: 'edit', elementValue: 'private-user' },
    { elementLabel: 'Username', elementRole: 'text box' },
  ]) {
    assert.equal(buildCaptureTitle({ metadata, ocrText: 'Continue' }), 'Enter Username');
  }
  for (const metadata of [
    { elementLabel: 'Password', elementRole: 'edit' },
    { elementLabel: 'Secret', elementRole: 'edit', elementIsPassword: true },
  ]) {
    assert.equal(buildCaptureTitle({ metadata: { ...metadata, elementValue: 'secret' }, ocrText: 'secret' }), 'Enter password');
  }
  assert.equal(buildCaptureTitle({ metadata: { elementLabel: 'Reset password', elementRole: 'button' } }), 'Click Reset password');
});

test('missing accessible names retain OCR and capture-mode fallbacks', () => {
  assert.equal(buildCaptureTitle({ metadata: { elementLabel: '', elementRole: 'button' }, ocrText: 'Continue' }), 'Click Continue');
  assert.equal(buildCaptureTitle({ metadata: { elementLabel: 'Whole page', elementRole: 'document' }, ocrText: 'Continue' }), 'Click Continue');
  assert.equal(buildCaptureTitle({ mode: 'region' }), 'Region capture');
});

test('capture context carries accessible targets and removes password text before storage', async (t) => {
  const root = makeTmpDir('text-intel-context');
  t.after(() => rmrf(root));
  const service = new TextIntelService({ store: { settingsDir: root }, settings: makeSettings(), dataDir: root });
  service.ocrAroundClick = async () => ({ text: 'secret' });
  service.collectForegroundWindowContext = async () => { throw new Error('must use pre-click context'); };
  const password = await service.buildCaptureContext({
    mode: 'fullscreen', clickMeta: {
      windowContext: { elementLabel: 'Password', elementRole: 'edit', elementIsPassword: true, elementValue: 'secret' },
    },
  });
  assert.equal(password.title, 'Enter password');
  assert.equal(password.captureMetadata.ocrText, '');
  assert.equal('elementValue' in password.captureMetadata, false, 'text in a field is never stored');
  const field = await service.buildCaptureContext({
    mode: 'fullscreen', clickMeta: { windowContext: { elementLabel: 'Comment', elementRole: 'edit' } },
  });
  assert.equal(field.title, 'Enter Comment');
  assert.equal(field.captureMetadata.ocrText, '', 'text in a field is what someone typed');
  const tab = await service.buildCaptureContext({
    mode: 'fullscreen', clickMeta: {
      windowContext: { elementLabel: 'Close', elementRole: 'button', parentTabTitle: 'Docs', appName: 'chrome' },
    },
  });
  assert.equal(tab.title, 'Close "Docs" tab in Chrome');
  assert.equal(tab.captureMetadata.parentTabTitle, 'Docs');
});

test('mouse buttons from Windows and Linux map to the same click kinds', () => {
  assert.equal(normalizeMouseButton('right'), 'right');
  assert.equal(normalizeMouseButton('button-3'), 'right');
  assert.equal(normalizeMouseButton('button-2'), 'middle');
  assert.equal(normalizeMouseButton('middle'), 'middle');
  assert.equal(normalizeMouseButton('mouse'), 'left');
  assert.equal(normalizeMouseButton('x1'), 'other');
  assert.equal(clickKindOf(null), '');
  assert.equal(clickKindOf({ button: 'left' }), 'left');
  assert.equal(clickKindOf({ button: 'button-1', double: true }), 'double');
  assert.equal(clickKindOf({ button: 'button-3', double: true }), 'right', 'a double right-click is still a right-click');
  assert.equal(clickKindOf({ button: 'x2', double: true }), 'left');
});

test('right, middle and double clicks are named in the title', () => {
  const link = { elementLabel: 'Report.xlsx', elementRole: 'list item', appName: 'explorer' };
  const t = (clickKind, extra = {}) => buildCaptureTitle({ metadata: { ...link, ...extra }, clickKind });
  assert.equal(t('left'), 'Select Report.xlsx in File Explorer');
  assert.equal(t('right'), 'Right-click Report.xlsx in File Explorer');
  assert.equal(t('double'), 'Double-click Report.xlsx in File Explorer');
  assert.equal(t('middle', { elementRole: 'hyperlink', elementLabel: 'Docs' }), 'Middle-click Docs in File Explorer');
  const button = { elementLabel: 'Save', elementRole: 'button' };
  assert.equal(buildCaptureTitle({ metadata: button }), 'Click Save');
  assert.equal(buildCaptureTitle({ metadata: button, clickKind: 'right' }), 'Right-click Save');
  assert.equal(buildCaptureTitle({ metadata: button, clickKind: 'double' }), 'Double-click Save');
});

test('role verbs and short OCR labels become click verbs only for non-plain clicks', () => {
  const tab = { elementLabel: 'Home', elementRole: 'tab' };
  assert.equal(buildCaptureTitle({ metadata: tab, clickKind: 'left' }), 'Select Home');
  assert.equal(buildCaptureTitle({ metadata: tab, clickKind: 'right' }), 'Right-click Home');
  assert.equal(buildCaptureTitle({ ocrText: 'Report.xlsx' }), 'Click Report.xlsx');
  assert.equal(buildCaptureTitle({ ocrText: 'Report.xlsx', clickKind: 'right' }), 'Right-click Report.xlsx');
  assert.equal(buildCaptureTitle({ ocrText: 'Report.xlsx', clickKind: 'double' }), 'Double-click Report.xlsx');
});

test('right-clicking a field is not "entering" it', () => {
  const field = { elementLabel: 'Name', elementRole: 'edit' };
  assert.equal(buildCaptureTitle({ metadata: field }), 'Enter Name');
  assert.equal(buildCaptureTitle({ metadata: field, clickKind: 'left' }), 'Enter Name');
  assert.equal(buildCaptureTitle({ metadata: field, clickKind: 'right' }), 'Right-click Name');
  assert.equal(buildCaptureTitle({ metadata: { ...field, elementIsPassword: true }, clickKind: 'right' }), 'Right-click password field');
});

test('capture context persists the click kind and titles with it', async (t) => {
  const root = makeTmpDir('text-intel-clickkind');
  t.after(() => rmrf(root));
  const service = new TextIntelService({ store: { settingsDir: root }, settings: makeSettings(), dataDir: root });
  service.ocrAroundClick = async () => ({ text: 'Report.xlsx' });
  service.collectForegroundWindowContext = async () => ({});
  const build = (clickMeta) => service.buildCaptureContext({ mode: 'fullscreen', clickMeta });
  const right = await build({ button: 'right' });
  assert.equal(right.title, 'Right-click Report.xlsx');
  assert.equal(right.captureMetadata.clickKind, 'right');
  const dbl = await build({ button: 'left', double: true });
  assert.equal(dbl.title, 'Double-click Report.xlsx');
  assert.equal(dbl.captureMetadata.clickKind, 'double');
  const plain = await build({ button: 'left' });
  assert.equal(plain.title, 'Click Report.xlsx');
  assert.equal(plain.captureMetadata.clickKind, 'left');
  const timed = await build(null);
  assert.equal(timed.captureMetadata.clickKind, '');
});

test('app-qualified OCR title includes app name', () => {
  const title = buildCaptureTitle({
    mode: 'fullscreen',
    metadata: { appName: 'code' },
    ocrText: 'Save',
  });
  assert.equal(title, 'Click Save in VS Code');
});

test('ai prompts include the deterministic OCR-backed title candidate', () => {
  const { prompt } = buildAiPrompt({
    captureContext: {
      windowTitle: 'Google Chrome ** PR reviews ** /chrome/tyler/autodoc',
      appName: 'Google Chrome',
      ocrText: 'New tab',
      titleCandidate: 'Click New tab',
      mode: 'content',
    },
  });

  assert.match(prompt, /Suggested title: Click New tab/);
});

test('ocr crop rectangles clamp to the image bounds', (t) => {
  const root = makeTmpDir('text-intel-crop');
  t.after(() => rmrf(root));
  const service = new TextIntelService({
    store: { settingsDir: root },
    settings: makeSettings(),
    getWindow: () => null,
    dataDir: root,
    fetchImpl: global.fetch,
  });

  const frame = {
    size: { width: 1000, height: 500 },
    display: { bounds: { x: 0, y: 0, width: 1000, height: 500 } },
  };

  const topLeft = service.cropRectForPoint(frame, { x: 5, y: 5 }, { width: 420, height: 220 });
  assert.deepEqual(topLeft, { x: 0, y: 0, width: 420, height: 220 });

  const bottomRight = service.cropRectForPoint(frame, { x: 995, y: 495 }, { width: 420, height: 220 });
  assert.deepEqual(bottomRight, { x: 580, y: 280, width: 420, height: 220 });
  assert.deepEqual(service.cropRectForPoint({ size: frame.size, display: null }, null, { width: 420, height: 220 }),
    { x: 290, y: 140, width: 420, height: 220 }, 'a Spectacle region has no display origin');
});

test('ocr failures fall back to empty text instead of crashing', async (t) => {
  const root = makeTmpDir('text-intel-ocr-fallback');
  t.after(() => rmrf(root));
  const service = new TextIntelService({
    store: { settingsDir: root },
    settings: makeSettings(),
    getWindow: () => null,
    dataDir: root,
    fetchImpl: global.fetch,
  });
  service.clickReaders.run = async () => {
    throw new Error('tesseract missing');
  };

  const result = await service.ocrAroundClick({
    image: {},
    size: { width: 100, height: 100 },
    display: { bounds: { x: 0, y: 0, width: 100, height: 100 } },
  }, { x: 50, y: 50 });

  assert.deepEqual(result, { text: '' });
});

const word = (text, x0, y0, x1, y1, confidence = 95) => ({ text, confidence, bbox: { x0, y0, x1, y1 } });

test('only the text under or beside the click is read, not the rest of its row', () => {
  const lines = [
    { words: [word('Code', 20, 10, 60, 26), word('Pull', 90, 10, 115, 26), word('requests', 119, 10, 180, 26), word('Actions', 210, 10, 265, 26)] },
    { words: [word('Release', 900, 10, 960, 26), word('notes', 964, 10, 1000, 26)] },
    { words: [word('Below', 90, 40, 140, 56)] },
  ];
  const at = (x, y, options) => textAtPoint(lines, { x, y }, options);
  assert.deepEqual(at(130, 18, { width: 400 }), { text: 'Pull requests', confidence: 95, cut: false });
  assert.equal(at(40, 18).text, 'Code');
  assert.equal(at(110, 45).text, 'Below');
  assert.deepEqual(at(500, 18), { text: '', confidence: 0, cut: false }, 'an empty part of the page has no text, however wide the row');
  assert.equal(at(500, 18, { scale: 10 }).text, 'Actions', 'reach is in screen points, not pixels');
  assert.equal(at(250, 18, { width: 270 }).cut, true, 'the text may go on past the picture');
});

test('a button border, an unsure word and the window behind do not change the text', () => {
  const at = (words, options) => textAtPoint([{ words }], { x: 60, y: 10 }, options);
  // Tesseract counted the border around the button as part of "changes".
  assert.equal(at([word('Save', 30, 0, 56, 30), word('changes', 20, 0, 120, 30), word('1', 122, 0, 123, 30)]).text, 'Save changes');
  const unsure = at([word('Budget', 30, 4, 70, 18), word('2O26.d0cx', 74, 4, 130, 18, 20)]);
  assert.deepEqual([unsure.text, unsure.confidence], ['Budget', 20], 'another reading may have all of it');
  assert.equal(at([word('behind', 2, 4, 38, 18), word('Remember', 42, 4, 100, 18)], { within: { x0: 30, x1: 400 } }).text, 'Remember');
});

test('icons and the mouse pointer read as letters are not a title', () => {
  const at = (...words) => textAtPoint([{ words }], { x: 10, y: 10 }).text;
  assert.equal(at(word('[3', 1, 2, 17, 26)), '');
  assert.equal(at(word('HHH', 1, 2, 17, 26, 40)), '', 'the reader was unsure');
  assert.equal(at(word('am', 1, 2, 17, 26, 70)), '');
  assert.equal(at(word('OK', 1, 2, 17, 26)), 'OK');
  assert.equal(at(word('=', 0, 2, 8, 20), word('Save', 12, 2, 50, 20)), 'Save');
});

test('a click on an empty spot says where it was instead of guessing', () => {
  const metadata = { windowTitle: 'Release v1.8.8 by Sam · Pull Request #464 - Google Chrome', appName: 'chrome', elementRole: 'group' };
  const title = (clickKind) => buildCaptureTitle({ metadata, ocrText: '', clickKind });
  assert.equal(title('left'), 'Click in "Release v1.8.8 by Sam" in Chrome');
  assert.equal(title('double'), 'Double-click in "Release v1.8.8 by Sam" in Chrome');
  assert.equal(title('right'), 'Right-click in "Release v1.8.8 by Sam" in Chrome');
});

test('clicked names are tidied: shortcuts, icon glyphs and whole paragraphs', () => {
  const title = (elementLabel, elementRole = 'button') => buildCaptureTitle({ metadata: { elementLabel, elementRole }, clickKind: 'left' });
  assert.equal(title('Explorer (Ctrl+Shift+E)'), 'Click Explorer');
  assert.equal(title('Save Ctrl+S'), 'Click Save');
  assert.equal(title('\ue74e Save as...'), 'Click Save as');
  assert.equal(title('Inbox (3)'), 'Click Inbox (3)');
  assert.equal(title('Forgot your password?', 'hyperlink'), 'Select Forgot your password?');
  assert.equal(title('Typescript settings for this project', 'text'), 'Click Typescript settings for this project');
  assert.equal(title('After your first export, StepForge asks once if you would like to leave a Store review', 'text'),
    'Click After your first export, StepForge asks once if you would like to…');
  assert.equal(buildCaptureTitle({ ocrText: 'Read the install guide', clickKind: 'left' }), 'Click Read the install guide');
});

test('text that runs past the small area around the click is read again wider', async (t) => {
  const root = makeTmpDir('text-intel-wide');
  t.after(() => rmrf(root));
  const service = new TextIntelService({ store: { settingsDir: root }, settings: makeSettings(), dataDir: root });
  const asked = [];
  const picture = (rect) => ({ crop: (r) => picture(r), resize: ({ width }) => ({ toPNG: () => ({ ...rect, zoom: width / rect.width }) }), toPNG: () => ({ ...rect, zoom: 1 }) });
  // A reader that sees "Read the installation guide" at x 480-660 on the screen, as far as the picture shows it.
  const words = [['Read', 480, 510], ['the', 515, 535], ['installation', 540, 610], ['guide', 615, 660]];
  service.clickReaders.run = async (job) => job({ setParameters: async () => {}, recognize: async (png) => {
    asked.push(png.width);
    const seen = words.filter(([, x0, x1]) => x0 >= png.x && x1 <= png.x + png.width);
    return { data: { blocks: [{ paragraphs: [{ lines: [{ words: seen.map(([text, x0, x1]) => word(text,
      (x0 - png.x) * png.zoom, (292 - png.y) * png.zoom, (x1 - png.x) * png.zoom, (308 - png.y) * png.zoom)) }] }] }] } };
  } });
  const frame = { image: picture({}), size: { width: 1600, height: 900 }, display: { bounds: { x: 0, y: 0, width: 1600, height: 900 } } };
  assert.equal((await service.ocrAroundClick(frame, { x: 500, y: 300 })).text, 'Read the installation guide');
  assert.deepEqual(asked, [200, 900]);
  assert.equal((await service.ocrAroundClick(frame, { x: 1200, y: 300 })).text, '');

  // The hook's pointer-free picture is read when there is one, at the click's place in it.
  const clickArea = { image: picture({}), size: { width: 900, height: 60 }, x: 500, y: 300 - 270, scale: 1 };
  words.splice(0, words.length, ['Save', 480, 520]);
  const bottom = service.clickReaders.run;
  service.clickReaders.run = (job) => bottom((worker) => job({ ...worker, recognize: (png) => worker.recognize({ ...png, y: png.y + 270 }) }));
  assert.equal((await service.ocrAroundClick({ ...frame, image: null, clickArea }, { x: 9999, y: 9999 })).text, 'Save');
  assert.equal((await service.ocrAroundClick(frame, null)).text, '', 'no click, nothing clicked');
});

test('ai response normalization and application keeps fields structured', () => {
  const patch = normalizeAiPatch(JSON.stringify({
    title: 'Open settings',
    description: 'Pick the AI tab.',
    blocks: [
      { id: 'tb1', kind: 'text', level: 'tip', title: 'Tip', body: 'Use the local Ollama model.' },
      { kind: 'code', language: 'bash', code: 'ollama pull llama3.2:1b' },
      { kind: 'table', rows: [['Name', 'Value'], ['Host', '127.0.0.1'], ['URL', 'ON']] },
      { kind: 'text', title: 'One block too many', body: 'Never added.' },
    ],
  }));

  const step = createStep({
    title: 'Old title',
    descriptionHtml: '<p>Old text</p>',
    textBlocks: [{ id: 'tb1', order: 1, position: 'after-description', level: 'info', title: 'Old tip', descriptionHtml: '<p>Old body</p>' }],
    codeBlocks: [{ id: 'cb1', order: 2, language: 'text', code: 'old' }],
    tableBlocks: [{ id: 'tbl1', order: 3, rows: [['x']] }],
  });

  // 'all' (capture auto-documentation) writes the title and description only.
  const textOnly = applyAiPatchToStep(step, patch, { target: 'all' });
  assert.equal(textOnly.title, 'Open settings');
  assert.equal(textOnly.descriptionHtml, '<p>Pick the AI tab.</p>');
  assert.deepEqual(textOnly.textBlocks, step.textBlocks);
  assert.deepEqual(textOnly.codeBlocks, step.codeBlocks);

  // 'step' also rewrites blocks by id and adds at most two new ones; nothing is deleted.
  const updated = applyAiPatchToStep(step, patch, { target: 'step' });
  assert.equal(updated.textBlocks.length, 1);
  assert.equal(updated.textBlocks[0].id, 'tb1');
  assert.equal(updated.textBlocks[0].level, 'success');
  assert.equal(updated.textBlocks[0].descriptionHtml, '<p>Use the local Ollama model.</p>');
  assert.deepEqual(updated.codeBlocks.map((b) => b.code), ['old', 'ollama pull llama3.2:1b']);
  assert.notEqual(updated.codeBlocks[1].id, 'cb1');
  assert.deepEqual(updated.tableBlocks.map((b) => b.rows), [[['x']], [['Name', 'Value'], ['Host', '127.0.0.1'], ['URL', 'ON']]]);
  assert.deepEqual([...updated.codeBlocks, ...updated.tableBlocks].map((b) => b.order), [2, 4, 3, 5]);
});

test('ollama connection test reports installed models', async (t) => {
  const root = makeTmpDir('text-intel-ai');
  t.after(() => rmrf(root));
  const service = new TextIntelService({
    store: { settingsDir: root },
    settings: makeSettings(),
    getWindow: () => null,
    dataDir: root,
    fetchImpl: async (url) => {
      const pathname = new URL(url).pathname;
      if (pathname === '/api/tags') {
        return {
          ok: true,
          json: async () => ({
            models: [
              { name: 'llama3.2:1b' },
              { name: 'qwen3:0.6b' },
            ],
          }),
        };
      }
      if (pathname === '/api/show') {
        return {
          ok: true,
          json: async () => ({
            capabilities: ['completion', 'vision'],
          }),
        };
      }
      throw new Error(`unexpected fetch: ${pathname}`);
    },
  });

  const result = await service.testAiConnection();
  assert.equal(result.ok, true);
  assert.equal(result.installed, true);
  assert.equal(result.model, 'llama3.2:1b');
  assert.equal(result.vision, true);
});

test('vision-capable models receive the screenshot with blurs filled', async (t) => {
  const root = makeTmpDir('text-intel-ai-vision');
  t.after(() => rmrf(root));
  // Left half is the "secret" (pure red); the right half is blue.
  const img = createImage(20, 10, [0, 0, 255, 255]);
  fillRect(img, 0, 0, 10, 10, [255, 0, 0, 255]);
  const imagePath = path.join(root, 'step.png');
  fs.writeFileSync(imagePath, encodePng(img));

  const step = createStep({
    title: 'Old title',
    descriptionHtml: '<p>Old text</p>',
    image: {
      originalPath: 'original.png',
      workingPath: 'working.png',
      size: { width: 20, height: 10 },
    },
    annotations: [{ id: 'b1', type: 'blur', x: 0, y: 0, w: 0.5, h: 1 }],
    captureMetadata: {
      windowTitle: 'Settings',
      appName: 'chrome',
      ocrText: 'Open settings',
      titleCandidate: 'Open settings',
      mode: 'fullscreen',
    },
  });
  const fetchCalls = [];
  const service = new TextIntelService({
    store: {
      settingsDir: root,
      getGuide: () => ({ guideId: 'g1', title: 'Guide', descriptionHtml: '', stepsOrder: ['s1'] }),
      getStep: () => step,
      stepImagePath: () => imagePath,
      saveStep: (_, next) => next,
    },
    settings: makeSettings(),
    getWindow: () => null,
    dataDir: root,
    fetchImpl: async (url, init = {}) => {
      const pathname = new URL(url).pathname;
      fetchCalls.push({ pathname, init });
      if (pathname === '/api/show') {
        return { ok: true, json: async () => ({ capabilities: ['completion', 'vision'] }) };
      }
      if (pathname === '/api/chat') {
        return {
          ok: true,
          json: async () => ({ message: { content: JSON.stringify({ title: 'Open settings', description: 'Use the AI tab.' }) } }),
        };
      }
      throw new Error(`unexpected fetch: ${pathname}`);
    },
  });

  const result = await service.generateStepPatch({ guideId: 'g1', stepId: 's1', target: 'all' });

  assert.equal(result.ok, true);
  const chatCall = fetchCalls.find((call) => call.pathname === '/api/chat');
  assert.ok(chatCall, 'expected an Ollama chat request');
  const body = JSON.parse(chatCall.init.body);
  assert.equal(body.messages[1].images.length, 1);
  const sent = decodePng(Buffer.from(body.messages[1].images[0], 'base64'));
  assert.equal(sent.width, 20);
  for (let x = 0; x < 10; x++) {
    const p = (5 * sent.width + x) * 4;
    assert.ok(!(sent.data[p] === 255 && sent.data[p + 2] === 0), `pixel ${x} under the blur still shows the secret`);
  }
  assert.match(body.messages[1].content, /Screenshot: attached/i);
  // OCR ran before the blur was drawn, so it is left out for blurred steps.
  assert.doesNotMatch(body.messages[1].content, /OCR text near click/);
});

test('invalid ollama output fails safely without saving the step', async (t) => {
  const root = makeTmpDir('text-intel-ai-invalid');
  t.after(() => rmrf(root));
  let saveCalls = 0;
  const step = createStep({
    title: 'Old title',
    descriptionHtml: '<p>Old text</p>',
  });
  const service = new TextIntelService({
    store: {
      settingsDir: root,
      getGuide: () => ({ guideId: 'g1', title: 'Guide', descriptionHtml: '', stepsOrder: ['s1'] }),
      getStep: () => step,
      stepImagePath: () => null,
      saveStep: () => {
        saveCalls += 1;
        throw new Error('save should not be called');
      },
    },
    settings: makeSettings(),
    getWindow: () => null,
    dataDir: root,
    fetchImpl: async () => ({
      ok: true,
      json: async () => ({
        message: {
          content: 'not json at all',
        },
      }),
    }),
  });

  const result = await service.generateStepPatch({
    guideId: 'g1',
    stepId: 's1',
    target: 'all',
  });

  assert.equal(result.ok, false);
  assert.match(result.reason, /JSON/i);
  assert.equal(saveCalls, 0);
  assert.equal(step.title, 'Old title');
});
