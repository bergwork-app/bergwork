# LGPL ffmpeg.wasm core (Fernwork)

`ffmpeg-core.js` + `ffmpeg-core.wasm` in this directory are a drop-in
replacement for `@ffmpeg/core@0.12.6` (ESM build, single-thread). The
`@ffmpeg/ffmpeg@0.12.10` wrapper (MIT) loads them via
`ffmpeg.load({ coreURL, wasmURL })`. The JS/wasm interface is unchanged: the
same `createFFmpegCore` ESM default export and the same bindings
(`exec`, `setLogger`, `setTimeout`, `setProgress`, `reset`, `FS`, ...) from
ffmpeg.wasm's `src/bind/ffmpeg/bind.js`.

Unlike the upstream npm core, which is built with `--enable-gpl` plus x264,
x265, libass, and others, this build is **LGPL-2.1-or-later only**. FFmpeg's
own configure summary for this build reads `License: LGPL version 2.1 or later`
(`CONFIG_GPL 0`, `CONFIG_NONFREE 0`, `CONFIG_VERSION3 0`).

| File | Size | SHA-256 |
| --- | --- | --- |
| `ffmpeg-core.js` | 113,529 B | see `SHA256SUMS` |
| `ffmpeg-core.wasm` | 22,417,601 B (21.38 MiB, under Cloudflare's 25 MiB per-asset limit) | see `SHA256SUMS` |

## Licensing

- **FFmpeg**: LGPL-2.1-or-later. Full text: [`LICENSE`](LICENSE).
- The statically linked components, with license texts in
  [`third-party-licenses/`](third-party-licenses/):

| Component | Version | License |
| --- | --- | --- |
| FFmpeg | 5.1.6 | LGPL-2.1-or-later |
| OpenH264 (Cisco) | 2.6.0 | BSD-2-Clause |
| LAME (libmp3lame) | 3.100 | LGPL-2.0-or-later (GNU Library GPL v2) |
| libvpx | 1.15.2 | BSD-3-Clause, plus Google patent grant (`libvpx-PATENTS.txt`) |
| libogg | 1.3.5 | BSD-3-Clause |
| libvorbis | 1.3.7 | BSD-3-Clause |
| libopus | 1.3.1 | BSD-3-Clause |
| libtheora | 1.1.1 | BSD-3-Clause, plus On2 patent statement |
| zlib | 1.3.1 | Zlib |
| ffmpeg.wasm bindings (`src/bind`, `src/fftools` patches) | v0.12.10 | MIT (fftools itself is FFmpeg LGPL code) |
| Emscripten runtime / musl libc / libc++, libc++abi, compiler-rt | 3.1.40 | MIT/NCSA, MIT, Apache-2.0 WITH LLVM-exception |

LGPL notes:

- **Replaceability.** The wasm is a separate file that the MIT wrapper loads at
  runtime by URL. A user can rebuild it with `scripts/build-ffmpeg-lgpl.sh`
  (optionally with modified FFmpeg/LAME sources) and substitute their own
  `ffmpeg-core.wasm`/`.js`.
- **Corresponding source.** `scripts/build-ffmpeg-lgpl.sh` pins every input by
  SHA-256 (tarballs) or git commit (see below). No source files are modified;
  all changes are build flags. The only "patch" is a `sed` that removes the
  GCC-only `-mno-ieee-fp` flag from libvorbis' `configure`, exactly as upstream
  ffmpeg.wasm does.
- **Patents (H.264 / OpenH264).** Cisco's royalty-free MPEG LA H.264 patent
  coverage applies **only to the binaries Cisco builds and distributes**. This
  core compiles OpenH264 from source to wasm, so that patent license does not
  cover it. The copyright license (BSD-2) is unaffected. Whether H.264 patent
  licensing matters for Fernwork's use is a legal and business question to
  settle separately. Encoding H.264 via the browser's WebCodecs avoids the
  issue for that path. AAC, AC-3, and MP3 encoders are included as before; MP3
  patents have expired.

## Pinned inputs

| Input | Source | Pin |
| --- | --- | --- |
| emsdk / Emscripten | https://github.com/emscripten-core/emsdk | `3.1.40` (emcc 3.1.40, `5c27e79dd0a9c4e27ef2326841698cdd4f6b5784`), the version pinned by ffmpeg.wasm v0.12.10's Dockerfile (`emscripten/emsdk:3.1.40`) |
| ffmpeg.wasm | https://github.com/ffmpegwasm/ffmpeg.wasm tag `v0.12.10` | commit `c3a763857c5e615ae8674715ad5e4f63ff469e9d` (release of @ffmpeg/ffmpeg 0.12.10 + @ffmpeg/core 0.12.6) |
| FFmpeg | https://ffmpeg.org/releases/ffmpeg-5.1.6.tar.xz | sha256 `f4fa066278f7a47feab316fef905f4db0d5e9b589451949740f83972b30901bd` (GPG signature by the FFmpeg release key `FCF986EA15E6E293A5644F10B4322F04D67658D8` verified) |
| OpenH264 | https://github.com/cisco/openh264 tag `v2.6.0` | commit `652bdb7719f30b52b08e506645a7322ff1b2cc6f` |
| libvpx | https://github.com/webmproject/libvpx tag `v1.15.2` | commit `d168454ecd099805c675d4a98c66f4891373302a` |
| LAME | https://downloads.sourceforge.net/project/lame/lame/3.100/lame-3.100.tar.gz | sha256 `ddfe36cab873794038ae2c1210557ad34857a4b6bdc515785d1da9e175b1da1e` |
| libogg | https://downloads.xiph.org/releases/ogg/libogg-1.3.5.tar.xz | sha256 `c4d91be36fc8e54deae7575241e03f4211eb102afb3fc0775fbbc1b740016705` |
| libvorbis | https://downloads.xiph.org/releases/vorbis/libvorbis-1.3.7.tar.xz | sha256 `b33cc4934322bcbf6efcbacf49e3ca01aadbea4114ec9589d1b1e9d20f72954b` |
| libopus | https://downloads.xiph.org/releases/opus/opus-1.3.1.tar.gz | sha256 `65b58e1e25b2a114157014736a3d9dfeaad8d41be1c8179866f144a2fb44ff9d` |
| libtheora | https://downloads.xiph.org/releases/theora/libtheora-1.1.1.tar.bz2 | sha256 `b6ae1ee2fa3d42ac489287d3ec34c5885730b1296f0801ae577a35193d3affbc` |
| zlib | https://zlib.net/fossils/zlib-1.3.1.tar.gz | sha256 `9a93b2b7dfdac77ceba5a558a580e74667dd6fede4585b91eefb60f03b72df23` |

Deviations from upstream ffmpeg.wasm v0.12.10. Its dependency repos under
`github.com/ffmpegwasm/*` are byte-identical mirrors of the official tags; this
build uses the official sources directly.

- **FFmpeg 5.1.4 → 5.1.6**: same branch, security fixes only.
- **Library updates for security fixes**: zlib 1.2.11 → 1.3.1, libogg
  1.3.4 → 1.3.5, libvorbis 1.3.3 → 1.3.7, libvpx 1.13.1 → 1.15.2.
- **LAME**: the 3.100 release tarball, not the ffmpegwasm/lame `master`
  snapshot.
- **Removed**: x264, x265, libwebp, freetype, fribidi, harfbuzz, libass, zimg,
  and libpostproc (GPL-only). `-sUSE_SDL=2` dropped (unused).
- **Added**: OpenH264 (encoder only, `--disable-decoder=libopenh264`). FFmpeg's
  native h264 decoder does all decoding, and OpenH264's decoder needs real
  threads (`sem_timedwait`). Built with `USE_ASM=No USE_STACK_PROTECTOR=No`.
- **Stack size**: `-sSTACK_SIZE=5MB` at link time. With Emscripten 3.1.40's
  64 KiB default stack, libopus encoding crashes with
  `RuntimeError: memory access out of bounds`; upstream `@ffmpeg/core@0.12.6`
  has exactly this bug (`.opus` / WebM audio output fails).

## FFmpeg configure line

This line is also embedded in the wasm; check with
`strings ffmpeg-core.wasm | grep -- --target-os`. `$PREFIX` is the build
prefix, and the absolute build path appears in the embedded string.

```
--target-os=none --arch=x86_32 --enable-cross-compile --disable-asm
--disable-stripping --disable-programs --disable-doc --disable-debug
--disable-runtime-cpudetect --disable-autodetect --nm=emnm --ar=emar
--ranlib=emranlib --cc=emcc --cxx=em++ --objcc=emcc --dep-cc=emcc
--extra-cflags='-I$PREFIX/include -O3 -msimd128'
--extra-cxxflags='-I$PREFIX/include -O3 -msimd128'
--disable-pthreads --disable-w32threads --disable-os2threads
--pkg-config-flags=--static
--enable-libopenh264 --disable-decoder=libopenh264
--enable-libvpx --enable-libmp3lame --enable-libtheora --enable-libvorbis
--enable-libopus --enable-zlib
```

All other native components stay at FFmpeg's defaults: 480 decoders, 180
encoders, 173 muxers, 334 demuxers, 426 filters, and the `lavfi` input device.
Like the upstream `make prd` build, the core uses wasm SIMD (`-msimd128`), so
it needs Chrome 91+, Firefox 89+, or Safari 16.4+.

## Rebuilding

Requirements: Linux, bash, git, curl, tar, make, cmake, python3, pkg-config,
perl, binutils (`strings`), about 6 GB of free disk space, and network access.
You don't need Docker or root. The script installs emsdk itself. Autotools
aren't needed because the xiph and LAME release tarballs ship generated
`configure` scripts.

```sh
BUILD_ROOT=/path/to/scratch scripts/build-ffmpeg-lgpl.sh
# CLEAN=1 to start from scratch, INSTALL_ARTIFACTS=0 to skip copying into vendor/
```

The script:

1. Installs and activates emsdk 3.1.40.
2. Downloads and verifies all sources.
3. Builds zlib, ogg, vorbis, theora, opus, lame, libvpx, and openh264 into
   `$BUILD_ROOT/prefix`.
4. Configures FFmpeg and fails if `CONFIG_GPL`, `CONFIG_NONFREE`, or
   `CONFIG_LIBX264` is set.
5. Links `ffmpeg-core.{js,wasm}` with ffmpeg.wasm's bindings (flags follow
   `build/ffmpeg-wasm.sh`, ESM variant).
6. Re-checks the embedded configure string and the 25 MiB limit.
7. Copies the artifacts, license texts, and `SHA256SUMS` here.

Steps are resumable; stamps live in `$BUILD_ROOT/stamps`. A full build takes
about 15–20 minutes on 8 cores. Output is not guaranteed to be bit-identical
across machines, because the embedded configure string contains the absolute
build path.

## Verification

`test/e2e/ffmpeg-lgpl-core.spec.ts` (Playwright, Chromium) loads this core
through the real `@ffmpeg/ffmpeg@0.12.10` wrapper from jsDelivr, the same way
`tools/js/converters.js` does. It generates inputs with lavfi
(`testsrc2`/`sine`) and runs the argument shapes Fernwork uses:

- libopenh264 `-b:v` encoding (mp4/mkv)
- WebM (default VP9+Opus via `-crf`, and explicit VP8)
- OGV (Theora+Vorbis) and AVI
- GIF (plain, and palettegen/paletteuse)
- trim + `-c copy` remux
- `-vn` audio extraction
- WAV → MP3, OGG, Opus, WebM audio, M4A/AAC, FLAC, ALAC, AC3, AIFF
- `-af loudnorm` with `-ar`/`-ac`

It then decodes every output completely to check the codec.

```sh
npx playwright test test/e2e/ffmpeg-lgpl-core.spec.ts --project=chromium
```
