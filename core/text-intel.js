'use strict';
const { deepClone, htmlToText, escapeHtml } = require('./util');
const { sanitizeHtml } = require('./sanitize');
const {
  TEXTBLOCK_LEVELS,
  TEXTBLOCK_POSITIONS,
  normalizeTextBlock,
  normalizeCodeBlock,
  normalizeTableBlock,
} = require('./schema');
const { blockText, orderedBlocks, nextBlockOrder } = require('./blocks');
const { placeholderPromptLines, substitutePlaceholders } = require('./ai-placeholders');
const { LANGUAGES, createTranslator } = require('./i18n');
const LOCALES = require('./locales');

// Capture titles are built with a translator `t` (core/i18n.js) so they read
// in the interface language. Without one they are English.
const ENGLISH = createTranslator('en').t;

const DEFAULT_CAPTURE_TITLES = {
  fullscreen: 'Screen capture',
  window: 'Window capture',
  region: 'Region capture',
};

const AI_LEVEL_ALIASES = new Map([
  ['note', 'info'],
  ['info', 'info'],
  ['tip', 'success'],
  ['success', 'success'],
  ['warning', 'warn'],
  ['warn', 'warn'],
  ['important', 'error'],
  ['error', 'error'],
]);

const GENERIC_OCR_PHRASES = new Set([
  'button',
  'click',
  'double click',
  'menu',
  'item',
  'field',
  'text field',
  'search',
  'submit',
  'cancel',
  'ok',
  'open',
  'select',
  'enter',
  'type',
]);

// Generic OS/browser chrome titles that tell us nothing about what the user did.
const GENERIC_WINDOW_TITLES = new Set([
  'new tab', 'new window', 'new incognito window', 'new incognito tab',
  'new document', 'untitled', 'blank page', 'home page', 'homepage',
  'start page', 'speed dial', 'loading', 'loading…', 'loading...',
]);

const BROWSER_NAME_PHRASES = new Set([
  'google chrome',
  'chrome',
  'chromium',
  'microsoft edge',
  'edge',
  'brave',
  'firefox',
  'safari',
  'opera',
  'vivaldi',
]);

// Known search engine page title suffixes (what appears after the query in the window title).
const SEARCH_ENGINE_PAGE_NAMES = new Set([
  'google search',
  'google',
  'bing',
  'duckduckgo',
  'yahoo search',
  'yahoo',
  'startpage',
  'ecosia',
  'brave search',
]);

// Every capture title StepForge builds, as whole sentences translators can
// reorder. Verbs are keyed by the English verb the code picks.
// DEFAULT_CAPTURE_TITLES are translated too; `npm run translations` reads both
// through CAPTURE_TITLE_TEXTS.
const CAPTURE_TITLE_TEXT = {
  Click: 'Click {target}',
  Select: 'Select {target}',
  'Right-click': 'Right-click {target}',
  'Middle-click': 'Middle-click {target}',
  'Double-click': 'Double-click {target}',
  'Search for': 'Search for {target}',
  Open: 'Open {target}',
  clickIn: 'Click in "{window}"',
  rightClickIn: 'Right-click in "{window}"',
  middleClickIn: 'Middle-click in "{window}"',
  doubleClickIn: 'Double-click in "{window}"',
  Enter: 'Enter {target}',
  searchResult: 'Select a {query} result',
  closeTab: 'Close "{tab}" tab',
  closeApp: 'Close {app}',
  closeWindow: 'Close window',
  enterPassword: 'Enter password',
  enterText: 'Enter text',
  passwordField: 'password field',
  textField: 'text field',
  inApp: '{action} in {app}',
};

const CAPTURE_TITLE_TEXTS = [...new Set([
  ...Object.values(CAPTURE_TITLE_TEXT),
  ...Object.values(DEFAULT_CAPTURE_TITLES),
  'Capture',
])];

/** `texts` in English and in every interface language that translates them. */
function inEveryLanguage(texts) {
  return texts.flatMap((text) => [text, ...Object.values(LOCALES)
    .map((messages) => messages[text])
    .filter((value) => typeof value === 'string' && value)]);
}

// Process name → human-readable display name (used to append "in Chrome" etc. to titles).
const APP_DISPLAY_NAMES = {
  chrome:           'Chrome',
  msedge:           'Edge',
  firefox:          'Firefox',
  safari:           'Safari',
  opera:            'Opera',
  brave:            'Brave',
  vivaldi:          'Vivaldi',
  code:             'VS Code',
  cursor:           'Cursor',
  'sublime_text':   'Sublime Text',
  atom:             'Atom',
  notepad:          'Notepad',
  'notepad++':      'Notepad++',
  winword:          'Word',
  excel:            'Excel',
  powerpnt:         'PowerPoint',
  outlook:          'Outlook',
  teams:            'Teams',
  slack:            'Slack',
  discord:          'Discord',
  zoom:             'Zoom',
  figma:            'Figma',
  postman:          'Postman',
  insomnia:         'Insomnia',
  notion:           'Notion',
  obsidian:         'Obsidian',
  spotify:          'Spotify',
  terminal:         'Terminal',
  cmd:              'Command Prompt',
  powershell:       'PowerShell',
  windowsterminal:  'Windows Terminal',
  wt:               'Windows Terminal',
  iterm2:           'iTerm',
  wezterm:          'WezTerm',
  alacritty:        'Alacritty',
  kitty:            'Kitty',
  'gnome-terminal': 'Terminal',
  konsole:          'Konsole',
  xterm:            'Terminal',
  xfce4terminal:    'Terminal',
  bash:             'Terminal',
  zsh:              'Terminal',
  fish:             'Terminal',
  finder:           'Finder',
  explorer:         'File Explorer',
  'files-uwp':      'File Explorer',
  steam:            'Steam',
  'steamwebhelper': 'Steam',
};

function cleanAppName(rawName) {
  if (!rawName) return '';
  const key = normalizeWhitespace(rawName).toLowerCase().replace(/\.exe$/i, '');
  return APP_DISPLAY_NAMES[key] || sentenceCase(rawName.replace(/\.exe$/i, ''));
}

function qualifyTitleWithApp(title, appName, t = ENGLISH) {
  const app = cleanAppName(appName);
  if (!app) return title;
  if (new RegExp(`\\b${app.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\b`, 'i').test(title)) return title;
  return t(CAPTURE_TITLE_TEXT.inApp, { action: title, app });
}

const ACTION_PREFIXES = [
  'click',
  'select',
  'open',
  'choose',
  'enter',
  'type',
  'search',
  'switch to',
  'go to',
  'navigate to',
  'toggle',
  'turn on',
  'turn off',
  'enable',
  'disable',
  'pick',
  'focus',
  'launch',
  'activate',
];

function normalizeWhitespace(text) {
  return String(text == null ? '' : text)
    .replace(/\s+/g, ' ')
    .trim();
}

function titleCaseWord(word) {
  if (!word) return word;
  if (/^[A-Z0-9]{2,}$/.test(word)) return word;
  if (/^\d+$/.test(word)) return word;
  return word[0].toUpperCase() + word.slice(1).toLowerCase();
}

function displayText(text) {
  const clean = normalizeWhitespace(String(text == null ? '' : text).replace(/\p{Co}/gu, ' ')) // icon fonts
    .replace(/^[\s"'`([{<]+|[\s"'`}\]>.,;:!]+$/g, '')
    .replace(/^([^(]*)\)+$/, '$1') // only a bracket that nothing opened
    .trim();
  if (!clean) return '';
  if (clean === clean.toUpperCase()) {
    return clean.split(/\s+/).map(titleCaseWord).join(' ');
  }
  return clean.replace(/\s+/g, ' ');
}

function sentenceCase(text) {
  const clean = displayText(text);
  if (!clean) return '';
  return clean.charAt(0).toUpperCase() + clean.slice(1);
}

function isPathOrUrlLike(text) {
  return /^(?:https?:\/\/|file:\/\/|about:blank|chrome:\/\/|edge:\/\/|moz-extension:\/\/|view-source:|localhost(?:[:/]|$)|www\.)/i.test(text) ||
    /[A-Za-z]:\\/.test(text) ||
    /\/(?:[^/\s]+\/){2,}/.test(text) ||
    /\\/.test(text);
}

function isBrowserNoise(text) {
  const clean = normalizeWhitespace(text).toLowerCase();
  if (!clean) return true;
  if (BROWSER_NAME_PHRASES.has(clean)) return true;
  if (isPathOrUrlLike(clean)) return true;
  let foundBrowserName = false;
  for (const name of BROWSER_NAME_PHRASES) {
    if (clean.includes(name)) {
      foundBrowserName = true;
      break;
    }
  }
  return foundBrowserName && /[\s|•·*]{2,}|[-–—]|\/|\\/.test(clean);
}

function isUsefulTitleCandidate(text, { source = 'ocr' } = {}) {
  const clean = displayText(text);
  if (!clean) return false;
  const lower = clean.toLowerCase();
  if (GENERIC_OCR_PHRASES.has(lower)) return false;
  if (BROWSER_NAME_PHRASES.has(lower)) return false;
  if (isPathOrUrlLike(clean)) return false;
  if ((source === 'window' || source === 'app') && isBrowserNoise(clean)) return false;
  if (source === 'window' && GENERIC_WINDOW_TITLES.has(lower)) return false;
  if (/^[\p{P}\p{S}0-9]+$/u.test(clean)) return false;
  return true;
}

function splitTitleFragments(text) {
  const clean = normalizeWhitespace(text);
  if (!clean) return [];
  return clean
    .split(/\s*(?:\*\*+|[|•·]+|::|\/+|\\+|\s[-–—]\s|\s{2,})\s*/g)
    .map((part) => displayText(part))
    .filter(Boolean);
}

function candidateWords(text) {
  const clean = normalizeWhitespace(text);
  if (!clean) return [];
  // Exclude standalone punctuation tokens (e.g. "|" in "Oracle | Cloud...") from word count.
  return clean.split(/\s+/).filter((w) => /[a-zA-Z0-9]/.test(w));
}

// Remove trailing "- Google Chrome", "| Firefox", etc. from a window title.
// When appName is supplied, also strips the specific app's display name suffix:
// "Document1 - Word" → "Document1" when appName is "winword".
function stripBrowserNameSuffix(text, appName) {
  let clean = normalizeWhitespace(text);
  // Always strip known browser names first.
  for (const name of BROWSER_NAME_PHRASES) {
    const escaped = name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    clean = clean.replace(new RegExp(`\\s*[-–—·|•]\\s*${escaped}\\s*$`, 'i'), '').trim();
  }
  // Also strip the specific app's display name when provided.
  if (appName) {
    const display = cleanAppName(appName);
    const raw = normalizeWhitespace(appName).replace(/\.exe$/i, '');
    for (const name of [display, raw].filter(Boolean)) {
      const escaped = name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      clean = clean.replace(new RegExp(`\\s*[-–—·|•]\\s*${escaped}\\s*$`, 'i'), '').trim();
    }
  }
  return clean;
}

// Detect "[query] - Google Search" or "[query] - Bing" patterns in a (already-stripped) page title.
// Returns the query word(s) if found, otherwise ''.
function extractSearchQuery(pageTitle) {
  const frags = splitTitleFragments(pageTitle);
  if (frags.length < 2) return '';
  const last = frags[frags.length - 1].toLowerCase();
  if (SEARCH_ENGINE_PAGE_NAMES.has(last)) {
    const query = frags[0];
    if (query && isUsefulTitleCandidate(query, { source: 'ocr' })) return query;
  }
  return '';
}

function scoreCandidate(text, { source = 'ocr' } = {}) {
  const clean = displayText(text);
  if (!clean) return -Infinity;
  const words = candidateWords(clean);
  if (!words.length) return -Infinity;
  let score = 0;
  score += source === 'ocr' ? 140 : source === 'element' ? 95 : source === 'window' ? 35 : source === 'app' ? 25 : 90;
  score += Math.min(words.length, 5) * 10;
  score -= Math.max(0, words.length - 5) * 11;
  score -= Math.max(0, clean.length - 42) * 0.8;
  if (GENERIC_OCR_PHRASES.has(clean.toLowerCase())) score -= 50;
  if (BROWSER_NAME_PHRASES.has(clean.toLowerCase())) score -= 80;
  if (isBrowserNoise(clean)) score -= 60;
  if (clean.length <= 24) score += 10;
  if (/^(click|select|open|choose|enter|type|search|switch to|go to|navigate to|toggle|turn on|turn off|enable|disable|pick|focus|launch|activate)\b/i.test(clean)) score += 12;
  if (/^[\p{P}\p{S}0-9]+$/u.test(clean)) score -= 100;
  return score;
}

// Words the reader is less sure of than this (0-100) are usually icons, or the
// mouse pointer itself.
const MIN_WORD_CONFIDENCE = 60;
// Two or three letters are easily made out of an icon.
const MIN_SHORT_TEXT_CONFIDENCE = 80;
// How far from the click its text can be, in screen points: the padding of a
// button, or the icon before a menu item's text.
const CLICK_TEXT_REACH = { x: 40, y: 14 };
// A word cut off by the picture's edge is often not read at all, so text that
// stops a word's length before the edge may go on too.
const CUT_MARGIN = 70;

/**
 * The text that was clicked: the run of words under the click, or the nearest
 * one within CLICK_TEXT_REACH, or '' when the click was on an empty spot or an
 * icon, as { text, confidence, cut }, with the confidence of its least certain word. `lines` are [{ words: [{ text, confidence, bbox: { x0, y0, x1, y1 } }] }]
 * and `point` is the click, in the same pixels; `scale` is pixels per screen
 * point. A wide gap ends a run, so neighboring buttons stay apart. `cut` says
 * the run reaches the edge of a picture `width` pixels wide, so it may go on.
 * `within` ({ x0, x1 }) leaves out what is beside the clicked window.
 */
function textAtPoint(lines, point, { scale = 1, width = Infinity, within = null } = {}) {
  let best = { text: '', confidence: 0, cut: false };
  let bestDistance = Infinity;
  for (const line of lines || []) {
    // Kept in reading order: a button's border can widen the box of one word
    // past the word before it.
    const words = (line.words || []).filter(({ text, bbox }) => bbox && /[\p{L}\p{N}]/u.test(text)
      // A button's side read as "1" or "l" is far thinner than a letter.
      && (text.length > 1 || (bbox.x1 - bbox.x0) > (bbox.y1 - bbox.y0) * 0.15)
      && (!within || ((bbox.x0 + bbox.x1) / 2 >= within.x0 && (bbox.x0 + bbox.x1) / 2 <= within.x1)));
    const runs = [];
    let doubt = null; // an unreadable word, which makes the text beside it less sure
    for (const word of words) {
      const { x0, y0, x1, y1 } = word.bbox;
      const joins = (other) => other && x0 - other.x1 <= Math.max(other.y1 - other.y0, y1 - y0) * 0.9;
      const run = runs[runs.length - 1];
      if (word.confidence < MIN_WORD_CONFIDENCE) {
        if (joins(run)) run.confidence = Math.min(run.confidence, word.confidence);
        doubt = { ...word.bbox, confidence: word.confidence };
        continue;
      }
      const confidence = joins(doubt) ? Math.min(doubt.confidence, word.confidence) : word.confidence;
      doubt = null;
      if (joins(run)) {
        run.text += ` ${word.text}`;
        Object.assign(run, { confidence: Math.min(run.confidence, confidence), x0: Math.min(run.x0, x0), y0: Math.min(run.y0, y0), x1: Math.max(run.x1, x1), y1: Math.max(run.y1, y1) });
      } else {
        runs.push({ text: word.text, confidence, x0, y0, x1, y1 });
      }
    }
    for (const run of runs) {
      // One letter or digit is nearly always an icon read as text.
      const { length } = run.text.replace(/[^\p{L}\p{N}]/gu, '');
      if (!/\p{L}/u.test(run.text) || length < 2 || (length < 4 && run.confidence < MIN_SHORT_TEXT_CONFIDENCE)) continue;
      const dx = Math.max(run.x0 - point.x, 0, point.x - run.x1) / scale;
      const dy = Math.max(run.y0 - point.y, 0, point.y - run.y1) / scale;
      if (dx > CLICK_TEXT_REACH.x || dy > CLICK_TEXT_REACH.y) continue;
      // Text on the click's own row beats a closer row above or below it.
      const distance = dx + dy * 4;
      if (distance < bestDistance) {
        best = { text: run.text, confidence: run.confidence, cut: run.x0 < CUT_MARGIN * scale || run.x1 > width - CUT_MARGIN * scale };
        bestDistance = distance;
      }
    }
  }
  return best;
}

function pickBestOcrPhrase(ocrText) {
  const text = String(ocrText || '').trim();
  if (!text) return '';
  let best = '';
  let bestScore = -Infinity;
  for (const rawLine of text.split(/\n+/)) {
    const line = normalizeWhitespace(rawLine);
    if (!line) continue;
    // For short lines (link text, button labels) try the FULL line first before splitting.
    // This preserves "Oracle | Cloud Applications and Cloud Platform" instead of splitting on |.
    // Full-line bonus (+35) nudges it ahead of its own fragments.
    const candidates = line.length <= 80
      ? [[line, 35], ...splitTitleFragments(line).map((f) => [f, 0])]
      : splitTitleFragments(line).map((f) => [f, 0]);
    for (const [part, bonus] of candidates) {
      if (!isUsefulTitleCandidate(part, { source: 'ocr' })) continue;
      const score = scoreCandidate(part, { source: 'ocr' }) + bonus;
      if (score > bestScore) {
        best = part;
        bestScore = score;
      }
    }
  }
  return best;
}

function isShortUiLabel(text) {
  const words = candidateWords(text);
  return words.length > 0 && words.length <= 2 && text.length <= 24;
}

function isDirectiveTitle(text) {
  const clean = displayText(text);
  if (!clean) return false;
  const lower = clean.toLowerCase();
  return ACTION_PREFIXES.some((prefix) => lower === prefix || lower.startsWith(`${prefix} `));
}

// Mouse buttons arrive as 'left'/'right'/'middle'/'x1' from the Windows hook and
// as 'button-1'..'button-N' (X11 numbering) on Linux; 'mouse' means unknown.
function normalizeMouseButton(button) {
  const raw = normalizeWhitespace(button || '').toLowerCase();
  if (!raw || raw === 'mouse' || raw === 'left' || raw === 'button-1') return 'left';
  if (raw === 'right' || raw === 'button-3') return 'right';
  if (raw === 'middle' || raw === 'button-2') return 'middle';
  return 'other';
}

// The identity a press is debounced by: left / right / middle under either
// platform's spelling, and any other button (Windows x1/x2, X11 button-8/9,
// Back and Forward) under its own name, so two different extra buttons
// pressed close together are still two clicks.
function mouseButtonKey(button) {
  const kind = normalizeMouseButton(button);
  if (kind !== 'other') return kind;
  return normalizeWhitespace(button || '').toLowerCase();
}

// What kind of click a capture was: 'right', 'middle', 'double' (a left button
// pressed twice inside the debounce window), 'left' for any other click, or ''
// when the capture was not a click. A right/middle button keeps its own name
// even when pressed twice.
function clickKindOf(clickMeta) {
  if (!clickMeta || clickMeta.button == null) return '';
  const button = normalizeMouseButton(clickMeta.button);
  if (button === 'right' || button === 'middle') return button;
  return button === 'left' && clickMeta.double ? 'double' : 'left';
}

const CLICK_IN = { right: 'rightClickIn', middle: 'middleClickIn', double: 'doubleClickIn' };
const CLICK_VERBS = { right: 'Right-click', middle: 'Middle-click', double: 'Double-click' };

// "Click"/"Select" for a plain left click, "Right-click"/... otherwise.
function clickVerb(clickKind, plainVerb = 'Click') {
  return CLICK_VERBS[clickKind] || plainVerb;
}

function verbForElementRole(role) {
  const clean = normalizeWhitespace(role).toLowerCase();
  if (!clean) return null;
  if (/(tab|menu item|menuitem|option|list item|tree item|radio button|dropdown list|combo box option|hyperlink|link)/.test(clean)) {
    return 'Select';
  }
  if (/(search box|searchbox|search field|search bar|search input)/.test(clean)) {
    return 'Search for';
  }
  if (/(button|check box|checkbox|toggle button|switch|item|command)/.test(clean)) {
    return 'Click';
  }
  if (/(text field|edit|combo box|textbox|text box|input|field)/.test(clean)) {
    return 'Click';
  }
  return null;
}

// A link or row can be named with a whole paragraph.
const MAX_TARGET_CHARS = 70;

function shortenTarget(text) {
  if (text.length <= MAX_TARGET_CHARS) return text;
  const cut = text.slice(0, MAX_TARGET_CHARS);
  const space = cut.lastIndexOf(' ');
  return `${cut.slice(0, space > MAX_TARGET_CHARS / 2 ? space : MAX_TARGET_CHARS).replace(/[\s\p{P}]+$/u, '')}…`;
}

function formatCaptureTitle(text, { source = 'ocr', metadata = {}, clickKind = '', t = ENGLISH } = {}) {
  const action = (verb, target) => t(CAPTURE_TITLE_TEXT[verb], { target });
  const clean = shortenTarget(displayText(text));
  if (!clean) return '';

  if (isDirectiveTitle(clean)) {
    return sentenceCase(clean);
  }

  const roleVerb = (source === 'ocr' || source === 'element') ? verbForElementRole(metadata.elementRole) : null;
  if (roleVerb) {
    // "Search for" describes the search, not the mouse button, so it is kept.
    return action(roleVerb === 'Search for' ? roleVerb : clickVerb(clickKind, roleVerb), sentenceCase(clean));
  }

  if (source === 'window' || source === 'app') {
    return action('Open', sentenceCase(clean));
  }

  if (source === 'ocr' || source === 'element') {
    return clickKind || isShortUiLabel(clean) ? action(clickVerb(clickKind), sentenceCase(clean)) : sentenceCase(clean);
  }

  return sentenceCase(clean);
}

function pickBestFragment(text, source) {
  const fragments = splitTitleFragments(text).filter((line) => isUsefulTitleCandidate(line, { source }));
  if (!fragments.length) return '';
  let best = '';
  let bestScore = -Infinity;
  for (const part of fragments) {
    const score = scoreCandidate(part, { source });
    if (score > bestScore) {
      best = part;
      bestScore = score;
    }
  }
  return best;
}

function pickBestTitleFragment(text, { source = 'window', metadata = {}, t = ENGLISH } = {}) {
  const best = pickBestFragment(text, source);
  return best ? formatCaptureTitle(best, { source, metadata, t }) : '';
}

/** A field someone types in: what it shows may be what they typed. */
function isInputField(metadata = {}) {
  return /^(edit|text field|input|field|combo box|textbox|text box)$/i.test(normalizeWhitespace(metadata.elementRole || ''));
}

function isPasswordField(metadata = {}) {
  const role = normalizeWhitespace(metadata.elementRole || '').toLowerCase();
  return Boolean(metadata.elementIsPassword) ||
    (/^(edit|text field|input|field|textbox|text box)$/.test(role) &&
      /password|passcode|\bpin\b/i.test(metadata.elementLabel || ''));
}

/**
 * The title a new capture gets, from what was clicked. `t` is the
 * interface translator: the words StepForge adds ("Click", "in {app}") are
 * translated, and names read from the screen are kept as they are.
 */
function buildCaptureTitle({ mode = 'fullscreen', metadata = {}, ocrText = '', clickKind = '', t = ENGLISH } = {}) {
  const app = cleanAppName(metadata.appName);
  const qualify = title => app ? qualifyTitleWithApp(title, metadata.appName, t) : title;
  const action = (verb, target) => t(CAPTURE_TITLE_TEXT[verb], { target });

  // "Explorer (Ctrl+Shift+E)": the shortcut is not part of the name.
  const label = displayText(String(metadata.elementLabel || '').replace(/\s*\(?\b(?:(?:Ctrl|Alt|Shift|Cmd|Win)\+)+[^\s()+]+\)?\s*$/i, ''));
  const role = normalizeWhitespace(metadata.elementRole || '').toLowerCase();

  // Name the field, never its existing value. A clicked field can contain text
  // from an earlier action (or credentials); that is not evidence of typing.
  // A right-, middle- or double-click on a field opens a menu or selects text
  // rather than entering anything, so it is named for the click instead.
  const clicked = CLICK_VERBS[clickKind];
  if (isPasswordField(metadata)) {
    return qualify(clicked ? action(clicked, t(CAPTURE_TITLE_TEXT.passwordField)) : t(CAPTURE_TITLE_TEXT.enterPassword));
  }
  if (isInputField(metadata)) {
    if (clicked) return qualify(action(clicked, label || t(CAPTURE_TITLE_TEXT.textField)));
    return qualify(label ? action('Enter', label) : t(CAPTURE_TITLE_TEXT.enterText));
  }

  // Close only the target established by accessible ancestry. A generic Close
  // button in a web dialog must not be described as closing the browser.
  const isClose = role === 'button' &&
    (/^close(?: tab| window)?$/i.test(label) || metadata.elementAutomationId === 'Close');
  if (isClose && metadata.parentTabTitle) {
    return qualify(t(CAPTURE_TITLE_TEXT.closeTab, { tab: displayText(metadata.parentTabTitle) }));
  }
  if (isClose && metadata.inTitleBar) return app ? t(CAPTURE_TITLE_TEXT.closeApp, { app }) : t(CAPTURE_TITLE_TEXT.closeWindow);

  // Accessible control names describe the actual target, unlike a wide OCR
  // crop that can include neighboring buttons. Preserve names containing pipes.
  if (label && !/^(window|pane|document|group|custom)$/.test(role) && !isPathOrUrlLike(label) &&
      (verbForElementRole(role) || isUsefulTitleCandidate(label, { source: 'element' }))) {
    return qualify(formatCaptureTitle(label, { source: 'element', metadata, clickKind, t }));
  }

  const ocrPhrase = pickBestOcrPhrase(ocrText);
  if (ocrPhrase) return qualify(formatCaptureTitle(ocrPhrase, { source: 'ocr', metadata, clickKind, t }));

  // 6. Window title (browser suffix + app name stripped) → page title or search query.
  const strippedWindowTitle = stripBrowserNameSuffix(metadata.windowTitle || '', metadata.appName);
  if (strippedWindowTitle) {
    const searchQuery = extractSearchQuery(strippedWindowTitle);
    if (searchQuery) {
      // The search was the previous step: this is a click on its results page.
      return qualify(t(CAPTURE_TITLE_TEXT.searchResult, { query: sentenceCase(searchQuery) }));
    }
    const page = pickBestFragment(strippedWindowTitle, 'window');
    // A click on an empty spot or an icon without a name: say where it was.
    if (page && clickKind) return qualify(t(CAPTURE_TITLE_TEXT[CLICK_IN[clickKind] || 'clickIn'], { window: shortenTarget(page) }));
    if (page) return formatCaptureTitle(page, { source: 'window', metadata, t });
  }

  // 7. App name alone as last resort.
  const appPhrase = pickBestTitleFragment(metadata.appName, { source: 'app', metadata, t });
  if (appPhrase) return appPhrase;

  return defaultCaptureTitle(mode, t);
}

/** The title a capture gets when nothing better is known: "Screen capture". */
function defaultCaptureTitle(mode, t = ENGLISH) {
  return t(DEFAULT_CAPTURE_TITLES[mode] || 'Capture');
}

// Default titles in every interface language, so a step still counts as
// untitled after the language changes.
const AUTOMATIC_CAPTURE_TITLES = new Set(inEveryLanguage([...Object.values(DEFAULT_CAPTURE_TITLES), 'Capture']));

/** Whether `title` is a default capture title, in any interface language. */
function isAutomaticCaptureTitle(title) {
  return AUTOMATIC_CAPTURE_TITLES.has(title);
}

function plainTextToHtml(text) {
  // Blank lines separate paragraphs; single line breaks stay as <br>.
  return String(text == null ? '' : text)
    .replace(/\r\n?/g, '\n')
    .split(/\n\s*\n/)
    .map((para) => para.split('\n').map(normalizeWhitespace).filter(Boolean).join('\n'))
    .filter(Boolean)
    .map((para) => `<p>${escapeHtml(para).replace(/\n/g, '<br>')}</p>`)
    .join('');
}

function normalizeOllamaHost(host) {
  const raw = normalizeWhitespace(host);
  if (!raw) return '';
  if (/^https?:\/\//i.test(raw)) return raw.replace(/\/+$/, '');
  return `http://${raw.replace(/\/+$/, '')}`;
}

/**
 * Validate a configured Ollama endpoint: an http(s) URL, on this computer or
 * another one. Returns { ok, host, reason }.
 */
function validateOllamaHost(host) {
  // A scheme other than http(s) (ftp://, file://) isn't a host to prefix with http://.
  const typed = String(host || '').trim();
  if (/^[a-z][a-z0-9+.-]*:\/\//i.test(typed) && !/^https?:\/\//i.test(typed)) {
    return { ok: false, host: typed, reason: 'Ollama host must use http or https.' };
  }
  const normalized = normalizeOllamaHost(host);
  if (!normalized) return { ok: false, host: '', reason: 'No Ollama host configured.' };
  let url;
  try {
    url = new URL(normalized);
  } catch {
    return { ok: false, host: normalized, reason: 'Ollama host is not a valid URL.' };
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') {
    return { ok: false, host: normalized, reason: 'Ollama host must use http or https.' };
  }
  return { ok: true, host: normalized, reason: '' };
}

// What each AI target writes. 'all' (title + description) is what capture
// auto-documentation uses; 'step' also writes the step's blocks.
const AI_TARGETS = ['title', 'description', 'all', 'blocks', 'step'];
const writesTitle = (target) => ['title', 'all', 'step'].includes(target);
const writesDescription = (target) => ['description', 'all', 'step'].includes(target);
const writesBlocks = (target) => ['blocks', 'step'].includes(target);

// AI may add at most this many new blocks to a step in one request, so a
// chatty model cannot bury a step in filler notes.
const MAX_NEW_AI_BLOCKS = 2;

// AI writes in the interface language (core/i18n.js), named in the system
// prompt and again in the last rules, where small models heed it most.
// Without it they mix languages: the prompt is English, and so are the
// titles StepForge builds at capture time. Unknown codes write English.
function writingLanguage(code) {
  return LANGUAGES.find((l) => l.code === code) || LANGUAGES[0];
}

function writerSystemPrompt(language) {
  return `You are a technical documentation writer. Write every text value in ${language.english}; keep the JSON keys exactly as the schema names them. Emit only valid JSON matching the schema. Never add commentary or markdown.`;
}

function writingLanguageRules(language) {
  const name = language.english;
  return [
    `- Write in ${name}. Where the steps, the capture context, a draft or a suggested title use another language, translate them into ${name}.`,
    '- Do not translate the names of buttons, menus, fields and windows as they appear on screen, or code, commands, file paths, URLs and [[placeholder]] tokens: write them exactly as they are.',
  ];
}

function normalizeAiLevel(level) {
  const key = normalizeWhitespace(level).toLowerCase();
  return AI_LEVEL_ALIASES.get(key) || (TEXTBLOCK_LEVELS.includes(key) ? key : 'info');
}

function normalizeAiPosition(position) {
  const key = normalizeWhitespace(position).toLowerCase();
  return TEXTBLOCK_POSITIONS.includes(key) ? key : 'after-description';
}

// A description paragraph holding nothing but a placeholder (such as a
// [[stepforge]] credit) is never shown to the model. It is kept verbatim at
// the start or end of the description, wherever the user put it.
const PINNED_LEADING_RE = /^<(p|div)>\s*\[\[[A-Za-z0-9_ .-]+\]\]\s*<\/\1>/;
const PINNED_TRAILING_RE = /<(p|div)>\s*\[\[[A-Za-z0-9_ .-]+\]\]\s*<\/\1>$/;

function splitPinnedParagraphs(html) {
  let body = String(html || '').trim();
  const before = [];
  const after = [];
  for (let m = PINNED_LEADING_RE.exec(body); m; m = PINNED_LEADING_RE.exec(body)) {
    before.push(m[0]);
    body = body.slice(m[0].length).trim();
  }
  for (let m = PINNED_TRAILING_RE.exec(body); m; m = PINNED_TRAILING_RE.exec(body)) {
    after.unshift(m[0]);
    body = body.slice(0, m.index).trim();
  }
  return { before, body, after };
}

/** Plain text of a description without its pinned placeholder paragraphs. */
function descriptionForAi(html) {
  return htmlToText(splitPinnedParagraphs(html).body);
}

/** AI-written description HTML, with the original's pinned paragraphs kept in place. */
function withPinnedParagraphs(originalHtml, newHtml) {
  const { before, after } = splitPinnedParagraphs(originalHtml);
  return [...before, newHtml, ...after].join('');
}

/**
 * One block from a model or agent, normalized. `bodyToHtml` converts a text
 * block's body: plain text from local models, Markdown from agents.
 */
function normalizeAiBlock(block, { bodyToHtml = plainTextToHtml } = {}) {
  if (!block || typeof block !== 'object') return null;
  const kind = normalizeWhitespace(block.kind).toLowerCase();
  // The id the model echoed back, if any: it names an existing block to
  // rewrite. The normalized block always gets a fresh id of its own.
  const sourceId = normalizeWhitespace(block.id) || null;
  const order = Number.isFinite(block.order) ? block.order : null;
  if (kind === 'text') {
    return {
      ...normalizeTextBlock({
        order,
        position: normalizeAiPosition(block.position),
        level: normalizeAiLevel(block.level),
        title: displayText(block.title),
        descriptionHtml: bodyToHtml(String(block.body ?? block.description ?? block.text ?? '')),
      }, order),
      kind: 'text',
      sourceId,
      hasLevel: Boolean(normalizeWhitespace(block.level)),
    };
  }
  if (kind === 'code') {
    return {
      ...normalizeCodeBlock({
        order,
        language: displayText(block.language).toLowerCase(),
        code: String(block.code ?? ''),
      }, order),
      kind: 'code',
      sourceId,
    };
  }
  if (kind === 'table') {
    const rows = Array.isArray(block.rows)
      ? block.rows.map((row) => (Array.isArray(row) ? row.map((cell) => normalizeWhitespace(cell)) : []))
      : [];
    return { ...normalizeTableBlock({ order, rows }, order), kind: 'table', sourceId };
  }
  return null;
}

function parseAiJson(raw) {
  let data = raw;
  if (typeof raw === 'string') {
    const trimmed = raw.trim().replace(/^```(?:json)?\s*|\s*```$/g, '');
    const start = trimmed.indexOf('{');
    const end = trimmed.lastIndexOf('}');
    const jsonText = start >= 0 && end > start ? trimmed.slice(start, end + 1) : trimmed;
    data = JSON.parse(jsonText);
  }
  if (!data || typeof data !== 'object' || Array.isArray(data)) {
    throw new Error('AI response must be a JSON object');
  }
  return data;
}

function normalizeAiPatch(raw) {
  const data = parseAiJson(raw);
  return {
    title: displayText(data.title),
    descriptionHtml: plainTextToHtml(data.description ?? data.descriptionText ?? ''),
    blocks: Array.isArray(data.blocks)
      ? data.blocks.map((block) => normalizeAiBlock(block)).filter(Boolean)
      : [],
  };
}

/** Guide-level patch: the guide's title and introduction. */
function normalizeGuidePatch(raw) {
  const data = parseAiJson(raw);
  return {
    title: displayText(data.title),
    descriptionHtml: plainTextToHtml(data.description ?? ''),
  };
}

function summarizeBlocks(step = {}) {
  const parts = [];
  for (const block of step.textBlocks || []) {
    const body = htmlToText(block.descriptionHtml || '');
    parts.push(`- Text (${block.level || 'info'}, ${block.position || 'after-description'}): ${block.title || ''}${body ? ` — ${body}` : ''}`.trim());
  }
  for (const block of step.codeBlocks || []) {
    const code = String(block.code || '').trim();
    parts.push(`- Code (${block.language || 'plain'}):\n${code || '(empty)'}`);
  }
  for (const block of step.tableBlocks || []) {
    const rows = Array.isArray(block.rows) ? block.rows.length : 0;
    const cols = rows > 0 && Array.isArray(block.rows[0]) ? block.rows[0].length : 0;
    parts.push(`- Table (${rows}x${cols})`);
  }
  return parts.length ? parts.join('\n') : '(none)';
}

/** The step's blocks as the JSON the model reads and echoes back by id. */
function blocksForAi(step = {}) {
  return orderedBlocks(step).map((block) => {
    if (block.kind === 'text') {
      return {
        id: block.id,
        kind: 'text',
        level: block.level || 'info',
        title: block.title || '',
        body: descriptionForAi(block.descriptionHtml),
      };
    }
    if (block.kind === 'code') {
      return { id: block.id, kind: 'code', language: block.language || '', code: blockText(block) };
    }
    return { id: block.id, kind: 'table', rows: Array.isArray(block.rows) ? block.rows : [] };
  });
}

const UNTITLED_STEP = new Set(inEveryLanguage(['Untitled step']));

function isPlaceholderTitle(title) {
  return !title || isAutomaticCaptureTitle(title) || UNTITLED_STEP.has(title);
}

function summarizeStepForAi(step = {}) {
  const titleLine = isPlaceholderTitle(step.title)
    ? 'Step title: (not set — generate a specific action title from the capture context)'
    : `Step title: ${step.title}`;
  const descText = descriptionForAi(step.descriptionHtml);
  return [
    titleLine,
    `Step description: ${descText || '(empty)'}`,
    `Step status: ${step.status || 'todo'}`,
    `Blocks:\n${summarizeBlocks(step)}`,
  ].join('\n');
}

function summarizeGuideForAi(guide = {}) {
  return [
    `Guide title: ${guide.title || '(untitled)'}`,
    `Guide description: ${descriptionForAi(guide.descriptionHtml) || '(empty)'}`,
  ].join('\n');
}

function hasRichCaptureContext(captureContext) {
  if (!captureContext) return false;
  const ocr = normalizeWhitespace(captureContext.ocrText || '');
  const win = normalizeWhitespace(captureContext.windowTitle || '');
  const app = normalizeWhitespace(captureContext.appName || '');
  const element = normalizeWhitespace(captureContext.elementLabel || '');
  // Any non-trivial context signal is enough — even just an app name.
  return ocr.length > 3 || win.length > 2 || app.length > 1 || element.length > 1;
}

function hasBlur(step) {
  return Boolean(step && (step.annotations || []).some((ann) => ann.type === 'blur'));
}

function buildAiPrompt({
  target = 'all',
  guide = null,
  step = null,
  captureContext = null,
  screenshotAttached = false,
  placeholders = [],
  language = 'en',
} = {}) {
  const lang = writingLanguage(language);
  const title = writesTitle(target);
  const description = writesDescription(target);
  const blocks = writesBlocks(target);
  const hasDraftTitle = step && !isPlaceholderTitle(step.title);
  const descText = descriptionForAi(step?.descriptionHtml);
  const hasDraftDesc = Boolean(descText);
  const existingBlocks = step ? blocksForAi(step) : [];
  // OCR read the screen before any blur was drawn, so it may hold exactly
  // what the user blurred. Steps with blurs never send OCR text.
  const ocrText = captureContext && !hasBlur(step) ? captureContext.ocrText : '';

  const titleTask = hasDraftTitle
    ? 'improve the user\'s draft step title — keep their intent, make it read like professional documentation'
    : 'write a specific action title for this step using the capture context';
  const descriptionTask = hasDraftDesc
    ? 'improve the user\'s draft description — keep their intent, make it read like professional documentation'
    : 'write a 1–2 sentence description of what the user does in this step, using the capture context';
  const blocksTask = existingBlocks.length
    ? 'rewrite the step\'s blocks, and add a block only where the reader needs one'
    : 'add a block only where the reader needs one (warnings, tips, commands to type)';
  const targetText = [title && titleTask, description && descriptionTask, blocks && blocksTask]
    .filter(Boolean).join('; then ');

  const richContext = hasRichCaptureContext(captureContext ? { ...captureContext, ocrText } : null);

  // When the user already has a draft, surface it prominently so the model
  // knows exactly what text to polish rather than generating from scratch.
  const draftTitleLine = hasDraftTitle && title ? `User's draft title (rewrite this): "${step.title}"` : null;
  const draftDescLine = hasDraftDesc && description ? `User's draft description (rewrite this): "${descText}"` : null;

  const contextLines = [
    ...(captureContext ? [
      captureContext.windowTitle ? `Active window: ${captureContext.windowTitle}` : null,
      captureContext.appName ? `App: ${captureContext.appName}` : null,
      captureContext.elementLabel ? `UI element: ${captureContext.elementLabel}${captureContext.elementRole ? ` (${captureContext.elementRole})` : ''}` : null,
      ocrText ? `OCR text near click:\n${ocrText}` : null,
      (!hasDraftTitle || !title) && captureContext.titleCandidate
        ? `Suggested title: ${captureContext.titleCandidate}` : null,
    ] : []),
    screenshotAttached ? 'Screenshot: attached to this request.' : null,
    draftTitleLine,
    draftDescLine,
  ].filter(Boolean);

  const schema = [
    '{',
    title ? '  "title": string, // this step\'s title' : null,
    description ? '  "description": string, // this step\'s description' : null,
    blocks ? [
      '  "blocks": [{',
      '    "id"?: string,',
      '    "kind": "text" | "code" | "table",',
      '    "level"?: "info" | "warn" | "error" | "success",',
      '    "title"?: string,',
      '    "body"?: string,',
      '    "language"?: string,',
      '    "code"?: string,',
      '    "rows"?: string[][]',
      '  }]',
    ].join('\n') : null,
    '}',
  ].filter(Boolean).join('\n');

  const prompt = [
    'You write concise, action-focused step-by-step documentation for a desktop application guide.',
    'Return JSON only. No markdown fences, no commentary, no extra keys outside the schema below.',
    'Schema:',
    schema,
    '',
    `Target: ${targetText}.`,
    '',
    guide ? `The guide this step belongs to (context only — never copy it into the step):\n${summarizeGuideForAi(guide)}` : 'Guide: (not provided)',
    '',
    step ? `The step to write:\n${summarizeStepForAi(step)}` : 'Step: (not provided)',
    '',
    contextLines.length
      ? `Capture context:\n${contextLines.join('\n')}`
      : 'Capture context: (not available)',
    blocks ? `\nExisting blocks (JSON):\n${JSON.stringify(existingBlocks, null, 2)}` : null,
    (description || blocks) && placeholders.length ? `\n${placeholderPromptLines(placeholders).join('\n')}` : null,
    '',
    'Rules:',
    title ? `- "title" is this step's title, never the guide's title. Titles must be short imperative actions: "Click Save", "Select New document", "Open Settings"${lang.code === 'en' ? '' : ` (these examples are English; write yours in ${lang.english})`}.` : null,
    title ? '- NEVER output "Screen capture", "Window capture", "Region capture", or "Capture" as a title — always produce something specific.' : null,
    title ? (hasDraftTitle
      ? `- The user wrote their own title (shown above). Your only job is to polish its grammar and phrasing, and to translate it if it is not in ${lang.english}. Do NOT replace it with something different. Do NOT change what action or subject it describes.`
      : '- No title yet. Use the capture context (OCR text, window, app) to write a specific action title.') : null,
    description ? (hasDraftDesc
      ? `- The user wrote their own description (shown above). Polish the wording to sound professional, in ${lang.english}, but preserve every fact and intent they stated.`
      : '- No description yet. Write 1–2 sentences describing exactly what the user does.') : null,
    blocks && existingBlocks.length
      ? '- Rewrite every existing block listed above. Copy its "id" and "kind" so it is updated in place, and keep its meaning.'
      : null,
    blocks
      ? `- Add a new block (with no "id") only when the reader truly needs it: a warning before a risky action, a tip that saves time, or a command or value to type. Add at most ${MAX_NEW_AI_BLOCKS} new blocks; adding none is fine.`
      : null,
    blocks ? '- Block levels: "warn" for warnings, "error" for must-know information, "success" for tips, "info" for notes.' : null,
    blocks ? '- Never repeat the step description in a block.' : null,
    blocks ? null : '- Do NOT include a "blocks" key.',
    '- Keep every [[placeholder]] token (such as [[Product]]) exactly as written.',
    richContext
      ? '- Use the OCR text, window title, app name, and element info to make the documentation specific.'
      : '- Context is limited. Use the app name or window title if available; generate a reasonable action title.',
    screenshotAttached
      ? '- A screenshot is attached. Marks drawn on it, such as a circle or a number, show where the user clicked. Use it to resolve visual details, but do not mention the screenshot in the output.'
      : '- No screenshot is attached. Rely on OCR, the window title, app name, and element info.',
    '- Do NOT generate blocks that describe the technical capture process or mention OCR.',
    '- Do NOT invent details not supported by the capture context.',
    ...writingLanguageRules(lang),
  ].filter((l) => l !== null).join('\n');

  return {
    systemPrompt: writerSystemPrompt(lang),
    prompt,
  };
}

// Long guides are summarized for the guide-level prompt: each step's text is
// clipped and only the first steps are listed, so the prompt stays small.
const GUIDE_PROMPT_MAX_STEPS = 80;
const GUIDE_PROMPT_MAX_STEP_CHARS = 240;

/**
 * Prompt for the guide's own title and introduction, written from its steps.
 * `steps` are in guide order: { number, title, descriptionHtml }.
 */
function buildGuideAiPrompt({ guide = {}, steps = [], placeholders = [], language = 'en' } = {}) {
  const lang = writingLanguage(language);
  const clip = (text) => (text.length > GUIDE_PROMPT_MAX_STEP_CHARS
    ? `${text.slice(0, GUIDE_PROMPT_MAX_STEP_CHARS - 1)}…` : text);
  const outline = steps.slice(0, GUIDE_PROMPT_MAX_STEPS).map((step) => {
    const text = descriptionForAi(step.descriptionHtml);
    return `${step.number}. ${isPlaceholderTitle(step.title) ? '(untitled)' : step.title}${text ? ` — ${clip(text)}` : ''}`;
  });
  if (steps.length > GUIDE_PROMPT_MAX_STEPS) outline.push(`… and ${steps.length - GUIDE_PROMPT_MAX_STEPS} more steps`);
  const descText = descriptionForAi(guide.descriptionHtml);

  const prompt = [
    'You write the title and introduction of a step-by-step guide.',
    'Return JSON only. No markdown fences, no commentary, no extra keys outside the schema below.',
    'Schema:',
    '{ "title": string, "description": string }',
    '',
    `Current guide title: ${guide.title || '(none)'}`,
    `Current guide description: ${descText || '(empty)'}`,
    '',
    `Steps:\n${outline.join('\n') || '(none)'}`,
    ...(placeholders.length ? ['', ...placeholderPromptLines(placeholders)] : []),
    '',
    'Rules:',
    `- The title is short and says what the reader will get done, for example "Submit a lab in Canvas" or "Set up SSH keys on Ubuntu"${lang.code === 'en' ? '' : ` (these examples are English; write yours in ${lang.english})`}.`,
    `- If the current title already says what the guide does, keep it and only fix its grammar, translating it if it is not in ${lang.english}. If it is generic, such as "Untitled guide" or a capture time, replace it.`,
    descText
      ? `- The user wrote their own description (shown above). Polish the wording, in ${lang.english}, but keep every fact and intent they stated.`
      : '- Write a 1–3 sentence description of what the guide helps the reader do.',
    '- Mention something the reader needs before starting only if a step shows it. Never add generic requirements such as an internet connection or administrator rights.',
    '- Do not list the steps in the description.',
    '- Keep every [[placeholder]] token (such as [[Product]]) exactly as written.',
    '- Do NOT invent details the steps do not support.',
    ...writingLanguageRules(lang),
  ].join('\n');

  return {
    systemPrompt: writerSystemPrompt(lang),
    prompt,
  };
}

/**
 * Rewrite existing blocks matched by id, and append at most `maxNew` new ones.
 * Never deletes. Text block bodies get `placeholders` tokens for their values.
 */
function mergeAiBlocks(step, blocks, { maxNew = MAX_NEW_AI_BLOCKS, placeholders = [] } = {}) {
  const lists = {
    text: step.textBlocks || (step.textBlocks = []),
    code: step.codeBlocks || (step.codeBlocks = []),
    table: step.tableBlocks || (step.tableBlocks = []),
  };
  let order = nextBlockOrder(step);
  let added = 0;
  for (const block of blocks) {
    const list = lists[block.kind];
    if (!list) continue;
    const existing = block.sourceId ? list.find((candidate) => candidate.id === block.sourceId) : null;
    if (existing) {
      if (block.kind === 'text') {
        if (block.title) existing.title = block.title;
        if (htmlToText(block.descriptionHtml)) {
          existing.descriptionHtml = sanitizeHtml(withPinnedParagraphs(existing.descriptionHtml,
            substitutePlaceholders(block.descriptionHtml, placeholders)));
        }
        if (block.hasLevel) existing.level = block.level;
      } else if (block.kind === 'code') {
        if (block.code) existing.code = block.code;
        if (block.language) existing.language = block.language;
      } else if (block.rows.length) {
        existing.rows = block.rows;
      }
      continue;
    }
    if (added >= maxNew) continue;
    const { kind, sourceId, hasLevel, ...fields } = block;
    if (kind === 'text' && !fields.title && !htmlToText(fields.descriptionHtml)) continue;
    if (kind === 'code' && !fields.code) continue;
    if (kind === 'table' && !fields.rows.length) continue;
    if (kind === 'text') fields.descriptionHtml = substitutePlaceholders(fields.descriptionHtml, placeholders);
    list.push({ ...fields, order: order++ });
    added += 1;
  }
}

/**
 * Apply a model's patch to a step. `placeholders` (usable ones, see
 * core/ai-placeholders.js) replace their values with [[tokens]] in the
 * AI-written description and block text.
 */
function applyAiPatchToStep(step, patch, { target = 'all', guideTitle = '', placeholders = [] } = {}) {
  const next = deepClone(step);
  // Small models sometimes answer with the guide's title. A step that already
  // has a real title keeps it rather than taking the guide's.
  const copiedGuideTitle = Boolean(guideTitle) && !isPlaceholderTitle(step.title)
    && normalizeWhitespace(patch.title).toLowerCase() === normalizeWhitespace(guideTitle).toLowerCase();
  if (writesTitle(target) && patch.title && !copiedGuideTitle) {
    next.title = displayText(patch.title);
  }
  if (writesDescription(target) && patch.descriptionHtml) {
    next.descriptionHtml = sanitizeHtml(withPinnedParagraphs(step.descriptionHtml,
      substitutePlaceholders(patch.descriptionHtml, placeholders)));
  }
  if (writesBlocks(target) && Array.isArray(patch.blocks) && patch.blocks.length) {
    mergeAiBlocks(next, patch.blocks, { placeholders });
  }
  if (!next.image) {
    const hasBody = Boolean(
      next.title ||
      htmlToText(next.descriptionHtml || '') ||
      (next.textBlocks || []).length ||
      (next.codeBlocks || []).length ||
      (next.tableBlocks || []).length,
    );
    if (hasBody) next.kind = 'content';
  }
  return next;
}

function applyGuidePatch(guide, patch, { placeholders = [] } = {}) {
  const next = deepClone(guide);
  if (patch.title) next.title = displayText(patch.title);
  if (patch.descriptionHtml) {
    next.descriptionHtml = sanitizeHtml(withPinnedParagraphs(guide.descriptionHtml,
      substitutePlaceholders(patch.descriptionHtml, placeholders)));
  }
  return next;
}

module.exports = {
  AI_TARGETS,
  normalizeMouseButton,
  mouseButtonKey,
  clickKindOf,
  DEFAULT_CAPTURE_TITLES,
  CAPTURE_TITLE_TEXTS,
  buildCaptureTitle,
  defaultCaptureTitle,
  isAutomaticCaptureTitle,
  inEveryLanguage,
  isPasswordField,
  isInputField,
  plainTextToHtml,
  normalizeOllamaHost,
  validateOllamaHost,
  parseAiJson,
  normalizeAiPatch,
  normalizeGuidePatch,
  buildAiPrompt,
  buildGuideAiPrompt,
  applyAiPatchToStep,
  applyGuidePatch,
  normalizeAiBlock,
  mergeAiBlocks,
  splitPinnedParagraphs,
  withPinnedParagraphs,
  isPlaceholderTitle,
  descriptionForAi,
  blocksForAi,
  summarizeStepForAi,
  summarizeGuideForAi,
  displayText,
  normalizeWhitespace,
  scoreCandidate,
  pickBestOcrPhrase,
  textAtPoint,
};
