'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { zipSync, unzipSync } = require('./zip');
const { writeJsonSync, readJsonSync, atomicWriteFileSync, nowIso } = require('./util');

/**
 * Per-format export templates stored under settings/templates/<format>/.
 * Templates are plain JSON option objects merged over each exporter's
 * defaults, shareable as .sfglt zip files.
 */

const FORMATS = ['json', 'markdown', 'wikijs', 'html-simple', 'html-rich', 'confluence', 'pdf', 'gif', 'image-bundle', 'docx', 'pptx'];

const FORMAT_LABELS = {
  json: 'JSON',
  markdown: 'Markdown',
  wikijs: 'Wiki.js',
  'html-simple': 'HTML (simple)',
  'html-rich': 'HTML (rich)',
  confluence: 'Confluence',
  pdf: 'PDF',
  gif: 'GIF',
  'image-bundle': 'Image bundle',
  docx: 'DOCX',
  pptx: 'PPTX',
};

/**
 * Markdown templates saved before the "Write for" dropdown kept two
 * switches (githubAlerts, azureWiki); read them as the matching choice.
 */
function migrateOptions(format, options) {
  if (format !== 'markdown' || options.target || !('githubAlerts' in options || 'azureWiki' in options)) return options;
  const { githubAlerts, azureWiki, ...rest } = options;
  return { ...rest, target: githubAlerts ? 'github' : azureWiki ? 'azure' : 'standard' };
}

class TemplateManager {
  constructor(templatesDir) {
    this.dir = templatesDir;
  }

  formatDir(format) {
    if (!FORMATS.includes(format)) throw new Error(`unknown export format: ${format}`);
    return path.join(this.dir, format);
  }

  fileFor(format, name) {
    if (!/^[A-Za-z0-9 _-]+$/.test(name)) throw new Error(`bad template name: ${name}`);
    return path.join(this.formatDir(format), `${name}.template.json`);
  }

  list(format) {
    const dir = this.formatDir(format);
    if (!fs.existsSync(dir)) return [];
    return fs.readdirSync(dir)
      .filter((f) => f.endsWith('.template.json'))
      .map((f) => f.slice(0, -'.template.json'.length))
      .sort();
  }

  load(format, name) {
    const file = this.fileFor(format, name);
    if (!fs.existsSync(file)) return null;
    return migrateOptions(format, readJsonSync(file).options || {});
  }

  save(format, name, options) {
    writeJsonSync(this.fileFor(format, name), {
      schemaVersion: 1, format, name, updatedAt: nowIso(), options,
    });
    return name;
  }

  /** Saved names that match `name` ignoring case: Windows and macOS file names ignore case. */
  matching(format, name) {
    return this.list(format).filter((n) => n.toLowerCase() === name.toLowerCase());
  }

  rename(format, oldName, newName) {
    const src = this.fileFor(format, oldName);
    const dst = this.fileFor(format, newName);
    if (!fs.existsSync(src)) throw new Error(`template not found: ${oldName}`);
    if (this.matching(format, newName).some((n) => n !== oldName)) throw new Error(`template already exists: ${newName}`);
    const options = readJsonSync(src).options;
    // A rename, not save + delete: a change of case only is the same file where names ignore case.
    fs.renameSync(src, dst);
    this.save(format, newName, options);
  }

  duplicate(format, name, copyName) {
    const options = this.load(format, name);
    if (options === null) throw new Error(`template not found: ${name}`);
    return this.save(format, copyName || `${name} copy`, options);
  }

  remove(format, name) {
    fs.rmSync(this.fileFor(format, name), { force: true });
  }

  /** Export one template as a shareable .sfglt file. */
  exportTemplate(format, name, destFile) {
    const options = this.load(format, name);
    if (options === null) throw new Error(`template not found: ${name}`);
    const manifest = { format: 'stepforge-template-archive', formatVersion: 1, exportFormat: format, name, exportedAt: nowIso() };
    atomicWriteFileSync(destFile, zipSync([
      { name: 'manifest.json', data: JSON.stringify(manifest, null, 2) },
      { name: 'template.json', data: JSON.stringify({ options }, null, 2) },
    ]));
    return destFile;
  }

  /** Import a .sfglt file; returns { format, name }. */
  importTemplate(file) {
    const entries = new Map(unzipSync(fs.readFileSync(file)).map((e) => [e.name, e.data]));
    if (!entries.has('manifest.json') || !entries.has('template.json')) {
      throw new Error('not a StepForge template archive');
    }
    const manifest = JSON.parse(entries.get('manifest.json').toString('utf8'));
    if (manifest.format !== 'stepforge-template-archive') throw new Error('unsupported template archive');
    const { options } = JSON.parse(entries.get('template.json').toString('utf8'));
    const base = manifest.name || 'imported';
    let name = base;
    for (let n = 1; this.matching(manifest.exportFormat, name).length; n += 1) name = `${base} imported${n > 1 ? ` ${n}` : ''}`;
    this.save(manifest.exportFormat, name, options || {});
    return { format: manifest.exportFormat, name };
  }
}

module.exports = { TemplateManager, FORMATS, FORMAT_LABELS };
