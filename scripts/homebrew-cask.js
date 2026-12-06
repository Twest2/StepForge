#!/usr/bin/env node
'use strict';

// Writes the Homebrew cask (Casks/stepforge.rb in Twest2/homebrew-stepforge)
// for a release: node scripts/homebrew-cask.js <tag> <arm64.dmg> <x64.dmg>
// The version and checksums come from the two disk images.

const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');

const REPO = 'Twest2/StepForge';

function dmgVersion(file, arch) {
  const match = new RegExp(`^StepForge\\.v(\\d+(?:\\.\\d+){2,3})\\.mac-${arch}\\.dmg$`).exec(path.basename(file));
  if (!match) throw new Error(`Not a StepForge ${arch} disk image: ${file}`);
  return match[1];
}

function sha256(file) {
  return crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex');
}

function renderCask({ tag, version, arm64, x64 }) {
  if (!/^v?\d+(\.\d+){1,3}$/.test(tag)) throw new Error(`Not a release tag: ${tag}`);
  for (const sum of [arm64, x64]) if (!/^[0-9a-f]{64}$/.test(sum)) throw new Error(`Not a SHA-256: ${sum}`);
  return `cask "stepforge" do
  arch arm: "arm64", intel: "x64"

  version "${version}"
  sha256 arm:   "${arm64}",
         intel: "${x64}"

  url "https://github.com/${REPO}/releases/download/${tag}/StepForge.v#{version}.mac-#{arch}.dmg",
      verified: "github.com/${REPO}/"
  name "StepForge"
  desc "Record step-by-step guides with screenshots"
  homepage "https://stepforge.dev/"

  depends_on macos: :monterey

  app "StepForge.app"

  # StepForge isn't notarized by Apple, so macOS would refuse to open the download.
  postflight_steps do
    run "/usr/bin/xattr",
        args:           ["-dr", "com.apple.quarantine", "{{appdir}}/StepForge.app"],
        writable_paths: ["StepForge.app"],
        writable_base:  :appdir
  end

  # Guides stay in ~/StepForge.
  zap trash: [
    "~/Library/Application Support/StepForge",
    "~/Library/Preferences/com.stepforge.app.plist",
    "~/Library/Saved Application State/com.stepforge.app.savedState",
  ]

  caveats <<~EOS
    The first time you record, macOS asks to let StepForge use Screen Recording
    and Accessibility. Turn both on in System Settings > Privacy & Security.
  EOS
end
`;
}

function main([tag, arm64File, x64File] = process.argv.slice(2)) {
  if (!tag || !arm64File || !x64File) {
    console.error('Usage: node scripts/homebrew-cask.js <tag> <arm64.dmg> <x64.dmg>');
    process.exit(2);
  }
  const version = dmgVersion(arm64File, 'arm64');
  if (dmgVersion(x64File, 'x64') !== version) throw new Error('The two disk images have different versions.');
  process.stdout.write(renderCask({ tag, version, arm64: sha256(arm64File), x64: sha256(x64File) }));
}

if (require.main === module) {
  try {
    main();
  } catch (err) {
    console.error(err.message);
    process.exit(1);
  }
}

module.exports = { dmgVersion, renderCask };
