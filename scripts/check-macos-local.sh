#!/usr/bin/env bash
# The macOS checks that don't need a Mac, for a Linux machine with Docker,
# before pushing: the Mac unit tests, the Homebrew cask through current
# Homebrew's style check and strict audit (both architectures), shellcheck on
# the Mac scripts, and actionlint on the workflows. The Mac itself is checked
# by CI's "macOS app" jobs (tests/checks/test_macos.sh).
set -euo pipefail
ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$ROOT_DIR"
tmp="$(mktemp -d)"
trap 'rm -rf "$tmp"' EXIT

echo '--- Unit tests'
node --test tests/unit/macos-packaging.test.js tests/unit/capture.test.js tests/unit/platform.test.js tests/unit/release-access.test.js \
  | grep -E '^# (pass|fail)'

echo '--- Homebrew cask'
# Homebrew in the image is months old; keep an updated copy, refreshed daily.
image=stepforge-brew-current
built="$(docker image inspect -f '{{.Created}}' "$image" 2>/dev/null || true)"
if [ -z "$built" ] || [ "$(date -d "$built" +%s)" -lt "$(( $(date +%s) - 86400 ))" ]; then
  printf 'FROM homebrew/brew:latest\nRUN brew update --quiet\n' | docker build -q --pull -t "$image" - >/dev/null
fi
printf arm > "$tmp/StepForge.v0.0.1.mac-arm64.dmg"
printf intel > "$tmp/StepForge.v0.0.1.mac-x64.dmg"
node scripts/homebrew-cask.js v0.0.1 "$tmp/StepForge.v0.0.1.mac-arm64.dmg" "$tmp/StepForge.v0.0.1.mac-x64.dmg" > "$tmp/stepforge.rb"
docker run --rm -e HOMEBREW_SIMULATE_MACOS_ON_LINUX=1 -e HOMEBREW_NO_AUTO_UPDATE=1 -e HOMEBREW_NO_ENV_HINTS=1 \
  -v "$tmp:/cask:ro" "$image" bash -c '
    set -e
    brew tap-new --no-git stepforge/test >/dev/null 2>&1
    tap="$(brew --repository)/Library/Taps/stepforge/homebrew-test"
    mkdir -p "$tap/Casks" && cp /cask/stepforge.rb "$tap/Casks/"
    brew trust stepforge/test >/dev/null 2>&1
    brew style --cask stepforge/test/stepforge 2>&1 | tail -n 1
    for arch in arm intel; do brew audit --cask --strict --arch="$arch" stepforge/test/stepforge && echo "audit ($arch): ok"; done
  ' 2>&1 | grep -vE '^(Installing|Bundle|Bundled|  Run `bundle|[0-9]+ installed gems)'

echo '--- shellcheck'
docker run --rm -v "$ROOT_DIR:/mnt:ro" -w /mnt koalaman/shellcheck:stable -s bash \
  scripts/build-macos-hook.sh scripts/make-macos-signing-cert.sh scripts/import-macos-signing-cert.sh \
  scripts/check-macos-local.sh tests/checks/test_macos.sh && echo 'shellcheck: ok'

echo '--- actionlint'
# Info-level shellcheck notes inside the workflows predate the Mac jobs.
docker run --rm -v "$ROOT_DIR:/repo:ro" -w /repo rhysd/actionlint:latest -no-color -oneline \
  -ignore 'SC2016:info' -ignore 'SC2034:warning' .github/workflows/ci.yml .github/workflows/release.yml && echo 'actionlint: ok'

echo 'Local macOS checks passed.'
