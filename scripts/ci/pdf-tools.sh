#!/usr/bin/env bash
# Share downloads, never extracted programs. APT still selects packages from the
# runner's current signed indexes and can fetch an updated version on a cache hit.
set -euo pipefail
cache="$HOME/.cache/bergwork-debs"
mkdir -p "$cache"
sudo apt-get update
packages=(qpdf poppler-utils mupdf-tools ghostscript fonts-liberation fonts-dejavu-core)
if [[ ${1:-} == --prepare ]]; then
  # A single slow mirror used to delay a shard by over 18 minutes. Retry just
  # the download. Interrupted downloads cannot leave an installed package behind.
  for attempt in 1 2 3; do
    if sudo timeout 90 apt-get -y --download-only install "${packages[@]}"; then
      break
    fi
    if [[ $attempt == 3 ]]; then
      echo '::warning::Incomplete PDF tool cache. Each test job will fetch any missing packages.'
    fi
  done
  find /var/cache/apt/archives -maxdepth 1 -name '*.deb' -exec cp -t "$cache" {} +
  exit 0
fi
sudo apt-get -y -o "Dir::Cache::archives=$cache" install "${packages[@]}"
