// Gästefragen laufen der Reihe nach. Der Benutzer kann dazwischen weiterschreiben, der Kalender
// kann eine andere Fassung aus Outlook erhalten. Nur die Felder der jeweiligen Frage gehören ihr.
import type { Address, CalendarEvent, State } from "../domain/types";
import { gastStand } from "../domain/aussen";
import { sameJson } from "./doc-merge";
import { uebernehmen } from "./unterschied";
import { EVENT_FIELDS, LEUTE_FELDER, istLeuteFeld, type GraphOp } from "./ops";

const muster = (r: unknown) => r && { ...r, exceptions: undefined };
const gast = (x: Address | string) => typeof x === "string" ? x : x.email.toLowerCase();
const liste = (x: unknown): (Address | string)[] => Array.isArray(x) ? x : [];

/** Pro offener Frage nur die zwischenzeitlich gelesenen Werte aufheben. Sie gelten für
 * „Nicht senden“. Die Vergleichsbasis für einen Schreibversuch bleibt unangetastet. */
export type OffenePatches = Map<GraphOp, Record<string, unknown>>;

export function terminVorgemerkt(offen: OffenePatches, id: string, feld: string, wert: unknown): boolean {
  let wartet = false;
  for (const [o, gelesen] of offen) if (o.ref === id && o.fields && feld in o.fields) {
    gelesen[feld] = wert;
    wartet = true;
  }
  return wartet;
}

/** Bereits in Outlook angekommen, auch über ein zweites Gerät. Für dieses Feld gibt es
 * weder etwas zu senden noch bei „Nicht senden“ etwas zurückzunehmen. */
export function schonInOutlook(vor: State, nach: State, offen: OffenePatches) {
  if (vor.events === nach.events) return;
  for (const o of offen.keys()) {
    if (!o.fields || !o.base) continue;
    const e = nach.events.find((x) => x.id === o.ref);
    if (!e?.graph?.etag || e.graph.etag === vor.events.find((x) => x.id === o.ref)?.graph?.etag) continue;
    for (const k of EVENT_FIELDS) if (k in o.fields && sameJson(e[k], o.fields[k])) {
      delete o.fields[k];
      delete o.base[k];
    }
  }
}

export function terminAntwort(d: State, op: GraphOp, senden: boolean, offen: OffenePatches, beiFrage?: CalendarEvent) {
  const e = d.events.find((x) => x.id === op.ref);
  if (!e || !op.fields || !op.base) return;
  const gelesen = offen.get(op) ?? {};
  feld: for (const k of EVENT_FIELDS) {
    if (!(k in op.fields)) continue;
    const gleich = (a: unknown, b: unknown) => k === "recurrence" ? sameJson(muster(a), muster(b)) : sameJson(a, b);
    let vorher = op.base[k], nachher = op.fields[k];
    // Bei A → B → C und einem Nein zu B geht die nächste Frage von A aus. Hat ein Abruf
    // zwischen den beiden Eingaben B bereits ersetzt, bleibt dessen Wert die Basis.
    for (const o of offen.keys()) {
      if (o === op || o.ref !== op.ref || !o.fields || !o.base) continue;
      // Eine nachfolgende Frage zeigt auch die unberührten Felder. Nach einer
      // Ablehnung darf dort der gerade abgelehnte Wert nicht mehr stehen.
      if (!(k in o.base)) {
        const stand = o.data?.stand;
        if (!senden && stand && gleich(stand[k], nachher)) o.data!.stand = { ...stand, [k]: vorher };
        continue;
      }
      if (senden || !gleich(o.base[k], nachher)) continue feld;
      o.base[k] = vorher;
      if (!istLeuteFeld(k)) continue feld;
      // Für Listen den Unterschied weitertragen, sonst enthielte die zweite Einladung
      // auch den gerade abgelehnten ersten Gast.
      const ziel = o.fields[k];
      vorher = uebernehmen(liste(vorher), liste(nachher), liste(ziel), gast);
      nachher = ziel;
      o.fields[k] = vorher;
      if (gleich(vorher, nachher)) continue feld;
    }
    // Ein Puls kann den Termin während der Frage aufgefrischt haben. Eine fremde Änderung
    // bleibt sichtbar. Auch beim Ja entscheidet vor dem Schreiben noch der Dreiervergleich.
    if (senden && istLeuteFeld(k)) continue;
    const erwartet = beiFrage && senden ? beiFrage[k] : senden ? vorher : nachher;
    if (gleich(vorher, nachher) || !gleich(e[k], erwartet)) continue;
    const wert = structuredClone(senden ? nachher : k in gelesen ? gelesen[k] : vorher);
    if (k === "recurrence" && wert && e.recurrence?.exceptions) Object.assign(wert, { exceptions: e.recurrence.exceptions });
    if (wert === undefined) delete e[k];
    else Object.assign(e, { [k]: wert });
  }
}

/** Nur den erfragten Ausnahmetag zurücknehmen, auch bei mehreren Änderungen derselben Serie. */
export function ausnahmeZurueck(d: State, op: GraphOp) {
  const r = d.events.find((x) => x.id === (op.data?.masterId ?? op.ref))?.recurrence;
  if (r?.exceptions) {
    r.exceptions = r.exceptions.filter((tag) => tag !== op.data?.day);
    if (!r.exceptions.length) delete r.exceptions;
  }
  if (op.kind === "event.detach") d.events = d.events.filter((x) => x.id !== op.ref || x.graph);
}

/**
 * Rückfrage geschlossen (#440): Die einzelne Handlung (Gast, Absage, Antwort, Zuweisung) wird zurückgenommen, getippter
 * Text samt Zeit bleibt als offene Eingabe. Eine neue Einladung bleibt im Ganzen Entwurf.
 */
export function handlungUndEingabe(s: State, op: GraphOp): { handlung?: GraphOp; eingabe?: GraphOp } {
  if (op.kind === "event.create") return { eingabe: op };
  if (op.kind === "event.detach") {
    const e = s.events.find((x) => x.id === op.ref);
    const getippt = !!e && EVENT_FIELDS.some((k) => k !== "recurrence" && !istLeuteFeld(k) && !sameJson(e[k], op.data?.vorher?.[k]));
    if (!getippt) return { handlung: op };
    return LEUTE_FELDER.some((k) => !sameJson(e[k] ?? [], op.data?.leute?.[k] ?? [])) ? { handlung: op, eingabe: op } : { eingabe: op };
  }
  if (op.kind !== "event.patch") return { handlung: op };
  const teil = (leute: boolean): GraphOp | undefined => {
    const nur = (werte: GraphOp["fields"]) => Object.fromEntries(Object.entries(werte ?? {}).filter(([k]) => istLeuteFeld(k) === leute));
    const fields = nur(op.fields);
    return Object.keys(fields).length ? { ...op, fields, base: nur(op.base), data: { ...op.data, ...(leute ? {} : { leute: undefined }) } } : undefined;
  };
  const handlung = teil(true);
  return { handlung, eingabe: handlung ? teil(false) : op };
}

/** Serientag, Antwort: die geschlossene Handlung im eigenen Stand zurücknehmen */
export function handlungZurueck(d: State, op: GraphOp, eingabeBleibt: boolean) {
  const e = d.events.find((x) => x.id === op.ref);
  if (op.kind === "event.respond") {
    if (!e || e.response !== op.fields?.response) return;
    const vorher = op.base?.response as CalendarEvent["response"];
    if (vorher) e.response = vorher;
    else delete e.response;
  } else if (op.kind === "event.detach") {
    if (!eingabeBleibt) return ausnahmeZurueck(d, op);
    if (e) for (const k of LEUTE_FELDER) Object.assign(e, { [k]: structuredClone(op.data?.leute?.[k] ?? []) });
  }
}

/** Nur nach ausdrücklicher Wahl einer Fassung. Die aktuelle Gästeliste bleibt unangetastet. */
export function gastStandWiederherstellen(d: State, op: GraphOp, nachtrag?: Partial<CalendarEvent>) {
  const alt = op.data?.stand as Partial<CalendarEvent> | undefined;
  if (!alt || (op.kind !== "event.create" && op.kind !== "event.detach")) return;
  const e = d.events.find((x) => x.id === op.ref);
  if (!e || e.graph || e.draft) return;
  for (const k of Object.keys({ ...gastStand(e), ...alt }) as (keyof CalendarEvent)[]) {
    if (istLeuteFeld(k) || k === "resources") continue;
    if (sameJson(e[k], alt[k]) || (nachtrag && !sameJson(e[k], nachtrag[k]))) continue;
    if (alt[k] === undefined) delete e[k];
    else Object.assign(e, { [k]: structuredClone(alt[k]) });
  }
}
