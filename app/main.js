'use strict';

const path = require('node:path');
const fs = require('node:fs');
const { createHash } = require('node:crypto');
const { pathToFileURL } = require('node:url');
const {
  app, BrowserWindow, ipcMain, dialog, shell, nativeTheme, globalShortcut,
  clipboard, ClipboardItem, nativeImage, safeStorage, screen, powerSaveBlocker, session, desktopCapturer,
} = require('electron');

const { GuideStore } = require('../core/store');
const { libraryLocationFor } = require('./data-dir');
const { Settings } = require('../core/settings');
const settingsFile = require('../core/settings-file');
const { addWelcomeGuide, isNewLibrary } = require('../core/welcome-guide');
const { saveGuideFromEditor, saveStepFromEditor, saveCropFromEditor, stepsNotIn } = require('../core/editor-save');
const flowchartModel = require('../core/flowchart');
const { descriptionToMarkdown, descriptionFromMarkdown } = require('../core/description-markdown');
const { GoogleDrive } = require('./google-drive');
const { OneDrive } = require('./onedrive');
const { Dropbox } = require('./dropbox');
const { WebDAV } = require('./webdav');
const { RedactionService, bitmapToPpm } = require('./redaction');
const { forgetScreenshotChecks } = require('../core/redaction');
const { Confluence, pageFromExport } = require('./confluence');
const { createConfluenceSession } = require('./confluence-session');
const { WikiJs, pageFromExport: wikiPageFromExport, normalizePagePath, normalizeLocale, normalizePublishOptions: normalizeWikiPublishOptions,
  validConnectArgs: validWikiConnectArgs, validCodeArgs: validWikiCodeArgs, validPublishArgs: validWikiPublishArgs } = require('./wikijs');
const { GitHubPages } = require('./github-pages');
const { Notion } = require('./notion');
const { SharePoint } = require('./sharepoint');
const { BookStack } = require('./bookstack');
const { GitLabPages } = require('./gitlab-pages');
const { Zendesk } = require('./zendesk');
const { pageFromHtml } = require('./publish-account');
const { EXPIRY_DAYS, titleFromHtml } = require('../core/pages-site');
const { TransferMeter } = require('../core/transfer-meter');
const { CloudSync } = require('../core/cloud-sync');
const { SharedSettings } = require('../core/shared-settings');
const { createCredentialVault } = require('./credential-vault');
const { SearchIndex } = require('../core/search');
const { findMatches, applyReplacements, isMatchArg } = require('../core/find-replace');
const { TemplateManager, FORMATS, FORMAT_LABELS } = require('../core/templates');
const { BrandingStore, brandTemplateDefaults, checkFileSize, cssFromFile, profileAssetIds, MAX_CSS_CHARS } = require('../core/branding');
const { MAX_REQUEST_CHARS: MAX_BRAND_CSS_REQUEST_CHARS } = require('../core/ai-brand-css');
const { buildSampleAst } = require('../core/branding-sample');
const { setImageCodec, rasterToPng, sniffImageFormat, readImageSize, optimizeScreenshot, imagePreviewUrl } = require('../core/image-format');
const { previewFrameAllowed } = require('../core/export-preview');
const { markdownTarget } = require('../exporters/markdown');
const { optimizeGuideImages, convertStepsToWebp } = require('../core/image-optimize');
const { atomicWriteFileSync } = require('../core/util');
const { renderCard } = require('../core/render-pool');
const { createImageCodec } = require('../core/image-codec');
const { AI_TARGETS } = require('../core/text-intel');
const { agentChangesSince, agentChangesStamp } = require('../core/agent-changes');
const { runExport, EXPORTERS, FORMAT_INFO, FORMAT_ORDER } = require('../exporters');
const { preferSmallerImages } = require('../exporters/clipboard');
const { runExportInWorker, runPreviewInWorker, warmInBackground, stopWarming } = require('./export-runner');
const { exportGuideArchive, importGuideArchive, saveLinkedGuide, archiveArgument } = require('../core/archive');
const {
  createSnapshot, listSnapshots, restoreSnapshot, autoSnapshotIfDue, convertZipSnapshots, compareSnapshot, snapshotFile,
} = require('../core/snapshots');
const { readLock } = require('../core/locks');
const { resolveCodeStyle } = require('../core/code-highlight');
const CaptureService = require('./platform/capture-service').captureServiceClass();
const { TextIntelService } = require('./text-intel');
const { keepProcessesResponsive, restorePriorities } = require('./win-power');
const { zoomShortcutFromInputEvent } = require('./shortcut-utils');
const security = require('./security');
const { linuxPasswordStore } = require('./platform/linux/password-store');
const { syncedFolders, syncServiceFor } = require('./synced-folders');
const windowsStore = require('./windows-store');
const supportPrompt = require('../core/support-prompt');
const i18n = require('../core/i18n');
const LOCALES = require('../core/locales');
const { t, tn, setUiLanguage } = require('../core/ui-text');
const PACKAGE_JSON = require(path.join(__dirname, '..', 'package.json'));
// Linux packages launch the bundled Electron against /opt/stepforge, so
// app.isPackaged is false there too. Only a source checkout is a dev build.
const devBuild = !app.isPackaged && fs.existsSync(path.join(__dirname, '..', '.git'));

const APP_ID = 'com.stepforge.app';

// The portable Windows build keeps everything it writes in the temporary
// folder its launcher deletes on exit (app/portable.js). Decided before the
// app is ready, because Chromium opens its profile then.
const portableApp = require('./portable');
const portable = portableApp.portableMode({ packaged: app.isPackaged });
portableApp.clearLauncherVariables();
if (portable) portableApp.usePortablePaths(app, portable);

if (process.platform === 'win32') {
  app.setAppUserModelId(APP_ID);
}

// Keep capture working on battery. In a power-saving plan on DC power, Windows
// applies Power Throttling (EcoQoS) to background work — and StepForge records
// with its window hidden, so the frame-capture worker renderer is exactly the
// kind of "background" process the OS slows down. A throttled worker can't
// sample the screen fast enough, so every click finds no fresh frame and the
// recording falls apart (the bug only ever reproduced on battery). These
// switches stop Chromium from de-prioritising and timer-throttling the hidden
// worker; win-power.js additionally opts the OS processes out of EcoQoS.
app.commandLine.appendSwitch('disable-background-timer-throttling');
app.commandLine.appendSwitch('disable-renderer-backgrounding');
app.commandLine.appendSwitch('disable-backgrounding-occluded-windows');

// Sign-ins are stored with safeStorage, which needs the system keyring. See
// platform/linux/password-store.js for the desktops Chromium misses.
if (process.platform === 'linux') {
  const passwordStore = linuxPasswordStore({ hasSwitch: app.commandLine.hasSwitch('password-store') });
  if (passwordStore) app.commandLine.appendSwitch('password-store', passwordStore);
}

// On KDE Plasma Wayland, global hotkeys only work through the GlobalShortcuts
// portal; Plasma asks once which shortcuts StepForge may use. Keep any
// features the launcher already enabled.
const plasmaWayland = require('./platform/linux/desktop').waylandCaptureDesktop() === 'plasma';
if (plasmaWayland) {
  const features = app.commandLine.getSwitchValue('enable-features');
  app.commandLine.appendSwitch('enable-features', [features, 'GlobalShortcutsPortal'].filter(Boolean).join(','));
}

/**
 * StepForge main process. Optional AI and Google Drive integrations are opt-in.
 * No telemetry or update checks. The renderer is sandboxed; this is the full
 * privileged surface.
 */

let store;
let libraryLocation;
let settings;
let imageCodec = null;

let searchIndex;
let templates;
let branding;
let capture;
let textIntel;
// Finds and blurs private details in screenshots (app/redaction.js).
let redactor;
let googleDrive;
// Every sync service by id. One of them, settings cloud.provider, syncs.
let cloudProviders = {};
let cloudConnectingTo = null;
// The sign-in page last opened in the browser, kept while that sign-in waits.
let cloudSignInLink = null;
let githubPages;
// Publishing to Confluence, in its own browser session (cookies, smart cards).
let confluence;
let confluenceSession;
let confluenceCertificates;
// Publishing to Wiki.js 3 (REST) and 2 (GraphQL), with no cookies kept.
let wikijs;
// Settings → Accounts → Publishing: Notion, SharePoint, BookStack, GitLab Pages, Zendesk.
let publishers = {};
let cloudSync;
let cloudConnecting = false;
let cloudTesting = false;
let cloudEditorDirty = false;
// Synced settings wait while Settings is open, so saving it can't undo them.
let settingsOpen = false;

// The sync services, in the order Settings → Accounts lists them.
const CLOUD_LABELS = { google: 'Google Drive', onedrive: 'OneDrive', dropbox: 'Dropbox', webdav: 'Nextcloud' };
const activeCloud = () => cloudProviders[settings.get('cloud.provider')] || googleDrive;

function cloudStatus() {
  const drive = activeCloud();
  return {
    ...drive.status(), ...cloudSync.status, enabled: settings.get('cloud.enabled') === true,
    provider: drive.id, providerLabel: drive.label, providerShort: drive.short,
    providers: Object.fromEntries(Object.values(cloudProviders).map((p) => [p.id, { available: p.available, connected: p.status().connected }])),
  };
}

// Blur private details in a new capture when Settings asks for it. Resolves
// with how many blurs were added; errors never interrupt capturing.
async function blurNewCapture(guideId, stepId, { notify = true } = {}) {
  if (settings.get('redaction')?.onCapture !== true || !redactor) return 0;
  try {
    const added = await redactor.checkStep(guideId, stepId);
    if (added && notify) sendToRenderer('step:updated', { guideId, step: store.getStep(guideId, stepId), reason: 'redaction', added });
    return added;
  } catch (err) {
    console.error(`[stepforge] private-detail check failed: ${err && err.message}`);
    return 0;
  }
}

// A recording saves its screenshots as PNG to keep up with quick clicking;
// once it is over they become WebP (core/image-optimize.js), several at once.
async function convertRecordingToWebp(guideId, stepIds) {
  if (settings.get('images.format') !== 'webp') return;
  const options = redactor ? redactor.options() : null;
  const report = await convertStepsToWebp(store, guideId, stepIds, {
    codec: imageCodec,
    lossless: settings.get('images.lossless') !== false,
    webpQuality: settings.get('images.webpQuality'),
    // A step already checked for private details stays checked: the
    // picture is the same, only its file changed.
    beforeRewrite: (step) => Boolean(options && step.redaction?.checked
      && step.redaction.checked === redactor.checkedKey(guideId, step, options)),
    afterRewrite: (saved, wasChecked) => {
      if (!wasChecked) return;
      saved.redaction = { ...saved.redaction, checked: redactor.checkedKey(guideId, saved, options) };
      try { store.saveStep(guideId, saved, { expectedRevision: saved.revision, touch: false }); } catch { /* checked again on export */ }
    },
  });
  for (const error of report.errors) console.error(`[stepforge] converting a screenshot to WebP failed: ${error.message}`);
  // The editor needs no reload: it shows screenshots by step, and its next
  // save of a step merges with the newer stored one (core/editor-save.js).
  if (report.converted) cloudSync?.markChanged(guideId);
}

// StepForge syncs with one account at a time. Switching keeps every guide on
// this computer and everything already stored with the previous service.
async function useCloud(target) {
  if (activeCloud() !== target) {
    cloudSync.stop();
    await cloudSync.running;
    cloudSync.setDrive(target);
    settings.set('cloud.provider', target.id);
    cloudSync.publish('off', t('{service} sharing is off.', { service: target.label }), { lastSync: null, transfer: null });
  }
  for (const other of Object.values(cloudProviders)) {
    if (other !== target && other.status().connected) await other.disconnect();
  }
}
let mainWindow;
let lastZoomShortcut = null;
let canvasZoomActive = false;
const UI_ZOOM_LEVEL_MIN = -8;
const UI_ZOOM_LEVEL_MAX = 8;

/**
 * Draw the guide's step images ahead (app/export-runner.js), with what an
 * export draws them with, so Export finds them ready. Not while capturing:
 * the screenshots get the CPU.
 */
function warmExportImages(guideId) {
  if (capture?.session && !capture.session.paused) return;
  try {
    if (store.isCaptureDraft(store.getGuide(guideId))) return;
  } catch {
    return; // deleted
  }
  warmInBackground({ dataDir: store.root, guideId, globals: settings.getGlobalPlaceholders(), language: uiLanguage() });
}

function reindex(guideId) {
  try {
    const guide = store.getGuide(guideId);
    if (store.isCaptureDraft(guide)) {
      searchIndex.removeGuide(guideId);
    } else {
      searchIndex.indexGuide(guide, store.listSteps(guideId));
    }
  } catch {
    // index failures must never block saves
  }
  // Automatic backup policy runs on the same save choke point. It is
  // self-contained and never throws, so it can't affect the save either.
  autoSnapshotIfDue(store, guideId, settings);
  cloudSync?.markChanged(guideId);
  warmExportImages(guideId);
}

function orderedSteps(guideId) {
  const guide = store.getGuide(guideId);
  const steps = store.listSteps(guideId);
  return guide.stepsOrder.map((id) => steps.get(id)).filter(Boolean);
}

function applyTheme() {
  nativeTheme.themeSource = settings.get('appearance') || 'system';
}

/** The interface language from Settings → General → Language ('system' follows the OS). */
function uiLanguage() {
  return i18n.resolveLanguage(settings.get('language'), app.getPreferredSystemLanguages());
}

// The main process's own text (file dialog titles, messages from the
// main-process modules) follows the interface language too (core/ui-text.js).
let mainText = i18n.createTranslator('en');

/** Loads index.html in the interface language; the renderer reads it from ?lang=. */
function loadMainPage(query = {}) {
  mainText = i18n.createTranslator(uiLanguage(), LOCALES);
  setUiLanguage(mainText.language);
  return mainWindow.loadFile(path.join(__dirname, 'renderer', 'index.html'), { query: { lang: mainText.language, ...query } });
}

// The guide imported from the file StepForge was started with; the first page
// load opens it in the editor (?open=) instead of the welcome screen.
let launchGuideId = null;

/**
 * A guide file opened from outside StepForge (double-clicked, or passed on
 * the command line) is imported as a copy, as Import ▾ → Import a copy of a
 * guide does. Returns its guideId, or null after saying why it failed.
 */
function openGuideFile(file) {
  try {
    const guide = importGuideArchive(store, file, { mode: 'copy' });
    reindex(guide.guideId);
    return guide.guideId;
  } catch (error) {
    dialog.showErrorBox(t('Couldn’t open {file}', { file: path.basename(file) }), error.message);
    return null;
  }
}

/** Code block colors for an export, from Settings → Exports. */
function exportCodeStyle() {
  return resolveCodeStyle(settings.get('exports.codeTheme'));
}

/**
 * The brand profile for an export, resolved for the export worker: the one
 * the Export dialog picked ('' is no branding), else Settings → Branding's.
 */
function exportBranding(profileId) {
  const id = profileId === undefined || profileId === null ? settings.get('branding.activeProfileId') : profileId;
  return id ? branding.resolve(id) : null;
}

/** The active brand profile's own annotation colors, or null when it keeps StepForge's. */
function activeAnnotationColors() {
  const id = settings.get('branding.activeProfileId');
  const annotations = id ? branding.get(id)?.annotations : null;
  return annotations?.custom ? annotations : null;
}

/** The default review interval, for "Review again on" in exports. */
function exportReviewDays() {
  return settings.get('library.reviewAfterDays');
}

function dispatchZoomShortcut(kind) {
  sendToRenderer('editor:zoom-shortcut', kind);
}

// Ctrl+=/Ctrl+-/Ctrl+0 zoom the step editor's canvas while a guide is open
// there (dispatchZoomShortcut above); everywhere else — library, welcome,
// dialogs — the same keys scale the whole window's UI like a browser.
function applyUiZoom(kind) {
  if (!mainWindow || mainWindow.isDestroyed()) return;
  const wc = mainWindow.webContents;
  if (kind === 'fit') {
    wc.zoomLevel = 0;
    return;
  }
  const delta = kind === 'in' ? 1 : kind === 'out' ? -1 : 0;
  if (!delta) return;
  wc.zoomLevel = Math.max(UI_ZOOM_LEVEL_MIN, Math.min(UI_ZOOM_LEVEL_MAX, wc.zoomLevel + delta));
}

// A single physical keypress reaches here twice — once via the global
// accelerator registration, once via before-input-event — plus multiple
// accelerator spellings can match the same key on some layouts. Collapse
// same-kind repeats within 50ms so one keypress is one zoom step.
function handleZoomShortcut(kind) {
  if (!kind) return;
  const now = Date.now();
  if (lastZoomShortcut && lastZoomShortcut.kind === kind && (now - lastZoomShortcut.at) < 50) {
    return;
  }
  lastZoomShortcut = { kind, at: now };
  if (canvasZoomActive) {
    dispatchZoomShortcut(kind);
  } else {
    applyUiZoom(kind);
  }
}

/**
 * A new library starts with the "Welcome to StepForge" sample guide, once:
 * the setting is saved even if adding it fails, so a deleted (or broken)
 * welcome guide never comes back.
 */
function addFirstGuide() {
  settings.set('welcomeGuideAdded', true);
  try {
    addWelcomeGuide(store, { t, hotkeys: { capture: settings.get('capture.hotkeyCapture'), pauseResume: settings.get('capture.hotkeyPauseResume') } });
  } catch (error) {
    console.error('[StepForge] Could not add the welcome guide:', error);
  }
}

// Set by quitWithoutAsking(): StepForge is quitting on its own, not because
// the user asked it to.
let quittingWithoutAsking = false;
let portableCloseConfirmed = false;

/** Quits without the portable build's question (the test hooks). */
function quitWithoutAsking() {
  quittingWithoutAsking = true;
  app.quit();
}

/**
 * The portable build's guides go when it closes (app/portable.js). Whenever
 * the user closes the window or quits (File → Exit included) while there are
 * any, say so and let them go back and export them. Asks once. Returns
 * whether StepForge may close.
 */
function portableCloseAllowed() {
  if (!portable || quittingWithoutAsking || portableCloseConfirmed || !store) return true;
  let guides = 0;
  try { guides = store.listGuides().length; } catch { /* nothing to warn about */ }
  if (!guides) return true;
  const parent = mainWindow && !mainWindow.isDestroyed() ? [mainWindow] : [];
  const choice = dialog.showMessageBoxSync(...parent, {
    type: 'warning',
    title: t('Close StepForge'),
    message: tn(guides, 'Close StepForge and delete {count} guide?', 'Close StepForge and delete {count} guides?'),
    detail: t('This is the portable version of StepForge. When it closes, it deletes its guides and settings from this computer. Export each guide you want to keep before you close it.'),
    buttons: [t('Close and delete'), t('Cancel')],
    defaultId: 1,
    cancelId: 1,
    noLink: true,
  });
  if (choice === 0) portableCloseConfirmed = true;
  return portableCloseConfirmed;
}

function createWindow() {
  mainWindow = new BrowserWindow({
    icon: path.join(__dirname, 'assets', process.platform === 'win32' ? 'stepforge.ico' : 'stepforge.png'),
    width: 1280,
    height: 820,
    minWidth: 880,
    minHeight: 560,
    show: false,
    autoHideMenuBar: true,
    backgroundColor: nativeTheme.shouldUseDarkColors ? '#111827' : '#ffffff',
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      spellcheck: Boolean(settings.get('spellcheck')),
      // During a recording the window is minimized (Linux) or hidden (Windows).
      // A throttled renderer stops processing capture:added events, so the step
      // list and capture bar appear "stuck" even though steps are saved. Keep
      // the renderer live so the UI updates in real time while recording.
      backgroundThrottling: false,
      // Chromium's PDF viewer, for the Export dialog's preview. Plugins are otherwise unused.
      plugins: true,
    },
  });
  mainWindow.on('close', (event) => { if (!portableCloseAllowed()) event.preventDefault(); });
  // The main window may only ever display our index.html: all navigation
  // away from it and every popup is denied, so no other document can run
  // with this window's preload bridge.
  // The Export dialog's preview frame shows files from the preview folders.
  security.installWindowSecurity(mainWindow, 'main', { allowFrame: (url) => previewFrameAllowed(url, store.tempDir) });
  // A reload closes Settings without saying so.
  mainWindow.webContents.on('did-start-loading', () => { settingsOpen = false; });
  mainWindow.webContents.on('before-input-event', (event, input) => {
    // Electron reports both the key-down and key-up as separate
    // before-input-event calls; only act on the down edge or every tap
    // fires the shortcut twice regardless of the dedupe window below.
    if (input.type !== 'keyDown') return;
    const kind = zoomShortcutFromInputEvent(input);
    if (!kind) return;
    event.preventDefault();
    handleZoomShortcut(kind);
  });
  // On native Plasma Wayland, an unmapped surface may not receive the first
  // paint that ready-to-show waits for. Map it once its document has loaded.
  const readyEmitter = plasmaWayland ? mainWindow.webContents : mainWindow;
  readyEmitter.once(plasmaWayland ? 'did-finish-load' : 'ready-to-show', () => {
    mainWindow.show();
    // Dev-only verification hook: optionally navigate, then write a
    // screenshot locally and exit. Used by the smoke tooling.
    if (process.env.STEPFORGE_SCREENSHOT) {
      const target = process.env.STEPFORGE_SCREENSHOT;
      const navigate = process.env.STEPFORGE_SCREENSHOT_JS || '';
      setTimeout(async () => {
        try {
          if (navigate) {
            await mainWindow.webContents.executeJavaScript(navigate, true);
            await new Promise((r) => setTimeout(r, 900));
          }
          const image = await mainWindow.webContents.capturePage();
          fs.writeFileSync(target, image.toPNG());
        } catch (err) {
          console.error('screenshot failed:', err.message);
        } finally {
          quitWithoutAsking();
        }
      }, 1500);
    }
    // Dev-only self-test: exercise the full click-capture pipeline — resume
    // session, wait for the frame recorder, inject OS-level clicks the way
    // the watcher would, and verify one stored step per click.
    if (process.env.STEPFORGE_CLICK_SELFTEST) {
      setTimeout(async () => {
        try {
          // The marker/drain scenarios inject clicks faster than the default
          // debounce to stress the frame pipeline; turn the debounce off for
          // them so every injected click is captured. A dedicated scenario
          // at the end re-enables it and verifies the debounce itself.
          settings.set('capture.clickDebounceMs', 0);
          // The recorder can take several seconds to start on a slow host (CI);
          // a click before its first frame has nothing to pair with.
          const waitClickBackendReady = async () => {
            for (let i = 0; i < 240; i++) {
              const streamReady = Boolean(
                capture.streamBackend
                && typeof capture.streamBackend.isActive === 'function'
                && capture.streamBackend.isActive(),
              );
              if (streamReady || capture.frameLoopRunning) return true;
              await new Promise((res) => setTimeout(res, 50));
            }
            return false;
          };
          const guide = store.createGuide({ title: 'click selftest' });
          capture.startSession(guide.guideId, { intervalSec: 0 });
          // Isolate the test from the user's real mouse: the session starts
          // the live OS click watcher, and a stray real click (dismissing
          // the toast, focusing the terminal) would add an extra step and
          // shift every marker comparison below.
          capture.stopClickWatcher();
          capture.togglePause(false);
          mainWindow.hide();
          // Arm the frame recorder directly: this host may lack the click
          // watcher binary (xinput), which normally gates the recorder, but
          // the recorder itself must still be testable end to end.
          await capture.startClickFrameBackend();
          // Let the stream backend (or the fallback loop) come up and buffer.
          if (!await waitClickBackendReady()) throw new Error('click selftest backend never became ready');
          await new Promise((res) => setTimeout(res, 1500));
          console.log('CLICK-SELFTEST source:', capture.state().clickFrameSource);
          // Targets are chosen in DIP; the OS hook reports *physical* pixels,
          // so convert before injecting (identity on unscaled displays).
          const { bounds } = screen.getPrimaryDisplay();
          const dipTargets = [
            { x: Math.round(bounds.x + bounds.width * 0.2), y: Math.round(bounds.y + bounds.height * 0.2) },
            { x: Math.round(bounds.x + bounds.width * 0.5), y: Math.round(bounds.y + bounds.height * 0.5) },
            { x: Math.round(bounds.x + bounds.width * 0.8), y: Math.round(bounds.y + bounds.height * 0.8) },
          ];
          const toPhysical = (p) => (typeof screen.dipToScreenPoint === 'function'
            ? screen.dipToScreenPoint(p)
            : p);
          for (const point of dipTargets) {
            capture.onOsClick(Date.now(), toPhysical(point), 'button-1');
            await new Promise((res) => setTimeout(res, 120)); // fast clicking
          }
          // Wait for the queue to drain (encodes can take seconds on WSLg).
          await capture.clickQueue;
          await new Promise((res) => setTimeout(res, 500));
          const stepIds = store.getGuide(guide.guideId).stepsOrder;
          const steps = store.listSteps(guide.guideId);
          const markers = stepIds.map((id) => (steps.get(id).annotations || []).length);
          console.log('CLICK-SELFTEST steps:', stepIds.length, 'of', dipTargets.length,
            'markers:', JSON.stringify(markers));
          if (stepIds.length !== dipTargets.length) {
            console.log('CLICK-SELFTEST step count mismatch — marker offsets below are unreliable');
          }
          // Marker accuracy: each oval's center (fractional) must match the
          // injected click position relative to the display bounds.
          stepIds.forEach((id, i) => {
            const a = (steps.get(id).annotations || [])[0];
            const expectedClick = dipTargets[i];
            if (!a || !expectedClick) return;
            const center = { x: a.x + a.w / 2, y: a.y + a.h / 2 };
            const expected = {
              x: (expectedClick.x - bounds.x) / bounds.width,
              y: (expectedClick.y - bounds.y) / bounds.height,
            };
            const offBy = Math.hypot(center.x - expected.x, center.y - expected.y);
            console.log(`CLICK-SELFTEST marker ${i}: off by ${(offBy * 100).toFixed(2)}% of screen`);
          });
          capture.finishSession();

          // Second scenario, reproducing the "I clicked many times but only
          // got two screenshots" report: a fast burst of clicks immediately
          // followed by finishing the session, so most clicks are still
          // queued (frames still encoding) when the stop lands. This scenario
          // tests the queue DRAIN, not strict timing — 30ms-apart clicks
          // outpace the frame sampler, so run it in balanced mode where every
          // queued click stores. (Strict-mode skip-vs-store is covered by the
          // marker scenario above and by unit tests.)
          settings.set('capture.strictClickFrames', false);
          const burstGuide = store.createGuide({ title: 'burst selftest' });
          capture.startSession(burstGuide.guideId, { intervalSec: 0 });
          capture.stopClickWatcher();
          capture.togglePause(false);
          mainWindow.hide();
          await capture.startClickFrameBackend();
          if (!await waitClickBackendReady()) throw new Error('burst selftest backend never became ready');
          await new Promise((res) => setTimeout(res, 1500));
          const burstCount = 8;
          for (let i = 0; i < burstCount; i++) {
            const p = {
              x: Math.round(bounds.x + bounds.width * (0.15 + 0.08 * i)),
              y: Math.round(bounds.y + bounds.height * 0.5),
            };
            capture.onOsClick(Date.now(), toPhysical(p), 'button-1');
            await new Promise((res) => setTimeout(res, 30)); // very fast clicking
          }
          // Finish right away — clicks are still mid-encode in the queue.
          capture.finishSession();
          await capture.clickQueue;
          await new Promise((res) => setTimeout(res, 1000));
          const burstSteps = store.getGuide(burstGuide.guideId).stepsOrder.length;
          console.log('CLICK-SELFTEST burst:', burstSteps, 'of', burstCount,
            burstSteps === burstCount ? 'OK — no clicks dropped on finish' : 'FAIL — clicks lost');
          settings.set('capture.strictClickFrames', true); // restore for later scenarios

          // Helper: wait until armRecording has finished warming (window
          // hidden, buffer primed) so an injected click counts as a real
          // recording click rather than being ignored as a warmup click.
          const waitArmed = async () => {
            for (let i = 0; i < 80 && capture.warmingUp; i++) {
              await new Promise((res) => setTimeout(res, 50));
            }
          };

          // Third scenario: the real "Start recording" path. armRecording
          // warms the recorder while the window is visible and only arms the
          // session once it hides; the first click *after* arming must get a
          // pre-click frame (not the post-click shot that made "the first
          // screenshot late"), and a click *during* warmup must be ignored,
          // not mishandled. (This host may lack xinput, which gates the
          // recorder, so force availability.)
          const armGuide = store.createGuide({ title: 'arm selftest' });
          mainWindow.show();
          await new Promise((res) => setTimeout(res, 300));
          capture.startSession(armGuide.guideId, { intervalSec: 0 });
          capture.stopClickWatcher();
          capture.clickCaptureAvailable = () => true;
          capture.hiddenForSession = true; // window was visible at session start
          capture.togglePause(false); // armRecording: warm → hide → arm
          // A click during warmup must be ignored (window still visible).
          await new Promise((res) => setTimeout(res, 200));
          const warmupClicks = store.getGuide(armGuide.guideId).stepsOrder.length;
          capture.onOsClick(Date.now(), toPhysical({ x: bounds.x + 100, y: bounds.y + 100 }), 'button-1');
          await waitArmed();
          if (!await waitClickBackendReady()) {
            throw new Error('arm selftest backend never became ready');
          }
          await new Promise((res) => setTimeout(res, 1500));
          if (mainWindow.isVisible()) mainWindow.hide();
          await new Promise((res) => setTimeout(res, 200));
          const armPoint = {
            x: Math.round(bounds.x + bounds.width * 0.4),
            y: Math.round(bounds.y + bounds.height * 0.4),
          };
          capture.onOsClick(Date.now(), toPhysical(armPoint), 'button-1');
          await capture.clickQueue;
          await new Promise((res) => setTimeout(res, 800));
          const armSteps = store.getGuide(armGuide.guideId).stepsOrder.length;
          console.log('CLICK-SELFTEST arm: warmup-click steps', warmupClicks,
            '-> after-arm steps', armSteps,
            armSteps === 1 ? 'OK — warmup click ignored, first armed click captured' : 'FAIL');
          capture.finishSession();

          // Fourth scenario: the debounce itself, exercised end to end through
          // onOsClick. A fast burst (40ms apart) must collapse to one step,
          // and deliberate clicks (300ms apart) must each register.
          settings.set('capture.clickDebounceMs', 200);
          const dbGuide = store.createGuide({ title: 'debounce selftest' });
          mainWindow.show();
          await new Promise((res) => setTimeout(res, 200));
          capture.startSession(dbGuide.guideId, { intervalSec: 0 });
          capture.stopClickWatcher();
          capture.clickCaptureAvailable = () => true;
          capture.hiddenForSession = true;
          capture.togglePause(false);
          await capture.startClickFrameBackend();
          await waitArmed();
          if (!await waitClickBackendReady()) {
            throw new Error('debounce selftest backend never became ready');
          }
          await new Promise((res) => setTimeout(res, 1500));
          if (mainWindow.isVisible()) mainWindow.hide();
          await new Promise((res) => setTimeout(res, 200));
          await new Promise((res) => setTimeout(res, 300));
          const dbPoint = {
            x: Math.round(bounds.x + bounds.width * 0.55),
            y: Math.round(bounds.y + bounds.height * 0.55),
          };
          // 4 clicks 40ms apart — accidental fast clicking → expect 1 step.
          for (let i = 0; i < 4; i++) {
            capture.onOsClick(Date.now(), toPhysical(dbPoint), 'button-1');
            await new Promise((res) => setTimeout(res, 40));
          }
          // 3 deliberate clicks 300ms apart → expect 3 more steps.
          for (let i = 0; i < 3; i++) {
            await new Promise((res) => setTimeout(res, 300));
            capture.onOsClick(Date.now(), toPhysical(dbPoint), 'button-1');
          }
          await capture.clickQueue;
          await new Promise((res) => setTimeout(res, 800));
          const dbSteps = store.getGuide(dbGuide.guideId).stepsOrder.length;
          console.log('CLICK-SELFTEST debounce:', dbSteps, 'of 4 expected',
            dbSteps === 4 ? 'OK — burst collapsed to 1, three deliberate clicks kept' : 'FAIL');
          capture.finishSession();
        } catch (err) {
          console.log('CLICK-SELFTEST ERROR', err.message);
        } finally {
          quitWithoutAsking();
        }
      }, 1500);
    }
    // Dev-only self-test: exercise the exact hotkey-session capture path
    // (hide window -> grab -> showInactive) several times, then exit.
    if (process.env.STEPFORGE_CAPTURE_SELFTEST) {
      setTimeout(async () => {
        try {
          const guide = store.createGuide({ title: 'hotkey selftest' });
          capture.startSession(guide.guideId, { intervalSec: 0 });
          // Sessions start paused until "Start recording" is pressed; do
          // that here instead of waiting out the toast-grace delay, and
          // hide the window immediately rather than after the 400ms pause.
          capture.togglePause(false);
          mainWindow.hide();
          await new Promise((res) => setTimeout(res, 400));
          const results = [];
          for (let i = 0; i < 3; i++) {
            const r = await capture.hotkeyCapture();
            results.push(r.ok ? 'OK' : `FAIL:${r.reason}`);
            await new Promise((res) => setTimeout(res, 500));
          }
          console.log('HOTKEY-SELFTEST', JSON.stringify(results),
            'steps:', store.getGuide(guide.guideId).stepsOrder.length);

          // Interval auto-capture: 1s timer should add ~3 steps in 3.6s.
          const guide2 = store.createGuide({ title: 'interval selftest' });
          capture.startSession(guide2.guideId, { intervalSec: 1 });
          capture.togglePause(false);
          await new Promise((res) => setTimeout(res, 3600));
          capture.finishSession();
          console.log('INTERVAL-SELFTEST steps:', store.getGuide(guide2.guideId).stepsOrder.length);
        } catch (err) {
          console.log('SELFTEST ERROR', err.message);
        } finally {
          quitWithoutAsking();
        }
      }, 1500);
    }
  });
  loadMainPage(launchGuideId ? { open: launchGuideId } : {});
  launchGuideId = null;
  mainWindow.on('closed', () => { mainWindow = null; });
}

function registerHotkeys() {
  globalShortcut.unregisterAll();
  const zoomBindings = [
    ['CommandOrControl+Plus', 'in'],
    ['CommandOrControl+Shift+=', 'in'],
    ['CommandOrControl+=', 'in'],
    ['CommandOrControl+numadd', 'in'],
    ['CommandOrControl+-', 'out'],
    ['CommandOrControl+Minus', 'out'],
    ['CommandOrControl+numsub', 'out'],
    ['CommandOrControl+0', 'fit'],
    ['CommandOrControl+num0', 'fit'],
  ];
  // Through Plasma's portal, and on macOS, these would become desktop-wide
  // shortcuts that other apps lose; the window's own key handler already zooms.
  for (const [accel, kind] of plasmaWayland || process.platform === 'darwin' ? [] : zoomBindings) {
    try {
      if (globalShortcut.register(accel, () => handleZoomShortcut(kind))) {
        // Keep registering the other spellings so keyboards with different
        // plus/minus translations still land on the same action.
      }
    } catch {
      // Invalid accelerators must not break startup.
    }
  }
  const accel = settings.get('capture.hotkeyCapture');
  const pauseAccel = settings.get('capture.hotkeyPauseResume');
  try {
    if (accel) {
      globalShortcut.register(accel, () => {
        capture.hotkeyCapture().catch(() => {});
      });
    }
    if (pauseAccel) {
      globalShortcut.register(pauseAccel, async () => {
        await capture.toggleRecording();
        sendToRenderer('capture:state', capture.state());
      });
    }
  } catch {
    // invalid accelerator strings must not crash the app
  }
}

// Snapshots used to be whole zips, each with every screenshot. Convert them
// to snapshots that share screenshots, one guide at a time after startup so
// the window stays responsive. Converting again finds nothing to do.
function convertOldSnapshots() {
  let ids;
  try {
    ids = fs.readdirSync(store.guidesDir);
  } catch {
    return;
  }
  const next = () => {
    const guideId = ids.shift();
    if (!guideId) return;
    try {
      if (fs.existsSync(path.join(store.guideDir(guideId), 'history', 'snapshots'))) {
        const converted = convertZipSnapshots(store, guideId);
        if (converted) console.log(`[stepforge] converted ${converted} snapshot(s) of ${guideId} to shared screenshots`);
      }
    } catch (err) {
      console.error(`[stepforge] converting snapshots of ${guideId} failed: ${err && err.message}`);
    }
    setTimeout(next, 250);
  };
  next();
}

// Permanently delete guides that have been in the trash longer than
// Settings → General → Trash allows. Guides already in the trash when
// emptying is turned on count from that moment, so none go without notice.
const TRASH_CHECK_MS = 6 * 60 * 60 * 1000;

/**
 * Emptying the trash starts counting now if it was off before. The days in use
 * are remembered because settings-managed.json can turn it on between starts.
 */
function startTrashClock(daysBefore) {
  const days = settings.get('library.trashDays');
  if (!(daysBefore > 0) && days > 0) settings.set('library.trashEmptyingSince', Date.now());
  if (settings.get('library.trashDaysUsed') !== days) settings.set('library.trashDaysUsed', days);
}

function trashEmptyingStart() {
  const since = settings.get('library.trashEmptyingSince');
  if (Number.isFinite(since)) return since;
  const now = Date.now();
  settings.set('library.trashEmptyingSince', now);
  return now;
}

function emptyOldTrash() {
  const days = settings.get('library.trashDays');
  if (!(days > 0)) return;
  try {
    const removed = store.purgeExpiredTrash({ days, since: trashEmptyingStart() });
    if (!removed.length) return;
    console.log(`[stepforge] emptied ${removed.length} guide(s) older than ${days} days from the trash`);
    sendToRenderer('cloud:library-changed', {}); // refreshes the window's library and trash
  } catch (err) {
    console.error(`[stepforge] emptying old trash failed: ${err && err.message}`);
  }
}

// The clipboard's image, or an empty one. Electron's clipboard follows the
// web Clipboard API, where an image is an image/png item.
async function clipboardImage() {
  for (const item of await clipboard.read()) {
    if (!item.types.includes('image/png')) continue;
    const blob = await item.getType('image/png');
    return nativeImage.createFromBuffer(Buffer.from(await blob.arrayBuffer()));
  }
  return nativeImage.createEmpty();
}

// A PNG as JPEG for a guide copied to the clipboard, or null when it has
// transparency, which JPEG can't keep.
function clipboardJpeg(png) {
  const image = nativeImage.createFromBuffer(png);
  if (image.isEmpty()) return null;
  const bitmap = image.toBitmap();
  for (let i = 3; i < bitmap.length; i += 4) if (bitmap[i] !== 255) return null;
  return image.toJPEG(85);
}

// AI agents write guides and brand profiles from a separate `StepForge --mcp`
// process. Poll the small file it updates after each write: reindex each
// changed guide and tell the window, which reloads the guide if it's open.
function watchAgentChanges() {
  let seenStamp = agentChangesStamp(store.libraryDir);
  let seenAt = Date.now();
  setInterval(() => {
    const stamp = agentChangesStamp(store.libraryDir);
    if (stamp === seenStamp) return;
    seenStamp = stamp;
    let changed;
    try {
      changed = agentChangesSince(store.libraryDir, seenAt);
    } catch {
      return; // half-written or unreadable: the next change rewrites it
    }
    seenAt = changed.latest;
    for (const guideId of changed.guideIds) {
      if (!store.guideExists(guideId)) {
        // The agent moved it to the Trash. Like any local Trash, that stays
        // on this computer: cloud sync neither deletes nor restores it.
        searchIndex.removeGuide(guideId);
        sendToRenderer('guide:changed-by-agent', { guideId, deleted: true });
        continue;
      }
      reindex(guideId);
      sendToRenderer('guide:changed-by-agent', { guideId });
    }
    if (changed.branding) {
      // The agent saved its choice too, but this process holds Settings in
      // memory and would write the old one back on its next save.
      const id = changed.activeProfileId;
      if (id !== undefined && (id === '' || branding.get(id))) settings.set('branding.activeProfileId', id);
      sendToRenderer('branding:changed-by-agent', {});
    }
  }, 1500).unref();
}

/** The command an AI agent runs to start this StepForge as an MCP server. */
function agentSetupCommand() {
  // `--mcp` never opens a window. On Linux, Electron still wants a display at
  // startup unless it is told it runs headless, and that must be on the
  // command line: agents may run over SSH, with no display at all.
  const mcpArgs = process.platform === 'linux' ? ['--ozone-platform=headless', '--mcp'] : ['--mcp'];
  // Linux packages start through a launcher script that sets up the sandbox.
  const launcher = path.resolve(app.getAppPath(), '..', '..', 'usr', 'bin', 'stepforge');
  if (process.platform === 'linux' && fs.existsSync(launcher)) return { command: launcher, args: mcpArgs };
  // A Store install's exe moves with every update; its execution alias doesn't.
  if (windowsStore.isStoreInstall()) return { command: windowsStore.executionAliasPath(), args: mcpArgs };
  if (app.isPackaged) return { command: process.execPath, args: mcpArgs };
  return { command: process.execPath, args: [app.getAppPath(), ...mcpArgs] }; // development checkout
}

/** Ready-to-paste setup for each kind of agent: Claude Code, Codex, and an MCP JSON config. */
function agentSetupTexts() {
  const { command, args } = agentSetupCommand();
  const quote = (arg) => {
    if (/^[A-Za-z0-9_/.:=@-]+$/.test(arg)) return arg;
    return process.platform === 'win32' ? `"${arg}"` : `'${arg.replace(/'/g, "'\\''")}'`;
  };
  const launch = [command, ...args].map(quote).join(' ');
  return {
    claude: `claude mcp add --scope user stepforge -- ${launch}`,
    codex: `codex mcp add stepforge -- ${launch}`,
    json: JSON.stringify({ mcpServers: { stepforge: { command, args } } }, null, 2),
  };
}

function sendToRenderer(channel, payload) {
  if (mainWindow && !mainWindow.isDestroyed()) mainWindow.webContents.send(channel, payload);
}

// ---- IPC ------------------------------------------------------------------

function setupIpc() {
  // Every invoke channel is guarded: the event must come from the current
  // main window's top frame showing our index.html, the argument bag must be
  // a plain object within a per-channel payload budget, and channels with
  // risky inputs additionally validate fields before the handler runs.
  const trustedSender = security.makeIpcSenderGuard({
    getMainWebContents: () => (mainWindow && !mainWindow.isDestroyed() ? mainWindow.webContents : null),
  });
  const c = security.check;
  // A brand profile id; for exports also '' (no branding) or absent (Settings → Branding's).
  const validBrandId = (v) => typeof v === 'string' && /^brand-[A-Za-z0-9-]{1,64}$/.test(v);
  const validBrandChoice = (v) => v === undefined || v === '' || validBrandId(v);

  // The renderer reports whether the step editor (with a guide open) is the
  // visible screen, so Ctrl+=/Ctrl+-/Ctrl+0 can pick canvas zoom vs UI zoom.
  ipcMain.on('editor:canvas-zoom-active', (event, active) => {
    if (!trustedSender(event)) return;
    canvasZoomActive = Boolean(active);
  });

  ipcMain.on('cloud:editor-dirty', (event, dirty) => {
    if (trustedSender(event)) cloudEditorDirty = Boolean(dirty);
  });

  // Whatever was changed in Settings syncs as soon as it closes.
  ipcMain.on('cloud:settings-open', (event, open) => {
    if (!trustedSender(event)) return;
    settingsOpen = Boolean(open);
    if (!settingsOpen) cloudSync?.markSharedChanged();
  });

  const IMAGE_BUDGET = 256 * 1024 * 1024; // channels that carry base64 PNGs
  const STEP_BUDGET = 2 * (flowchartModel.MAX_CHART_IMAGE_CHARS + 2 * 1024 * 1024); // step:save
  // Exports and publishes from the app (AI agents don't come through here)
  // count toward asking for a review or star (core/support-prompt.js).
  const SHARE_CHANNELS = new Set(['export:run', 'archive:export', 'github:publish', 'confluence:publish', 'wikijs:publish', 'publish:run']);
  const noteShare = (result) => {
    // A portable build forgets the answer when it closes, so it would ask every time.
    if (portable || !supportPrompt.shared(result)) return;
    try {
      const next = supportPrompt.afterShare(settings.get('support'));
      if (!next) return;
      settings.set('support.shares', next.shares);
      if (next.ask) sendToRenderer('support:ask', { last: next.ask === 'last' });
    } catch (error) {
      console.warn('[stepforge] could not count the export:', error?.message || error);
    }
  };
  // Locks an imported settings file can set (core/settings-file.js). Signing
  // out and unpublishing always work.
  const PUBLISH_CHANNELS = new Set(['github:connect', 'github:selectRepository', 'github:setup', 'github:publish', 'github:extend',
    'confluence:probe', 'confluence:connect', 'confluence:connectWithBrowser', 'confluence:publish',
    'wikijs:probe', 'wikijs:connect', 'wikijs:signInAgain', 'wikijs:publish', 'publish:connect', 'publish:run', 'publish:extend']);
  const blockedByOrganization = (channel) => {
    if (channel.startsWith('cloud:') && !['cloud:status', 'cloud:cancel', 'cloud:disconnect'].includes(channel)) return settings.get('accounts.blockSync') === true;
    return PUBLISH_CHANNELS.has(channel) && settings.get('accounts.blockPublishing') === true;
  };
  const h = (channel, fn, opts = {}) => {
    const { maxChars = 2 * 1024 * 1024, validate = null } = opts;
    ipcMain.handle(channel, async (event, args = {}) => {
      if (!trustedSender(event)) {
        throw new Error(`${channel}: rejected — untrusted IPC sender`);
      }
      const a = args === undefined || args === null ? {} : args;
      if (!security.isPlainArgs(a) || !security.payloadWithinBudget(a, maxChars)) {
        throw new Error(`${channel}: rejected — invalid or oversized arguments`);
      }
      if (validate && !validate(a)) {
        throw new Error(`${channel}: rejected — arguments failed validation`);
      }
      if (blockedByOrganization(channel)) throw new Error(t('Your organization turned this off.'));
      if (!SHARE_CHANNELS.has(channel)) return fn(a);
      const result = await fn(a);
      // afterExport: the Export dialog's "publish too", already counted by its export.
      if (!a.afterExport) noteShare(result);
      return result;
    });
  };

  // Files the main process itself produced (exports, previews); only these
  // may be re-opened via the shell on renderer request.
  const producedFiles = new security.ProducedFiles();
  // Output directories the user actually picked in a dialog this session.
  const chosenOutputDirs = new Set();

  // library
  // The renderer caches the scaled thumbnail under this version. Hash the annotations
  // and the focused view so editing either invalidates it even if the image didn't change.
  // (A crop rewrites the working image itself, so its file stamp already changes.)
  const thumbnailFile = (guide) => {
    try {
      const source = store.thumbnailSource(guide);
      if (!source) return null;
      const { file, step } = source;
      const stat = fs.statSync(file, { throwIfNoEntry: false });
      if (!stat?.isFile()) return null;
      const annotations = step.annotations || [];
      const focusedView = step.focusedView?.enabled && step.focusedView.zoom > 1 ? step.focusedView : null;
      const drawHash = createHash('sha256').update(JSON.stringify([annotations, focusedView])).digest('hex');
      return { file, annotations, focusedView, version: `${step.stepId}:${path.basename(file)}:${stat.mtimeMs}:${stat.size}:${drawHash}` };
    } catch {
      return null; // A broken step file costs the card its picture.
    }
  };
  const currentThumbnail = (guideId) => store.guideExists(guideId) ? thumbnailFile(store.getGuide(guideId)) : null;
  // Finished card images (640px WebP, drawn by the renderer) are kept across restarts,
  // one per guide, named after the version they show. Outside library/, so never synced.
  const thumbnailCacheDir = path.join(store.root, 'cache', 'thumbnails');
  const thumbnailCacheName = (guideId, version) => `${guideId}-${createHash('sha256').update(version).digest('hex').slice(0, 16)}.webp`;
  const savedThumbnails = (guideId) => {
    try { return fs.readdirSync(thumbnailCacheDir).filter((name) => name.startsWith(`${guideId}-`)); } catch { return []; }
  };
  // Older versions (say, from before a blur was added) and deleted guides don't linger.
  const forgetSavedThumbnails = (guideId, keep = null) => {
    for (const name of savedThumbnails(guideId)) if (name !== keep) fs.rmSync(path.join(thumbnailCacheDir, name), { force: true });
  };
  let savedThumbnailsPruned = false;
  const pruneSavedThumbnails = (guideIds) => {
    if (savedThumbnailsPruned) return;
    savedThumbnailsPruned = true;
    try {
      for (const name of fs.readdirSync(thumbnailCacheDir)) {
        if (!guideIds.has(name.replace(/-[0-9a-f]{16}\.webp$/, ''))) fs.rmSync(path.join(thumbnailCacheDir, name), { force: true });
      }
    } catch { /* no cache yet */ }
  };
  h('library:thumbnail', async ({ guideId, version }) => {
    const thumbnail = currentThumbnail(guideId);
    if (!thumbnail || thumbnail.version !== version) return null;
    const savedName = thumbnailCacheName(guideId, version);
    forgetSavedThumbnails(guideId, savedName);
    try {
      return { dataUrl: `data:image/webp;base64,${fs.readFileSync(path.join(thumbnailCacheDir, savedName)).toString('base64')}` };
    } catch { /* not drawn yet: send the screenshot to draw */ }
    try {
      const bytes = fs.readFileSync(thumbnail.file);
      // Draw the annotations, as the editor shows them, and zoom to the focused view (as
      // exports do) at full resolution before the renderer crops and scales. Blurs are
      // filled before the zoom, so no private pixel leaves. A worker thread draws it, and
      // the pixels go back raw: encoding a PNG only to decode it again is the slow part.
      const card = thumbnail.annotations.length || thumbnail.focusedView
        ? { pixels: await renderCard({ source: bytes, annotations: thumbnail.annotations, focusedView: thumbnail.focusedView }) }
        : { bytes };
      // Drawing yields, so the screenshot or its annotations may have changed meanwhile.
      return currentThumbnail(guideId)?.version === version ? card : null;
    } catch {
      return null;
    }
  }, { validate: (a) => c.id(a.guideId) && c.string(a.version, 256) });
  // The renderer hands back the card image it drew so the next start can reuse it.
  h('library:saveThumbnail', ({ guideId, version, dataUrl }) => {
    if (currentThumbnail(guideId)?.version !== version) return false; // the step changed meanwhile
    const bytes = Buffer.from(dataUrl.slice('data:image/webp;base64,'.length), 'base64');
    if (sniffImageFormat(bytes) !== 'webp') return false;
    try {
      fs.mkdirSync(thumbnailCacheDir, { recursive: true });
      const name = thumbnailCacheName(guideId, version);
      atomicWriteFileSync(path.join(thumbnailCacheDir, name), bytes);
      forgetSavedThumbnails(guideId, name);
      return true;
    } catch {
      return false; // only costs a redraw next time
    }
  }, { validate: (a) => c.id(a.guideId) && c.string(a.version, 256) && c.string(a.dataUrl, 2000000) && a.dataUrl.startsWith('data:image/webp;base64,') });
  h('library:list', () => {
    const guides = store.listGuides();
    pruneSavedThumbnails(new Set(guides.map((g) => g.guideId)));
    return {
      guides: guides.map((g) => ({
        ...g,
        stepCount: g.stepsOrder.length,
        locked: g.linkedSource ? Boolean(readLock(g.linkedSource.path)) : false,
        // A chosen image is already small; a screenshot is fetched per card by version.
        thumbnail: g.thumbnailImage ? null : thumbnailFile(g)?.version || null,
      })),
      folders: store.loadFolders(),
    };
  });
  h('library:create', ({ title, captureDraft }) => {
    const guide = store.createGuide({
      title: title || t('Untitled guide'),
      flags: { focusedViewDefault: Boolean(settings.get('editor.focusedViewDefaultForNewSteps')) },
    }, { captureDraft: captureDraft === true });
    reindex(guide.guideId);
    return guide;
  }, { validate: (a) => c.optionalString(a.title, 500) && (a.captureDraft === undefined || typeof a.captureDraft === 'boolean') });
  h('library:duplicate', ({ guideId }) => {
    const copy = store.duplicateGuide(guideId);
    reindex(copy.guideId);
    return copy;
  }, { validate: (a) => c.id(a.guideId) });
  h('library:delete', ({ guideId }) => {
    // Stage the exact archive before moving it to local Trash. This is a
    // synchronous, offline-safe operation; the Drive record is sent by the
    // normal background sync rather than making deletion wait on the network.
    cloudSync?.stageDeletion(guideId);
    store.deleteGuide(guideId);
    searchIndex.removeGuide(guideId);
    void cloudSync?.sync();
    return true;
  }, { validate: (a) => c.id(a.guideId) });
  h('library:setFavorite', ({ guideId, favorite }) => store.setFavorite(guideId, favorite),
    { validate: (a) => c.id(a.guideId) });
  h('library:markVerified', ({ guideIds }) => {
    for (const guideId of guideIds) store.markVerified(guideId);
    return true;
  }, { validate: (a) => Array.isArray(a.guideIds) && a.guideIds.length > 0 && a.guideIds.length <= 10000 && a.guideIds.every((id) => c.id(id)) });
  h('library:trash:list', () => store.listTrash());
  h('library:trash:items', () => store.listTrashItems());
  h('library:trash:restore', ({ name }) => {
    const id = store.restoreFromTrash(name);
    // Otherwise the guide's cloud deletion would move it back to Trash.
    cloudSync?.restoredFromTrash(id);
    reindex(id);
    void cloudSync?.sync();
    return id;
  }, { validate: (a) => c.fileName(a.name) });
  h('library:trash:purge', ({ names } = {}) => {
    if (names && names.length) store.purgeTrashItems(names);
    else store.purgeTrash();
    return true;
  }, {
    validate: (a) => a.names === undefined || a.names === null
      || (Array.isArray(a.names) && a.names.length <= 1000 && a.names.every((n) => c.fileName(n))),
  });
  h('folders:create', ({ name, parentId }) => store.createFolder(name, parentId || null),
    { validate: (a) => c.string(a.name, 200) && c.optionalId(a.parentId) });
  h('folders:rename', ({ folderId, name }) => store.renameFolder(folderId, name),
    { validate: (a) => c.id(a.folderId) && c.string(a.name, 200) });
  h('folders:delete', ({ folderId }) => store.deleteFolder(folderId),
    { validate: (a) => c.id(a.folderId) });
  h('folders:moveGuide', ({ guideId, folderId }) => {
    store.moveGuideToFolder(guideId, folderId || null);
    reindex(guideId);
  },
    { validate: (a) => c.id(a.guideId) && c.optionalId(a.folderId) });

  // guide + steps
  // With `knownStepIds`, only the steps the editor doesn't have yet (a recording adding them).
  h('guide:get', ({ guideId, knownStepIds }) => {
    const guide = store.getGuide(guideId);
    const steps = knownStepIds ? stepsNotIn(store, guide, knownStepIds) : orderedSteps(guideId);
    warmExportImages(guideId);
    return { guide, steps };
  }, { validate: (a) => c.id(a.guideId) && (a.knownStepIds === undefined || (Array.isArray(a.knownStepIds) && a.knownStepIds.every((id) => c.id(id)))) });
  // What to fix before exporting or publishing (core/quality.js).
  h('guide:quality', ({ guideId }) => runExportInWorker({ language: uiLanguage(), dataDir: store.root, guideId, task: 'quality',
    globals: settings.getGlobalPlaceholders(), reviewDays: exportReviewDays(),
  }), { validate: (a) => c.id(a.guideId) });
  // An AI agent may have moved the guide to the Trash meanwhile; a late save
  // from the editor must not recreate it, which would also block its restore.
  h('guide:save', ({ guide, baseGuide }) => {
    const saved = saveGuideFromEditor(store, guide, baseGuide);
    reindex(guide.guideId);
    return saved;
  }, { validate: (a) => security.isPlainArgs(a.guide) && a.guide && c.id(a.guide.guideId)
    && (a.baseGuide == null || (security.isPlainArgs(a.baseGuide) && a.baseGuide.guideId === a.guide.guideId)) });
  // Guide information edits the description as Markdown (core/description-markdown.js).
  h('guide:descriptionToMarkdown', ({ html }) => descriptionToMarkdown(html),
    { validate: (a) => c.string(a.html, 2 * 1024 * 1024) });
  // Description → Rich text / Markdown: the rich-text description as Markdown to edit.
  h('step:descriptionToMarkdown', ({ html }) => descriptionToMarkdown(html), { validate: (a) => c.string(a.html, 2 * 1024 * 1024) });
  h('guide:descriptionFromMarkdown', ({ markdown }) => descriptionFromMarkdown(markdown),
    { validate: (a) => c.string(a.markdown, 2 * 1024 * 1024) });
  // A new screenshot in the form the store keeps: WebP when the setting asks
  // for it and encoding makes it smaller, otherwise the PNG unchanged.
  const storeScreenshot = async (bytes) => {
    if (settings.get('images.format') !== 'webp') return bytes;
    return (await optimizeScreenshot(bytes, {
      format: 'webp', lossless: settings.get('images.lossless') !== false, webpQuality: settings.get('images.webpQuality'), codec: imageCodec,
    })).buffer;
  };
  // A picked image file as stored bytes and size. WebP is kept as it is (no
  // second encode); other formats go through nativeImage to PNG first.
  const readImageFile = async (file) => {
    const raw = fs.readFileSync(file);
    if (sniffImageFormat(raw) === 'webp') {
      try {
        const png = await rasterToPng(raw);
        return { bytes: raw, size: readImageSize(png) };
      } catch { return null; }
    }
    const img = nativeImage.createFromBuffer(raw);
    if (img.isEmpty()) return null;
    return { bytes: await storeScreenshot(img.toPNG()), size: img.getSize() };
  };
  h('step:add', async ({ guideId, fields, imageBase64, size, position }) => {
    const buf = imageBase64 ? await storeScreenshot(Buffer.from(imageBase64, 'base64')) : null;
    const step = store.addStep(guideId, fields || {}, buf, size || null, { position });
    reindex(guideId);
    return step;
  }, {
    maxChars: IMAGE_BUDGET,
    validate: (a) => c.id(a.guideId) && c.optionalBase64(a.imageBase64) && c.optionalNumber(a.position, 0, 100000),
  });
  h('step:save', ({ guideId, step, baseStep }) => {
    const saved = saveStepFromEditor(store, guideId, step, baseStep);
    reindex(guideId);
    return saved;
  }, {
    // The step and the version it was edited from; each may carry a
    // flowchart's pictures (core/flowchart.js caps them at 12 MB a chart).
    maxChars: STEP_BUDGET,
    validate: (a) => c.id(a.guideId) && security.isPlainArgs(a.step) && a.step && c.id(a.step.stepId)
    && (a.baseStep == null || (security.isPlainArgs(a.baseStep) && a.baseStep.stepId === a.step.stepId)) });
  h('step:delete', ({ guideId, stepId }) => {
    store.deleteStep(guideId, stepId);
    reindex(guideId);
    return true;
  }, { validate: (a) => c.id(a.guideId) && c.id(a.stepId) });
  h('step:restore', ({ guideId, step, originalBase64, workingBase64, position }) => {
    const images = {
      original: originalBase64 ? Buffer.from(originalBase64, 'base64') : null,
      working: workingBase64 ? Buffer.from(workingBase64, 'base64') : null,
    };
    const restored = store.restoreStep(guideId, step, images, position);
    reindex(guideId);
    return restored;
  }, {
    maxChars: IMAGE_BUDGET,
    validate: (a) => c.id(a.guideId) && security.isPlainArgs(a.step) && a.step
      && c.optionalBase64(a.originalBase64) && c.optionalBase64(a.workingBase64)
      && c.optionalNumber(a.position, 0, 100000),
  });
  // Steps' right-click menus: Duplicate and Paste after this step (copies
  // placed after a step) and Copy → Copy to another guide (onto its end).
  h('steps:copy', ({ guideId, stepIds, toGuideId, position, parentId = null, asCopies = false }) => {
    if (!store.guideExists(guideId) || !store.guideExists(toGuideId)) throw new Error(t('Guide not found.'));
    if (parentId && !store.getGuide(toGuideId).stepsOrder.includes(parentId)) throw new Error(t('Step not found.'));
    // Duplicate names its copies like a step's Duplicate step does.
    const rename = asCopies ? (title) => (title ? t('{title} copy', { title }) : t('Untitled step copy')) : null;
    const copies = store.copySteps(guideId, stepIds, toGuideId, { position, parentId, rename });
    reindex(toGuideId);
    return copies;
  }, {
    validate: (a) => c.id(a.guideId) && c.id(a.toGuideId) && Array.isArray(a.stepIds) && a.stepIds.length <= 100000
      && a.stepIds.every((id) => c.id(id)) && c.optionalNumber(a.position, 0, 100000) && (a.parentId == null || c.id(a.parentId)) && typeof (a.asCopies ?? false) === 'boolean',
  });
  h('steps:reorder', ({ guideId, order, parents }) => store.reorderSteps(guideId, order, parents), {
    validate: (a) => c.id(a.guideId)
      && Array.isArray(a.order) && a.order.length <= 100000 && a.order.every((id) => c.id(id))
      && (a.parents == null || (typeof a.parents === 'object' && !Array.isArray(a.parents)
        && Object.keys(a.parents).length <= 100000
        && Object.entries(a.parents).every(([id, parentId]) => c.id(id) && c.optionalId(parentId)))),
  });
  h('step:imagePath', ({ guideId, stepId, which }) => {
    const p = store.stepImagePath(guideId, stepId, which || 'working');
    if (!p || !fs.existsSync(p)) return null;
    return imagePreviewUrl(p);
  }, {
    validate: (a) => c.id(a.guideId) && c.id(a.stepId)
      && (a.which === undefined || a.which === null || c.oneOf(a.which, ['original', 'working'])),
  });
  // A screenshot's bytes as stored, for undo. Redrawing it through a canvas
  // would re-encode it, and an undone crop would become a second copy.
  h('step:imageData', async ({ guideId, stepId, which }) => {
    const p = store.stepImagePath(guideId, stepId, which || 'working');
    if (!p || !fs.existsSync(p)) return null;
    const data = fs.readFileSync(p);
    const size = sniffImageFormat(data) === 'webp' ? readImageSize(await rasterToPng(data))
      : readImageSize(data) || nativeImage.createFromBuffer(data).getSize();
    return { base64: data.toString('base64'), size };
  }, {
    validate: (a) => c.id(a.guideId) && c.id(a.stepId)
      && (a.which === undefined || a.which === null || c.oneOf(a.which, ['original', 'working'])),
  });
  h('step:crop', async ({ guideId, step, baseStep, pngBase64, size, crop }) => {
    const buffer = await storeScreenshot(Buffer.from(pngBase64, 'base64'));
    const saved = saveCropFromEditor(store, guideId, step, baseStep, buffer, size, crop);
    reindex(guideId);
    return saved;
  }, {
    maxChars: IMAGE_BUDGET,
    validate: (a) => c.id(a.guideId) && security.isPlainArgs(a.step) && a.step && c.id(a.step.stepId)
      && (a.baseStep == null || (security.isPlainArgs(a.baseStep) && a.baseStep.stepId === a.step.stepId))
      && c.base64(a.pngBase64) && security.isPlainArgs(a.crop) && a.crop
      && ['x', 'y', 'w', 'h'].every((key) => Number.isFinite(a.crop[key])) && a.crop.w > 0 && a.crop.h > 0,
  });
  h('step:setWorkingImage', async ({ guideId, stepId, pngBase64, size, step }) =>
    store.setWorkingImage(guideId, stepId, await storeScreenshot(Buffer.from(pngBase64, 'base64')), size, step || null), {
    maxChars: IMAGE_BUDGET,
    validate: (a) => c.id(a.guideId) && c.id(a.stepId) && c.base64(a.pngBase64),
  });
  h('step:resetWorkingImage', async ({ guideId, stepId }) => {
    const p = store.stepImagePath(guideId, stepId, 'original');
    const { width, height } = readImageSize(await rasterToPng(fs.readFileSync(p)));
    return store.resetWorkingImage(guideId, stepId, { width, height });
  }, { validate: (a) => c.id(a.guideId) && c.id(a.stepId) });
  h('step:fromClipboard', async ({ guideId, position }) => {
    const img = await clipboardImage();
    if (img.isEmpty()) return { ok: false, reason: t('The clipboard has no image.') };
    const { width, height } = img.getSize();
    const step = store.addStep(guideId, {
      title: t('Pasted image'),
      focusedView: { enabled: false, zoom: 1, panX: 0.5, panY: 0.5 },
    }, await storeScreenshot(img.toPNG()), { width, height }, { position });
    reindex(guideId);
    return { ok: true, step };
  }, { validate: (a) => c.id(a.guideId) && c.optionalNumber(a.position, 0, 100000) });
  // Pick a draft with the import decoder; no step or library file is created.
  h('step:pickImage', async ({ purpose } = {}) => {
    const res = await dialog.showOpenDialog(mainWindow, {
      title: purpose === 'shape' ? t('Choose an image for the shape')
        : purpose === 'thumbnail' ? t('Choose an image for the library') : t('Choose an image for the new step'),
      filters: [{ name: t('Images'), extensions: ['png', 'jpg', 'jpeg', 'gif', 'webp', 'bmp'] }],
      properties: ['openFile'],
    });
    if (res.canceled || !res.filePaths[0]) return null;
    const picked = await readImageFile(res.filePaths[0]);
    if (!picked) throw new Error(t('StepForge couldn’t open that file as an image. Choose a PNG, JPEG, GIF, WebP or BMP file.'));
    return { imageBase64: picked.bytes.toString('base64'), size: picked.size, name: path.basename(res.filePaths[0]) };
  });
  h('step:importImage', async ({ guideId }) => {
    const res = await dialog.showOpenDialog(mainWindow, {
      title: t('Import images as steps'),
      filters: [{ name: t('Images'), extensions: ['png', 'jpg', 'jpeg', 'gif', 'webp'] }],
      properties: ['openFile', 'multiSelections'],
    });
    if (res.canceled) return { ok: false };
    const steps = [];
    for (const file of res.filePaths) {
      const picked = await readImageFile(file);
      if (!picked) continue;
      steps.push(store.addStep(guideId, { title: path.basename(file, path.extname(file)) },
        picked.bytes, picked.size));
    }
    reindex(guideId);
    return { ok: true, steps };
  }, { validate: (a) => c.id(a.guideId) });

  // Put a new screenshot on a step, keeping its text and annotations. The
  // step is read here, after the file dialog or countdown, so an edit that
  // landed meanwhile (an agent, a sync) is kept rather than overwritten.
  const swapStepImage = async (guideId, stepId, png, size) => {
    const step = store.getStep(guideId, stepId);
    // Private-detail blurs matched the old screenshot; the new one is checked again.
    const removedBlurs = forgetScreenshotChecks(step);
    let saved = store.replaceImages(guideId, stepId, { original: await storeScreenshot(png) }, size, step);
    if (await blurNewCapture(guideId, stepId, { notify: false })) saved = store.getStep(guideId, stepId);
    reindex(guideId);
    return { ok: true, step: saved, removedBlurs };
  };
  // Right-click a step → Choose image: swap in an image file, keeping
  // the step's title, description and annotations.
  h('step:chooseImage', async ({ guideId, stepId }) => {
    store.getStep(guideId, stepId); // throws for a step that does not exist, before any dialog
    const res = await dialog.showOpenDialog(mainWindow, {
      title: t('Choose a screenshot for this step'),
      filters: [{ name: t('Images'), extensions: ['png', 'jpg', 'jpeg', 'gif', 'webp', 'bmp'] }],
      properties: ['openFile'],
    });
    if (res.canceled || !res.filePaths[0]) return { ok: false };
    const picked = await readImageFile(res.filePaths[0]);
    if (!picked) throw new Error(t('StepForge couldn’t open that file as an image. Choose a PNG, JPEG, GIF, WebP or BMP file.'));
    // Stored bytes come back through storeScreenshot unchanged, so WebP is not re-encoded.
    return swapStepImage(guideId, stepId, picked.bytes, picked.size);
  }, { validate: (a) => c.id(a.guideId) && c.id(a.stepId) });
  // Right-click a step → Retake screenshot: hide StepForge, count down, grab a
  // new frame and swap it in, the same way Choose image does.
  h('step:retake', async ({ guideId, stepId, mode, delayMs }) => {
    store.getStep(guideId, stepId); // throws for a step that does not exist, before the countdown
    const frame = await capture.retakeFrame({ mode, delayMs });
    if (!frame.ok) return frame;
    return swapStepImage(guideId, stepId, frame.png, frame.size);
  }, {
    validate: (a) => c.id(a.guideId) && c.id(a.stepId)
      && (a.mode === undefined || c.oneOf(a.mode, ['fullscreen', 'window', 'region']))
      && c.optionalNumber(a.delayMs, 0, 60000),
  });
  // Undo and redo of Choose image put both images back.
  h('step:setImages', ({ guideId, step, originalBase64, workingBase64, size }) => {
    const saved = store.replaceImages(guideId, step.stepId, {
      original: originalBase64 ? Buffer.from(originalBase64, 'base64') : null,
      working: workingBase64 ? Buffer.from(workingBase64, 'base64') : null,
    }, size, step);
    reindex(guideId);
    return saved;
  }, {
    maxChars: IMAGE_BUDGET,
    validate: (a) => c.id(a.guideId) && security.isPlainArgs(a.step) && a.step && c.id(a.step.stepId)
      && c.optionalBase64(a.originalBase64) && c.optionalBase64(a.workingBase64) && (a.originalBase64 || a.workingBase64)
      && security.isPlainArgs(a.size) && c.number(a.size.width, 1, 100000) && c.number(a.size.height, 1, 100000),
  });

  // search
  h('search:query', ({ q, guideId }) => searchIndex.search(q, { guideId: guideId || null }),
    { validate: (a) => c.optionalString(a.q, 1000) && c.optionalId(a.guideId) });
  h('search:titles', ({ q }) => searchIndex.searchTitles(q),
    { validate: (a) => c.optionalString(a.q, 1000) });

  // find and replace across a guide's steps (core/find-replace.js). `apply`
  // only computes the edited steps; the editor saves them and records the undo.
  const FIND_LIMIT = 1000;
  h('findReplace:find', ({ guideId, query, replacement = '', caseSensitive = false, wholeWord = false }) => {
    const found = findMatches(orderedSteps(guideId), query, {
      caseSensitive, wholeWord, replacement, limit: FIND_LIMIT + 1,
    });
    return { matches: found.slice(0, FIND_LIMIT), truncated: found.length > FIND_LIMIT };
  }, {
    validate: (a) => c.id(a.guideId) && c.string(a.query, 1000) && c.optionalString(a.replacement, 1000)
      && (a.caseSensitive === undefined || c.bool(a.caseSensitive))
      && (a.wholeWord === undefined || c.bool(a.wholeWord)),
  });
  h('findReplace:apply', ({ guideId, matches, replacement = '' }) => (
    applyReplacements(orderedSteps(guideId), matches, replacement)
  ), {
    validate: (a) => c.id(a.guideId) && c.optionalString(a.replacement, 1000)
      && Array.isArray(a.matches) && a.matches.length <= FIND_LIMIT && a.matches.every((m) => isMatchArg(m) && c.id(m.stepId)),
  });

  // Cloud access is confined to the main process; tokens never enter IPC.
  h('cloud:status', () => {
    const drive = activeCloud();
    if (drive.status().connected) {
      // Show cached identity immediately, then refresh the optional profile.
      const previous = drive.status();
      void drive.account().then(() => {
        const next = drive.status();
        if (next.photoLink !== previous.photoLink || next.email !== previous.email) sendToRenderer('cloud:status', cloudStatus());
      }).catch(() => {});
    }
    return cloudStatus();
  });
  h('cloud:connect', async ({ provider = activeCloud().id, server, username, password } = {}) => {
    if (cloudTesting || cloudConnecting) throw new Error(t('Wait for sign-in or testing to finish.'));
    const target = cloudProviders[provider];
    cloudConnecting = true;
    cloudConnectingTo = target;
    try {
      const result = await target.connect(provider === 'webdav' ? { server, username, password } : undefined);
      // A WebDAV server that isn't Nextcloud asks for a user name and password.
      if (result?.needsPassword) return { ...cloudStatus(), needsPassword: true, server: result.server };
      await target.account();
      await useCloud(target);
      // The sign-in control explicitly explains that connecting enables sharing.
      settings.set('cloud.enabled', true);
      cloudSync.start();
      return cloudStatus();
    } finally {
      cloudConnecting = false;
      cloudConnectingTo = null;
      cloudSignInLink = null;
      bringMainWindowToFront();
    }
  }, { validate: (a) => Object.keys(a).every((key) => ['provider', 'server', 'username', 'password'].includes(key))
    && (a.provider === undefined || Object.hasOwn(CLOUD_LABELS, a.provider))
    && c.optionalString(a.server, 2000) && c.optionalString(a.username, 500) && c.optionalString(a.password, 1000) });
  h('cloud:cancel', () => { (cloudConnectingTo || activeCloud()).cancel(); return { ok: true }; });
  // If the browser didn't open, or opened the wrong one: open the sign-in
  // page again, or copy its link to paste elsewhere. The link stays here.
  h('cloud:openSignInLink', () => {
    if (!cloudSignInLink) return { ok: false };
    void Promise.resolve(shell.openExternal(cloudSignInLink)).catch(() => {});
    return { ok: true };
  }, { validate: (a) => Object.keys(a).length === 0 });
  h('cloud:copySignInLink', async () => {
    if (!cloudSignInLink) return { ok: false };
    await clipboard.writeText(cloudSignInLink);
    return { ok: true };
  }, { validate: (a) => Object.keys(a).length === 0 });
  h('cloud:disconnect', async () => {
    const drive = activeCloud();
    settings.set('cloud.enabled', false);
    cloudSync.stop();
    drive.disconnect();
    await cloudSync.running;
    cloudSync.publish('off', t('{service} disconnected. Local guides and cloud copies are kept.', { service: drive.label }), { lastSync: null, transfer: null });
    return cloudStatus();
  });
  h('cloud:enable', async ({ enabled }) => {
    if (cloudConnecting || cloudTesting) throw new Error(t('Wait for sign-in or connection testing to finish.'));
    const drive = activeCloud();
    if (enabled && !drive.status().connected) throw new Error(t('Sign in to {service} first.', { service: drive.label }));
    settings.set('cloud.enabled', enabled);
    if (enabled) cloudSync.start();
    else { cloudSync.stop(); await cloudSync.running; cloudSync.publish('off', t('{service} sharing is off.', { service: drive.label })); }
    return cloudStatus();
  }, { validate: (a) => typeof a.enabled === 'boolean' });
  h('cloud:sync', () => cloudSync.sync());
  h('cloud:storage', () => cloudSync.storage());
  h('cloud:guides', () => cloudSync.guides());
  h('cloud:history', ({ guideId }) => cloudSync.history(guideId),
    { validate: (a) => c.id(a.guideId) });
  h('cloud:deletedGuides', () => cloudSync.deletedGuides());
  h('cloud:restoreDeletedGuide', ({ guideId }) => cloudSync.restoreDeletedGuide(guideId),
    { validate: (a) => c.id(a.guideId) });
  h('cloud:permanentlyDeleteRecovery', ({ guideId }) => cloudSync.permanentlyDeleteRecovery(guideId),
    { validate: (a) => c.id(a.guideId) });
  h('cloud:prune', () => cloudSync.prune());
  h('cloud:replaceCloudWithLocal', () => cloudSync.replaceCloudWithLocal());
  h('cloud:restore', ({ guideId, versionId }) => cloudSync.restore(guideId, versionId),
    { validate: (a) => c.id(a.guideId) && c.id(a.versionId) });
  h('cloud:setGuideSharing', ({ guideId, sharingEnabled }) => cloudSync.setSharing(guideId, sharingEnabled),
    { validate: (a) => c.id(a.guideId) && typeof a.sharingEnabled === 'boolean' });
  h('cloud:deleteGuideSnapshots', ({ guideId }) => cloudSync.removeGuideSnapshots(guideId),
    { validate: (a) => c.id(a.guideId) });
  h('cloud:test', async () => {
    if (cloudConnecting || cloudTesting) throw new Error(t('Sign-in or testing is already in progress.'));
    cloudTesting = true;
    cloudSync.stop();
    try {
      await cloudSync.running;
      return await activeCloud().test();
    } finally {
      cloudTesting = false;
      if (settings.get('cloud.enabled') === true) cloudSync.start();
    }
  });

  // GitHub Pages sharing. Like Drive, the network and the token stay in the
  // main process; the renderer only sees status and public guide links.
  h('github:status', () => githubPages.status());
  h('github:connect', async () => {
    try { return await githubPages.connect(); } finally { bringMainWindowToFront(); }
  }, { validate: (a) => Object.keys(a).length === 0 });
  h('github:cancel', () => { githubPages.cancelSignIn(); return { ok: true }; });
  h('github:disconnect', () => { githubPages.disconnect(); return githubPages.status(); });
  h('github:repositories', () => githubPages.repositories());
  // Setting up a repository takes several requests; say which one is running.
  const setupProgress = (progress) => sendToRenderer('github:progress', progress);
  h('github:selectRepository', ({ fullName, useExisting }) => githubPages.selectRepository({ fullName, useExisting: useExisting === true, onProgress: setupProgress }),
    { validate: (a) => c.string(a.fullName, 200) && (a.useExisting === undefined || c.bool(a.useExisting)) });
  h('github:changeRepository', () => githubPages.clearRepository());
  h('github:setup', () => githubPages.setup({ onProgress: setupProgress }));
  h('github:published', () => githubPages.published());
  // Publishes one of the HTML exports: the interactive one with default
  // options from Share, or whichever HTML format and options Export chose.
  // Progress goes out on github:progress: export, upload (bytes), commit.
  // Confluence: tokens and cookies stay in the main process.
  const withSite = (a) => c.string(a.address, 2000);
  const spaceArg = (v) => v === null || v === undefined || (security.isPlainArgs(v) && c.string(v.key, 255) && c.optionalString(v.name, 500) && c.optionalString(v.id, 100));
  const parentArg = (v) => v === null || v === undefined || (security.isPlainArgs(v) && c.string(v.id, 100) && c.optionalString(v.title, 500));
  h('confluence:status', () => confluence.status());
  h('confluence:probe', ({ address }) => confluence.probe(address), { validate: withSite });
  h('confluence:connect', ({ address, token, email }) => confluence.connect({ address, token, email }),
    { validate: (a) => withSite(a) && c.string(a.token, 2000) && c.optionalString(a.email, 320) });
  h('confluence:connectWithBrowser', ({ address }) => confluence.connectWithBrowser({ address }), { validate: withSite });
  h('confluence:cancel', () => { confluence.cancel(); return { ok: true }; });
  h('confluence:disconnect', async () => {
    await confluenceSession.clearStorageData();
    return confluence.disconnect();
  });
  h('confluence:spaces', () => confluence.spaces());
  h('confluence:findPages', ({ spaceKey, query = '' }) => confluence.findPages({ spaceKey, query }),
    { validate: (a) => c.string(a.spaceKey, 255) && c.optionalString(a.query, 200) });
  h('confluence:setDefaults', ({ space = null, parent = null }) => confluence.setDefaults({ space, parent }),
    { validate: (a) => spaceArg(a.space) && parentArg(a.parent) });
  h('confluence:published', ({ guideId }) => confluence.publishedFor(guideId), { validate: (a) => c.id(a.guideId) });
  h('confluence:publish', async ({ guideId, space, parent = null, parentPicked = false, replace = false }) => {
    if (!store.guideExists(guideId)) throw new Error(t('Guide not found.'));
    const progress = (update) => sendToRenderer('confluence:progress', { guideId, ...update });
    const outDir = path.join(store.tempDir, `confluence-${guideId}`);
    fs.rmSync(outDir, { recursive: true, force: true });
    try {
      // Like publishing on the web: nothing leaves unchecked.
      progress({ stage: 'check' });
      await redactor.checkGuide(guideId, { onProgress: ({ done, total }) => progress({ stage: 'check', done, total }) });
      progress({ stage: 'export' });
      const result = await runExportInWorker({ language: uiLanguage(), dataDir: store.root, guideId, format: 'confluence',
        options: { apiFiles: true, includeImages: true, toc: true }, outDir, globals: settings.getGlobalPlaceholders(), codeStyle: exportCodeStyle(), reviewDays: exportReviewDays(),
        branding: exportBranding() });
      return await confluence.publish({ guideId, space, parent, parentPicked, replace, onProgress: progress,
        page: pageFromExport(path.dirname(result.apiPage)) });
    } finally {
      fs.rmSync(outDir, { recursive: true, force: true });
    }
  }, { validate: (a) => c.id(a.guideId) && spaceArg(a.space) && a.space && parentArg(a.parent)
    && (a.parentPicked === undefined || typeof a.parentPicked === 'boolean') && (a.replace === undefined || typeof a.replace === 'boolean') });

  // Wiki.js: the API key or password stays in the main process.
  h('wikijs:status', () => wikijs.status());
  h('wikijs:probe', ({ address }) => wikijs.probe(address), { validate: withSite });
  h('wikijs:connect', ({ address, method, apiKey, username, password, strategy, code }) => wikijs.connect({ address, method, apiKey, username, password, strategy, code }),
    { validate: validWikiConnectArgs });
  h('wikijs:signInAgain', ({ code }) => wikijs.signInAgain({ code }), { validate: validWikiCodeArgs });
  h('wikijs:cancel', () => { wikijs.cancel(); return { ok: true }; });
  h('wikijs:disconnect', () => wikijs.disconnect());
  h('wikijs:defaults', async ({ guideId }) => {
    if (!store.guideExists(guideId)) throw new Error(t('Guide not found.'));
    // The title as exported, with placeholders filled in, names the page.
    const title = await runExportInWorker({ language: uiLanguage(), dataDir: store.root, guideId, task: 'title', globals: settings.getGlobalPlaceholders() });
    return wikijs.defaultsFor(guideId, title, settings.get('wikijs'));
  }, { validate: (a) => c.id(a.guideId) });
  h('wikijs:publish', async ({ guideId, path: pagePath, title, locale = 'en', replace = false, published = true, startDate = '', endDate = '', tags = [] }) => {
    if (!store.guideExists(guideId)) throw new Error(t('Guide not found.'));
    // A path, language or date Wiki.js would refuse is reported before any work starts.
    const target = normalizePagePath(pagePath, wikijs.version);
    const language = normalizeLocale(locale);
    const options = normalizeWikiPublishOptions({ published, startDate, endDate, tags });
    wikijs.requireSite();
    // Signed out on the wiki: ask for the code before checking and exporting.
    if (await wikijs.needsCodeNow()) return { needsCode: true };
    const progress = (update) => sendToRenderer('wikijs:progress', { guideId, ...update });
    const outDir = path.join(store.tempDir, `wikijs-${guideId}`);
    fs.rmSync(outDir, { recursive: true, force: true });
    try {
      // Like publishing on the web: nothing leaves unchecked.
      progress({ stage: 'check' });
      await redactor.checkGuide(guideId, { onProgress: ({ done, total }) => progress({ stage: 'check', done, total }) });
      progress({ stage: 'export' });
      const assetFolder = `/${target}`;
      const result = await runExportInWorker({ language: uiLanguage(), dataDir: store.root, guideId, format: 'wikijs',
        options: { includeImages: true, toc: false, frontMatter: false, assetFolder }, outDir, globals: settings.getGlobalPlaceholders(), reviewDays: exportReviewDays(),
        branding: exportBranding() });
      return await wikijs.publish({ guideId, path: target, title, locale: language, description: result.description, replace, onProgress: progress,
        ...options, page: wikiPageFromExport(result.file, assetFolder) });
    } finally {
      fs.rmSync(outDir, { recursive: true, force: true });
    }
  }, { validate: validWikiPublishArgs });

  // Settings → Accounts → Publishing (app/publish-account.js). Tokens and
  // secrets stay in the main process.
  const PUBLISH_SERVICES = ['notion', 'sharepoint', 'bookstack', 'gitlab', 'zendesk'];
  // What each service publishes: the clipboard export's HTML unless named here.
  const PUBLISH_FORMAT = { notion: 'notion', gitlab: 'html-rich' };
  const validService = (a) => c.oneOf(a.service, PUBLISH_SERVICES);
  h('publish:status', ({ service }) => publishers[service].status(), { validate: validService });
  h('publish:connect', ({ service, fields }) => publishers[service].connect(fields), {
    validate: (a) => validService(a) && security.isPlainArgs(a.fields) && Object.keys(a.fields).length <= 10
      && Object.values(a.fields).every((value) => c.string(value, 4000)),
  });
  h('publish:cancel', ({ service }) => { publishers[service].cancel(); return { ok: true }; }, { validate: validService });
  h('publish:disconnect', ({ service }) => publishers[service].disconnect(), { validate: validService });
  h('publish:targets', ({ service }) => publishers[service].targets(), { validate: validService });
  h('publish:defaults', async ({ service, guideId }) => {
    if (!store.guideExists(guideId)) throw new Error(t('Guide not found.'));
    // The title as exported, with placeholders filled in, names the page.
    const title = await runExportInWorker({ language: uiLanguage(), dataDir: store.root, guideId, task: 'title', globals: settings.getGlobalPlaceholders() });
    // An expiring share (GitLab Pages) is read from the site itself.
    const publisher = publishers[service];
    return { title, published: publisher.sharedFor ? await publisher.sharedFor(guideId) : publisher.publishedFor(guideId) };
  }, { validate: (a) => validService(a) && c.id(a.guideId) });
  h('publish:run', async ({ service, guideId, title, target = '', replace = false, days }) => {
    if (!store.guideExists(guideId)) throw new Error(t('Guide not found.'));
    const publisher = publishers[service];
    if (!publisher.status().connected) throw new Error(t('Connect {service} in Settings → Accounts → Publishing first.', { service: publisher.label }));
    const progress = (update) => sendToRenderer('publish:progress', { service, guideId, ...update });
    const outDir = path.join(store.tempDir, `publish-${service}-${guideId}`);
    fs.rmSync(outDir, { recursive: true, force: true });
    try {
      // Like publishing on the web: nothing leaves unchecked.
      progress({ stage: 'check' });
      await redactor.checkGuide(guideId, { onProgress: ({ done, total }) => progress({ stage: 'check', done, total }) });
      progress({ stage: 'export' });
      const format = PUBLISH_FORMAT[service] || 'clipboard';
      const options = format === 'clipboard' ? { maxImageWidth: 1200 } : {};
      const result = await runExportInWorker({ language: uiLanguage(), dataDir: store.root, guideId, format, options, outDir,
        globals: settings.getGlobalPlaceholders(), codeStyle: exportCodeStyle(), reviewDays: exportReviewDays(), branding: exportBranding() });
      const page = format === 'clipboard' ? pageFromHtml(result.html)
        : format === 'html-rich' ? { html: fs.readFileSync(result.file, 'utf8') } : result;
      return await publisher.publish({ guideId, title: title.trim(), target, replace, page, onProgress: progress, ...(days ? { days } : {}) });
    } finally {
      fs.rmSync(outDir, { recursive: true, force: true });
    }
  }, { validate: (a) => validService(a) && c.id(a.guideId) && c.string(a.title, 500) && a.title.trim().length > 0
    && c.optionalString(a.target, 200) && (a.replace === undefined || c.bool(a.replace)) && (a.days === undefined || EXPIRY_DAYS.includes(a.days)) });
  // Guides shared for a while (GitLab Pages): list them, stop sharing one, or keep one online longer.
  const sharing = (a) => a.service === 'gitlab';
  h('publish:shared', ({ service }) => publishers[service].shared(), { validate: sharing });
  h('publish:unpublish', ({ service, slug }) => publishers[service].unpublish({ slug }), { validate: (a) => sharing(a) && c.string(a.slug, 64) });
  h('publish:extend', ({ service, slug, days }) => publishers[service].extend({ slug, days }),
    { validate: (a) => sharing(a) && c.string(a.slug, 64) && EXPIRY_DAYS.includes(a.days) });

  // Private details: check screenshots, then review what was blurred.
  h('redact:check', ({ guideId, force = false }) => redactor.checkGuide(guideId, { force,
    onProgress: (update) => sendToRenderer('redact:progress', { guideId, ...update }) }),
  { validate: (a) => c.id(a.guideId) && (a.force === undefined || typeof a.force === 'boolean') });
  h('redact:review', ({ guideId }) => redactor.review(guideId), { validate: (a) => c.id(a.guideId) });
  h('redact:keepVisible', ({ guideId, stepId, annotationId }) => { redactor.keepVisible({ guideId, stepId, annotationId }); return redactor.review(guideId); },
    { validate: (a) => c.id(a.guideId) && c.id(a.stepId) && c.id(a.annotationId) });
  h('redact:accept', ({ guideId, stepId, annotationId }) => { redactor.accept({ guideId, stepId, annotationId }); return redactor.review(guideId); },
    { validate: (a) => c.id(a.guideId) && c.id(a.stepId) && c.id(a.annotationId) });
  h('redact:keepText', ({ guideId, stepId, key }) => { redactor.keepText({ guideId, stepId, key }); return redactor.review(guideId); },
    { validate: (a) => c.id(a.guideId) && c.id(a.stepId) && c.string(a.key, 100) });
  h('redact:hideText', ({ guideId, stepId }) => { redactor.hideText({ guideId, stepId }); reindex(guideId); return redactor.review(guideId); },
    { validate: (a) => c.id(a.guideId) && c.id(a.stepId) });

  // Share → Copy to clipboard: the guide as HTML with its screenshots built
  // in, for mail, chat and documents, and as plain text.
  // `stepIds` (Select → right-click → Copy to clipboard) copies only those steps.
  h('guide:copyToClipboard', async ({ guideId, stepIds = null }) => {
    if (!store.guideExists(guideId)) throw new Error(t('Guide not found.'));
    // Each stage is shown in the Copy to clipboard window (app/renderer/dialogs.js).
    const progress = (update) => sendToRenderer('clipboard:progress', { guideId, ...update });
    // Like publishing: nothing leaves unchecked. Blurs it adds are drawn into the copy.
    progress({ stage: 'check' });
    const review = await redactor.checkGuide(guideId, {
      onProgress: ({ done, total }) => progress({ stage: 'check', done, total }),
    });
    progress({ stage: 'build' });
    const result = await runExportInWorker({ language: uiLanguage(), dataDir: store.root, guideId, format: 'clipboard', options: {}, onlyStepIds: stepIds,
      outDir: path.join(store.tempDir, `clipboard-${guideId}`), globals: settings.getGlobalPlaceholders(),
      codeStyle: exportCodeStyle(), reviewDays: exportReviewDays(), branding: exportBranding() });
    progress({ stage: 'copy' });
    const html = preferSmallerImages(result.html, clipboardJpeg);
    // One item with both kinds: apps take the HTML, or the text if that's all they read.
    await clipboard.write([new ClipboardItem({ 'text/html': html, 'text/plain': result.text })]);
    return { ok: true, imageCount: result.imageCount, bytes: Buffer.byteLength(html), review };
  }, { validate: (a) => c.id(a.guideId) && (a.stepIds == null || (Array.isArray(a.stepIds) && a.stepIds.length <= 100000 && a.stepIds.every((id) => c.id(id)))) });

  h('github:publish', async ({ guideId, days, format = 'html-rich', options = {}, brandProfileId }) => {
    const guide = store.getGuide(guideId);
    if (!guide) throw new Error(t('Guide not found.'));
    const progress = (update) => sendToRenderer('github:progress', { task: 'publish', guideId, ...update });
    const outDir = path.join(store.tempDir, `publish-${guideId}`);
    fs.rmSync(outDir, { recursive: true, force: true });
    try {
      // Nothing goes on the web unchecked: blur private details in any
      // screenshot not checked since it last changed. Usually already done
      // by the publish dialog, so this is instant.
      progress({ stage: 'export', detail: t('Checking screenshots for private details…') });
      await redactor.checkGuide(guideId, { onProgress: ({ done, total }) => {
        if (total) progress({ stage: 'export', detail: t('Checking screenshots for private details ({done} of {total})…', { done, total }) });
      } });
      progress({ stage: 'export' });
      const result = await runExportInWorker({ language: uiLanguage(),
        dataDir: store.root,
        guideId,
        format,
        options,
        outDir,
        globals: settings.getGlobalPlaceholders(),
        codeStyle: exportCodeStyle(), reviewDays: exportReviewDays(),
        branding: exportBranding(brandProfileId),
      });
      const html = fs.readFileSync(result.file, 'utf8');
      // The exported title has placeholders filled in, matching the page.
      const title = titleFromHtml(html) || guide.title;
      let meter = null;
      return await githubPages.publish({ guideId, title, html, days, onProgress: (update) => {
        if (update.stage !== 'upload') { progress(update); return; }
        // The meter adds a transfer rate and keeps updates to a few a second.
        meter ||= new TransferMeter({ direction: 'upload', name: title, total: update.total,
          onUpdate: ({ loaded, total, bytesPerSecond }) => progress({ stage: 'upload', loaded, total, bytesPerSecond }) });
        meter.update(update.loaded);
      } });
    } finally {
      fs.rmSync(outDir, { recursive: true, force: true });
    }
  }, {
    validate: (a) => c.id(a.guideId) && c.oneOf(a.days, EXPIRY_DAYS)
      && (a.format === undefined || c.oneOf(a.format, ['html-rich', 'html-simple']))
      && (a.options === undefined || security.isPlainArgs(a.options)) && validBrandChoice(a.brandProfileId),
  });
  h('github:unpublish', ({ slug }) => githubPages.unpublish({ slug }),
    { validate: (a) => c.string(a.slug, 40) });
  // Resets a live link's expiry; only the manifest changes, so nothing is re-uploaded.
  h('github:extend', ({ slug, days }) => githubPages.extend({ slug, days }),
    { validate: (a) => c.string(a.slug, 40) && c.oneOf(a.days, EXPIRY_DAYS) });
  // Checks a just-published link until GitHub Pages serves it.
  h('github:waitUntilLive', async ({ slug }) => ({ live: await githubPages.waitUntilLive(slug) }),
    { validate: (a) => c.string(a.slug, 40) });
  // Copies only the sign-in code or a published guide's link, never arbitrary text.
  h('github:copy', async ({ kind, slug }) => {
    const text = kind === 'code' ? githubPages.status().pending?.userCode : githubPages.linkFor(slug);
    if (!text) return { ok: false };
    await clipboard.writeText(text);
    return { ok: true, text };
  }, { validate: (a) => c.oneOf(a.kind, ['code', 'link']) && c.optionalString(a.slug, 40) });

  // settings + placeholders
  h('settings:all', () => settings.data);
  // `syncedBy` names the OneDrive, Dropbox, Google Drive or Nextcloud app that
  // uploads the library or the folder it's moving to, so Settings can warn.
  const storageStatus = (status) => {
    const folders = syncedFolders();
    return { ...status, portable: Boolean(portable), syncedBy: { current: syncServiceFor(status.current, { folders }), pending: syncServiceFor(status.pending, { folders }) } };
  };
  h('storage:status', () => storageStatus(libraryLocation.status()));
  h('storage:choose', async () => {
    if (libraryLocation.status().locked) throw new Error(t('STEPFORGE_DATA_DIR controls this session. Remove that override before changing storage.'));
    const result = await dialog.showOpenDialog(mainWindow, {
      title: t('Choose guide storage folder'),
      properties: ['openDirectory', 'createDirectory'],
    });
    if (result.canceled || !result.filePaths[0]) return { cancelled: true, ...storageStatus(libraryLocation.status()) };
    return storageStatus(libraryLocation.schedule(result.filePaths[0]));
  });
  h('storage:reset', () => storageStatus(libraryLocation.schedule(libraryLocation.defaultPath)));
  h('storage:cancelMove', () => storageStatus(libraryLocation.cancel()));
  h('settings:set', ({ keyPath, value }) => {
    if (keyPath === 'accounts' || keyPath.startsWith('accounts.')) throw new Error('Only a settings file can change this.');
    if (settings.isLocked(keyPath)) throw new Error(t('Your organization manages this setting.'));
    if (keyPath === 'cloud' || keyPath.startsWith('cloud.')) throw new Error('Use the cloud sync controls in Settings → Accounts.');
    if (keyPath === 'language') throw new Error('Use Settings → General → Language.');
    const trashDays = settings.get('library.trashDays');
    settings.set(keyPath, value);
    startTrashClock(trashDays);
    if (keyPath === 'appearance') applyTheme();
    if (keyPath === 'spellcheck') mainWindow?.webContents.session.setSpellCheckerEnabled(Boolean(value));
    if (keyPath === 'capture' || keyPath.startsWith('capture.hotkey')) registerHotkeys();
    return settings.data;
  }, { validate: (a) => c.settingsKeyPath(a.keyPath) });
  // Settings → General → Import and export (core/settings-file.js).
  const apiKeyServer = () => String(settings.get('ai.openai.baseUrl') || '');
  const canExportKey = () => textIntel.aiKeys.has(apiKeyServer());
  let pendingImport = null;
  // New values reach the theme, shortcuts, sync and the window, which reloads.
  const useChangedSettings = async (trashDays) => {
    startTrashClock(trashDays);
    applyTheme();
    mainWindow?.webContents.session.setSpellCheckerEnabled(Boolean(settings.get('spellcheck')));
    registerHotkeys();
    if (settings.get('cloud.enabled') === true) cloudSync.start();
    else { cloudSync.stop(); await cloudSync.running; cloudSync.publish('off', t('{service} sharing is off.', { service: activeCloud().label })); }
    // After this call has answered.
    setImmediate(() => { void loadMainPage(); });
  };
  h('settingsFile:status', () => ({
    locked: Object.keys(settings.locks?.values || {}),
    apiKeyServer: canExportKey() ? apiKeyServer() : '',
    choices: settings.exportChoices(),
    fields: Object.entries(settingsFile.FIELDS).map(([key, field]) => ({ key, lockOnly: Boolean(field.lockOnly) })),
    values: Object.fromEntries(Object.keys(settingsFile.FIELDS).filter((key) => key !== settingsFile.API_KEY)
      .map((key) => [key, key === settingsFile.PLACEHOLDERS ? settings.getGlobalPlaceholders() : settingsFile.readField(settings.data, key)])),
  }));
  h('settingsFile:export', async ({ choices }) => {
    settings.saveExportChoices(Object.fromEntries(Object.entries(choices).filter(([key]) => key !== settingsFile.API_KEY)));
    const entries = [];
    for (const [key, field] of Object.entries(settingsFile.FIELDS)) {
      if (choices[key] !== 'include' && choices[key] !== 'lock') continue;
      let value = field.lockOnly ? true : settingsFile.readField(settings.data, key);
      if (key === settingsFile.PLACEHOLDERS) value = settings.getGlobalPlaceholders();
      if (key === settingsFile.API_KEY) {
        if (!canExportKey()) throw new Error(t('No API key is saved for this server.'));
        value = { server: apiKeyServer(), key: textIntel.aiKeys.get(apiKeyServer()) };
      }
      entries.push([key, value, field.lockOnly || choices[key] === 'lock']);
    }
    const text = settingsFile.writeSettingsFile(entries);
    const res = await dialog.showSaveDialog(mainWindow, {
      title: t('Export settings'),
      defaultPath: 'stepforge-settings.json',
      filters: [{ name: t('StepForge settings'), extensions: ['json'] }],
    });
    if (res.canceled || !res.filePath) return { ok: false };
    atomicWriteFileSync(res.filePath, text);
    return { ok: true, path: res.filePath };
  }, { validate: (a) => security.isPlainArgs(a.choices) && Object.entries(a.choices).every(([key, choice]) => Object.hasOwn(settingsFile.FIELDS, key) && c.oneOf(choice, ['include', 'lock', 'skip'])) });
  // Reads a file and says what importing it would do. The file's contents stay
  // here, so what the user confirms is what gets imported.
  h('settingsFile:choose', async () => {
    pendingImport = null;
    const res = await dialog.showOpenDialog(mainWindow, {
      title: t('Import settings'),
      filters: [{ name: t('StepForge settings'), extensions: ['json'] }],
      properties: ['openFile'],
    });
    if (res.canceled || !res.filePaths[0]) return { ok: false };
    if (fs.statSync(res.filePaths[0]).size > settingsFile.MAX_FILE_BYTES) throw new Error(t('This isn’t a StepForge settings file.'));
    const parsed = settingsFile.parseSettingsFile(fs.readFileSync(res.filePaths[0], 'utf8'));
    const plan = settingsFile.planImport(settings, parsed);
    pendingImport = parsed;
    const wanted = new Set([...plan.apply.map(([key]) => key), ...plan.locked]);
    return {
      ok: true,
      name: path.basename(res.filePaths[0]),
      entries: [...wanted].map((key) => {
        const { value, locked } = parsed.entries.get(key);
        // The key itself never reaches the window.
        return { key, locked, value: key === settingsFile.API_KEY ? value.server : value };
      }),
      unlocked: plan.unlocked, removesKey: plan.removesKey, unknown: plan.unknown,
    };
  });
  h('settingsFile:import', async () => {
    if (!pendingImport) throw new Error(t('Choose the settings file again.'));
    const parsed = pendingImport;
    pendingImport = null;
    const plan = settingsFile.planImport(settings, parsed);
    const trashDays = settings.get('library.trashDays');
    // First: it fails when the system keyring is locked, before anything else changes.
    if (plan.key) textIntel.aiKeys.set(plan.key.server, plan.key.key);
    else if (plan.removesKey) textIntel.aiKeys.clear();
    settings.importPlan(plan);
    await useChangedSettings(trashDays);
    return { ok: true };
  });
  // The OpenAI-compatible server's API key: saved encrypted for one server URL
  // (app/openai-compatible.js). The window can only learn whether one is saved.
  h('ai:setKey', ({ baseUrl, apiKey }) => {
    if (settings.isLocked(settingsFile.API_KEY)) throw new Error(t('Your organization manages this setting.'));
    textIntel.aiKeys.set(baseUrl, apiKey);
    return { ok: true, saved: Boolean(apiKey) };
  }, { validate: (a) => typeof a.baseUrl === 'string' && a.baseUrl.length <= 4096 && typeof a.apiKey === 'string' && a.apiKey.length <= 16384 });
  h('ai:keyStatus', ({ baseUrl }) => ({ saved: textIntel.aiKeys.has(baseUrl), canSave: textIntel.aiKeys.available() }),
    { validate: (a) => typeof a.baseUrl === 'string' && a.baseUrl.length <= 4096 });
  // Test the temperature shown in Settings. If omitted, use the saved value.
  h('ai:test', async ({ enabled = null, ollama = null, provider = null, openai = null, temperature } = {}) => {
    return textIntel.testAiConnection({
      enabled,
      ollama,
      ...(provider ? { provider } : {}), openai,
      ...(temperature !== undefined ? { temperature } : {}),
    });
  }, {
    validate: (a) => (a.ollama == null || security.isPlainArgs(a.ollama)) && (a.openai == null || security.isPlainArgs(a.openai))
      && (a.provider === undefined || ['ollama', 'openai'].includes(a.provider))
      && (a.temperature === undefined || a.temperature === null || (typeof a.temperature === 'number' && a.temperature >= 0 && a.temperature <= 2)),
  });
  h('ai:fillStep', async ({ guideId, stepId, target = 'all' } = {}) => {
    const result = await textIntel.generateStepPatch({ guideId, stepId, target });
    if (result.ok) reindex(guideId);
    return result;
  }, {
    validate: (a) => c.id(a.guideId) && c.id(a.stepId)
      && (a.target === undefined || c.oneOf(a.target, AI_TARGETS)),
  });
  h('ai:organizeGuide', async ({ guideId } = {}) => {
    const result = await textIntel.organizeGuide({ guideId });
    if (result.ok) reindex(guideId);
    return result;
  }, { validate: (a) => c.id(a.guideId) });
  // Whether to offer AI in Settings → Branding: AI is on and Ollama has the model.
  h('ai:status', () => textIntel.aiStatus());
  // Settings → Branding → Advanced CSS → Write with AI. Nothing is saved: the
  // editor shows the CSS for the user to add or discard.
  // AI ▾ → Create a flowchart. Nothing is saved: the editor applies it (undoable).
  h('ai:flowchart', ({ guideId, request = '' }) => textIntel.generateFlowchart({ guideId, request }), {
    validate: (a) => c.id(a.guideId) && (a.request === undefined || c.string(a.request, 1000)),
  });
  h('ai:brandCss', ({ request, css = '', profile = {} }) => textIntel.generateBrandCss({ request, css, profile }), {
    validate: (a) => c.string(a.request, MAX_BRAND_CSS_REQUEST_CHARS) && a.request.trim() !== ''
      && (a.css === undefined || c.string(a.css, MAX_CSS_CHARS))
      && (a.profile === undefined || security.isPlainArgs(a.profile)),
  });
  // The portable build has no MCP server (app/boot.js).
  h('agents:setup', () => (portable ? { unavailable: true } : agentSetupTexts()));
  h('agents:copy', async ({ kind }) => {
    if (portable) return { ok: false, reason: 'the portable version has no MCP server' };
    await clipboard.writeText(agentSetupTexts()[kind]);
    return { ok: true };
  }, { validate: (a) => c.oneOf(a.kind, ['claude', 'codex', 'json']) });
  h('ai:fillGuide', async ({ guideId } = {}) => {
    const result = await textIntel.generateGuidePatch({ guideId });
    if (result.ok) reindex(guideId);
    return result;
  }, { validate: (a) => c.id(a.guideId) });
  // Cancel outstanding AI requests, e.g. when a guide/editor closes, so a
  // slow response can't resolve against data the user has moved on from.
  h('ai:cancel', ({ guideId = null } = {}) => {
    textIntel.cancelInflight(guideId || null);
    return true;
  }, { validate: (a) => c.optionalId(a.guideId) });
  h('placeholders:globals:get', () => settings.getGlobalPlaceholders());
  h('placeholders:globals:set', (values) => settings.setGlobalPlaceholders(values));

  // capture
  h('capture:shoot', async ({ guideId, mode, delayMs }) => {
    const result = await capture.shoot({ guideId, mode, delayMs });
    if (result.ok) {
      reindex(guideId);
      if (result.step && await blurNewCapture(guideId, result.step.stepId, { notify: false })) result.step = store.getStep(guideId, result.step.stepId);
      const aiConf = settings.get('ai') || {};
      if (aiConf.enabled && aiConf.autoDoc && result.step) {
        const aiResult = await textIntel.generateStepPatch({
          guideId,
          stepId: result.step.stepId,
          target: 'all',
        }).catch(() => null);
        if (aiResult?.ok) {
          reindex(guideId);
          result.step = aiResult.step;
        }
      }
    }
    return result;
  }, {
    validate: (a) => c.id(a.guideId)
      && (a.mode === undefined || c.oneOf(a.mode, ['fullscreen', 'window', 'region']))
      && c.optionalNumber(a.delayMs, 0, 600000),
  });
  h('capture:region', async ({ guideId }) => {
    const result = await capture.regionCapture(guideId);
    if (result.ok) {
      reindex(guideId);
      if (result.step && await blurNewCapture(guideId, result.step.stepId, { notify: false })) result.step = store.getStep(guideId, result.step.stepId);
      const aiConf = settings.get('ai') || {};
      if (aiConf.enabled && aiConf.autoDoc && result.step) {
        const aiResult = await textIntel.generateStepPatch({
          guideId,
          stepId: result.step.stepId,
          target: 'all',
        }).catch(() => null);
        if (aiResult?.ok) {
          reindex(guideId);
          result.step = aiResult.step;
        }
      }
    }
    return result;
  }, { validate: (a) => c.id(a.guideId) });

  // Power/throttling state is owned entirely by the capture service's
  // recording transitions (see createCapturePowerPolicy) so there is exactly
  // one owner: it is held iff a session is actively recording, and paused,
  // finished, tray, and second-instance transitions all release it correctly.
  h('capture:session', async ({ action, guideId, intervalSec }) => {
    if (action === 'start') {
      capture.startSession(guideId, { intervalSec: intervalSec ?? null });
    } else if (action === 'pause') {
      capture.togglePause(true);
    } else if (action === 'resume') {
      await capture.toggleRecording(false);
    } else if (action === 'area') {
      await capture.recordArea();
    } else if (action === 'finish') {
      capture.finishSession();
    } else if (action === 'interval') {
      capture.setInterval(intervalSec);
    }
    const state = capture.state();
    sendToRenderer('capture:state', state);
    return state;
  }, {
    validate: (a) => c.oneOf(a.action, ['start', 'pause', 'resume', 'area', 'finish', 'interval'])
      && (a.action !== 'start' || c.id(a.guideId))
      && c.optionalNumber(a.intervalSec, 0, 86400),
  });
  h('capture:state', () => capture.state());

  // archives & linked guides
  h('archive:export', async ({ guideId }) => {
    const guide = store.getGuide(guideId);
    const res = await dialog.showSaveDialog(mainWindow, {
      title: t('Share guide as file'),
      defaultPath: `${guide.title.replace(/[/\\:]+/g, '-')}.sfgz`,
      filters: [{ name: t('StepForge guide archive'), extensions: ['sfgz'] }],
    });
    if (res.canceled) return { ok: false };
    exportGuideArchive(store, guideId, res.filePath);
    return { ok: true, path: res.filePath };
  }, { validate: (a) => c.id(a.guideId) });
  h('archive:open', async ({ mode }) => {
    const res = await dialog.showOpenDialog(mainWindow, {
      title: t('Open guide archive'),
      filters: [{ name: t('StepForge guide archive'), extensions: ['sfgz'] }],
      properties: ['openFile'],
    });
    if (res.canceled) return { ok: false };
    try {
      const guide = importGuideArchive(store, res.filePaths[0], { mode: mode || 'copy' });
      reindex(guide.guideId);
      return { ok: true, guide };
    } catch (err) {
      return { ok: false, reason: err.message };
    }
  }, { validate: (a) => a.mode === undefined || c.oneOf(a.mode, ['copy', 'linked']) });
  // archive:peek was removed: nothing in the renderer used it, and it let a
  // compromised renderer read arbitrary local archives by path.
  h('archive:saveLinked', async ({ guideId, force }) => {
    const result = await saveLinkedGuide(store, guideId, { force: Boolean(force) });
    if (result.merged) reindex(guideId); // the merge changed the local guide
    return result;
  }, { validate: (a) => c.id(a.guideId) });

  // snapshots
  h('snapshots:list', ({ guideId }) => listSnapshots(store, guideId),
    { validate: (a) => c.id(a.guideId) });
  h('snapshots:create', ({ guideId, label }) =>
    createSnapshot(store, guideId, { label: label || 'manual', keepLast: settings.get('backups.keepLast') }),
  { validate: (a) => c.id(a.guideId) && c.optionalString(a.label, 200) });
  h('snapshots:restore', ({ guideId, name }) => {
    const guide = restoreSnapshot(store, guideId, name);
    reindex(guideId);
    return guide;
  }, { validate: (a) => c.id(a.guideId) && c.fileName(a.name) });
  h('snapshots:compare', ({ guideId, name }) => compareSnapshot(store, guideId, name),
    { validate: (a) => c.id(a.guideId) && c.fileName(a.name) });
  // A screenshot for the Compare view, as a data URL: from snapshot `name`,
  // or from the guide as it is now when `name` is null.
  h('snapshots:compareImage', ({ guideId, name, file }) => {
    let data = null;
    if (name) {
      data = snapshotFile(store, guideId, name, file);
    } else {
      const guideDir = store.guideDir(guideId);
      const abs = path.resolve(guideDir, file);
      if (abs.startsWith(path.join(guideDir, 'steps') + path.sep) && fs.existsSync(abs)) data = fs.readFileSync(abs);
    }
    if (!data) return null;
    const mime = data.toString('latin1', 1, 4) === 'PNG' ? 'image/png'
      : data[0] === 0xff && data[1] === 0xd8 ? 'image/jpeg'
        : data.toString('latin1', 8, 12) === 'WEBP' ? 'image/webp'
          : data.toString('latin1', 0, 3) === 'GIF' ? 'image/gif' : null;
    return mime ? `data:${mime};base64,${data.toString('base64')}` : null;
  }, {
    validate: (a) => c.id(a.guideId) && (a.name === null || c.fileName(a.name))
      && c.string(a.file, 300) && /^steps\/[^/\\]+\/[^/\\]+$/.test(a.file) && !a.file.includes('..'),
  });

  // recovery status: corrupt files quarantined this session and search index
  // health, so the UI can surface them instead of data silently vanishing.
  h('recovery:status', () => ({
    quarantined: store.getRecoveryReport(),
    searchStatus: searchIndex.status,
  }));

  // templates
  const validFormat = (v) => c.oneOf(v, FORMATS);
  h('templates:list', ({ format }) => templates.list(format),
    { validate: (a) => validFormat(a.format) });
  h('templates:load', ({ format, name }) => templates.load(format, name),
    { validate: (a) => validFormat(a.format) && c.fileName(a.name) });
  h('templates:save', ({ format, name, options }) => templates.save(format, name, options),
    { validate: (a) => validFormat(a.format) && c.fileName(a.name) && security.isPlainArgs(a.options) });
  h('templates:delete', ({ format, name }) => templates.remove(format, name),
    { validate: (a) => validFormat(a.format) && c.fileName(a.name) });
  h('templates:rename', ({ format, name, newName }) => templates.rename(format, name, newName),
    { validate: (a) => validFormat(a.format) && c.fileName(a.name) && c.fileName(a.newName) });
  h('templates:duplicate', ({ format, name }) => templates.duplicate(format, name),
    { validate: (a) => validFormat(a.format) && c.fileName(a.name) });
  h('templates:export', async ({ format, name }) => {
    const res = await dialog.showSaveDialog(mainWindow, {
      defaultPath: `${name}.sfglt`,
      filters: [{ name: t('StepForge template'), extensions: ['sfglt'] }],
    });
    if (res.canceled) return { ok: false };
    templates.exportTemplate(format, name, res.filePath);
    return { ok: true };
  }, { validate: (a) => validFormat(a.format) && c.fileName(a.name) });
  h('templates:import', async () => {
    const res = await dialog.showOpenDialog(mainWindow, {
      filters: [{ name: t('StepForge template'), extensions: ['sfglt'] }],
      properties: ['openFile'],
    });
    if (res.canceled) return { ok: false };
    return { ok: true, ...templates.importTemplate(res.filePaths[0]) };
  });

  // export + preview
  // exporters/ describe formats and options in English; the Export dialog shows them in the interface language.
  const translatedOptions = (options = {}) => Object.fromEntries(Object.entries(options).map(([key, info]) => [key, {
    ...info, ...(info.label && { label: t(info.label) }), ...(info.hint && { hint: t(info.hint) }), ...(info.unit && { unit: t(info.unit) }),
    ...(info.group && { group: t(info.group) }),
    ...(info.choices && { choices: info.choices.map((choice) => ({ ...choice, label: t(choice.label) })) }),
  }]));
  h('export:formats', () => FORMAT_ORDER.filter((f) => FORMATS.includes(f) && EXPORTERS[f]).map((format) => ({
    id: format,
    label: t(FORMAT_LABELS[format] || format),
    description: t(FORMAT_INFO[format]?.description || ''),
    options: translatedOptions(FORMAT_INFO[format]?.options),
    badge: FORMAT_INFO[format]?.badge || '',
  })));
  h('export:defaults', ({ format, brandProfileId }) => {
    // Exporter modules expose DEFAULT_TEMPLATE; the dialog renders editable
    // options from it (booleans -> checkbox, numbers -> number, strings -> text).
    // The brand profile's colors replace the exporter's own.
    const mod = {
      json: '../exporters/json',
      markdown: '../exporters/markdown',
      wikijs: '../exporters/wikijs',
      'html-simple': '../exporters/html',
      'html-rich': '../exporters/html',
      confluence: '../exporters/confluence',
      pdf: '../exporters/pdf',
      gif: '../exporters/gif',
      'image-bundle': '../exporters/image-bundle',
      docx: '../exporters/docx',
      pptx: '../exporters/pptx',
    }[format];
    if (!mod) return {};
    return { ...require(mod).DEFAULT_TEMPLATE, ...brandTemplateDefaults(format, exportBranding(brandProfileId)?.profile) };
  }, { validate: (a) => c.string(a.format, 40) && validBrandChoice(a.brandProfileId) });
  // The first-time default output folder: the user's Documents folder, if it
  // exists. The portable build's is the desktop, where whoever it was made
  // for finds the guide after StepForge is gone.
  const defaultOutputDir = () => {
    try {
      const dir = app.getPath(portable ? 'desktop' : 'documents');
      return fs.existsSync(dir) ? dir : null;
    } catch { return null; }
  };
  // The renderer may only nominate directories that came from this main
  // process: a dialog pick from this session, a remembered last-output
  // directory, or the Documents default. Anything else is ignored.
  const acceptedOutputDir = (outDir) => Boolean(outDir) && (chosenOutputDirs.has(outDir)
    || Object.values(settings.get('exports.lastOutputDirs') || {}).includes(outDir)
    || outDir === defaultOutputDir());
  h('export:defaultDir', async () => defaultOutputDir());
  h('export:canUseDir', async ({ outDir }) => acceptedOutputDir(outDir), { validate: (a) => c.optionalString(a.outDir, 1000) });
  h('export:run', async ({ guideId, format, options, outDir, brandProfileId }) => {
    let dir = acceptedOutputDir(outDir) ? outDir : null;
    if (!dir) dir = settings.get(`exports.lastOutputDirs.${format}`);
    if (!dir) {
      const res = await dialog.showOpenDialog(mainWindow, {
        title: t('Choose output folder'), properties: ['openDirectory', 'createDirectory'],
      });
      if (res.canceled) return { ok: false };
      dir = res.filePaths[0];
      chosenOutputDirs.add(dir);
    }
    settings.set(`exports.lastOutputDirs.${format}`, dir);
    const result = await runExportInWorker({ language: uiLanguage(),
      dataDir: store.root,
      guideId,
      format,
      options: options || {},
      outDir: dir,
      globals: settings.getGlobalPlaceholders(),
      codeStyle: exportCodeStyle(), reviewDays: exportReviewDays(),
      branding: exportBranding(brandProfileId),
    });
    producedFiles.add(result.file);
    if (settings.get('exports.openFolderAfterExport')) shell.showItemInFolder(result.file);
    return { ok: true, ...result };
  }, {
    validate: (a) => c.id(a.guideId) && validFormat(a.format)
      && (a.options === undefined || security.isPlainArgs(a.options))
      && c.optionalString(a.outDir, 1000) && validBrandChoice(a.brandProfileId),
  });
  h('export:chooseImage', async () => {
    const res = await dialog.showOpenDialog(mainWindow, {
      title: t('Choose an image'), properties: ['openFile'],
      filters: [{ name: t('PNG image'), extensions: ['png'] }],
    });
    return res.canceled ? null : res.filePaths[0];
  });
  h('export:chooseDir', async ({ format }) => {
    const res = await dialog.showOpenDialog(mainWindow, {
      title: t('Choose output folder'), properties: ['openDirectory', 'createDirectory'],
    });
    if (res.canceled) return null;
    chosenOutputDirs.add(res.filePaths[0]);
    settings.set(`exports.lastOutputDirs.${format}`, res.filePaths[0]);
    return res.filePaths[0];
  }, { validate: (a) => validFormat(a.format) });
  // Optimize guide images (core/image-optimize.js). dryRun (default) only reports the saving.
  h('guide:optimizeImages', async ({ guideId, dryRun, expectedHash }) => {
    try {
      return await optimizeGuideImages(store, guideId, {
        dryRun: dryRun !== false, expectedHash,
        format: 'webp', lossless: settings.get('images.lossless') !== false,
        webpQuality: settings.get('images.webpQuality'), codec: imageCodec,
      });
    } catch (error) {
      if (error.code === 'IMAGE_ESTIMATE_CHANGED') throw new Error(t('Guide changed. Estimate image savings again before applying.'));
      throw new Error(t('Could not optimize guide images: {error}', { error: error.message }));
    }
  }, {
    validate: (a) => c.id(a.guideId) && (a.dryRun === undefined || typeof a.dryRun === 'boolean')
      && (a.dryRun !== false || (typeof a.expectedHash === 'string' && /^[a-f0-9]{64}$/.test(a.expectedHash))),
  });
  h('export:preview', async ({ guideId, format, options, brandProfileId }) => {
    const previewDir = path.join(store.tempDir, `preview-${guideId}-${format}`);
    // Wiki.js links to its asset folder; the preview shows the images beside the page.
    if (format === 'wikijs' && options) options = { ...options, assetFolder: '' };
    fs.rmSync(previewDir, { recursive: true, force: true });
    const exportAs = (fmt, opts, outDir) => runPreviewInWorker({ language: uiLanguage(), dataDir: store.root, guideId, format: fmt, outDir, options: opts || {},
      globals: settings.getGlobalPlaceholders(),
      codeStyle: exportCodeStyle(), reviewDays: exportReviewDays(),
      branding: exportBranding(brandProfileId),
      // The worker builds the preview page too, so this process never stalls on it.
      preview: { format, site: format === 'wikijs' ? 'wikijs' : markdownTarget(options || {}) },
    });
    const result = await exportAs(format, options, previewDir);
    // Folder-style exports (image bundle, Confluence) preview as their folder.
    const target = result.previewFile || result.file;
    producedFiles.add(target);
    return { ok: true, file: target, fileUrl: pathToFileURL(target).href, view: result.view };
  }, {
    validate: (a) => c.id(a.guideId) && validFormat(a.format)
      && (a.options === undefined || security.isPlainArgs(a.options)) && validBrandChoice(a.brandProfileId),
  });

  // Brand profiles (core/branding.js; Settings → Branding). Files come in
  // only through dialogs opened here; the renderer gets descriptions, and
  // image data: URLs to show (and to draw SVG and JPG images as PNG).
  const brandProfile = (id) => {
    const profile = branding.get(id);
    if (!profile) return null;
    const assets = {};
    for (const asset of profileAssetIds(profile)) {
      if (asset && !assets[asset]) assets[asset] = branding.describe(asset);
    }
    return { profile, assets };
  };
  const assetId = (v) => typeof v === 'string' && /^[a-f0-9]{32}$/.test(v);
  const ASSET_FILTERS = {
    image: { title: () => t('Choose an image'), filters: () => [{ name: t('Images (PNG, JPG, SVG)'), extensions: ['png', 'jpg', 'jpeg', 'svg'] }] },
    font: { title: () => t('Choose a font file'), filters: () => [{ name: t('Fonts (WOFF2, WOFF, TTF, OTF)'), extensions: ['woff2', 'woff', 'ttf', 'otf'] }] },
    css: { title: () => t('Choose a CSS file'), filters: () => [{ name: 'CSS', extensions: ['css'] }] },
  };
  // Your profiles, then the built-in themes (builtIn: true).
  const brandList = () => [...branding.list(), ...branding.themes()];
  h('branding:list', () => brandList());
  h('branding:get', ({ id }) => brandProfile(id), { validate: (a) => validBrandId(a.id) });
  h('branding:save', ({ profile }) => brandProfile(branding.save(profile).id),
    { validate: (a) => security.isPlainArgs(a.profile) && (a.profile.id === undefined || a.profile.id === null || validBrandId(a.profile.id)) });
  h('branding:delete', ({ id }) => {
    branding.remove(id);
    if (settings.get('branding.activeProfileId') === id) settings.set('branding.activeProfileId', '');
    return brandList();
  }, { validate: (a) => validBrandId(a.id) });
  h('branding:duplicate', ({ id }) => brandProfile(branding.duplicate(id).id), { validate: (a) => validBrandId(a.id) });
  h('branding:chooseAsset', async ({ kind }) => {
    const res = await dialog.showOpenDialog(mainWindow, { title: ASSET_FILTERS[kind].title(), filters: ASSET_FILTERS[kind].filters(), properties: ['openFile'] });
    if (res.canceled) return null;
    const file = res.filePaths[0];
    // Too large is refused as soon as it's picked, before the file is read.
    checkFileSize(kind, fs.statSync(file).size);
    if (kind === 'css') return { css: cssFromFile(fs.readFileSync(file)) };
    return branding.addAsset(fs.readFileSync(file), { kind, fileName: path.basename(file) });
  }, { validate: (a) => c.oneOf(a.kind, ['image', 'font', 'css']) });
  // Images an agent added (or an import brought) that still need a PNG drawing.
  h('branding:pendingRasters', () => branding.pendingRasters());
  // The renderer's PNG drawing of an SVG or JPG (exports other than HTML need PNG).
  h('branding:setRaster', ({ id, png }) => branding.setRaster(id, Buffer.from(png, 'base64')),
    { maxChars: 33 * 1024 * 1024, validate: (a) => assetId(a.id) && c.base64(a.png, 32 * 1024 * 1024) });
  h('branding:export', async ({ id }) => {
    const profile = branding.get(id);
    if (!profile) throw new Error(t('That brand profile no longer exists.'));
    const res = await dialog.showSaveDialog(mainWindow, {
      defaultPath: `${profile.name.replace(/[\\/:*?"<>|]+/g, ' ').trim() || t('Brand profile')}.sfbrand`,
      filters: [{ name: t('StepForge brand profile'), extensions: ['sfbrand'] }],
    });
    if (res.canceled) return { ok: false };
    branding.exportProfile(id, res.filePath);
    return { ok: true };
  }, { validate: (a) => validBrandId(a.id) });
  h('branding:import', async () => {
    const res = await dialog.showOpenDialog(mainWindow, {
      filters: [{ name: t('StepForge brand profile'), extensions: ['sfbrand'] }],
      properties: ['openFile'],
    });
    if (res.canceled) return { ok: false };
    return { ok: true, ...brandProfile(branding.importProfile(res.filePaths[0]).id) };
  });
  // Design preview: the sample guide (core/branding-sample.js) exported with a
  // saved profile (`id`, '' for none) or the one being edited (`profile`).
  h('branding:preview', ({ id = '', profile = null, format }) => {
    const previewDir = path.join(store.tempDir, `preview-branding-${format}`);
    fs.rmSync(previewDir, { recursive: true, force: true });
    const ast = buildSampleAst({
      dir: path.join(previewDir, 'library'),
      branding: profile ? branding.resolveDraft(profile) : (id ? branding.resolve(id) : null),
      codeStyle: exportCodeStyle(), reviewDays: exportReviewDays(),
      language: uiLanguage(),
    });
    const result = runExport(format, ast, path.join(previewDir, 'export'), {});
    const target = result.previewFile || result.file;
    producedFiles.add(target);
    return { ok: true, file: target };
  }, {
    validate: (a) => (a.id === undefined || a.id === '' || validBrandId(a.id))
      && (a.profile === undefined || a.profile === null || security.isPlainArgs(a.profile)) && validFormat(a.format),
  });

  h('preview:cleanup', () => {
    for (const entry of fs.readdirSync(store.tempDir)) {
      if (entry.startsWith('preview-')) {
        fs.rmSync(path.join(store.tempDir, entry), { recursive: true, force: true });
      }
    }
    return true;
  });

  // shell helpers — intent-specific, no arbitrary paths from the renderer.
  // Only files this main process produced (exports/previews) may be opened.
  h('shell:openProduced', ({ target }) => {
    if (!producedFiles.has(target)) {
      return { ok: false, reason: 'not a StepForge-produced file' };
    }
    shell.openPath(target);
    return { ok: true };
  }, { validate: (a) => c.string(a.target, 2000) });
  // Reveal the linked archive of a guide; the path comes from the store,
  // never from the renderer.
  h('shell:revealLinkedArchive', ({ guideId }) => {
    const guide = store.getGuide(guideId);
    const target = guide && guide.linkedSource && guide.linkedSource.path;
    if (!target || !fs.existsSync(target)) return { ok: false, reason: 'no linked archive' };
    shell.showItemInFolder(target);
    return { ok: true };
  }, { validate: (a) => c.id(a.guideId) });
  // Open a user-clicked link in the system browser. Scheme-validated;
  // everything that is not plain http(s)/mailto is refused.
  h('shell:openExternal', ({ url }) => {
    const safe = security.validateExternalUrl(url);
    if (!safe) return { ok: false, reason: 'blocked URL' };
    shell.openExternal(safe);
    return { ok: true };
  }, { validate: (a) => c.string(a.url, 2048) });
  h('app:info', () => ({
    version: app.getVersion(),
    buildVersion: PACKAGE_JSON.buildVersion || app.getVersion(),
    devBuild,
    // The portable Windows build (app/portable.js): its library is deleted when it closes.
    portable: Boolean(portable),
    dataDir: store.root,
    platform: process.platform,
    captureDesktop: require('./platform/linux/desktop').waylandCaptureDesktop(),
    license: PACKAGE_JSON.license || 'Apache-2.0',
    // "Update available" in the top bar, for every install. Source checkouts
    // don't check, and neither does the portable build: its settings are new
    // every time, and a technician brings the version they want. A Microsoft
    // Store install's notice opens its Store page.
    checkUpdatesOnStart: !devBuild && !portable && settings.get('updates.checkOnStart') !== false,
    // Only a Microsoft Store install has somewhere to leave a review.
    storeReview: windowsStore.isStoreInstall() && Boolean(windowsStore.storeReviewUrl(PACKAGE_JSON.microsoftStore?.productId)),
  }));
  h('app:reviewStore', async () => {
    const url = windowsStore.isStoreInstall() && windowsStore.storeReviewUrl(PACKAGE_JSON.microsoftStore?.productId);
    if (!url) return { ok: false, reason: 'not a Microsoft Store install' };
    await shell.openExternal(url);
    return { ok: true };
  }, { validate: (a) => Object.keys(a).length === 0 });
  // Settings → About "Check for updates", and the check at startup
  // (checkUpdatesOnStart above): one request to GitHub's latest-release endpoint,
  // nothing else.
  h('app:checkForUpdates', async () => {
    const store = windowsStore.isStoreInstall();
    const { platform } = process;
    let manager = null;
    if (platform === 'linux') manager = require('./linux-update').linuxPackageManager();
    // A Chocolatey install on the PC isn't the portable build: its
    // command would upgrade that one.
    else if (!portable && require('./windows-update').updatedByChocolatey({ platform, packaged: app.isPackaged, store })) manager = 'chocolatey';
    // brew keeps each installed cask in its Caskroom (Apple silicon, then Intel).
    else if (platform === 'darwin' && ['/opt/homebrew', '/usr/local'].some((prefix) => fs.existsSync(path.join(prefix, 'Caskroom', 'stepforge')))) manager = 'homebrew';
    return require('./update-check').checkForUpdates({
      currentVersion: PACKAGE_JSON.buildVersion || app.getVersion(),
      platform,
      manager,
      store,
      productId: PACKAGE_JSON.microsoftStore?.productId,
    });
  });
  // Settings → General → Language. Saves the choice and, when the shown
  // language changes, reloads the window in it. The renderer saves open
  // edits first.
  h('app:setLanguage', ({ language }) => {
    if (settings.isLocked('language') && language !== settings.get('language')) throw new Error(t('Your organization manages this setting.'));
    if (!settings.isLocked('language')) settings.set('language', language);
    if (uiLanguage() === mainText.language) return { ok: true, reloaded: false };
    void loadMainPage();
    return { ok: true, reloaded: true };
  }, { validate: (a) => c.oneOf(a.language, ['system', ...i18n.LANGUAGES.map((l) => l.code)]) });
  // Settings → About "Open Microsoft Store" (Store installs): StepForge's Store
  // page, where Update installs the new version. The URL is built here.
  h('app:openStore', async () => {
    if (!windowsStore.isStoreInstall()) return { ok: false, reason: 'not a Microsoft Store install' };
    await shell.openExternal(windowsStore.storeUpdateUrl(PACKAGE_JSON.microsoftStore?.productId));
    return { ok: true };
  }, { validate: (a) => Object.keys(a).length === 0 });
  // Platform capture-capability profile (session type, portal/PipeWire,
  // xinput, click source, actionable messages) for the diagnostics UI, plus
  // the honest active trigger for this machine and settings.
  h('platform:capabilities', () => {
    const platform = require('./platform');
    const caps = platform.detectCapabilities();
    const activeTrigger = platform.chooseCaptureTrigger(caps, settings.get('capture.fallbackTrigger') || 'hotkey');
    return { ...caps, activeTrigger };
  });
}

// Sign-in finishes in the browser; bring StepForge back in front of it.
function bringMainWindowToFront() {
  if (!mainWindow || mainWindow.isDestroyed()) return;
  if (mainWindow.isMinimized()) mainWindow.restore();
  mainWindow.show();
  mainWindow.focus();
}

// ---- lifecycle --------------------------------------------------------------

const gotLock = app.requestSingleInstanceLock();
if (!gotLock) {
  // Exiting silently here looks like a broken install ("npm start does
  // nothing") — say why, and let the running instance surface itself.
  console.error('[stepforge] already running — surfacing the existing window (check the tray).');
  app.quit();
} else {
  app.on('second-instance', (event, argv, workingDirectory) => {
    if (!mainWindow) return;
    // The window may be tucked away by a recording session; opening the
    // app again is an explicit request to see it, so pause and show, the
    // same as the tray's "Open StepForge".
    if (capture) capture.togglePause(true);
    if (mainWindow.isMinimized()) mainWindow.restore();
    mainWindow.show();
    mainWindow.focus();
    const file = archiveArgument(argv, workingDirectory);
    const guideId = file && openGuideFile(file);
    if (guideId) sendToRenderer('app:open-guide', guideId);
  });

  // Only the Confluence session is handled here; everything else keeps
  // Electron's default.
  app.on('select-client-certificate', (event, webContents, url, list, callback) => {
    if (confluenceCertificates?.(event, webContents, url, list, callback)) return;
    // Electron would otherwise send the first certificate in the store to any
    // server that asks. Outside Confluence, StepForge sends none.
    event.preventDefault();
    callback();
  });

  app.whenReady().then(() => {
    libraryLocation = libraryLocationFor(app.getPath('userData'), { override: portable?.library });
    // A Windows library still in %APPDATA%\stepforge moves to the new default
    // now, copied and checked before it's used (app/data-dir.js).
    libraryLocation.scheduleMigration();
    const dataDir = libraryLocation.applyPending();
    store = new GuideStore(dataDir);
    // Checked before Settings, which may write its file.
    const newLibrary = isNewLibrary(store);
    settings = new Settings(store.settingsDir, {
      defaultOverrides: plasmaWayland ? { capture: require('./platform/linux/desktop').PLASMA_HOTKEYS } : {},
    });
    if (settings.managed.error) console.error(`[stepforge] settings-managed.json was ignored: ${settings.managed.error.message}`);
    startTrashClock(settings.get('library.trashDaysUsed') ?? settings.importedLocks?.values['library.trashDays'] ?? settings.getOwn('library.trashDays'));
    // Messages from the services below follow the interface language from the start.
    setUiLanguage(uiLanguage());
    // A portable library starts empty: it lasts one visit to someone's PC.
    if (newLibrary && !portable && !settings.get('welcomeGuideAdded')) addFirstGuide();
    // Shared lossless codec, also available in export workers and headless MCP.
    imageCodec = createImageCodec();
    setImageCodec(imageCodec);
    branding = new BrandingStore(store.settingsDir);
    try { branding.importManagedProfile(settings); }
    catch (err) { console.error(`[stepforge] settings-managed.sfbrand was ignored: ${err && err.message}`); }
    // Dev builds keep their sign-in to their own data folder instead of
    // sharing (and possibly clearing) the release build's OS backup. The
    // portable build does too: that backup is in the registry, which it
    // mustn't leave anything in, and it belongs to an installed StepForge.
    const cloudVault = (slot) => (devBuild || portable ? null : createCredentialVault({ slot }));
    const openSignInPage = (url) => { cloudSignInLink = url; return shell.openExternal(url); };
    const cloudOptions = { directory: store.settingsDir, safeStorage, openExternal: openSignInPage };
    googleDrive = new GoogleDrive({ ...cloudOptions, vault: cloudVault('google') });
    cloudProviders = {
      google: googleDrive,
      onedrive: new OneDrive({ ...cloudOptions, vault: cloudVault('onedrive') }),
      dropbox: new Dropbox({ ...cloudOptions, vault: cloudVault('dropbox') }),
      webdav: new WebDAV({ ...cloudOptions, vault: cloudVault('webdav') }),
    };
    const confluenceParts = createConfluenceSession({
      session, BrowserWindow,
      getParent: () => mainWindow,
      remembered: (host) => settings.get('confluence')?.certificates?.[host] || null,
      remember: (host, fingerprint) => settings.set('confluence', { ...(settings.get('confluence') || {}),
        certificates: { ...(settings.get('confluence')?.certificates || {}), [host]: fingerprint } }),
      ask: async (host, certificates) => {
        const { response } = await dialog.showMessageBox(mainWindow, {
          type: 'question', title: t('Choose a certificate'),
          message: t('{host} asks for a certificate to sign you in.', { host }),
          detail: t('Choose the one from your smart card that you use to sign in to websites. StepForge remembers your choice for this site.'),
          buttons: [...certificates.map((cert) => t('{subject} (issued by {issuer})', { subject: cert.subjectName, issuer: cert.issuerName }).slice(0, 120)), t('Cancel')],
          cancelId: certificates.length, noLink: true,
        });
        return response >= certificates.length ? -1 : response;
      },
    });
    confluenceSession = confluenceParts.session;
    confluenceCertificates = confluenceParts.onSelectCertificate;
    confluence = new Confluence({
      directory: store.settingsDir, safeStorage,
      fetchImpl: confluenceParts.fetch,
      openHiddenPage: confluenceParts.openHiddenPage,
      openLoginWindow: confluenceParts.openLoginWindow,
      onStatus: (status) => sendToRenderer('confluence:status', status),
    });
    const wikiSession = session.fromPartition('wikijs');
    wikiSession.setPermissionRequestHandler((wc, permission, callback) => callback(false));
    wikiSession.setPermissionCheckHandler(() => false);
    wikijs = new WikiJs({
      directory: store.settingsDir, safeStorage, vault: cloudVault('wikijs'),
      fetchImpl: (url, init) => wikiSession.fetch(url, init),
      onStatus: (status) => sendToRenderer('wikijs:status', status),
    });
    // The publishing services share a session with no cookies kept, so the
    // system's proxy and certificates apply as they do in the browser.
    const publishSession = session.fromPartition('publishing');
    publishSession.setPermissionRequestHandler((wc, permission, callback) => callback(false));
    publishSession.setPermissionCheckHandler(() => false);
    const publishOptions = (slot) => ({ directory: store.settingsDir, safeStorage, vault: cloudVault(slot),
      openExternal: openSignInPage, fetchImpl: (url, init) => publishSession.fetch(url, init) });
    publishers = {
      notion: new Notion(publishOptions('notion')),
      sharepoint: new SharePoint(publishOptions('sharepoint')),
      bookstack: new BookStack(publishOptions('bookstack')),
      gitlab: new GitLabPages({ ...publishOptions('gitlab'), language: uiLanguage }),
      zendesk: new Zendesk(publishOptions('zendesk')),
    };
    githubPages = new GitHubPages({ directory: store.settingsDir, safeStorage,
      openExternal: (url) => shell.openExternal(url),
      // The sign-in code is copied so it can be pasted on github.com.
      copyText: (text) => clipboard.writeText(text),
      language: uiLanguage,
      onStatus: (status) => sendToRenderer('github:status', status) });
    cloudSync = new CloudSync({
      store, drive: activeCloud(),
      enabled: () => settings.get('cloud.enabled') === true && !cloudTesting,
      // Conservatively defer incoming replacements while any editor is active.
      // This also covers pending debounced input and background capture work.
      canUpload: () => !cloudEditorDirty,
      canReplace: () => !canvasZoomActive && !cloudEditorDirty && !(capture && capture.session && !capture.session.paused),
      onChange: (guideId) => {
        reindex(guideId);
        sendToRenderer('cloud:library-changed', { guideId });
      },
      onDelete: (guideId) => {
        searchIndex.removeGuide(guideId);
        sendToRenderer('cloud:library-changed', { guideId });
      },
      onFoldersChange: () => sendToRenderer('cloud:library-changed', {}),
      onStatus: () => sendToRenderer('cloud:status', cloudStatus()),
      shared: new SharedSettings({ settings, branding }),
      sharedReady: () => !settingsOpen,
      onSharedChange: (changes) => {
        if (changes.includes('shortcuts')) registerHotkeys();
        sendToRenderer('cloud:settings-changed', { changes });
      },
    });
    searchIndex = new SearchIndex(store.indexDir);
    // Rebuild/reconcile the index against the library at startup so a missing,
    // corrupt, or version-mismatched index recovers instead of silently
    // returning nothing.
    try {
      const summary = searchIndex.reconcile(store);
      if (summary.reindexed || summary.removed || summary.status !== 'ok') {
        console.log(`[stepforge] search index reconciled: ${JSON.stringify(summary)}`);
      }
    } catch (err) {
      console.error(`[stepforge] search reconcile failed: ${err && err.message}`);
    }
    watchAgentChanges();
    // Deleting a large trash can take a while, so not during startup.
    setTimeout(emptyOldTrash, 30 * 1000);
    setInterval(emptyOldTrash, TRASH_CHECK_MS);
    setTimeout(convertOldSnapshots, 60 * 1000);
    templates = new TemplateManager(store.templatesDir);
    textIntel = new TextIntelService({
      safeStorage,
      store,
      settings,
      getWindow: () => mainWindow,
      getInterfaceLanguage: uiLanguage,
      // Capture titles are written in the interface language.
      translate: t,
      dataDir,
      screenApi: screen,
    });
    redactor = new RedactionService({
      store, settings,
      readLines: (image) => textIntel.readLines(image),
      loadImage: async (file) => {
        // WebP screenshots are decoded by the codec; nativeImage can't read them.
        const image = nativeImage.createFromBuffer(await rasterToPng(fs.readFileSync(file)));
        if (image.isEmpty()) throw new Error(t('A screenshot in this guide couldn’t be read.'));
        const { width, height } = image.getSize();
        return { width, height, encode: (scale) => {
          const sized = scale === 1 ? image : image.resize({ width: Math.round(width * scale), height: Math.round(height * scale), quality: 'best' });
          return bitmapToPpm(sized.toBitmap(), sized.getSize().width, sized.getSize().height);
        } };
      },
      concurrency: textIntel.readers.size,
    });
    // Bringing up the desktop-capture stream spawns/upgrades Chromium's GPU
    // and screen-capture utility processes — which can be born after a session
    // already started, so the start-time EcoQoS opt-out misses them. Re-apply
    // it the moment the backend reports it is streaming.
    let lastClickFrameSource = null;
    const captureNotify = (channel, payload) => {
      sendToRenderer(channel, payload);
      if (channel === 'capture:added' && payload?.guideId) cloudSync?.markChanged(payload.guideId);
      if (channel === 'capture:state' && payload && payload.clickFrameSource !== lastClickFrameSource) {
        lastClickFrameSource = payload.clickFrameSource;
        if (payload.clickFrameSource === 'stream') {
          try { keepProcessesResponsive(app.getAppMetrics().map((m) => m.pid)); } catch { /* best effort */ }
        }
      }
      // Auto-document session captures in the background when autoDoc is enabled.
      // Single-shot captures (capture:shoot) are handled synchronously in the IPC handler.
      if (channel === 'capture:added' && payload?.step && payload?.guideId) {
        reindex(payload.guideId);
        void blurNewCapture(payload.guideId, payload.step.stepId);
        const aiConf = settings.get('ai') || {};
        if (aiConf.enabled && aiConf.autoDoc) {
          textIntel.generateStepPatch({
            guideId: payload.guideId,
            stepId: payload.step.stepId,
            target: 'all',
          }).then((result) => {
            if (result.ok) {
              reindex(payload.guideId);
              sendToRenderer('step:updated', { guideId: payload.guideId, step: result.step });
            }
          }).catch(() => {});
        }
      }
    };

    // Single owner of OS power/throttling state for recording. The capture
    // service calls setRecording(true/false) on every recording transition;
    // this holds a power-save blocker and opts live Electron processes out of
    // EcoQoS while recording, and releases the blocker when recording stops.
    const capturePowerPolicy = (() => {
      let blocker = -1;
      const keepResponsive = () => {
        try { keepProcessesResponsive(app.getAppMetrics().map((m) => m.pid)); } catch { /* best effort */ }
      };
      return {
        setRecording(recording) {
          if (recording) {
            if (!powerSaveBlocker.isStarted(blocker)) {
              blocker = powerSaveBlocker.start('prevent-app-suspension');
            }
            keepResponsive();
          } else {
            if (powerSaveBlocker.isStarted(blocker)) powerSaveBlocker.stop(blocker);
            restorePriorities();
          }
        },
      };
    })();

    capture = new CaptureService({
      store,
      settings,
      translate: t,
      getWindow: () => mainWindow,
      notify: captureNotify,
      textIntel,
      powerPolicy: capturePowerPolicy,
      markerColor: () => activeAnnotationColors()?.shapes,
      onRecordingSaved: convertRecordingToWebp,
      // Drawing export images ahead stops: the screenshots get the CPU.
      onSessionStart: () => stopWarming(),
    });

    // Deny-by-default permission policy. The only grant in the entire app is
    // display capture (and the media permission getDisplayMedia consults) for
    // the dedicated hidden capture-worker page. Electron 29+ requires that
    // explicit grant; everything else — including our own main window — is
    // rejected. "Content is local" is not a security control.
    session.defaultSession.setPermissionCheckHandler((wc, permission, requestingOrigin, details) => {
      const url = (details && details.requestingUrl) || (wc && wc.getURL()) || requestingOrigin;
      return security.permissionAllowed(permission, url);
    });
    session.defaultSession.setPermissionRequestHandler((wc, permission, cb, details) => {
      const url = (details && details.requestingUrl) || (wc && wc.getURL());
      cb(security.permissionAllowed(permission, url));
    });

    // On GNOME Wayland the only working screen-capture path is the portal-backed
    // getDisplayMedia (desktopCapturer source ids fail with "device not found").
    // The worker calls getDisplayMedia; this handler answers it. Calling
    // getSources() *inside* the handler is the documented Wayland path: it
    // drives the XDG portal picker (shown once when a recording starts), and
    // the chosen source then streams for the whole session. (useSystemPicker is
    // macOS-only today, harmless elsewhere.)
    session.defaultSession.setDisplayMediaRequestHandler((request, callback) => {
      // Only the capture worker page may open a desktop stream.
      const frameUrl = request && request.frame && request.frame.url;
      if (!security.isAppPageUrl(frameUrl, 'captureWorker')) {
        console.error('[stepforge] display-media request denied for', frameUrl || '(unknown frame)');
        callback({});
        return;
      }
      desktopCapturer.getSources({ types: ['screen'] })
        .then((sources) => {
          console.log(`[stepforge] display-media request resolved: ${sources.length} screen source(s)`);
          callback(sources.length ? { video: sources[0] } : {});
        })
        .catch((err) => {
          console.error(`[stepforge] display-media getSources failed: ${err && err.message}`);
          callback({});
        });
    }, { useSystemPicker: true });

    applyTheme();
    setupIpc();
    const launchFile = archiveArgument(process.argv, process.cwd());
    if (launchFile) launchGuideId = openGuideFile(launchFile);
    createWindow();
    registerHotkeys();
    // A restored sign-in (after an update or reinstall) resumes sync on its own.
    void activeCloud().recover().then((recovered) => {
      if (recovered) cloudSync.publish(cloudSync.status.phase, cloudSync.status.message);
      if (recovered && settings.get('cloud.enabled') === true) void cloudSync.sync();
    });
    if (settings.get('cloud.enabled') === true) cloudSync.start();
    // A Wiki.js sign-in lost in an update or reinstall comes back from the OS keyring.
    void wikijs.recover().catch(() => {});
    for (const publisher of Object.values(publishers)) void publisher.recover().catch(() => {});
    // GitLab Pages guides past their expiry come out of the project too (the
    // site already stops showing them). Only for people who connected GitLab.
    setTimeout(() => { void publishers.gitlab.sweep().catch(() => {}); }, 20000);
    // Shared guides past their expiry come down even if GitHub's scheduled
    // clean-up has not run yet. Only runs for users who connected GitHub.
    setTimeout(() => { void githubPages.sweep().catch(() => {}); }, 15000);

    app.on('activate', () => {
      if (BrowserWindow.getAllWindows().length === 0) createWindow();
    });
  });

  // Drain clicks still encoding in the capture queue before the app exits, so
  // a fast burst immediately before quit is not lost. Defer the quit exactly
  // once with a bounded deadline, then let it proceed.
  let quitDrained = false;
  app.on('before-quit', (event) => {
    // Quitting from the menu (Alt → File → Exit) gets here before any window closes.
    if (!portableCloseAllowed()) {
      event.preventDefault();
      return;
    }
    if (quitDrained || !capture) return;
    quitDrained = true;
    event.preventDefault();
    // Stop new clicks from being queued, then wait for the queue to settle.
    capture.stopClickWatcher();
    capture.closeRecordingControls();
    capture.saveRecordedTime(); // quitting mid-recording still counts toward Estimated time
    cloudSync?.stop();
    // Electron quits even with active worker threads. Let durable archive
    // writes and the stopped cloud cycle finish before terminating workers.
    (async () => {
      await capture.drainPendingClicks(2000);
      await cloudSync?.running;
      await require('../core/background-archive').drainArchives();
    })().catch((err) => console.error('[stepforge] shutdown drain failed:', err))
      .finally(() => app.quit());
  });

  app.on('will-quit', () => {
    imageCodec?.close();
    stopWarming(); // no image is written into the library after StepForge has gone
    cloudSync?.stop();
    githubPages?.cancel();
    globalShortcut.unregisterAll();
    if (capture) {
      // Targeted cleanup (not finishSession — that re-shows the window).
      capture.stopClickWatcher();
      capture.destroySessionTray();
    }
    if (textIntel) {
      textIntel.shutdown().catch(() => {});
    }
    // clean preview temp files on close
    try {
      for (const entry of fs.readdirSync(store.tempDir)) {
        fs.rmSync(path.join(store.tempDir, entry), { recursive: true, force: true });
      }
    } catch { /* best effort */ }
  });

  app.on('window-all-closed', () => {
    if (process.platform !== 'darwin') app.quit();
  });
}
