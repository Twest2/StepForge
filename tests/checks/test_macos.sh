#!/usr/bin/env bash
# macOS checks, run by CI on a Mac after `npm run package:macos`:
#  1. the input hook prints clicks, their context and shortcuts for posted events;
#  2. the disk image installs from a Homebrew cask, unquarantined and still signed;
#  3. the installed app opens and captures steps (main.js's click and hotkey self-tests).
# STEPFORGE_TCC_GRANT=1 first grants the permissions in the TCC database
# (only possible where SIP is off, like GitHub's Mac runners).
set -euo pipefail
ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
cd "$ROOT_DIR"

ARTIFACTS="${STEPFORGE_MACOS_ARTIFACTS:-$ROOT_DIR/.tmp/macos-artifacts}"
mkdir -p "$ARTIFACTS"
tmp="$(mktemp -d)"
trap 'rm -rf "$tmp"' EXIT
fail() { echo "FAIL: $*" >&2; exit 1; }
# macOS has no timeout(1).
with_timeout() { perl -e 'alarm shift; exec @ARGV or die "exec: $!"' "$@"; }

# retry <attempts> <command...>: shared runners drop network requests and
# input events now and then. A real regression fails every attempt.
retry() {
  local attempts="$1" n=1; shift
  until "$@"; do
    [ "$n" -lt "$attempts" ] || return 1
    echo "Attempt $n of $attempts failed: $*; trying again" >&2
    n=$((n + 1)); sleep 5
  done
}

if [ "$(uname -s)" != Darwin ]; then
  echo 'macOS checks SKIPPED: not a Mac'
  exit 0
fi
shopt -s nullglob
dmgs=(releases/StepForge.v*.mac-*.dmg)
if [ "${#dmgs[@]}" -eq 0 ] && [ "${CI:-}" != true ]; then
  echo 'macOS checks SKIPPED: run npm run package:macos first'
  exit 0
fi
[ "${#dmgs[@]}" -eq 1 ] || fail "expected one disk image in releases/, found ${#dmgs[@]}"
dmg="${dmgs[0]}"
version="$(basename "$dmg" | sed -E 's/^StepForge\.v(.*)\.mac-(arm64|x64)\.dmg$/\1/')"
hook="$ROOT_DIR/build/macos/stepforge-hook"
swiftc -O -o "$tmp/post-events" tests/checks/macos/post-events.swift

grant() {
  # grant <service> <client> <client_type: 0 bundle id, 1 path>
  local db="/Library/Application Support/com.apple.TCC/TCC.db" now
  now="$(date +%s)"
  sudo sqlite3 "$db" "INSERT OR REPLACE INTO access VALUES('$1','$2',$3,2,4,1,NULL,NULL,0,'UNUSED',NULL,0,$now,NULL,NULL,'UNUSED',$now);" \
    || echo "Could not grant $1 to $2"
}
if [ "${STEPFORGE_TCC_GRANT:-}" = 1 ]; then
  # What the hook can do before anything is granted, for the record.
  "$hook" > "$ARTIFACTS/hook-ungranted.out" 2>&1 & probe=$!
  sleep 2
  "$tmp/post-events" 420 320
  sleep 1
  kill "$probe" 2>/dev/null || true
  wait "$probe" 2>/dev/null || true
  echo 'Before granting permissions, the hook printed:'
  sed 's/^/  /' "$ARTIFACTS/hook-ungranted.out"
  for service in kTCCServiceAccessibility kTCCServiceListenEvent kTCCServicePostEvent kTCCServiceScreenCapture; do
    grant "$service" "$hook" 1
    grant "$service" "$tmp/post-events" 1
    grant "$service" com.stepforge.app 0
  done
fi

echo '--- Input hook'
"$hook" > "$tmp/hook.out" 2> "$tmp/hook.err" &
hook_pid=$!
sleep 2
x=400 y=300
"$tmp/post-events" "$x" "$y"
sleep 2
kill "$hook_pid" 2>/dev/null || true
wait "$hook_pid" 2>/dev/null || true
cp "$tmp/hook.out" "$ARTIFACTS/hook.out"
cat "$tmp/hook.out"
grep -q '^READY' "$tmp/hook.out" || fail "the hook didn't start: $(cat "$tmp/hook.err")"
grep -Eq "^CLICK $x $y left [0-9]{13}$" "$tmp/hook.out" || fail 'no left click'
grep -Eq "^CLICK $x $y right [0-9]{13}$" "$tmp/hook.out" || fail 'no right click'
[ "$(grep -c '^CTX ' "$tmp/hook.out")" -eq 2 ] || fail 'each click needs its window context'
if grep -q '^NOKEYS' "$tmp/hook.out"; then
  echo 'Keys not checked: the hook has no Input Monitoring permission here.'
else
  grep -Eq '^KEY Ctrl\+T [0-9]{13}$' "$tmp/hook.out" || fail 'Cmd+T was not reported as Ctrl+T'
  grep -Eq '^KEY Escape [0-9]{13}$' "$tmp/hook.out" || fail 'Escape was not reported'
fi
if grep -q '^READY NOAX' "$tmp/hook.out"; then
  echo 'Element names not checked: the hook has no Accessibility permission here.'
else
  # Taken before each click (the cursor rests there first), not after it.
  [ "$(grep -c '^ELEM ' "$tmp/hook.out")" -eq 2 ] || fail 'each click needs the element under it'
fi

echo '--- Homebrew cask'
export HOMEBREW_NO_INSTALL_CLEANUP=1 HOMEBREW_NO_ENV_HINTS=1
# People's Homebrew updates itself; the runner's may be months old.
retry 3 brew update --quiet || echo 'Note: brew update failed; using the runner\'s Homebrew as it is.'
export HOMEBREW_NO_AUTO_UPDATE=1
# The cask as the release writes it, with this build for this Mac's
# architecture and a stand-in for the other one.
this_arch="$(basename "$dmg" | sed -E 's/.*\.mac-(arm64|x64)\.dmg$/\1/')"
for arch in arm64 x64; do
  cp "$dmg" "$tmp/StepForge.v$version.mac-$arch.dmg"
  [ "$arch" = "$this_arch" ] || printf 'other architecture' >> "$tmp/StepForge.v$version.mac-$arch.dmg"
done
node scripts/homebrew-cask.js "v$version" "$tmp/StepForge.v$version.mac-arm64.dmg" "$tmp/StepForge.v$version.mac-x64.dmg" > "$tmp/stepforge.rb"
brew untap stepforge/test >/dev/null 2>&1 || true
brew tap-new --no-git stepforge/test >/dev/null
tap="$(brew --repository)/Library/Taps/stepforge/homebrew-test"
mkdir -p "$tap/Casks"
sed -E -e "s|^  url \"[^\"]*\",?$|  url \"file://$tmp/StepForge.v#{version}.mac-#{arch}.dmg\"|" -e '/^ +verified: /d' \
  "$tmp/stepforge.rb" > "$tap/Casks/stepforge.rb"
grep -q "file://$tmp" "$tap/Casks/stepforge.rb" || fail 'could not point the cask at the local disk image'
brew style --cask stepforge/test/stepforge
brew audit --cask --strict stepforge/test/stepforge || echo 'Note: brew audit found the issues above (a local file:// URL is expected to).'
retry 3 brew install --cask stepforge/test/stepforge
app=/Applications/StepForge.app
[ -d "$app" ] || fail "the cask didn't install $app"
if xattr -p com.apple.quarantine "$app" >/dev/null 2>&1; then fail 'the app is still quarantined'; fi
codesign --verify --deep --strict "$app" || fail 'the installed app is not validly signed'
codesign -dv "$app" 2>&1 | grep -q '^Identifier=com.stepforge.app$' || fail 'unexpected signing identifier'
if [ -n "${MAC_SIGN_IDENTITY:-}" ]; then
  codesign -dvv "$app" 2>&1 | grep -q '^Authority=StepForge$' || fail 'the app is not signed with the StepForge certificate'
  # macOS keeps a permission for any later build that meets this requirement:
  # the identifier plus our certificate, not this build's own hash.
  requirement="$(codesign -d -r- "$app" 2>&1 | sed -n 's/^designated => //p')"
  echo "Designated requirement: $requirement"
  echo "$requirement" | grep -q '^identifier "com.stepforge.app" and certificate \(leaf\|root\) = H"[0-9a-f]\{40\}"$' \
    || fail 'permissions would not survive updates: the requirement is not tied to the certificate'
  codesign -dvv "$app/Contents/Resources/stepforge-hook" 2>&1 | grep -q '^Authority=StepForge$' \
    || fail 'the input hook is not signed with the StepForge certificate'
fi
[ -x "$app/Contents/Resources/stepforge-hook" ] || fail 'the input hook is missing from the app'
lipo -archs "$app/Contents/Resources/stepforge-hook" | grep -q 'arm64' || fail 'the hook is not universal'

echo '--- Opening through Launch Services'
open -a "$app"
opened=0
for _ in $(seq 1 30); do
  if pgrep -f "$app/Contents/MacOS/StepForge" >/dev/null; then opened=1; break; fi
  sleep 1
done
[ "$opened" = 1 ] || fail 'StepForge did not open'
sleep 5
pgrep -f "$app/Contents/MacOS/StepForge" >/dev/null || fail 'StepForge quit right after opening'
osascript -e 'quit app "StepForge"' || pkill -f "$app/Contents/MacOS/StepForge" || true
sleep 3
pkill -f "$app/Contents/MacOS/StepForge" 2>/dev/null || true

selftest() {
  # selftest <name> <env var>
  # Every attempt starts from fresh settings and profile: a scenario that died
  # midway can leave persisted settings (like strict click frames) changed.
  local run="$1-$(date +%s)-$RANDOM"
  local data="$tmp/data-$run" profile="$tmp/profile-$run" log="$ARTIFACTS/$1.log"
  (
    # STEPFORGE_CAPTURE_LOG: the uploaded log says why each click was kept or dropped.
    export STEPFORGE_DATA_DIR="$data" STEPFORGE_CAPTURE_LOG=1 "$2=1"
    with_timeout 240 "$app/Contents/MacOS/StepForge" --user-data-dir="$profile" > "$log" 2>&1
  ) || true
  mkdir -p "$ARTIFACTS/$1-images"
  find "$data" -type f \( -name '*.png' -o -name '*.webp' -o -name '*.jpg' \) -exec cp {} "$ARTIFACTS/$1-images/" \; 2>/dev/null || true
  grep -E 'SELFTEST' "$log" || true
}

echo '--- Click capture self-test'
click_check() (
  selftest click STEPFORGE_CLICK_SELFTEST
  log="$ARTIFACTS/click.log"
  grep -q 'CLICK-SELFTEST ERROR' "$log" && fail 'the click self-test failed'
  grep -Eq 'CLICK-SELFTEST steps: 3 of 3' "$log" || fail 'click steps were not captured'
  awk '/CLICK-SELFTEST marker/ { sub("%", "", $6); if ($6 + 0 > 3) bad = 1; n++ } END { exit (n == 3 && !bad) ? 0 : 1 }' "$log" \
    || fail 'click markers are more than 3% of the screen away from the clicks'
  for scenario in burst arm debounce; do
    grep -Eq "CLICK-SELFTEST $scenario:.* OK" "$log" || fail "the $scenario scenario failed"
  done
)
# Posted events on a busy runner are sometimes lost; a broken capture fails every time.
retry 3 click_check || fail 'the click self-test failed on every attempt'

echo '--- Hotkey capture self-test'
hotkey_check() {
  selftest hotkey STEPFORGE_CAPTURE_SELFTEST
  grep -q 'HOTKEY-SELFTEST \["OK","OK","OK"\] steps: 3' "$ARTIFACTS/hotkey.log"
}
retry 3 hotkey_check || fail 'hotkey captures failed'

echo '--- Uninstall'
brew uninstall --cask stepforge/test/stepforge
[ ! -d "$app" ] || fail 'the cask left the app behind'
brew untap stepforge/test >/dev/null

echo "macOS checks passed for $(basename "$dmg")."
