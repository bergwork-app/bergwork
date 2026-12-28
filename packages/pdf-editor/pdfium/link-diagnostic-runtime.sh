#!/usr/bin/env bash
# Links an already built archive with named functions and heap/stack assertions.
# Source compilation and the normal candidate artifacts are left untouched.
set -euo pipefail
workspace=${FERNWORK_PDFIUM_WORKSPACE:-/workspace}
toolchain=${FERNWORK_PDFIUM_TOOLCHAIN:-/opt/fernwork}
repo=${FERNWORK_REPO_MOUNT:?Set FERNWORK_REPO_MOUNT}
safe_heap=${FERNWORK_PDFIUM_SAFE_HEAP:-0}
[[ $safe_heap == 0 || $safe_heap == 1 ]] || exit 2
output=${FERNWORK_PDFIUM_DIAGNOSTIC_RUNTIME:?Set an isolated diagnostic output directory}
source "$toolchain/emsdk/emsdk_env.sh"
package="$workspace/packages/pdfium/build"
mkdir -p "$output"
output=$(cd "$output" && pwd -P)
cd "$package"
for variant in esm cjs; do
  if [[ $variant == esm ]]; then script=compile.esm.sh; else script=compile.sh; fi
  sed -e 's/ASSERTIONS=0/ASSERTIONS=2/' \
    -e 's/ -v / -v -g2 --emit-symbol-map -sSTACK_OVERFLOW_CHECK=2 /' \
    -e "s#./wasm/pdfium.#$output/pdfium.#g" "$script" > "$output/compile-$variant.sh"
  if [[ $safe_heap == 1 ]]; then sed -i 's/ -g2 / -g2 -sSAFE_HEAP=1 /' "$output/compile-$variant.sh"; fi
  bash "$output/compile-$variant.sh"
done
for file in functions.ts runtime-methods.ts; do cp "$package/wasm/$file" "$output/$file"; done
# functions.js/index.js are also needed for an independent worker bundle.
node "$repo/vendor/pdfium/collect-runtime.mjs" "$output" "$output/runtime"
sha256sum "$output/runtime/pdfium.wasm"
