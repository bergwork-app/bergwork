#!/bin/bash
# Agent verbindet die App selbst, am fertigen AppImage (0.1.99, Rückmeldung 22.12.2026): der Eintrag bei Codex muss auf die
# AppImage-Datei zeigen, nicht auf den Einhängepunkt (/tmp/.mount_…), und der eingetragene Befehl muss antworten.
#   appimage-mcp.sh <AppImage> <Ergebnisordner> [<Servername, Standard bergwork-projects>]
# Nur mit eigenem HOME, eigener D-Bus-Sitzung, eigenem Schlüsselbund, eigenem Port und Xvfb: die echte App, der echte
# Schlüsselbund und echte Assistenten bleiben unberührt. Angesprochen wird nur Codex (`claude` läge in /usr/bin).
# Projects fragt nach („Erlauben“, Tab Tab Enter aus dem Text heraus); PDF und Image tragen ohne Rückfrage ein.
set -u
APPIMAGE_DATEI=$(readlink -f "${1:?AppImage}"); OUT=${2:?Ergebnisordner}; NAME=${3:-bergwork-projects}
if [ -z "${BW_INNEN:-}" ]; then
  mkdir -p "$OUT"; OUT=$(readlink -f "$OUT"); H=$(mktemp -d "${TMPDIR:-/tmp}/bw-agent-linux.XXXXXX")
  mkdir -p "$H/heim/.codex" "$H/run" "$H/daten"; chmod 700 "$H/run"
  exec env -i PATH=/usr/local/bin:/usr/bin:/bin LANG=de_DE.UTF-8 HOME="$H/heim" XDG_CONFIG_HOME="$H/heim/.config" XDG_DATA_HOME="$H/heim/.local/share" \
    XDG_CACHE_HOME="$H/heim/.cache" XDG_RUNTIME_DIR="$H/run" BERGWORK_DATA_DIR="$H/daten" GDK_BACKEND=x11 LIBGL_ALWAYS_SOFTWARE=1 \
    WEBKIT_DISABLE_DMABUF_RENDERER=1 BW_INNEN="$H" xvfb-run -a -s "-screen 0 1280x860x24" dbus-run-session -- bash "$0" "$APPIMAGE_DATEI" "$OUT" "$NAME"
fi
H=$BW_INNEN; C=$HOME/.codex/config.toml; L=$OUT/lauf.log; : > "$L"; rot=0
sag() { if [ "$1" = 0 ]; then echo "OK   $2"; else echo "FAIL $2"; rot=1; fi | tee -a "$L"; [ "$1" = 0 ] || rot=1; }
# nur Prozesse dieses Laufs beenden: erkannt an BW_INNEN in ihrer Umgebung, nie am Namen (die echte App kann laufen)
eigene() { local d p; for d in /proc/[0-9]*; do p=${d#/proc/}; [ "$p" = $$ ] || [ "$p" = "$PPID" ] || { [ -r "$d/environ" ] && grep -aqE 'bergwork|AppRun|WebKit|gnome-keyring|xdg-' "$d/cmdline" 2>/dev/null && { tr '\0' '\n' < "$d/environ"; } 2>/dev/null | grep -qx "BW_INNEN=$H" && ! grep -aq 'appimage-mcp.sh' "$d/cmdline" && echo "$p"; }; done; }
bild() { command -v ffmpeg >/dev/null && ffmpeg -loglevel error -y -f x11grab -video_size 1280x860 -i "$DISPLAY" -frames:v 1 "$OUT/$1.png" </dev/null; }
ende() { local p; for p in $(eigene); do kill -TERM "$p" 2>/dev/null; done; sleep 1; for p in $(eigene); do kill -KILL "$p" 2>/dev/null; done; cp "$H/daten/app.log" "$OUT/" 2>/dev/null; # xdg-document-portal hängt $XDG_RUNTIME_DIR/doc ein: erst aushängen, dann löschen, nie über Dateisystemgrenzen
  grep " $H/" /proc/mounts | cut -d' ' -f2 | while read -r m; do fusermount3 -uz "$m" 2>/dev/null; done; rm -rf --one-file-system "$H"; }
trap ende EXIT
printf 'test' | gnome-keyring-daemon --unlock --components=secrets >/dev/null 2>&1
printf '# eigene Einstellungen\nmodel = "gpt-5"\n\n[mcp_servers.andere]\ncommand = "/opt/andere"\n' > "$C"; vor=$(sha256sum < "$C")
printf '{"enabled":false,"port":47931}' > "$H/daten/api.json"
j() { python3 -c "import json,sys;d=json.load(sys.stdin);print($1)" 2>/dev/null; }

s=$(timeout 60 "$APPIMAGE_DATEI" --mcp-status --json 2>"$OUT/status.err"); rc=$?
p=$(echo "$s" | j 'd["program"]'); v=$(echo "$s" | j 'd["v"]')
[ $rc = 0 ] && [ "$v" = 1 ] && [ "$p" = "$APPIMAGE_DATEI" ]; sag $? "--mcp-status --json: Code $rc, v=$v, Programm $p"

timeout 170 "$APPIMAGE_DATEI" --mcp-install codex --json > "$OUT/install.json" 2>"$OUT/install.err" & ruf=$!
if [ "$NAME" = bergwork-projects ]; then
  w=""; for i in $(seq 1 60); do w=$(xdotool search --onlyvisible --name 'berg:work Projects' 2>/dev/null | tail -1); [ -n "$w" ] && ls "$H"/daten/agent-requests/*.taken >/dev/null 2>&1 && break; sleep 1; done
  ls "$H"/daten/agent-requests/*.taken >/dev/null 2>&1; sag $? "die geweckte App hat die Anfrage abgeholt (Fenster ${w:-fehlt})"
  sleep 3; bild 1-rueckfrage
  cmp -s <(sha256sum < "$C") <(echo "$vor"); sag $? "vor der Antwort: config.toml unverändert"
  [ -n "$w" ] && { xdotool windowfocus --sync "$w"; sleep 0.5; xdotool key Tab; sleep 0.3; xdotool key Tab; sleep 0.3; bild 2-vor-enter; xdotool key Return; }
fi
wait $ruf; rc=$?
b=$(python3 - "$C" "$NAME" <<'PY'
import sys, tomllib
e = tomllib.load(open(sys.argv[1], 'rb')).get('mcp_servers', {}).get(sys.argv[2], {})
print(e.get('command', ''), *e.get('args', []), sep='\t')
PY
)
bef=$(echo "$b" | cut -f1); arg=$(echo "$b" | cut -f2)
[ $rc = 0 ] && [ "$bef" = "$APPIMAGE_DATEI" ] && [ "$arg" = --mcp-stdio ]; sag $? "--mcp-install codex: Code $rc, Eintrag zeigt auf die AppImage-Datei (nicht /tmp/.mount_…): $bef $arg"
grep -q '/opt/andere' "$C"; sag $? "vorhandene Einträge bleiben"
# der eingetragene Befehl antwortet: initialize und tools/list über stdio
if [ -x "$bef" ]; then
  n=$(BERGWORK_CLIENT_NAME=Codex python3 - "$bef" 2>>"$OUT/stdio.err" <<'PY'
import json, select, subprocess, sys, time
p = subprocess.Popen([sys.argv[1], '--mcp-stdio'], stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=sys.stderr, text=True, bufsize=1)
def frag(i, methode, **params):
    p.stdin.write(json.dumps({'jsonrpc': '2.0', 'id': i, 'method': methode, 'params': params}) + '\n'); p.stdin.flush()
    ende = time.time() + 40
    while time.time() < ende and select.select([p.stdout], [], [], ende - time.time())[0]:
        z = p.stdout.readline()
        if not z: break
        try: d = json.loads(z)
        except ValueError: continue
        if d.get('id') == i: return d
    return {}
frag(1, 'initialize', protocolVersion='2025-06-18', capabilities={}, clientInfo={'name': 'abnahme', 'version': '1'})
a = frag(2, 'tools/list')
print(len(a.get('result', {}).get('tools', [])) if 'result' in a else 0); print(json.dumps(a)[:300], file=sys.stderr)
p.stdin.close(); p.terminate()
PY
)
  [ "${n:-0}" -gt 0 ]; sag $? "eingetragener Befehl antwortet über stdio: ${n:-0} Werkzeuge"
fi
if grep -rIlE 'bwp_[A-Za-z0-9_-]{20,}' "$H/heim" "$H/daten" >/dev/null 2>&1; then sag 1 "Token steht in einer Datei"; else sag 0 "kein Token in einer Datei"; fi
timeout 90 "$APPIMAGE_DATEI" --mcp-uninstall codex --json > "$OUT/uninstall.json" 2>"$OUT/uninstall.err"; rc=$?
[ $rc = 0 ] && cmp -s <(sha256sum < "$C") <(echo "$vor"); sag $? "--mcp-uninstall codex: Code $rc, config.toml byte-genau wie vorher"
[ $rot = 0 ] && echo "AGENT-LINUX: GRÜN" | tee -a "$L" || { echo "AGENT-LINUX: ROT" | tee -a "$L"; exit 1; }
