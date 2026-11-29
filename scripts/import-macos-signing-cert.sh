#!/usr/bin/env bash
# Puts the certificate from MACOS_SIGNING_P12 (base64) and
# MACOS_SIGNING_P12_PASSWORD in a new keychain, trusts it for code signing,
# and prints its SHA-1 for package-macos.js (MAC_SIGN_IDENTITY). CI only:
# it needs sudo to trust the certificate.
set -euo pipefail
: "${MACOS_SIGNING_P12:?}" "${MACOS_SIGNING_P12_PASSWORD:?}"
dir="${RUNNER_TEMP:-$(mktemp -d)}"
keychain="$dir/stepforge-signing.keychain-db"
password="$(uuidgen)"
security create-keychain -p "$password" "$keychain" >&2
security set-keychain-settings -lut 7200 "$keychain" >&2
security unlock-keychain -p "$password" "$keychain" >&2
printf '%s' "$MACOS_SIGNING_P12" | base64 --decode > "$dir/signing.p12"
security import "$dir/signing.p12" -k "$keychain" -P "$MACOS_SIGNING_P12_PASSWORD" -T /usr/bin/codesign >&2
rm -f "$dir/signing.p12"
security set-key-partition-list -S apple-tool:,apple:,codesign: -s -k "$password" "$keychain" >/dev/null
# shellcheck disable=SC2046
security list-keychains -d user -s "$keychain" $(security list-keychains -d user | tr -d '"')
security find-certificate -c StepForge -p "$keychain" > "$dir/signing.pem"
sudo security add-trusted-cert -d -r trustRoot -p codeSign -k /Library/Keychains/System.keychain "$dir/signing.pem" >&2
identity="$(security find-identity -v -p codesigning "$keychain" | awk '/"StepForge"/ { print $2; exit }')"
[ -n "$identity" ] || { echo 'The certificate is not a usable code-signing identity.' >&2; exit 1; }
echo "$identity"
