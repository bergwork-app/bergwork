#!/usr/bin/env bash
# Abgleich über Microsoft Dev Proxy gegen den Mock (siehe docs/GRAPH.md, Abschnitt „Dev Proxy“).
# Aufruf: mock-graph/devproxy-check.sh <pfad/zu/devproxy> [ausgabeordner] [work|personal]
# Dev Proxy läuft mit eigenem HOME (Zertifikat/Einstellungen landen nicht im echten Profil) und ohne Systemproxy.
set -euo pipefail
app=$(cd "$(dirname "$0")/.." && pwd)
devproxy=${1:?Pfad zur devproxy-Datei (github.com/dotnet/dev-proxy, Release linux-x64)}
out=${2:-$app/.devproxy-out}
kind=${3:-work}
mkdir -p "$out"
out=$(cd "$out" && pwd)
devhome="$out/home"
mkdir -p "$devhome"
proxy_port=${DEVPROXY_PORT:-8010}
mock_port=${BERGWORK_MOCK_PORT:-4545}
export BERGWORK_MOCK_URL="http://127.0.0.1:$mock_port"

cd "$out"
cp "$app/mock-graph/devproxy/devproxyrc.json" "$out/"
# Dev Proxy 3.x kennt ${env:…} in Umleitungen nicht: Port direkt einsetzen
sed "s#http://127.0.0.1:4545#$BERGWORK_MOCK_URL#" "$app/mock-graph/devproxy/rewrites.json" >"$out/rewrites.json"
HOME="$devhome" "$devproxy" -c "$out/devproxyrc.json" --port "$proxy_port" --record --no-first-run --no-watch --no-color --log-level information >"$out/devproxy.log" 2>&1 &
pid=$!
trap 'kill $pid 2>/dev/null || true' EXIT
for _ in $(seq 1 60); do
  grep -q "Listening on\|Dev Proxy listening\|127.0.0.1:$proxy_port" "$out/devproxy.log" 2>/dev/null && break
  sleep 0.5
done
# Stammzertifikat von Dev Proxy über dessen lokale API (nur für diesen Lauf, nichts wird systemweit vertraut)
for _ in $(seq 1 60); do
  token=$(grep -oE "API token: [0-9A-F]+" "$out/devproxy.log" | head -1 | cut -d' ' -f3 || true)
  [ -n "$token" ] && curl -sf -H "Authorization: Bearer $token" "http://127.0.0.1:8897/proxy/rootCertificate?format=crt" -o "$out/rootCert.crt" && break
  sleep 0.5
done
[ -s "$out/rootCert.crt" ] || { echo "Dev-Proxy-Zertifikat nicht erhalten (siehe $out/devproxy.log)"; exit 3; }
if grep -q "BEGIN CERTIFICATE" "$out/rootCert.crt"; then cp "$out/rootCert.crt" "$out/rootCert.pem"; else openssl x509 -inform der -in "$out/rootCert.crt" -out "$out/rootCert.pem"; fi
set +e
(cd "$app" && BERGWORK_MOCK_PORT=$mock_port BERGWORK_MOCK_KIND=$kind NODE_USE_ENV_PROXY=1 HTTPS_PROXY="http://127.0.0.1:$proxy_port" NO_PROXY="127.0.0.1,localhost" \
  NODE_EXTRA_CA_CERTS="$out/rootCert.pem" npx vite-node mock-graph/devproxy-scenario.ts) | tee "$out/scenario-$kind.json"
status=${PIPESTATUS[0]}
set -e
HOME="$devhome" "$devproxy" stop >/dev/null 2>&1 || kill -INT $pid
wait $pid 2>/dev/null || true
echo "Berichte: $(ls "$out"/*.md "$out"/*.json 2>/dev/null | tr '\n' ' ')"
exit $status
