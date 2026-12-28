#!/usr/bin/env bash
# Start-Test Linux (Plan C1): ein gebautes Paket startet und zeigt sein Hauptfenster – in einem virtuellen Display
# (Xvfb, eigener D-Bus, frisches HOME), nie auf dem echten Bildschirm. Beweis: Fenster mit dem erwarteten Titel,
# Prozess lebt noch, Bildschirmfoto mit Inhalt (mehr als 50 Farben, nicht nur Hintergrund und Mauszeiger).
#
#   packages/desktop-release/smoke/linux-start.sh <paket.AppImage|paket.deb> <titel-regex> [ausgabeordner] [sekunden]
#
# AppImage: läuft ohne FUSE (APPIMAGE_EXTRACT_AND_RUN). .deb: wird entpackt (ar + bsdtar) und das Programm aus usr/bin
# gestartet; geprüft werden dazu .desktop-Datei und Symbol im Paket. Ergebnis: <ausgabe>/start.png, start.log; Exit 0 = grün.
set -euo pipefail
pkg=$(readlink -f "$1"); title=$2; limit=${4:-90}
mkdir -p "${3:-./smoke-out}"; out=$(readlink -f "${3:-./smoke-out}")
# auf der Platte: /tmp liegt im Arbeitsspeicher; das AppImage packt sich in $work aus und verschwindet mit ihm
work=$(mktemp -d "${TMPDIR:-/var/tmp}/bw-smoke-XXXXXX")
# Aufräumen darf das Ergebnis nicht ändern: Dienste der eigenen D-Bus-Sitzung (gvfsd) legen beim Beenden manchmal noch
# Ordner in $work an (rm meldete „Ist ein Verzeichnis“, Exit 1 nach grünem Test; Image 0.1.3, 22.12.2026)
trap 'rm -rf "$work" 2>/dev/null || { sleep 2; rm -rf "$work"; } || true' EXIT
mkdir -p "$work/home"
case "$pkg" in
  *.AppImage)
    cp "$pkg" "$work/app.AppImage"; chmod +x "$work/app.AppImage"
    cmd=("$work/app.AppImage") ;;
  *.deb)
    (cd "$work" && ar x "$pkg" && mkdir root && bsdtar -xf data.tar.* -C root)
    bin=$(find "$work/root/usr/bin" -maxdepth 1 -type f -perm -u+x | head -1)
    [ -n "$bin" ] || { echo "✗ kein Programm in usr/bin des .deb"; exit 1; }
    desktop=$(find "$work/root/usr/share/applications" -name '*.desktop' | head -1)
    [ -n "$desktop" ] || { echo "✗ keine .desktop-Datei im .deb"; exit 1; }
    find "$work/root/usr/share/icons" -name '*.png' | grep -q . || { echo "✗ kein Symbol im .deb"; exit 1; }
    echo "deb: $(basename "$bin"), $(basename "$desktop"): $(grep -m1 '^MimeType=' "$desktop" || echo 'ohne MimeType')"
    cmd=("$bin") ;;
  *) echo "✗ unbekanntes Paket: $pkg"; exit 2 ;;
esac

cat > "$work/inner.sh" <<'INNER'
#!/usr/bin/env bash
set -u
# Bildschirmfoto des ganzen virtuellen Displays (ffmpeg gibt es auf allen Rechnern, ImageMagick nicht)
shot() { ffmpeg -loglevel error -y -f x11grab -video_size 1440x900 -i "$DISPLAY" -frames:v 1 "$1"; }
"$@" > "$OUT/start.log" 2>&1 &
pid=$!
start=$(date +%s)
while :; do
  if ! kill -0 $pid 2>/dev/null; then echo "✗ Programm beendet sich (Log: $OUT/start.log)"; tail -20 "$OUT/start.log"; exit 1; fi
  win=$(xdotool search --onlyvisible --name "$TITLE" 2>/dev/null | head -1 || true)
  if [ -n "$win" ]; then break; fi
  if [ $(( $(date +%s) - start )) -ge "$LIMIT" ]; then echo "✗ kein Fenster „$TITLE“ nach ${LIMIT}s"; shot "$OUT/start.png" || true; kill $pid; exit 1; fi
  sleep 1
done
echo "Fenster nach $(( $(date +%s) - start ))s: $(xdotool getwindowname "$win")"
sleep "${SETTLE:-10}"
shot "$OUT/start.png"
colors=$(ffmpeg -loglevel error -i "$OUT/start.png" -f rawvideo -pix_fmt rgb24 - | python3 -c 'import sys; d=sys.stdin.buffer.read(); print(len({d[i:i+3] for i in range(0, len(d), 3)}))')
kill -0 $pid 2>/dev/null || { echo "✗ Programm nach dem Fenster beendet"; exit 1; }
kill $pid; wait $pid 2>/dev/null
echo "Bildschirmfoto: $OUT/start.png ($colors Farben)"
[ "$colors" -gt 50 ] || { echo "✗ Fenster leer (nur $colors Farben)"; exit 1; }
echo "✓ Start-Test grün"
INNER
chmod +x "$work/inner.sh"
env -u WAYLAND_DISPLAY -u DISPLAY HOME="$work/home" XDG_CONFIG_HOME="$work/home/.config" XDG_DATA_HOME="$work/home/.local/share" \
  XDG_CACHE_HOME="$work/home/.cache" XDG_RUNTIME_DIR="$work" TMPDIR="$work" GDK_BACKEND=x11 APPIMAGE_EXTRACT_AND_RUN=1 \
  WEBKIT_DISABLE_DMABUF_RENDERER=1 WEBKIT_DISABLE_COMPOSITING_MODE=1 OUT="$out" TITLE="$title" LIMIT="$limit" \
  xvfb-run -a -s "-screen 0 1440x900x24" dbus-run-session -- "$work/inner.sh" "${cmd[@]}"
