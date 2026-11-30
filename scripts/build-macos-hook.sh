#!/usr/bin/env bash
# Builds the macOS input hook (packaging/macos/stepforge-hook.swift) for Apple
# silicon and Intel, as one binary: build/macos/stepforge-hook. Needs Xcode or
# the Command Line Tools.
set -euo pipefail

root="$(cd "$(dirname "$0")/.." && pwd)"
out="$root/build/macos"
src="$root/packaging/macos/stepforge-hook.swift"
mkdir -p "$out"
for arch in arm64 x86_64; do
  swiftc -O -swift-version 5 -target "$arch-apple-macos12" -o "$out/stepforge-hook-$arch" "$src"
done
lipo -create -output "$out/stepforge-hook" "$out/stepforge-hook-arm64" "$out/stepforge-hook-x86_64"
rm -f "$out/stepforge-hook-arm64" "$out/stepforge-hook-x86_64"
echo "Built $out/stepforge-hook"
