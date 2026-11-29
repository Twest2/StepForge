#!/usr/bin/env bash
# Creates StepForge's own macOS code-signing certificate (not Apple's) as a
# PKCS#12 file: scripts/make-macos-signing-cert.sh <out.p12> <password>
# Keep using the same one: macOS ties the permissions people grant to it.
# Release builds read it from the MACOS_SIGNING_P12 (base64) and
# MACOS_SIGNING_P12_PASSWORD secrets.
set -euo pipefail
out="$1" password="$2"
openssl="${OPENSSL:-openssl}"
tmp="$(mktemp -d)"
trap 'rm -rf "$tmp"' EXIT
cat > "$tmp/cert.cnf" <<'CNF'
[req]
distinguished_name = dn
prompt = no
x509_extensions = ext
[dn]
CN = StepForge
[ext]
basicConstraints = critical, CA:false
keyUsage = critical, digitalSignature
extendedKeyUsage = critical, codeSigning
CNF
"$openssl" req -x509 -newkey rsa:2048 -sha256 -days 3650 -nodes -config "$tmp/cert.cnf" \
  -keyout "$tmp/key.pem" -out "$tmp/cert.pem" 2>/dev/null
# 3DES and SHA-1 are what macOS's security(1) imports.
"$openssl" pkcs12 -export -inkey "$tmp/key.pem" -in "$tmp/cert.pem" -name StepForge \
  -keypbe PBE-SHA1-3DES -certpbe PBE-SHA1-3DES -macalg sha1 -passout "pass:$password" -out "$out"
echo "Wrote $out"
