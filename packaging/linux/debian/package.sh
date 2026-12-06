#!/usr/bin/env bash
# Build a production StepForge .deb (and a matching portable tarball) from a
# pruned, runtime-only tree.
#
# Unlike the old scripts/package-linux.sh this does NOT copy the development
# node_modules, docs, prompts, examples, or stale audit files; it stages only
# the app code plus a runtime dependency set (the fixed Electron runtime and
# production npm deps), a real desktop entry, icons, MIME registration, and a
# license. Architecture is detected, not hardcoded.
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/../../.." && pwd)"
cd "$ROOT_DIR"

VERSION="$(node -p "require('./package.json').buildVersion || require('./package.json').version")"
MAINTAINER="${STEPFORGE_MAINTAINER:-StepForge <tyler@stepforge.dev>}"
OUT_DIR="${STEPFORGE_PACKAGE_DIR:-$ROOT_DIR/build/artifacts}"
mkdir -p "$OUT_DIR"

# Map dpkg architecture to a Node-style label for the tarball name.
DEB_ARCH="$(dpkg --print-architecture 2>/dev/null || echo amd64)"
case "$DEB_ARCH" in
  amd64) NODE_ARCH="x64" ;;
  arm64) NODE_ARCH="arm64" ;;
  *) NODE_ARCH="$DEB_ARCH" ;;
esac

WORK_DIR="$(mktemp -d "${OUT_DIR%/}/.deb.XXXXXX")"
trap 'rm -rf "$WORK_DIR"' EXIT

# Stage the shared runtime-only payload (fails if node_modules is missing).
ROOT_DIR="$ROOT_DIR" STAGE_ROOT="$WORK_DIR" bash "$ROOT_DIR/packaging/linux/common/stage-runtime.sh"

mkdir -p "$WORK_DIR/DEBIAN" "$WORK_DIR/usr/share/doc/stepforge"

# --- license + docs pointer --------------------------------------------------
if [ -f "$ROOT_DIR/LICENSE" ]; then
  install -m 0644 "$ROOT_DIR/LICENSE" "$WORK_DIR/usr/share/doc/stepforge/copyright"
elif [ -f "$ROOT_DIR/docs/LICENSE" ]; then
  install -m 0644 "$ROOT_DIR/docs/LICENSE" "$WORK_DIR/usr/share/doc/stepforge/copyright"
fi

# --- APT repository signing key ---------------------------------------------
# The postinst points a downloaded .deb at the StepForge APT repository, which
# is signed by this key, so later releases arrive with apt upgrade.
install -D -m 0644 "$ROOT_DIR/packaging/linux/debian/stepforge-archive-keyring.gpg" \
  "$WORK_DIR/usr/share/keyrings/stepforge-archive-keyring.gpg"

# --- DEBIAN control + maintainer scripts ------------------------------------
sed -e "s/@VERSION@/$VERSION/" -e "s/@ARCH@/$DEB_ARCH/" -e "s#@MAINTAINER@#$MAINTAINER#" \
  "$ROOT_DIR/packaging/linux/debian/control.in" > "$WORK_DIR/DEBIAN/control"

cat > "$WORK_DIR/DEBIAN/postinst" <<'POSTINST'
#!/bin/sh
set -e

# Add the StepForge APT repository so a .deb downloaded from GitHub updates
# with apt update && apt upgrade. Skip it when StepForge already has a source
# (the repository set up by hand, the Launchpad PPA, or a line the user has
# commented out) so apt never sees two entries with conflicting Signed-By
# values. The file name matches the manual instructions, which overwrite it.
# The repository only publishes amd64.
REPO_LIST="$DPKG_ROOT/etc/apt/sources.list.d/stepforge.list"
if [ "$1" = "configure" ] && [ "$(dpkg --print-architecture)" = "amd64" ] &&
   ! grep -qsE 'packages\.twestbrook\.com/debian/stepforge|ppa\.launchpad(content)?\.net/twest39/stepforge' \
     "$DPKG_ROOT/etc/apt/sources.list" "$DPKG_ROOT"/etc/apt/sources.list.d/*.list "$DPKG_ROOT"/etc/apt/sources.list.d/*.sources; then
  mkdir -p "$DPKG_ROOT/etc/apt/sources.list.d"
  cat > "$REPO_LIST" <<'LIST'
# Added by the stepforge package so StepForge updates with apt upgrade.
# Removed with the package. Comment out the deb line to stop updates.
deb [arch=amd64 signed-by=/usr/share/keyrings/stepforge-archive-keyring.gpg] https://packages.twestbrook.com/debian/stepforge/ resolute main
LIST
  chmod 0644 "$REPO_LIST"
fi

# Make the Chromium setuid sandbox helper usable so the app launches sandboxed.
HELPER=/opt/stepforge/node_modules/electron/dist/chrome-sandbox
if [ -e "$HELPER" ]; then
  chown root:root "$HELPER" || true
  chmod 4755 "$HELPER" || true
fi
# Refresh desktop/MIME/icon caches (best effort).
if command -v update-desktop-database >/dev/null 2>&1; then update-desktop-database -q /usr/share/applications || true; fi
if command -v update-mime-database >/dev/null 2>&1; then update-mime-database /usr/share/mime || true; fi
if command -v gtk-update-icon-cache >/dev/null 2>&1; then gtk-update-icon-cache -q /usr/share/icons/hicolor || true; fi
# Apply the mouse/touchpad access rule to devices already plugged in.
if command -v udevadm >/dev/null 2>&1; then
  udevadm control --reload-rules >/dev/null 2>&1 || true
  udevadm trigger --subsystem-match=input --action=change >/dev/null 2>&1 || true
fi
exit 0
POSTINST

cat > "$WORK_DIR/DEBIAN/prerm" <<'PRERM'
#!/bin/sh
set -e
exit 0
PRERM

cat > "$WORK_DIR/DEBIAN/postrm" <<'POSTRM'
#!/bin/sh
set -e
if [ "$1" = "remove" ] || [ "$1" = "purge" ]; then
  # Drop the repository the postinst added (its keyring went with the
  # package); leave a source the user wrote by hand.
  REPO_LIST="$DPKG_ROOT/etc/apt/sources.list.d/stepforge.list"
  if grep -qs '^# Added by the stepforge package' "$REPO_LIST"; then
    rm -f "$REPO_LIST"
  fi
  if command -v update-desktop-database >/dev/null 2>&1; then update-desktop-database -q /usr/share/applications || true; fi
  if command -v update-mime-database >/dev/null 2>&1; then update-mime-database /usr/share/mime || true; fi
  if command -v gtk-update-icon-cache >/dev/null 2>&1; then gtk-update-icon-cache -q /usr/share/icons/hicolor || true; fi
  if command -v udevadm >/dev/null 2>&1; then
    udevadm control --reload-rules >/dev/null 2>&1 || true
    udevadm trigger --subsystem-match=input --action=change >/dev/null 2>&1 || true
  fi
fi
exit 0
POSTRM
chmod 0755 "$WORK_DIR/DEBIAN/postinst" "$WORK_DIR/DEBIAN/prerm" "$WORK_DIR/DEBIAN/postrm"

# --- build the .deb ----------------------------------------------------------
DEB_FILE="$OUT_DIR/StepForge.v${VERSION}.linux-${NODE_ARCH}.deb"
if command -v fakeroot >/dev/null 2>&1; then
  fakeroot dpkg-deb --build "$WORK_DIR" "$DEB_FILE" >/dev/null
else
  dpkg-deb --root-owner-group --build "$WORK_DIR" "$DEB_FILE" >/dev/null
fi

# --- portable tarball (INCLUDES the launcher, unlike the old script) ---------
TAR_FILE="$OUT_DIR/StepForge.v${VERSION}.linux-${NODE_ARCH}.tar.gz"
tar -C "$WORK_DIR" -czf "$TAR_FILE" opt usr/bin/stepforge usr/share/applications usr/share/mime usr/share/icons usr/share/gnome-shell

# --- checksums ---------------------------------------------------------------
( cd "$OUT_DIR" && sha256sum "$(basename "$DEB_FILE")" "$(basename "$TAR_FILE")" > "StepForge.v${VERSION}.linux-${NODE_ARCH}.sha256" )

echo "$DEB_FILE"
echo "$TAR_FILE"
