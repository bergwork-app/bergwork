#!/usr/bin/env bash
# Teilmenge der Graph-API-Beschreibung neu erzeugen: Tests mitschneiden, dann extrahieren (siehe docs/GRAPH.md).
# Aufruf: mock-graph/update-openapi-subset.sh <pfad/zu/openapi.yaml> <commit> [python mit PyYAML]
set -euo pipefail
cd "$(dirname "$0")/.."
spec=${1:?openapi.yaml aus github.com/microsoftgraph/msgraph-metadata (openapi/v1.0)}
commit=${2:?Commit der msgraph-metadata-Datei}
py=${3:-python3}
dump=$(mktemp)
# alle Tests unter src/graph (Vertragstests und Abgleich-Tests mit dem Mock) – keine Liste, die je Zweig nachgepflegt
# werden muss (0.1.15: fehlende Einträge machten 25 Tests rot)
GRAPH_DUMP="$dump" npx vitest run src/graph >/dev/null || true
systemd-run --user --unit=bergwork-openapi-extract --collect --wait --quiet -p MemoryMax=5G --working-directory="$PWD" \
  "$py" -I mock-graph/extract-openapi.py "$spec" "$dump" src/graph/mock/openapi-subset.ts "$commit" 2>/dev/null \
  || "$py" -I mock-graph/extract-openapi.py "$spec" "$dump" src/graph/mock/openapi-subset.ts "$commit"
journalctl --user -u bergwork-openapi-extract --no-pager -n 30 -o cat 2>/dev/null | grep -v "Started\|Consumed" | tail -20 || true
rm -f "$dump"
