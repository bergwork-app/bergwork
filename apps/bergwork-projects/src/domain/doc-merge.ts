// Dreiwege-Zusammenführen der Bergwork-Dateien (projekt.json, einrichtung.json) bei gleichzeitigen Änderungen.
// Bis 0.1.19 galt ein oberster Schlüssel als Einheit: änderten Florian Variable A und Martin Variable B gleichzeitig,
// waren beide in `variables` – Konflikt, Microsoft 365 gewann, Martin' Wert war weg (ebenso Kommentare an Aufgaben in
// `tasks`, Rollen, angeheftete Nachrichten). Jetzt wird bis auf den einzelnen Eintrag zusammengeführt:
// - Objekte je Schlüssel, Listen von Einträgen je `id`/`key`/`graphId`, Listen von IDs als Menge (hinzu/weg je Seite)
// - Listen ohne Schlüssel (Ordnerbaum, Feiertage …): Hat die andere Seite dort nur Felder ergänzt, die diese App nicht
//   kennt (neuere Fassung), gilt die eigene Liste und die fremden Felder bleiben an ihren Einträgen. Haben beide Seiten
//   bekannte Felder derselben Liste geändert, bleibt es ein Widerspruch (team-staende-offen.md)
// - Einträge mit Zeitstempel `at` (Zuordnungen, Anheften, Kommentare): beide geändert → die neuere Änderung gewinnt
// - sonst dasselbe Feld auf beiden Seiten verschieden geändert → echter Widerspruch (Aufrufer meldet „Konflikt“)

export const CLASH: unique symbol = Symbol("clash");
type Out = unknown | typeof CLASH;

/** JSON-Vergleich unabhängig von der Schlüsselreihenfolge; `undefined` und `null` gelten als gleich */
export function sameJson(a: unknown, b: unknown): boolean {
  return stable(a) === stable(b);
}

function stable(v: unknown): string {
  if (v === undefined || v === null) return "null";
  if (Array.isArray(v)) return `[${v.map(stable).join(",")}]`;
  if (typeof v === "object") {
    const o = v as Record<string, unknown>;
    return `{${Object.keys(o)
      .filter((k) => o[k] !== undefined)
      .sort()
      .map((k) => `${JSON.stringify(k)}:${stable(o[k])}`)
      .join(",")}}`;
  }
  return JSON.stringify(v);
}

const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);
const isAtom = (v: unknown) => typeof v === "string" || typeof v === "number";

/** Schlüssel eines Listeneintrags (Variable/Rolle: `key`, Kommentar/Vorlage: `id`, Status: `graphId`) */
function entryKey(v: unknown): string | undefined {
  if (!isObj(v)) return undefined;
  for (const k of ["id", "key", "graphId"] as const) if (typeof v[k] === "string" && v[k]) return `${k}:${v[k] as string}`;
  return undefined;
}

/** Bei Widerspruch die neuere Fassung, wenn beide einen Zeitstempel `at` tragen */
function newer(local: unknown, remote: unknown): Out {
  if (isObj(local) && isObj(remote) && typeof local.at === "string" && typeof remote.at === "string") return local.at >= remote.at ? local : remote;
  return CLASH;
}

/** Dreiwege-Zusammenführen: `base` = Stand, auf dem die eigene Änderung beruht */
export function merge3(base: unknown, local: unknown, remote: unknown): Out {
  if (sameJson(local, remote) || sameJson(remote, base)) return local;
  if (sameJson(local, base)) return remote;
  if (isObj(local) && isObj(remote) && (base === undefined || base === null || isObj(base))) {
    const b = (base ?? {}) as Record<string, unknown>;
    const out: Record<string, unknown> = {};
    for (const k of new Set([...Object.keys(remote), ...Object.keys(local)])) {
      const v = merge3(b[k], local[k], remote[k]);
      if (v === CLASH) return newer(local, remote);
      if (v !== undefined) out[k] = v;
    }
    return out;
  }
  if (Array.isArray(local) && Array.isArray(remote) && (base === undefined || base === null || Array.isArray(base))) {
    const b = (base ?? []) as unknown[];
    const all = [...b, ...local, ...remote];
    if (all.every(isAtom)) return mergeSet(b, local, remote);
    if (all.every((x) => entryKey(x) !== undefined)) return mergeEntries(b, local, remote);
    // ohne Schlüssel: fremde Seite hat nur Unbekanntes ergänzt → eigene Liste, fremde Felder bleiben
    if (sameJson(known(remote, [b, local]), b)) return graftList(b, local, remote) ?? CLASH;
  }
  return newer(local, remote);
}

/**
 * Wert auf das zurückschneiden, was diese App kennt: Felder, die in einer der Vorlagen (Basis, eigene Fassung)
 * vorkommen, in Listen je Eintrag gegen alle Einträge der Vorlagen
 */
function known(v: unknown, refs: unknown[]): unknown {
  if (isObj(v)) {
    const objs = refs.filter(isObj);
    if (!objs.length) return v;
    const out: Record<string, unknown> = {};
    for (const k of Object.keys(v)) if (objs.some((o) => k in o)) out[k] = known(v[k], objs.map((o) => o[k]));
    return out;
  }
  if (Array.isArray(v)) {
    const items = refs.filter(Array.isArray).flat();
    return items.length ? v.map((x) => known(x, items)) : v;
  }
  return v;
}

/**
 * Eigene Liste ohne Schlüssel, Felder einer neueren Fassung aus der gelesenen (`remote`, entspricht bis auf Unbekanntes
 * der Basis) an die passenden Einträge: unverändert gebliebene Einträge über ihren Inhalt, an Ort und Stelle geänderte
 * über die Stelle (gleich lange Liste). Neue Einträge haben nichts Unbekanntes. `null`: ein Eintrag mit fremden Feldern
 * lässt sich nicht sicher zuordnen (geändert und zugleich Einträge hinzu/weg) – dann lieber Widerspruch als Verlust.
 */
function graftList(base: unknown[], local: unknown[], remote: unknown[]): unknown[] | null {
  if (remote.length !== base.length) return null;
  const used = new Set<number>();
  const origin = local.map((x) => {
    const j = base.findIndex((y, i) => !used.has(i) && sameJson(x, y));
    if (j >= 0) used.add(j);
    return j;
  });
  const placed = new Set<number>();
  const out = local.map((x, i) => {
    const j = origin[i]! >= 0 ? origin[i]! : local.length === base.length && !used.has(i) ? i : -1;
    if (j < 0) return x;
    placed.add(j);
    return overlay(base[j], x, remote[j]);
  });
  // nicht platziert und mit fremden Feldern: gelöscht oder geändert? Ohne Schlüssel nicht zu sagen
  if (remote.some((r, j) => !placed.has(j) && !sameJson(r, base[j]) && local.length !== base.length)) return null;
  return out;
}

/** Menge (z. B. Mitglieder, Kontakt-IDs einer Rolle): Reihenfolge der fremden Fassung, eigene Zugänge hinten */
function mergeSet(base: unknown[], local: unknown[], remote: unknown[]): unknown[] {
  const removed = new Set(base.filter((x) => !local.includes(x)));
  const out = remote.filter((x) => !removed.has(x));
  for (const x of local) if (!base.includes(x) && !out.includes(x)) out.push(x);
  return out;
}

function mergeEntries(base: unknown[], local: unknown[], remote: unknown[]): Out {
  const map = (list: unknown[]) => new Map(list.map((x) => [entryKey(x)!, x]));
  const b = map(base);
  const l = map(local);
  const r = map(remote);
  const out: unknown[] = [];
  const order = [...r.keys(), ...[...l.keys()].filter((k) => !r.has(k))];
  for (const k of order) {
    const inB = b.has(k);
    const lv = l.get(k);
    const rv = r.get(k);
    if (lv !== undefined && rv !== undefined) {
      const v = merge3(b.get(k), lv, rv);
      if (v === CLASH) return CLASH;
      out.push(v);
    } else if (rv !== undefined) {
      // eigene Seite hat den Eintrag gelöscht: weg, außer die andere Seite hat ihn inzwischen geändert (Änderung gewinnt)
      if (!inB || !sameJson(rv, b.get(k))) out.push(rv);
    } else if (lv !== undefined) {
      // fremde Seite hat ihn gelöscht: ebenso
      if (!inB || !sameJson(lv, b.get(k))) out.push(lv);
    }
  }
  return out;
}

/**
 * Eigene Fassung auf die gelesene legen, wenn seit dem Lesen niemand geschrieben hat (ETag gleich): die eigene gilt
 * überall, nur Felder, die diese App nicht kennt (weder in der Basis noch in der eigenen Fassung, z. B. von einer
 * neueren App-Fassung), bleiben aus der gelesenen erhalten – auch in Einträgen von Listen (je `id`/`key`/`graphId`).
 * Was die eigene Fassung gegenüber der Basis entfernt hat, bleibt entfernt.
 */
export function overlay(base: unknown, local: unknown, remote: unknown): unknown {
  if (isObj(local) && isObj(remote)) {
    const b = isObj(base) ? base : undefined;
    const out: Record<string, unknown> = {};
    for (const k of Object.keys(remote)) if (!(k in local) && !(b && k in b) && remote[k] !== undefined) out[k] = remote[k];
    for (const k of Object.keys(local)) if (local[k] !== undefined) out[k] = overlay(b?.[k], local[k], remote[k]);
    return out;
  }
  if (Array.isArray(local) && Array.isArray(remote) && local.every((x) => entryKey(x) !== undefined)) {
    const r = new Map(remote.map((x) => [entryKey(x), x]));
    const b = new Map((Array.isArray(base) ? base : []).map((x) => [entryKey(x), x]));
    return local.map((x) => {
      const k = entryKey(x)!;
      return r.has(k) ? overlay(b.get(k), x, r.get(k)) : x;
    });
  }
  // Liste ohne Schlüssel: Unbekanntes an den passenden Einträgen behalten (sonst verlöre es jedes Schreiben)
  if (Array.isArray(local) && Array.isArray(remote) && Array.isArray(base) && local.every(isObj) && sameJson(known(remote, [base, local]), base)) return graftList(base, local, remote) ?? local;
  return local;
}
