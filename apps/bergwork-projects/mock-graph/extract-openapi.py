#!/usr/bin/env python3
"""Teilmenge der offiziellen Microsoft-Graph-API-Beschreibung (OpenAPI v1.0 aus github.com/microsoftgraph/msgraph-metadata)
für genau die Anfragen, die Bergwork stellt. Ergebnis: src/graph/mock/openapi-subset.ts (eingecheckt, Testfixture).

Ablauf (siehe docs/GRAPH.md):
  GRAPH_DUMP=/tmp/graph-requests.jsonl npx vitest run src/graph/contract.test.ts
  python3 -I mock-graph/extract-openapi.py <openapi.yaml> /tmp/graph-requests.jsonl src/graph/mock/openapi-subset.ts <commit>

Braucht PyYAML (mit libyaml). Die YAML-Datei ist ~45 MB; Speicherbedarf ~3 GB.
"""

import json
import re
import sys

import yaml

spec_file, dump_file, out_file, commit = sys.argv[1:5]

with open(spec_file, "rb") as f:
    spec = yaml.load(f, Loader=yaml.CLoader)

paths = spec["paths"]
schemas = spec["components"]["schemas"]
request_bodies = spec["components"].get("requestBodies", {})


def template_regex(t):
    out = ""
    for part in re.split(r"(\{[^}]+\})", t):
        if part.startswith("{"):
            out += r"[^/]+"
        else:
            out += re.escape(part).replace(r"\(\)", r"(?:\(\))?")
    return re.compile("^" + out + "$")


compiled = [(t, template_regex(t), t.count("{")) for t in paths]

used = {}
with open(dump_file) as f:
    for line in f:
        line = line.strip()
        if not line:
            continue
        r = json.loads(line)
        used.setdefault((r["method"], r["path"]), r)


# Anfragen, die die App stellt, auch wenn kein Test sie im Mitschnitt hat: bleiben beim Neuerzeugen in der Teilmenge.
# „Projekt löschen…“ (graph/project-delete.ts, #135): Planner-Plan und Teams-Kanal löschen – beide nur nach Rückfrage,
# der Kanal nur mit der Berechtigung Channel.Delete.All.
ALWAYS = [
    {"method": "DELETE", "path": "/planner/plans/plan-id"},
    {"method": "DELETE", "path": "/teams/team-id/channels/channel-id"},
    # Freigegebenes Postfach (`/users/<Adresse>`, #348): „Gesendete Elemente“ nachholen (automations/marks.ts listSent),
    # ältere Mails eines Ordners (graph/pull.ts), Ordner umbenennen, verschieben und löschen (graph/exec-mail.ts,
    # graph/project-delete.ts) – wie unter /me
    {"method": "GET", "path": "/users/user-id/mailFolders/sentitems/messages"},
    {"method": "PATCH", "path": "/users/user-id/mailFolders/folder-id"},
    {"method": "DELETE", "path": "/users/user-id/mailFolders/folder-id"},
    {"method": "POST", "path": "/users/user-id/mailFolders/folder-id/move", "body": {"destinationId": "folder-id"}},
]
for r in ALWAYS:
    used.setdefault((r["method"], r["path"]), r)


def ref_name(s):
    if not isinstance(s, dict):
        return None
    if "$ref" in s:
        return s["$ref"].split("/")[-1]
    for key in ("anyOf", "oneOf", "allOf"):
        for x in s.get(key, []):
            n = ref_name(x)
            if n:
                return n
    if s.get("type") == "array":
        return ref_name(s.get("items"))
    return None


def flatten(name, seen=None):
    """Eigenschaften eines Schemas inkl. Vererbung (allOf)"""
    seen = seen or set()
    if name in seen or name not in schemas:
        return {}, True
    seen.add(name)
    s = schemas[name]
    props = {}
    open_type = False
    parts = s.get("allOf", [s])
    for p in parts:
        if "$ref" in p:
            sub, sub_open = flatten(p["$ref"].split("/")[-1], seen)
            props.update(sub)
            open_type = open_type or sub_open
        else:
            for k, v in (p.get("properties") or {}).items():
                props[k] = ref_name(v)
            if p.get("additionalProperties"):
                open_type = True
    if not props:
        open_type = True
    return props, open_type


# Laut Microsoft-Doku „open types“ (frei wählbare Schlüssel), in der OpenAPI-Datei aber nicht so markiert:
# https://learn.microsoft.com/en-us/graph/api/resources/plannerassignments, …/plannerappliedcategories,
# …/plannerchecklistitems, …/plannerexternalreferences, …/plannerorderhintsbyassignee
OPEN_TYPES = {
    "microsoft.graph.plannerAssignments",
    "microsoft.graph.plannerAppliedCategories",
    "microsoft.graph.plannerChecklistItems",
    "microsoft.graph.plannerExternalReferences",
    "microsoft.graph.plannerOrderHintsByAssignee",
}

# Felder, die die Microsoft-Doku in Beispielen verwendet, die der OpenAPI-Datei aber fehlen:
# https://learn.microsoft.com/en-us/graph/api/chat-markchatreadforuser (Beispiel: "user": {"id", "tenantId"})
EXTRA_PROPERTIES = {
    "microsoft.graph.teamworkUserIdentity": {"tenantId": None},
}

out_paths = {}
out_schemas = {}
unmatched = []
path_addressed = set()


def need_schema(name):
    if not name or name in out_schemas or name not in schemas:
        return
    props, open_type = flatten(name)
    props = {**props, **EXTRA_PROPERTIES.get(name, {})}
    out_schemas[name] = {"properties": props, "open": open_type or name in OPEN_TYPES}
    for v in props.values():
        need_schema(v)


def body_schema(op):
    rb = op.get("requestBody")
    if not rb:
        return None
    if "$ref" in rb:
        rb = request_bodies.get(rb["$ref"].split("/")[-1], {})
    content = rb.get("content", {})
    for ct, c in content.items():
        s = c.get("schema", {})
        n = ref_name(s)
        if n and "properties" not in s:
            need_schema(n)
            return {"contentType": ct, "ref": n}
        props = {k: ref_name(v) for k, v in (s.get("properties") or {}).items()}
        for v in props.values():
            need_schema(v)
        return {"contentType": ct, "inline": props, "open": not props or bool(s.get("additionalProperties"))}
    return None


def alias(path):
    """Dokumentierte Kurzformen (/me/drive, /groups/{id}/drive) stehen in der Beschreibung unter /drives/{drive-id}"""
    return re.sub(r"^/(me|users/[^/]+|groups/[^/]+)/drive/", "/drives/{drive-id}/", path)


for (method, path), sample in sorted(used.items()):
    if path == "/$batch":
        continue
    path = alias(path)
    if ":/" in path or path.endswith(":"):
        # Adressierung über Pfad (…/root:/a/b:/content) steht nicht als eigener Pfad in der OpenAPI-Beschreibung
        base = re.sub(r":/.*$", "", path).rstrip(":")
        base = re.sub(r"/special/approot$", "/special/{driveItem-id}", base)
        hits = [(t, n) for t, rx, n in compiled if rx.match(base)]
        if not hits:
            unmatched.append(f"{method} {path} (Basis {base})")
            continue
        t = sorted(hits, key=lambda x: x[1])[0][0]
        path_addressed.add(t)
        out_paths.setdefault(t, {}).setdefault("get", paths[t].get("get") and {"summary": paths[t]["get"].get("summary", "")})
        continue
    hits = [(t, n) for t, rx, n in compiled if rx.match(path)]
    if not hits:
        unmatched.append(f"{method} {path}")
        continue
    # spezifischste Vorlage (wenigste Platzhalter)
    t = sorted(hits, key=lambda x: (x[1], len(x[0])))[0][0]
    op = paths[t].get(method.lower())
    entry = out_paths.setdefault(t, {})
    if not op:
        entry[method.lower()] = None
        unmatched.append(f"{method} {path} (Vorlage {t} ohne {method})")
        continue
    entry[method.lower()] = {"summary": op.get("summary", ""), "body": body_schema(op)}

# Abgeleitete Typen, die per @odata.type im Körper stehen (z. B. fileAttachment statt attachment)
def odata_types(v):
    if isinstance(v, dict):
        t = v.get("@odata.type")
        if isinstance(t, str) and t.startswith("#"):
            yield t[1:]
        for x in v.values():
            yield from odata_types(x)
    elif isinstance(v, list):
        for x in v:
            yield from odata_types(x)


for sample in used.values():
    for t in odata_types(sample.get("body")):
        need_schema(t)

result = {
    "source": {"repo": "https://github.com/microsoftgraph/msgraph-metadata", "file": "openapi/v1.0/openapi.yaml", "commit": commit},
    "paths": out_paths,
    "pathAddressed": sorted(path_addressed),
    "schemas": out_schemas,
}

with open(out_file, "w") as f:
    f.write("// Erzeugt von mock-graph/extract-openapi.py – nicht von Hand ändern.\n")
    f.write("// Teilmenge der offiziellen Microsoft-Graph-API-Beschreibung für die von Bergwork genutzten Anfragen.\n")
    f.write("/* eslint-disable */\n")
    f.write("export const OPENAPI_SUBSET: OpenApiSubset = ")
    json.dump(result, f, ensure_ascii=False, indent=1, sort_keys=True)
    f.write(";\n\n")
    f.write(
        "export interface OpenApiSubset {\n"
        "  source: { repo: string; file: string; commit: string };\n"
        "  paths: Record<string, Record<string, { summary: string; body?: { contentType: string; ref?: string; inline?: Record<string, string | null>; open?: boolean } | null } | null>>;\n"
        "  pathAddressed: string[];\n"
        "  schemas: Record<string, { properties: Record<string, string | null>; open: boolean }>;\n"
        "}\n"
    )

print(f"{len(used)} Anfragen, {len(out_paths)} Pfade, {len(out_schemas)} Schemas")
print("Nicht in der API-Beschreibung:")
for u in unmatched:
    print("  " + u)
