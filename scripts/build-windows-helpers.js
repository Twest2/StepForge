#!/usr/bin/env node
'use strict';

// Builds StepForge's two Windows helpers from packaging/windows/*.cs into
// build/windows/ (or the folder given as an argument). The C# compiler is
// part of Windows 10 and 11 (.NET Framework 4), so nothing needs installing,
// and nothing is compiled on a user's PC.
//
//   npm run build:windows-helpers

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync } = require('node:child_process');

const ROOT_DIR = path.resolve(__dirname, '..');
const SOURCE_DIR = path.join(ROOT_DIR, 'packaging', 'windows');
const OUT_DIR = path.join(ROOT_DIR, 'build', 'windows');
const HELPERS = ['stepforge-hook', 'stepforge-vault'];

/** Product details Windows shows in the file's properties, for both helpers. */
function versionSource(version) {
  const numbers = String(version).split('.').map(Number);
  if (numbers.length > 4 || !numbers.every((n) => Number.isInteger(n) && n >= 0 && n < 65535)) {
    throw new Error(`Not a Windows file version: ${version}`);
  }
  const full = [...numbers, 0, 0, 0].slice(0, 4).join('.');
  return [
    '[assembly: System.Reflection.AssemblyProduct("StepForge")]',
    '[assembly: System.Reflection.AssemblyCompany("StepForge")]',
    '[assembly: System.Reflection.AssemblyCopyright("Apache License 2.0. https://github.com/Twest2/StepForge")]',
    `[assembly: System.Reflection.AssemblyVersion("${full}")]`,
    `[assembly: System.Reflection.AssemblyFileVersion("${full}")]`,
    '',
  ].join('\r\n');
}

function buildWindowsHelpers(outDir = OUT_DIR) {
  if (process.platform !== 'win32') throw new Error('The Windows helpers can only be built on Windows.');
  const framework = path.join(process.env.SystemRoot || 'C:\\Windows', 'Microsoft.NET', 'Framework64', 'v4.0.30319');
  const { buildVersion, version } = require(path.join(ROOT_DIR, 'package.json'));
  const work = fs.mkdtempSync(path.join(os.tmpdir(), 'stepforge-helpers-'));
  fs.mkdirSync(outDir, { recursive: true });
  try {
    const versionFile = path.join(work, 'version.cs');
    fs.writeFileSync(versionFile, versionSource(buildVersion || version));
    for (const name of HELPERS) {
      execFileSync(path.join(framework, 'csc.exe'), [
        '/nologo', '/target:exe', '/platform:x64', '/optimize+', '/warnaserror+',
        `/win32manifest:${path.join(SOURCE_DIR, 'helper.manifest')}`,
        `/win32icon:${path.join(ROOT_DIR, 'app', 'assets', 'stepforge.ico')}`,
        '/reference:System.Security.dll',
        ...['UIAutomationClient', 'UIAutomationTypes', 'WindowsBase'].map((dll) => `/reference:${path.join(framework, 'WPF', `${dll}.dll`)}`),
        `/out:${path.join(outDir, `${name}.exe`)}`,
        path.join(SOURCE_DIR, `${name}.cs`), versionFile,
      ], { stdio: 'inherit' });
      console.log(`Built ${path.join(outDir, `${name}.exe`)}`);
    }
  } finally {
    fs.rmSync(work, { recursive: true, force: true });
  }
}

if (require.main === module) {
  try {
    buildWindowsHelpers(process.argv[2] && path.resolve(process.argv[2]));
  } catch (err) {
    console.error(err.message || err);
    process.exitCode = 1;
  }
}

module.exports = { HELPERS, versionSource, buildWindowsHelpers };
