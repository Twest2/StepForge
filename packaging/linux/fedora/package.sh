#!/usr/bin/env bash
# Build a production StepForge .rpm from a pruned, runtime-only tree, mirroring
# the .deb builder. Stages the shared payload via common/stage-runtime.sh, then
# packages it with rpmbuild against a prebuilt BuildRoot (no compilation).
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/../../.." && pwd)"
cd "$ROOT_DIR"

VERSION="$(node -p "require('./package.json').buildVersion || require('./package.json').version")"
MAINTAINER="${STEPFORGE_MAINTAINER:-StepForge <tyler@stepforge.dev>}"
OUT_DIR="${STEPFORGE_PACKAGE_DIR:-$ROOT_DIR/build/artifacts}"
mkdir -p "$OUT_DIR"
OUT_DIR="$(cd "$OUT_DIR" && pwd)"

if ! command -v rpmbuild >/dev/null 2>&1; then
  echo "error: rpmbuild is not installed. Run scripts/linux/dnf/install-build-deps.sh" >&2
  exit 1
fi

# Reject metadata that cannot safely be substituted into the RPM spec.
[[ "$VERSION" =~ ^[0-9]+(\.[0-9]+){2,3}$ ]] || {
  echo "error: expected a numeric three- or four-component package version" >&2
  exit 1
}

# RPM arch label from the host.
RPM_ARCH="$(rpm --eval '%{_arch}' 2>/dev/null || uname -m)"

BUILD_ROOT="$(mktemp -d "${OUT_DIR%/}/.rpm.XXXXXX")"
trap 'rm -rf "$BUILD_ROOT"' EXIT
STAGE="$BUILD_ROOT/buildroot"
mkdir -p "$STAGE"

# Shared runtime-only payload (fails if node_modules is missing).
ROOT_DIR="$ROOT_DIR" STAGE_ROOT="$STAGE" bash "$ROOT_DIR/packaging/linux/common/stage-runtime.sh"

# License into the RPM's conventional location.
mkdir -p "$STAGE/usr/share/licenses/stepforge"
if [ -f "$ROOT_DIR/LICENSE" ]; then
  install -m 0644 "$ROOT_DIR/LICENSE" "$STAGE/usr/share/licenses/stepforge/LICENSE"
elif [ -f "$ROOT_DIR/docs/LICENSE" ]; then
  install -m 0644 "$ROOT_DIR/docs/LICENSE" "$STAGE/usr/share/licenses/stepforge/LICENSE"
else
  # rpmbuild %license requires the file to exist; write a pointer if absent.
  echo "See project LICENSE." > "$STAGE/usr/share/licenses/stepforge/LICENSE"
fi

# Materialize the spec with version/maintainer substituted.
SPEC="$BUILD_ROOT/stepforge.spec"
sed -e "s/@VERSION@/$VERSION/" -e "s#@MAINTAINER@#$MAINTAINER#" \
  "$ROOT_DIR/packaging/linux/fedora/stepforge.spec" > "$SPEC"

# Keep the distro's compression defaults for release builds. CI can opt into
# level-3 Zstandard on two threads; the packaged files match, but the RPM may be larger.
rpm_payload_args=()
if [[ "${STEPFORGE_RPM_FAST:-0}" == 1 ]]; then
  rpm_payload_args=(--define '_binary_payload w3T2.zstdio')
fi

rpmbuild -bb "${rpm_payload_args[@]}" \
  --define "_topdir $BUILD_ROOT/rpmbuild" \
  --define "_rpmdir $OUT_DIR" \
  --define "_build_id_links none" \
  --buildroot "$STAGE" \
  --target "$RPM_ARCH" \
  "$SPEC" >/dev/null

# rpmbuild writes to $OUT_DIR/<arch>/<name>.rpm — surface the final path.
RPM_FILE="$(find "$OUT_DIR" -name "stepforge-${VERSION}-1*.${RPM_ARCH}.rpm" -newer "$SPEC" | head -1)"
if [ -z "$RPM_FILE" ]; then
  RPM_FILE="$(find "$OUT_DIR" -name "stepforge-${VERSION}-1*.rpm" | head -1)"
fi
[ -n "$RPM_FILE" ] || { echo "error: rpmbuild did not produce an .rpm" >&2; exit 1; }

# Release downloads are named StepForge.v<version>.<platform>.<ext>.
case "$RPM_ARCH" in x86_64) NAME_ARCH="x64" ;; aarch64) NAME_ARCH="arm64" ;; *) NAME_ARCH="$RPM_ARCH" ;; esac
NAMED_FILE="$(dirname "$RPM_FILE")/StepForge.v${VERSION}.linux-${NAME_ARCH}.rpm"
mv -f "$RPM_FILE" "$NAMED_FILE"
RPM_FILE="$NAMED_FILE"

# Checksum.
( cd "$(dirname "$RPM_FILE")" && sha256sum "$(basename "$RPM_FILE")" > "$(basename "$RPM_FILE").sha256" )

echo "$RPM_FILE"
