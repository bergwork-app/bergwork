#!/bin/bash
# Makes the files of tests/e2e/own-files.spec.ts: one drawn picture in several color spaces and formats, each with the
# reference and the unconverted pixels. Nothing here uses the editor's own code, or the test would check itself:
# ImageMagick with Little CMS, Ghostscript's ICC profiles, libavif and Pillow.
# Not made, so the test reports them as skipped: eci.tif (no ECI profile comes with these packages; put one at
# $ECI_ICC) and chicken.heic (needs a real camera file under a free license).
# Usage: bash tests/qa-tools/make_own_files.sh [folder, default /tmp/owntest]
set -euo pipefail
out=${1:-/tmp/owntest}; icc=${GS_ICC:-/usr/share/ghostscript/iccprofiles}; w=$(mktemp -d); trap 'rm -rf "$w"' EXIT
mkdir -p "$out"; cd "$out"
# Soft areas, fine texture and edges in 16 bits; strong colors, or a file read without its profile would pass (below).
magick -seed 7 -size 640x420 plasma:'#c08060-#607890' -blur 0x3 -depth 16 \
  \( -size 640x420 gradient:'#d0c8b0-#505860' \) -compose blend -define compose:args=55 -composite \
  -fill '#a85848' -draw 'circle 180,200 180,130' -fill '#5c8a60' -draw 'roundrectangle 330,90 520,260 18,18' \
  -fill none -stroke '#e8e0d0' -strokewidth 3 -draw 'line 20,390 620,300' -modulate 100,320 -alpha off -strip "$w/base.png"
srgb=(-profile "$icc/srgb.icc"); to=(-intent Relative -black-point-compensation -profile)
magick "$w/base.png" -depth 8 -strip PNG24:ref-srgb.png
convert_to() { magick "$w/base.png" "${srgb[@]}" "${to[@]}" "$1" "${@:2}"; }
raw() { magick "$1" -strip -depth 8 PNG24:"$2"; }
convert_to "$icc/a98.icc" -depth 8 PNG24:adobe.png
convert_to "$icc/a98.icc" -depth 8 -sampling-factor 4:4:4 -quality 95 adobe.jpg
convert_to "$icc/a98.icc" -depth 8 -define webp:lossless=true adobe.webp
raw adobe.png raw-adobe.png
convert_to "$icc/rommrgb.icc" -depth 16 -compress lzw prophoto16.tif
raw prophoto16.tif raw-prophoto16.png
if [ -n "${ECI_ICC:-}" ]; then convert_to "$ECI_ICC" -depth 8 -compress lzw eci.tif; raw eci.tif raw-eci.png; fi
convert_to "$icc/default_cmyk.icc" -depth 8 -compress lzw cmyk.tif
convert_to "$icc/default_cmyk.icc" -depth 8 -sampling-factor 4:4:4 -quality 95 cmyk.jpg
magick cmyk.tif +profile icc -colorspace sRGB -strip -depth 8 PNG24:raw-cmyk.png
# The rest is sRGB; another decoder makes the reference.
avifenc -q 90 -y 444 ref-srgb.png example.avif > /dev/null
avifdec -d 8 example.avif avif-ref.png > /dev/null
python3 - <<'PY'
from PIL import Image
base = Image.open('ref-srgb.png').convert('RGB')
picture = base.convert('RGBA'); picture.putalpha(Image.linear_gradient('L').resize(base.size).point(lambda v: min(255, v * 2)))
picture.save('android.webp', quality=90, method=6)
Image.open('android.webp').convert('RGBA').save('android-ref.png')
base.quantize(128).save('pal.gif')
Image.open('pal.gif').convert('RGB').save('pal-ref.png')
PY
# The test must notice an ignored profile: the unconverted pixels have to miss the reference by more than its limits.
far() { d=$(magick compare -metric MAE "$1" ref-srgb.png null: 2>&1 | sed 's/.*(//; s/)//' || true)
  awk -v d="$d" -v m="$2" -v f="$1" 'BEGIN { exit !(d * 255 > m) }' || { echo "$1 is too close to the reference" >&2; exit 1; }; }
far raw-adobe.png 6; far raw-prophoto16.png 3; far raw-cmyk.png 14
ls "$out"
