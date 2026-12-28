#!/usr/bin/env bash
# Rebuilds the pinned Fernwork PDFium candidate in an existing isolated Linux workspace.
# It never copies into vendor/pdfium/runtime; import remains a reviewed host-side step.
set -euo pipefail

if test "${1:-}" = --native-todo; then
  shift
fi
if test "$#" -ne 0; then
  echo "Usage: rebuild-runtime.sh [--native-todo]" >&2
  exit 2
fi

workspace=${FERNWORK_PDFIUM_WORKSPACE:-/workspace}
repo=${FERNWORK_REPO_MOUNT:?Set FERNWORK_REPO_MOUNT to the Linux path of the Fernwork checkout}
package="$workspace/packages/pdfium"
source="$package/pdfium-src"
output="$source/out/wasm"
recipe="$repo/vendor/pdfium"
toolchain=${FERNWORK_PDFIUM_TOOLCHAIN:-/opt/fernwork}
ninja=${FERNWORK_PDFIUM_NINJA:-/usr/bin/ninja}

test "$(git -C "$workspace" rev-parse HEAD)" = 2cf7df3b594dfe46de2d85e6973ff50ea447a1ed
test "$(git -C "$source" rev-parse HEAD)" = cb29e78f2ba00c9298714d5f4a8bf7765f1e802f
test "$(git -C "$source/build" rev-parse HEAD)" = 06d247cb917bb5fac3103b1b7dccb75368a553ce
test "$(git -C "$source/third_party/simdutf" rev-parse HEAD)" = f7356eed293f8208c40b3c1b344a50bd70971983
test "$(git -C "$toolchain/emsdk" rev-parse HEAD)" = 2514ec738de72cebbba7f4fdba0cf2fabcb779a5
test "$(git -C "$toolchain/depot_tools" rev-parse HEAD)" = 36a8df4ad006eaa0572fb446edb8145fe5403592

export PATH="$toolchain/depot_tools:$toolchain/bin:/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin"
export DEPOT_TOOLS_UPDATE=0
source "$toolchain/emsdk/emsdk_env.sh"
emcc --version | grep -F '3.1.70'
test "$(node --version)" = v20.18.0
test "$("$ninja" --version)" = 1.10.1
test "$("$source/buildtools/linux64/gn" --version)" = '2319 (bd3356ac13f4)'

# Refuse unknown/partial states while allowing legitimate overlap between a
# later patch and files changed by an earlier patch. The helper proves the live
# tree is exactly one ordered prefix in an isolated worktree, proves the full
# suffix there, then applies that suffix atomically to the live source.
patches=(
  "$recipe/patches/core-state-persistence.patch"
  "$recipe/patches/object-state-extensions.patch"
  "$recipe/patches/image-instance-isolation.patch"
  "$recipe/patches/freetext-transparent-ap-ring-removal.patch"
  "$recipe/patches/owned-text-envelope.patch"
  "$recipe/patches/standard-font-indirect-cache.patch"
  "$recipe/patches/render-object-isolation.patch"
  "$recipe/patches/render-object-isolation-safety.patch"
  "$recipe/patches/freetext-owned-frame-colors.patch"
  "$recipe/patches/content-stream-supersede.patch"
  "$recipe/patches/annot-appearance-import-resources.patch"
  "$recipe/patches/graphics-state-resource-import.patch"
  "$recipe/patches/structure-page-ops.patch"
  "$recipe/patches/form-content-writer.patch"
  "$recipe/patches/form-object-insert.patch"
  # Imported native TODO fixes (2026-10-27); --native-todo is a compatibility alias.
    "$recipe/patches/resource-name-cursors.patch"
    "$recipe/patches/annotation-array-cow.patch"
    "$recipe/patches/annotation-remove-quads.patch"
    "$recipe/patches/form-matrix-output-space.patch"
    "$recipe/patches/preserve-color-space-definitions.patch"
    "$recipe/patches/positioned-text-tj.patch"
    "$recipe/patches/form-sharing-batch.patch"
    "$recipe/patches/nested-redaction-isolation.patch"
    "$recipe/patches/structure-input-parent-tree.patch"
    "$recipe/patches/form-output-inverse-precision.patch"
    "$recipe/patches/graphics-state-resource-compaction.patch"
    "$recipe/patches/import-owned-reference-links.patch"
    "$recipe/patches/object-paint-state-copy.patch"
    "$recipe/patches/structure-empty-page-parent-tree-repair.patch"
    "$recipe/patches/save-stream-encoding-cache.patch"
    "$recipe/patches/packed-object-inspection.patch"
    "$recipe/patches/partial-page-content-writer.patch"
    "$recipe/patches/annotation-dictionary-entries.patch"
    "$recipe/patches/truetype-windows-code-page.patch"
    "$recipe/patches/spliced-page-content-writer.patch"
    "$recipe/patches/path-rectangle-operator-exact.patch"
    "$recipe/patches/listbox-top-index.patch"
    "$recipe/patches/clip-run-grouping.patch"
    "$recipe/patches/annotation-page-reference.patch"
    "$recipe/patches/canonical-path-runs.patch"
    "$recipe/patches/word-gap-without-space-glyph.patch"
    "$recipe/patches/text-stroke-space-and-clips.patch"
    "$recipe/patches/shared-resource-entries.patch"
    "$recipe/patches/text-char-codes.patch"
    "$recipe/patches/imported-page-layers.patch"
    "$recipe/patches/substitute-font-measure.patch"
    "$recipe/patches/form-field-latin-signs.patch"
    "$recipe/patches/form-field-thin-border.patch"
    "$recipe/patches/replacement-text-place.patch"
    "$recipe/patches/structure-size-limit.patch"
)
bash "$recipe/apply-patch-series.sh" "$source" "${patches[@]}"
bash "$recipe/apply-patch-series.sh" "$workspace" \
  "$recipe/patches/ext-api-declarations.patch" \
  "$recipe/patches/ext-api-paint-state-declaration.patch"

mkdir -p "$output" "$source/build/toolchain/wasm"
cp "$package/build/patch/build/config/BUILDCONFIG.gn" "$source/build/config/BUILDCONFIG.gn"
cp "$recipe/wasm-toolchain.gn" "$source/build/toolchain/wasm/BUILD.gn"
cp "$recipe/args.gn" "$output/args.gn"
"$source/buildtools/linux64/gn" gen "$output" --root="$source"
"$ninja" -j "${FERNWORK_PDFIUM_JOBS:-2}" -C "$output" pdfium
node "$recipe/generate-bindings.mjs" "$source" "$package/build"
# The upstream package wrappers pin the default `/workspace` checkout. Point
# both wrapper variants at this run's isolated source and archive instead.
# Fernwork link flags: ASSERTIONS=0 lets cwrap hand out raw exports for numeric
# signatures, which makes JS<->WASM calls several times cheaper. That mode no
# longer implies --stack-first, so request it: a stack overflow must keep
# trapping instead of running into static data. -O1 keeps the export names the
# callers use (wasmExports.malloc); -O2 and up would minify them, and the
# binaryen passes they add did not speed up anything we measured.
for wrapper in "$package/build/compile.esm.sh" "$package/build/compile.sh"; do
  git -C "$workspace" show "HEAD:packages/pdfium/build/$(basename "$wrapper")" |
    perl -pe "s#/workspace/packages/pdfium/pdfium-src#$source#g; s#-sASSERTIONS=1#-sASSERTIONS=0#; s#^  -v \\\\\$#  -v -O1 -msimd128 -Wl,--stack-first \\\\#" > "$wrapper"
done
(cd "$package/build" && bash compile.esm.sh && bash compile.sh)
sha256sum "$package/build/wasm/"{pdfium.wasm,pdfium.js,pdfium.cjs,functions.ts,runtime-methods.ts}
