// Eine Person, eine ID auf allen Geräten (Rückmeldung 23.11.2026: zwei Geräte zeigen verschiedene Mitarbeiter an, Florians Projektleitung kam bei Martin nicht an). Projektdateien führen Personen über ihre lokale ID
// (`ownerId`, `memberIds`, Rollen, Verlauf). Die ist `personId(Entra-ID)` – außer für Kollegen, die ein Gerät zuerst
// nur aus Terminen und Mails kannte (`addColleagues`, ohne Entra-ID): die bekamen eine ID aus der Adresse und behielten
// sie, auch als die Entra-ID später dazukam. Ein Kollege, der vor dem Beitreten schon Mails von Florian hatte, führte
// Florian so unter einer anderen ID als Florians eigenes Gerät – „Projektleitung: Florian“ fand bei ihm niemanden.
//
// Jetzt: Kommt die Entra-ID dazu, bekommt die Person ihre gemeinsame ID, und alle Verweise im Zustand ziehen mit. Die
// Adress-ID ist aus der Adresse berechenbar; Projektdateien, die ein Gerät noch mit ihr geschrieben hat, löst jedes
// Gerät beim Lesen auf die gemeinsame ID auf.

import { current, isDraft } from "immer";
import type { State } from "../domain/types";
import { mailPersonId } from "../domain/person-ref";

// eine Stelle für die Adress-ID (domain/person-ref.ts löst damit auch Verweise außerhalb des Zustands auf)
export { mailPersonId };

type Path = (string | number)[];

/** Alle Stellen unter `value`, an denen eine alte ID steht (Wert, Listeneintrag oder Schlüssel) */
function collect(value: unknown, map: ReadonlyMap<string, string>, path: Path, out: { path: Path; kind: "value" | "list" | "key"; key?: string }[]) {
  if (Array.isArray(value)) {
    if (value.some((x) => typeof x === "string" && map.has(x))) out.push({ path, kind: "list" });
    value.forEach((x, i) => typeof x === "object" && x !== null && collect(x, map, [...path, i], out));
    return;
  }
  if (typeof value !== "object" || value === null) return;
  for (const [k, v] of Object.entries(value)) {
    if (map.has(k)) out.push({ path, kind: "key", key: k });
    if (typeof v === "string") {
      if (map.has(v)) out.push({ path: [...path, k], kind: "value" });
    } else if (typeof v === "object" && v !== null) collect(v, map, [...path, k], out);
  }
}

/**
 * Alte Personen-IDs in den genannten Teilen des Zustands (ohne Angabe: im ganzen) durch die gemeinsame ersetzen. Gesucht
 * wird auf dem unveränderlichen Stand, geschrieben nur an den gefundenen Stellen (der Entwurf bleibt sonst unberührt).
 * Listen ohne Doppelte (Florian stand dann unter beiden IDs im Projektteam).
 */
export function remapPersonIds(s: State, map: ReadonlyMap<string, string>, parts?: (keyof State)[]): number {
  if (!map.size) return 0;
  const raw = s as unknown as Record<string, unknown>;
  const hits: { path: Path; kind: "value" | "list" | "key"; key?: string }[] = [];
  for (const k of parts ?? (Object.keys(raw) as (keyof State)[])) {
    if (k === "people") continue;
    const v = isDraft(raw[k as string]) ? current(raw[k as string] as object) : raw[k as string];
    if (typeof v === "string") {
      if (map.has(v)) hits.push({ path: [k as string], kind: "value" });
    } else collect(v, map, [k as string], hits);
  }
  const at = (path: Path) => path.reduce<unknown>((o, k) => (o as Record<string | number, unknown>)[k], s);
  // von innen nach außen: ein verschobener Schlüssel ändert die Pfade darunter
  for (const h of hits.reverse()) {
    if (h.kind === "value") {
      const parent = at(h.path.slice(0, -1)) as Record<string | number, string>;
      const k = h.path.at(-1)!;
      parent[k] = map.get(parent[k]!)!;
    } else if (h.kind === "list") {
      const parent = at(h.path.slice(0, -1)) as Record<string | number, string[]>;
      const k = h.path.at(-1)!;
      parent[k] = [...new Set(parent[k]!.map((x) => (typeof x === "string" ? (map.get(x) ?? x) : x)))];
    } else {
      const obj = at(h.path) as Record<string, unknown>;
      const to = map.get(h.key!)!;
      if (!(to in obj)) obj[to] = obj[h.key!];
      delete obj[h.key!];
    }
  }
  return hits.length;
}

/** Adress-IDs der Personen, deren Entra-ID bekannt ist → ihre gemeinsame ID (für Projektdateien anderer Geräte) */
export function mailAliases(s: State): Map<string, string> {
  const map = new Map<string, string>();
  for (const p of s.people) {
    if (!p.graph?.id || !p.email) continue;
    const alias = mailPersonId(p.email);
    if (alias !== p.id) map.set(alias, p.id);
  }
  return map;
}
