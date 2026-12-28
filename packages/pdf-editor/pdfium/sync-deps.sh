#!/usr/bin/env bash
# Dependency sync for an already cloned exact EmbedPDF runtime superproject.
set -euo pipefail
workspace=${FERNWORK_PDFIUM_WORKSPACE:-/workspace}
repo=${FERNWORK_REPO_MOUNT:?Set FERNWORK_REPO_MOUNT to the Linux path of the Fernwork checkout}
toolchain=${FERNWORK_PDFIUM_TOOLCHAIN:-/opt/fernwork}
export PATH="$toolchain/depot_tools:$toolchain/bin:/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin"
export DEPOT_TOOLS_UPDATE=0
test "$(git -C "$workspace" rev-parse HEAD)" = 2cf7df3b594dfe46de2d85e6973ff50ea447a1ed
test "$(git -C "$toolchain/depot_tools" rev-parse HEAD)" = 36a8df4ad006eaa0572fb446edb8145fe5403592
cp "$repo/vendor/pdfium/gclient" "$workspace/.gclient"
(cd "$workspace" && gclient sync --no-history --shallow --nohooks --jobs=2 --revision packages/pdfium/pdfium-src@cb29e78f2ba00c9298714d5f4a8bf7765f1e802f)
test "$(git -C "$workspace/packages/pdfium/pdfium-src" rev-parse HEAD)" = cb29e78f2ba00c9298714d5f4a8bf7765f1e802f
test "$(git -C "$workspace/packages/pdfium/pdfium-src/build" rev-parse HEAD)" = 06d247cb917bb5fac3103b1b7dccb75368a553ce

simdutf="$workspace/packages/pdfium/pdfium-src/third_party/simdutf"
revision=f7356eed293f8208c40b3c1b344a50bd70971983
if [[ ! -d "$simdutf/.git" ]]; then
  git init "$simdutf"
  git -C "$simdutf" remote add origin https://chromium.googlesource.com/chromium/src/third_party/simdutf
  git -C "$simdutf" fetch --depth=1 origin "$revision"
  git -C "$simdutf" checkout --detach FETCH_HEAD
fi
test "$(git -C "$simdutf" rev-parse HEAD)" = "$revision"
