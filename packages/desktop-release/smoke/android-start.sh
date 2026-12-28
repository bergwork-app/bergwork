#!/usr/bin/env bash
# Start-Test Android (Plan C3) im laufenden Emulator (headless, docs/bergwork/ANDROID.md): APK installieren, App
# starten, Hauptfenster abwarten; mit PDF zusätzlich „Öffnen mit“ (ACTION_VIEW über die Mediendatenbank, wie aus der
# Dateien-App) und prüfen, dass der Dateiname in der App erscheint. Bildschirmfotos in <ausgabe>/.
#
#   packages/desktop-release/smoke/android-start.sh <app.apk> <paket> <ausgabe> [test.pdf]
#
# Braucht adb im PATH (. ~/Workspace/finish-fernwork/env.sh) und genau ein Gerät/Emulator. Exit 0 = grün.
set -euo pipefail
apk=$(readlink -f "$1"); pkg=$2; pdf=${4:-}
mkdir -p "$3"; out=$(readlink -f "$3")
say() { echo "$*" | tee -a "$out/ergebnis.txt"; }
fail() { say "✗ $*"; exit 1; }
shot() { adb exec-out screencap -p > "$out/$1.png"; }
# Ein frisch gebooteter Emulator zeigt gern „System UI isn't responding“; der Dialog verdeckt die App und den
# Bedienungsbaum. Er wird mit „Wait“ geschlossen – das ist ein Zustand des Emulators, kein Befund der App.
ui_has() {
  adb shell uiautomator dump /sdcard/ui.xml >/dev/null 2>&1
  local xml; xml=$(adb shell cat /sdcard/ui.xml 2>/dev/null)
  if grep -q "isn't responding\|reagiert nicht" <<<"$xml"; then
    local b; b=$(grep -o 'text="Wait"[^>]*bounds="\[[0-9]*,[0-9]*\]\[[0-9]*,[0-9]*\]"' <<<"$xml" | grep -o '\[[0-9]*,[0-9]*\]\[[0-9]*,[0-9]*\]' | tr '[],' '   ')
    if [ -n "$b" ]; then set -- "$1" $b; adb shell input tap $(( ($2 + $4) / 2 )) $(( ($3 + $5) / 2 )); say "(Emulator-Dialog „isn't responding“ mit Wait geschlossen)"; fi
    return 1
  fi
  grep -q "$1" <<<"$xml"
}
resumed() { adb shell dumpsys activity activities | grep -E "topResumedActivity|mResumedActivity" | grep -q "$pkg"; }

: > "$out/ergebnis.txt"
adb wait-for-device
until [ "$(adb shell getprop sys.boot_completed | tr -d '\r')" = 1 ]; do sleep 2; done
t0=$(date +%s)
adb install -r "$apk" >/dev/null || fail "Installation fehlgeschlagen"
say "installiert in $(( $(date +%s) - t0 ))s: $(basename "$apk")"
adb shell am force-stop "$pkg"
adb logcat -c
t1=$(date +%s)
adb shell monkey -p "$pkg" -c android.intent.category.LAUNCHER 1 >/dev/null 2>&1
for _ in $(seq 60); do resumed && break; sleep 1; done
resumed || fail "App nicht im Vordergrund nach 60 s"
sleep 8
shot start
adb shell pidof "$pkg" >/dev/null || fail "App beendet sich nach dem Start"
adb logcat -d | grep -E "FATAL EXCEPTION|AndroidRuntime: " | grep -A5 "$pkg" > "$out/absturz.txt" || true
[ -s "$out/absturz.txt" ] && fail "Absturz im Log ($out/absturz.txt)"
say "App läuft nach $(( $(date +%s) - t1 ))s, Bild start.png"

if [ -n "$pdf" ]; then
  name="smoke-$(date +%s).pdf"
  adb push "$pdf" "/sdcard/Download/$name" >/dev/null
  adb shell content call --method scan_volume --uri content://media --arg external_primary >/dev/null 2>&1 || true
  id=""
  for _ in $(seq 20); do
    id=$(adb shell content query --uri content://media/external/file --projection _id --where "_display_name=\'$name\'" | sed -n 's/.*_id=\([0-9]*\).*/\1/p' | head -1)
    [ -n "$id" ] && break; sleep 1
  done
  [ -n "$id" ] || fail "PDF nicht in der Mediendatenbank"
  adb shell am start -a android.intent.action.VIEW -t application/pdf -d "content://media/external/file/$id" \
    --grant-read-uri-permission -n "$pkg/.MainActivity" >/dev/null
  base=${name%.pdf}
  ok=""
  for _ in $(seq 40); do if ui_has "$base"; then ok=1; break; fi; sleep 1; done
  shot geoeffnet
  [ -n "$ok" ] || fail "„Öffnen mit“: $name erscheint nicht in der App (Bild geoeffnet.png)"
  say "„Öffnen mit“: $name geöffnet, Bild geoeffnet.png"
fi
say "✓ Android-Start-Test grün"
