#!/usr/bin/env bash
set -euo pipefail

repo_dir="$(cd "$(dirname "$0")/.." && pwd)"
cd "$repo_dir"

if [[ "$(uname -s)" == Linux ]]; then
  source scripts/tauri-env.sh
  if ! pkg-config --exists webkit2gtk-4.1 gtk+-3.0 ayatana-appindicator3-0.1; then
    bash scripts/tauri-install-linux-deps.sh
    source scripts/tauri-env.sh
  fi
  # AppImage: linuxdeploy's GTK plugin without the rootless prefix and with a stand-in for a missing pixbuf loader
  # folder (packages/desktop-release/appimage/pkgconf, shared with berg:work PDF).
  export PATH="$(cd "$repo_dir/../../packages/desktop-release/appimage" && pwd):$PATH"
fi

exec node "$(node -p "require.resolve('@tauri-apps/cli/tauri.js')")" build "$@"
