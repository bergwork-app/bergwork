#!/usr/bin/env bash
# Reproducible build of an LGPL-only (no --enable-gpl, no --enable-nonfree)
# ffmpeg.wasm core for Fernwork.
#
# Output: a drop-in replacement for @ffmpeg/core@0.12.6 (ESM, single-thread)
# that @ffmpeg/ffmpeg@0.12.10 loads via `ffmpeg.load({ coreURL, wasmURL })`.
#
# This script is the "corresponding source" build recipe required by the
# LGPL-2.1 (section 6): it downloads the exact, pinned upstream sources
# (verified by SHA-256 / git commit), builds every library with Emscripten
# and links the final ffmpeg-core.{js,wasm}. See vendor/ffmpeg-lgpl/BUILD.md.
#
# Requirements (no Docker, no root): bash, git, curl, tar (xz/bz2/gz), make,
# cmake, python3, pkg-config, perl. Emscripten is installed by this script
# via emsdk (pinned to the version used by upstream ffmpeg.wasm's Dockerfile).
#
# Usage:
#   BUILD_ROOT=/path/with/~6GB/free scripts/build-ffmpeg-lgpl.sh
#   JOBS=8 ...           parallel make jobs (default: nproc)
#   INSTALL_ARTIFACTS=0  do not copy results into vendor/ffmpeg-lgpl/
#   CLEAN=1              wipe BUILD_ROOT/{src,prefix,out,stamps} first
#
# The build is resumable: finished steps leave a stamp in $BUILD_ROOT/stamps.

set -euo pipefail

REPO_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
BUILD_ROOT="${BUILD_ROOT:-/media/oem/ZusatzSSD1/ffmpeg-lgpl-build}"
JOBS="${JOBS:-$(nproc)}"
INSTALL_ARTIFACTS="${INSTALL_ARTIFACTS:-1}"
DEST_DIR="$REPO_ROOT/vendor/ffmpeg-lgpl"

# ---------------------------------------------------------------------------
# Pinned versions
# ---------------------------------------------------------------------------
EMSDK_VERSION="3.1.40"   # == emscripten/emsdk image pinned in ffmpeg.wasm v0.12.10 Dockerfile
EMSDK_REPO="https://github.com/emscripten-core/emsdk.git"

# ffmpeg.wasm (MIT) — JS bindings (src/bind) and patched fftools (src/fftools).
# Tag v0.12.10 is the release commit of @ffmpeg/ffmpeg 0.12.10 + @ffmpeg/core 0.12.6.
FFMPEG_WASM_REPO="https://github.com/ffmpegwasm/ffmpeg.wasm.git"
FFMPEG_WASM_TAG="v0.12.10"
FFMPEG_WASM_COMMIT="c3a763857c5e615ae8674715ad5e4f63ff469e9d"

# Upstream tarballs: name|url|sha256
TARBALLS=(
  "ffmpeg|https://ffmpeg.org/releases/ffmpeg-5.1.6.tar.xz|f4fa066278f7a47feab316fef905f4db0d5e9b589451949740f83972b30901bd"
  "zlib|https://zlib.net/fossils/zlib-1.3.1.tar.gz|9a93b2b7dfdac77ceba5a558a580e74667dd6fede4585b91eefb60f03b72df23"
  "ogg|https://downloads.xiph.org/releases/ogg/libogg-1.3.5.tar.xz|c4d91be36fc8e54deae7575241e03f4211eb102afb3fc0775fbbc1b740016705"
  "vorbis|https://downloads.xiph.org/releases/vorbis/libvorbis-1.3.7.tar.xz|b33cc4934322bcbf6efcbacf49e3ca01aadbea4114ec9589d1b1e9d20f72954b"
  "opus|https://downloads.xiph.org/releases/opus/opus-1.3.1.tar.gz|65b58e1e25b2a114157014736a3d9dfeaad8d41be1c8179866f144a2fb44ff9d"
  "theora|https://downloads.xiph.org/releases/theora/libtheora-1.1.1.tar.bz2|b6ae1ee2fa3d42ac489287d3ec34c5885730b1296f0801ae577a35193d3affbc"
  "lame|https://downloads.sourceforge.net/project/lame/lame/3.100/lame-3.100.tar.gz|ddfe36cab873794038ae2c1210557ad34857a4b6bdc515785d1da9e175b1da1e"
)

# Upstream git sources: name|repo|tag|commit
GITSRCS=(
  "libvpx|https://github.com/webmproject/libvpx.git|v1.15.2|d168454ecd099805c675d4a98c66f4891373302a"
  "openh264|https://github.com/cisco/openh264.git|v2.6.0|652bdb7719f30b52b08e506645a7322ff1b2cc6f"
)

# ---------------------------------------------------------------------------
# FFmpeg configure: LGPL-2.1-or-later only.
# ---------------------------------------------------------------------------
FFMPEG_LGPL_FLAGS=(
  --enable-libopenh264
  # FFmpeg's native h264 decoder is used for decoding; openh264's decoder needs
  # real threads (sem_timedwait) that a single-thread Emscripten build lacks.
  --disable-decoder=libopenh264
  --enable-libvpx
  --enable-libmp3lame
  --enable-libtheora
  --enable-libvorbis
  --enable-libopus
  --enable-zlib
)

# ---------------------------------------------------------------------------
DL="$BUILD_ROOT/dl"
SRC="$BUILD_ROOT/src"
PREFIX="$BUILD_ROOT/prefix"
OUT="$BUILD_ROOT/out"
STAMPS="$BUILD_ROOT/stamps"
LOGS="$BUILD_ROOT/logs"

log() { printf '\n\033[1;34m==> %s\033[0m\n' "$*"; }
die() { printf '\033[1;31mERROR: %s\033[0m\n' "$*" >&2; exit 1; }
done_step() { [[ -f "$STAMPS/$1" ]]; }
mark_step() { touch "$STAMPS/$1"; }

for tool in git curl tar make cmake python3 pkg-config perl sha256sum strings; do
  command -v "$tool" >/dev/null || die "missing required tool: $tool"
done

if [[ "${CLEAN:-0}" == 1 ]]; then
  rm -rf "$SRC" "$PREFIX" "$OUT" "$STAMPS" "$LOGS"
fi
mkdir -p "$DL" "$SRC" "$PREFIX" "$OUT" "$STAMPS" "$LOGS"

# ---------------------------------------------------------------------------
# 1. emsdk
# ---------------------------------------------------------------------------
if [[ ! -d "$BUILD_ROOT/emsdk" ]]; then
  log "Cloning emsdk"
  git clone -q "$EMSDK_REPO" "$BUILD_ROOT/emsdk"
fi
if ! done_step "emsdk-$EMSDK_VERSION"; then
  log "Installing emsdk $EMSDK_VERSION"
  (cd "$BUILD_ROOT/emsdk" && ./emsdk install "$EMSDK_VERSION" && ./emsdk activate "$EMSDK_VERSION")
  mark_step "emsdk-$EMSDK_VERSION"
fi
# shellcheck disable=SC1091
source "$BUILD_ROOT/emsdk/emsdk_env.sh" >/dev/null 2>&1
[[ "$(emcc -dumpversion)" == "$EMSDK_VERSION" ]] || die "emcc version mismatch: $(emcc -dumpversion)"

# Environment mirrored from ffmpeg.wasm's Dockerfile (emsdk-base stage) with
# `make prd` flags (-O3 -msimd128) and FFMPEG_ST=yes (single-thread core).
export INSTALL_DIR="$PREFIX"
export FFMPEG_ST=yes
export CFLAGS="-I$INSTALL_DIR/include -O3 -msimd128"
export CXXFLAGS="$CFLAGS"
export LDFLAGS="-L$INSTALL_DIR/lib $CFLAGS"
export EM_PKG_CONFIG_PATH="$INSTALL_DIR/lib/pkgconfig:$EMSDK/upstream/emscripten/system/lib/pkgconfig"
export PKG_CONFIG_PATH="$EM_PKG_CONFIG_PATH"
export EM_TOOLCHAIN_FILE="$EMSDK/upstream/emscripten/cmake/Modules/Platform/Emscripten.cmake"

# ---------------------------------------------------------------------------
# 2. Sources
# ---------------------------------------------------------------------------
fetch_tarball() {
  local name="$1" url="$2" sha="$3" file="$DL/$(basename "$2")"
  if [[ ! -f "$file" ]] || ! echo "$sha  $file" | sha256sum -c --quiet - 2>/dev/null; then
    log "Downloading $url"
    curl -fL --retry 3 -o "$file.part" "$url"
    mv "$file.part" "$file"
  fi
  echo "$sha  $file" | sha256sum -c --quiet - || die "SHA-256 mismatch for $file"
  if [[ ! -d "$SRC/$name" ]]; then
    mkdir -p "$SRC/$name.tmp"
    tar -xf "$file" -C "$SRC/$name.tmp" --strip-components=1
    mv "$SRC/$name.tmp" "$SRC/$name"
  fi
}

fetch_git() {
  local name="$1" repo="$2" tag="$3" commit="$4"
  if [[ ! -d "$SRC/$name/.git" ]]; then
    log "Cloning $repo@$tag"
    rm -rf "$SRC/$name"
    git clone -q --depth 1 --branch "$tag" "$repo" "$SRC/$name"
  fi
  local have
  have="$(git -C "$SRC/$name" rev-parse HEAD)"
  [[ "$have" == "$commit" ]] || die "$name: expected commit $commit, got $have"
}

for entry in "${TARBALLS[@]}"; do IFS='|' read -r n u s <<<"$entry"; fetch_tarball "$n" "$u" "$s"; done
for entry in "${GITSRCS[@]}"; do IFS='|' read -r n r t c <<<"$entry"; fetch_git "$n" "$r" "$t" "$c"; done
fetch_git ffmpeg.wasm "$FFMPEG_WASM_REPO" "$FFMPEG_WASM_TAG" "$FFMPEG_WASM_COMMIT"

run_step() { # run_step <name> <function>
  local name="$1"; shift
  if done_step "$name"; then return; fi
  log "Building $name (log: $LOGS/$name.log)"
  # Run in a subshell *outside* of an `if` so that `set -e` stays effective.
  local rc=0
  set +e
  ( set -eux; "$@" ) >"$LOGS/$name.log" 2>&1
  rc=$?
  set -e
  if (( rc != 0 )); then
    tail -40 "$LOGS/$name.log" >&2
    die "step $name failed (exit $rc)"
  fi
  mark_step "$name"
}

# ---------------------------------------------------------------------------
# 3. Third-party libraries (flags follow ffmpeg.wasm/build/*.sh)
# ---------------------------------------------------------------------------
build_zlib() {
  cd "$SRC/zlib"
  emconfigure ./configure --prefix="$INSTALL_DIR" --static
  emmake make -j"$JOBS" install
}

build_ogg() {
  cd "$SRC/ogg"
  emconfigure ./configure --prefix="$INSTALL_DIR" --host=i686-linux \
    --disable-shared --disable-dependency-tracking --disable-maintainer-mode
  emmake make -j"$JOBS" install
}

build_vorbis() {
  cd "$SRC/vorbis"
  # clang does not know -mno-ieee-fp (same fix as ffmpeg.wasm/build/vorbis.sh)
  sed -i 's#-mno-ieee-fp##g' configure configure.ac
  emconfigure ./configure --prefix="$INSTALL_DIR" --host=i686-linux \
    --enable-shared=no --enable-docs=no --enable-examples=no \
    --enable-fast-install=no --disable-oggtest --disable-dependency-tracking \
    --with-ogg="$INSTALL_DIR"
  emmake make -j"$JOBS" install
}

build_theora() {
  cd "$SRC/theora"
  emconfigure ./configure --prefix="$INSTALL_DIR" --host=i686-linux \
    --enable-shared=no --enable-docs=no --enable-fast-install=no \
    --disable-spec --disable-asm --disable-examples --disable-oggtest \
    --disable-vorbistest --disable-sdltest --with-ogg="$INSTALL_DIR"
  emmake make -j"$JOBS" install
}

build_opus() {
  cd "$SRC/opus"
  emconfigure ./configure --prefix="$INSTALL_DIR" --host=i686-none \
    --enable-shared=no --disable-asm --disable-rtcd --disable-intrinsics \
    --disable-doc --disable-extra-programs --disable-stack-protector
  emmake make -j"$JOBS" install
}

build_lame() {
  cd "$SRC/lame"
  emconfigure ./configure --prefix="$INSTALL_DIR" --host=i686-linux \
    --disable-shared --disable-frontend --disable-analyzer-hooks \
    --disable-dependency-tracking --disable-gtktest
  emmake make -j"$JOBS" install
}

build_libvpx() {
  cd "$SRC/libvpx"
  emconfigure ./configure --prefix="$INSTALL_DIR" --target=generic-gnu \
    --disable-install-bins --disable-examples --disable-tools --disable-docs \
    --disable-unit-tests --disable-dependency-tracking \
    --extra-cflags="$CFLAGS" --extra-cxxflags="$CXXFLAGS" \
    --disable-multithread
  emmake make -j"$JOBS" install
  # Fix ffmpeg configure error "libvpx enabled but no supported decoders found"
  emranlib "$INSTALL_DIR/lib/libvpx.a"
}

build_openh264() {
  cd "$SRC/openh264"
  # Plain C/C++ build (no asm), static lib only. OS=linux gives the POSIX code
  # paths; ARCH is left empty so no x86 flags (-m64 etc.) are added.
  # USE_STACK_PROTECTOR=No: Emscripten has no __stack_chk_guard.
  emmake make -j"$JOBS" OS=linux ARCH= USE_ASM=No USE_STACK_PROTECTOR=No BUILDTYPE=Release \
    CC=emcc CXX=em++ AR=emar \
    CFLAGS_OPT="-O3 -msimd128" \
    PREFIX="$INSTALL_DIR" install-static
}

run_step zlib build_zlib
run_step ogg build_ogg
run_step vorbis build_vorbis
run_step theora build_theora
run_step opus build_opus
run_step lame build_lame
run_step libvpx build_libvpx
run_step openh264 build_openh264

# ---------------------------------------------------------------------------
# 4. FFmpeg libraries (flags follow ffmpeg.wasm/build/ffmpeg.sh)
# ---------------------------------------------------------------------------
FFMPEG_CONF_FLAGS=(
  --target-os=none --arch=x86_32 --enable-cross-compile
  --disable-asm --disable-stripping --disable-programs --disable-doc
  --disable-debug --disable-runtime-cpudetect --disable-autodetect
  --nm=emnm --ar=emar --ranlib=emranlib
  --cc=emcc --cxx=em++ --objcc=emcc --dep-cc=emcc
  --extra-cflags="$CFLAGS" --extra-cxxflags="$CXXFLAGS"
  --disable-pthreads --disable-w32threads --disable-os2threads
  --pkg-config-flags=--static
  "${FFMPEG_LGPL_FLAGS[@]}"
)

build_ffmpeg() {
  cd "$SRC/ffmpeg"
  emconfigure ./configure "${FFMPEG_CONF_FLAGS[@]}"
  # Hard license gate: refuse to continue if anything turned GPL/nonfree on.
  grep -q '^#define CONFIG_GPL 0' config.h || die "CONFIG_GPL is enabled"
  grep -q '^#define CONFIG_NONFREE 0' config.h || die "CONFIG_NONFREE is enabled"
  grep -q '^#define CONFIG_LIBX264 0' config.h || die "libx264 is enabled"
  emmake make -j"$JOBS"
}
run_step ffmpeg build_ffmpeg

# ---------------------------------------------------------------------------
# 5. Link ffmpeg-core.{js,wasm} (flags follow ffmpeg.wasm/build/ffmpeg-wasm.sh;
#    -lpostproc dropped because libpostproc is GPL-only, -sUSE_SDL=2 dropped
#    because nothing references SDL). -sSTACK_SIZE=5MB restores the pre-3.1.27
#    Emscripten default: with 3.1.40's 64 KiB stack, libopus encoding (large
#    VLAs) crashes with "memory access out of bounds" — upstream
#    @ffmpeg/core 0.12.6 has exactly this bug.
# ---------------------------------------------------------------------------
FFMPEG_LIBS=(
  -lopenh264 -lvpx -lmp3lame -logg -ltheora -lvorbis -lvorbisenc -lvorbisfile
  -lopus -lz
)

link_core() {
  local W="$SRC/ffmpeg.wasm"
  cd "$SRC/ffmpeg"
  mkdir -p "$OUT/esm"
  # shellcheck disable=SC2086
  emcc \
    -I. -I"$W/src/fftools" -I"$INSTALL_DIR/include" -L"$INSTALL_DIR/lib" \
    -Llibavcodec -Llibavdevice -Llibavfilter -Llibavformat -Llibavutil \
    -Llibswresample -Llibswscale \
    -lavcodec -lavdevice -lavfilter -lavformat -lavutil -lswresample -lswscale \
    -Wno-deprecated-declarations \
    $LDFLAGS \
    -sWASM_BIGINT -sMODULARIZE \
    -sINITIAL_MEMORY=32MB -sALLOW_MEMORY_GROWTH \
    -sSTACK_SIZE=5MB \
    -sEXPORT_NAME=createFFmpegCore \
    -sEXPORTED_FUNCTIONS="$(node "$W/src/bind/ffmpeg/export.js")" \
    -sEXPORTED_RUNTIME_METHODS="$(node "$W/src/bind/ffmpeg/export-runtime.js")" \
    -lworkerfs.js \
    --pre-js "$W/src/bind/ffmpeg/bind.js" \
    "$W/src/fftools/cmdutils.c" "$W/src/fftools/ffmpeg.c" \
    "$W/src/fftools/ffmpeg_filter.c" "$W/src/fftools/ffmpeg_hw.c" \
    "$W/src/fftools/ffmpeg_mux.c" "$W/src/fftools/ffmpeg_opt.c" \
    "$W/src/fftools/opt_common.c" \
    "${FFMPEG_LIBS[@]}" \
    -sEXPORT_ES6 \
    -o "$OUT/esm/ffmpeg-core.js"
}
rm -f "$STAMPS/link"
run_step link link_core

# ---------------------------------------------------------------------------
# 6. Verify license + size, install artifacts
# ---------------------------------------------------------------------------
WASM="$OUT/esm/ffmpeg-core.wasm"
CONFIG_LINE="$(strings "$WASM" | grep -m1 -- '--target-os=none' || true)"
[[ -n "$CONFIG_LINE" ]] || die "could not find embedded configure string"
if grep -Eq -- '--enable-(gpl|nonfree|libx264|libx265|libfdk)' <<<"$CONFIG_LINE"; then
  die "embedded configure string contains GPL/nonfree flags: $CONFIG_LINE"
fi
SIZE=$(stat -c %s "$WASM")
LIMIT=$((25 * 1024 * 1024))
log "ffmpeg-core.wasm: $SIZE bytes (limit $LIMIT)"
(( SIZE < LIMIT )) || die "wasm exceeds Cloudflare 25 MiB per-asset limit"

if [[ "$INSTALL_ARTIFACTS" == 1 ]]; then
  mkdir -p "$DEST_DIR"
  cp "$OUT/esm/ffmpeg-core.js" "$OUT/esm/ffmpeg-core.wasm" "$DEST_DIR/"
  # License texts (FFmpeg LGPL-2.1 + every statically linked component).
  T="$DEST_DIR/third-party-licenses"
  E="$EMSDK/upstream/emscripten"
  mkdir -p "$T"
  cp "$SRC/ffmpeg/COPYING.LGPLv2.1"   "$DEST_DIR/LICENSE"
  cp "$SRC/openh264/LICENSE"          "$T/openh264-BSD-2-Clause.txt"
  cp "$SRC/lame/COPYING"              "$T/lame-LGPL-2.0-or-later.txt"
  cp "$SRC/lame/LICENSE"              "$T/lame-README-LICENSE.txt"
  cp "$SRC/ogg/COPYING"               "$T/libogg-BSD-3-Clause.txt"
  cp "$SRC/vorbis/COPYING"            "$T/libvorbis-BSD-3-Clause.txt"
  cp "$SRC/opus/COPYING"              "$T/opus-BSD-3-Clause.txt"
  cp "$SRC/theora/COPYING"            "$T/libtheora-BSD-3-Clause.txt"
  cp "$SRC/theora/LICENSE"            "$T/libtheora-On2-patent-statement.txt"
  cp "$SRC/libvpx/LICENSE"            "$T/libvpx-BSD-3-Clause.txt"
  cp "$SRC/libvpx/PATENTS"            "$T/libvpx-PATENTS.txt"
  cp "$SRC/zlib/LICENSE"              "$T/zlib-Zlib.txt"
  cp "$SRC/ffmpeg.wasm/LICENSE"       "$T/ffmpeg.wasm-MIT.txt"
  cp "$E/LICENSE"                     "$T/emscripten-MIT-NCSA.txt"
  cp "$E/system/lib/libc/musl/COPYRIGHT" "$T/musl-libc-MIT.txt"
  cp "$E/system/lib/libcxx/LICENSE.TXT"  "$T/libcxx-Apache-2.0-WITH-LLVM-exception.txt"
  (cd "$DEST_DIR" && sha256sum ffmpeg-core.js ffmpeg-core.wasm > SHA256SUMS)
  log "Installed into $DEST_DIR"
  cat "$DEST_DIR/SHA256SUMS"
fi
log "Done. Embedded configuration:"
echo "$CONFIG_LINE"
