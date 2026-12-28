// Schutz für enge Abos (#392): Zeichnet eine Ansicht mit einem Zustand, der jeden Lesezugriff beim Zeichnen mitschreibt –
// auch aus Selektoren, Hilfsfunktionen und Kindern –, ändert danach jeden gelesenen Bereich einzeln und meldet, wo er
// nicht noch einmal gelesen wird. Dort zeigte die Ansicht nach einer Änderung Altes: der Bereich fehlt im Abo, in den
// Abhängigkeiten eines `useMemo` oder im Vergleich eines `memo`.
//
// Nur für Prüfungen (happy-dom). Kein Wissen über die Abos nötig: gemessen wird das Verhalten. Zwischenspeicher der
// Selektoren hängen an der Identität der Bereiche; jede Runde beginnt deshalb mit einer tiefen Kopie.

import { createElement, type ReactElement } from "react";
import * as React from "react";
import { act, cleanup, render } from "@testing-library/react";
import type { State } from "../domain/types";
import { adoptLeaderState, getState } from "../store/store";

type Obj = Record<string, unknown>;
interface Fiber {
  alternate: Fiber | null;
  return: Fiber | null;
  type: { name?: string; displayName?: string; type?: { name?: string } } | string | null;
}
/** ein Lesezugriff beim Zeichnen: Bereich, Baustein (Exemplar) und Stelle in der Ansicht */
interface Zugriff {
  pfad: string;
  baustein: string;
  exemplar: number;
  stelle: string;
  fiber: Fiber;
}

/** Bereiche, deren Felder einzeln zählen (Abos hängen oft nur an einem davon, z. B. `graph.deletions`) */
const FELDWEISE = new Set(["graph", "setup", "company", "personalSetup", "timerMemory"]);
/** … davon immer da: „gibt es ihn?“ ist keine Frage */
const PFLICHT = new Set(["company"]);

const besitzer = (React as unknown as { __SECRET_INTERNALS_DO_NOT_USE_OR_YOU_WILL_BE_FIRED: { ReactCurrentOwner: { current: Fiber | null } } }).__SECRET_INTERNALS_DO_NOT_USE_OR_YOU_WILL_BE_FIRED.ReactCurrentOwner;

let nummer = 0;
const nummern = new WeakMap<Fiber, number>();
function exemplarVon(f: Fiber): number {
  const n = nummern.get(f) ?? (f.alternate ? nummern.get(f.alternate) : undefined) ?? (nummer += 1);
  nummern.set(f, n);
  return n;
}
const nameVon = (f: Fiber): string => (typeof f.type === "string" ? f.type : (f.type?.displayName ?? f.type?.name ?? f.type?.type?.name ?? "?"));
const eingehaengt = (f: Fiber) => !!(f.return || f.alternate?.return);

/** Exemplare vom Baustein selbst bis zur Wurzel */
const ahnen = (f: Fiber | null): number[] => (f ? [exemplarVon(f), ...ahnen(f.return ?? null)] : []);

let zugriffe = new Map<string, Zugriff>();
let veraltet = new Map<string, string>();
/** Aufzeichnung → Rohwert (nach einer Änderung stecken unveränderte Teile noch im neuen Stand) */
const roh = new WeakMap<object, object>();
const entpackt = <T,>(v: T): T => (v && typeof v === "object" ? ((roh.get(v) as T | undefined) ?? v) : v);

/** wechselt nur mit dem ganzen Zustand (anderes Konto, Zurücksetzen): dann ist ohnehin alles neu */
const NUR_ALLES = new Set(["me", "signedIn", "version"]);

/**
 * Aufrufstelle: erste Zeile aus features/, shell/ bzw. ui/ (Funktion und Ort im übersetzten Modul); `null` = Lesen im Abo
 * selbst (`useSelect`), das zählt nicht. Rohe Aufrufliste statt Text: tausende Zugriffe je Zeichnen, und der Text ginge
 * jedes Mal durch die Quellzuordnung
 */
function stelle(): string | null {
  const vorher = [Error.prepareStackTrace, Error.stackTraceLimit] as const;
  Error.stackTraceLimit = 60;
  Error.prepareStackTrace = (_, zeilen) => zeilen;
  const zeilen = new Error().stack as unknown as NodeJS.CallSite[];
  [Error.prepareStackTrace, Error.stackTraceLimit] = vorher;
  let erste: string | null = null;
  for (const z of zeilen) {
    const datei = z.getFileName() ?? "";
    const name = z.getFunctionName() ?? "";
    if (datei.includes("/store/store.") && /^use(Select|StateOf|StateOhne)$/.test(name)) return null;
    const ort = /\/src\/((?:features|shell|ui)\/[^?]+)/.exec(datei)?.[1];
    if (ort && !erste) erste = `${ort}:${z.getLineNumber() ?? 0}:${z.getColumnNumber() ?? 0}${name ? ` ${name}` : ""}`;
  }
  return erste ?? "?";
}

/** Wert eines Pfads im Rohstand (`a`, `a?`, `a.feld`, `a.*`) */
function wertVon(s: State, pfad: string): unknown {
  const [key, feld] = pfad.replace("?", "").split(".") as [string, string | undefined];
  const wert = entpackt((s as unknown as Obj)[key]);
  return feld === undefined || feld === "*" ? wert : (wert as Obj | undefined)?.[feld];
}

let still = false;
/** gerade laufender Schritt, für die Meldungen */
let schrittName = "";
/** während eines `klick`: was er liest */
let klickpfade: Set<string> | null = null;
/** `wert`: was dieser Zugriff liefert (Rohwert), zum Vergleich mit dem heutigen Stand */
function merke(pfad: string, wert: unknown) {
  if (still || NUR_ALLES.has(pfad)) return;
  const f = besitzer.current;
  if (!f) {
    // Klickweg oder Effekt: liest er einen überholten Stand, ist das eine zweite Art, Altes zu verwenden
    still = true;
    const heute = wertVon(getState(), pfad);
    // „gibt es ihn?“ altert nicht, wenn sich nur ein Feld darin ändert
    const gleich = pfad.endsWith("?") ? !heute === !wert : Object.is(heute, wert);
    still = false;
    klickpfade?.add(pfad);
    const s = gleich ? null : stelle();
    if (s) veraltet.set(`${pfad} ${s}`, `${pfad} (${s}) [${schrittName}]`);
    return;
  }
  const s = stelle();
  if (s === null) return;
  const exemplar = exemplarVon(f);
  zugriffe.set(`${pfad}|${exemplar}|${s}`, { pfad, baustein: nameVon(f), exemplar, stelle: s, fiber: f });
}

const huellen = new WeakMap<object, Obj>();
/**
 * Feldweise mitschreiben; `?` = nur „gibt es den Bereich?“, `*` = alle Felder. Je Rohwert dieselbe Hülle: eine neue weckte
 * jedes Abo auf den ganzen Bereich bei jeder Änderung, und Lücken blieben verdeckt
 */
function felder(key: string, wert: Obj): Obj {
  const da = huellen.get(wert);
  if (da) return da;
  const p = new Proxy(wert, {
    get(ziel, feld, empfaenger) {
      if (typeof feld === "string") merke(`${key}.${feld}`, wert[feld]);
      return Reflect.get(ziel, feld, empfaenger) as unknown;
    },
    has(ziel, feld) {
      if (typeof feld === "string") merke(`${key}.${feld}`, wert[feld]);
      return Reflect.has(ziel, feld);
    },
    ownKeys(ziel) {
      merke(`${key}.*`, wert);
      return Reflect.ownKeys(ziel);
    },
  });
  roh.set(p, wert);
  huellen.set(wert, p);
  return p;
}

const einfach = (s: State): State => Object.fromEntries(Object.entries(s).map(([k, w]) => [k, entpackt(w)])) as unknown as State;

/** Zustand, dessen Bereiche beim Lesen mitschreiben */
function mitschrift(s: State): State {
  const out = {} as State;
  for (const [key, wert] of Object.entries(einfach(s))) {
    const w = FELDWEISE.has(key) && wert && typeof wert === "object" ? felder(key, wert as Obj) : wert;
    Object.defineProperty(out, key, {
      enumerable: true,
      configurable: true,
      get() {
        if (!PFLICHT.has(key)) merke(FELDWEISE.has(key) ? `${key}?` : key, wert);
        return w as unknown;
      },
    });
  }
  return out;
}

const setze = (s: State) =>
  act(async () => {
    const neu = mitschrift(s);
    adoptLeaderState(neu);
    // gleicher Stand noch einmal: weckt die Abos sofort statt im nächsten Bild
    adoptLeaderState(neu);
    await Promise.resolve();
  });

/** Bereich mit neuer Identität, sonst gleich; `undefined` = dieser Wert lässt sich so nicht ändern */
function anders(wert: unknown): { wert: unknown } | undefined {
  if (Array.isArray(wert)) return { wert: [...(wert as unknown[])] };
  if (wert && typeof wert === "object") return { wert: { ...(wert as Obj) } };
  if (typeof wert === "string") return { wert: `${wert}\u200b` };
  if (typeof wert === "number") return { wert: wert + 1 };
  if (typeof wert === "boolean") return { wert: !wert };
  return undefined;
}

function geaendert(s: State, pfad: string): State | undefined {
  const [key, feld] = pfad.split(".") as [string, string | undefined];
  if (key.endsWith("?")) return (s as unknown as Obj)[key.slice(0, -1)] ? { ...s, [key.slice(0, -1)]: undefined } : undefined;
  const wert = (s as unknown as Obj)[key];
  if (feld === undefined || feld === "*") {
    const neu = anders(wert);
    return neu && ({ ...s, [key]: neu.wert } as State);
  }
  const neu = anders((wert as Obj)[feld]);
  return neu && ({ ...s, [key]: { ...(wert as Obj), [feld]: neu.wert } } as State);
}

// i18n-ignore-start (Meldungen dieses Prüfwerkzeugs, nicht für Nutzer)
export interface Schritt {
  name: string;
  /** Zustand dieser Runde, von `stand` abweichend (leer, ohne Konto, Handy …) */
  stand?: () => State;
  /** Bedienung nach dem ersten Zeichnen (Filter, Einzelheiten öffnen …) */
  tue?: () => void | Promise<void>;
  /**
   * Bedienung, die den Stand erst beim Klick liest (Menüs): läuft nach jeder einzelnen Änderung eines Bereichs, den sie
   * liest, noch einmal. Weckt der Bereich die Ansicht nicht, liest sie dann Altes und steht in `veraltet`
   */
  klick?: () => void;
  /** eigenes Element (andere Props) */
  element?: () => ReactElement;
}

export interface Befund {
  /** gelesen, aber nach einer Änderung nicht neu gelesen: „Bereich – Baustein (Stelle) [Schritt]“ */
  luecken: string[];
  /** Klickwege bzw. Effekte, die einen überholten Stand lasen */
  veraltet: string[];
  /** gelesen, im Prüfstand aber leer: nicht zu ändern, also ungeprüft */
  ungeprueft: string[];
  /** alle gelesenen Bereiche */
  gelesen: string[];
}

/** Ansicht in allen `schritte`n prüfen; `stand` liefert je Runde den Ausgangszustand */
export async function pruefeAbos(ansicht: () => ReactElement, stand: () => State, schritte: Schritt[]): Promise<Befund> {
  const luecken = new Set<string>();
  const ungeprueft = new Set<string>();
  const gelesen = new Set<string>();
  veraltet = new Map();
  for (const schritt of schritte) {
    schrittName = schritt.name;
    /** einhängen, bedienen, dann alles neu: was die Ansicht in diesem Zustand insgesamt liest */
    const baue = async () => {
      cleanup();
      zugriffe = new Map();
      await setze(structuredClone(einfach((schritt.stand ?? stand)())));
      render(createElement(React.Fragment, null, (schritt.element ?? ansicht)()));
      await act(async () => void (await Promise.resolve()));
      if (schritt.tue) {
        await act(async () => void (await schritt.tue!()));
        // eine Bedienung kann den Zustand geändert haben: wieder mitschreiben
        await setze(einfach(getState()));
      }
      const zuvor = zugriffe;
      zugriffe = new Map();
      const basis = structuredClone(einfach(getState()));
      await setze(basis);
      if (!zugriffe.size) throw new Error(`${schritt.name}: nach einem ganz neuen Zustand nichts gelesen – die Ansicht zeichnet nicht`);
      return { basis, soll: zugriffe, zuvor };
    };
    let { basis, soll, zuvor } = await baue();
    // vorher gelesen, beim ganz neuen Zustand gar nicht mehr: ein Baustein hängt an nichts davon
    const wach = new Set([...soll.values()].map((x) => x.exemplar));
    for (const [k, z] of zuvor) if (!soll.has(k) && eingehaengt(z.fiber) && !wach.has(z.exemplar)) luecken.add(`${z.pfad} – ${z.baustein} (${z.stelle}) [${schritt.name}, zeichnet gar nicht neu]`);
    for (const pfad of [...new Set([...soll.values()].map((z) => z.pfad))]) {
      gelesen.add(pfad);
      const neu = geaendert(basis, pfad);
      if (!neu) {
        ungeprueft.add(pfad);
        continue;
      }
      zugriffe = new Map();
      let gestuerzt = false;
      try {
        await setze(neu);
      } catch {
        // geweckt und am fehlenden Bereich gescheitert (`graph?`): gelesen hat sie ihn; danach neu einhängen
        gestuerzt = true;
      }
      // „gibt es ihn?“: fehlt der ganze Bereich, läuft der Baustein andere Wege – geweckt sein genügt, er selbst
      // oder ein Baustein darüber (der gibt dann z. B. den lesenden Rückruf gar nicht mehr mit); Felder zählen einzeln
      const wachJetzt = pfad.endsWith("?") ? new Set([...zugriffe.values()].map((x) => x.exemplar)) : null;
      for (const [k, z] of soll) if (z.pfad === pfad && !gestuerzt && !zugriffe.has(k) && !(wachJetzt && ahnen(z.fiber).some((n) => wachJetzt.has(n)))) {
        // die Ansicht hat reagiert und zeigt diesen Teil nicht mehr
        if (!eingehaengt(z.fiber)) continue;
        luecken.add(`${pfad} – ${z.baustein} (${z.stelle}) [${schritt.name}]`);
      }
      if (gestuerzt || ![...soll.values()].every((z) => eingehaengt(z.fiber))) ({ basis, soll } = await baue());
      else await setze(basis);
    }
    if (!schritt.klick) continue;
    const klicke = async () => {
      const pfade = new Set<string>();
      await act(async () => {
        klickpfade = pfade;
        schritt.klick!();
        klickpfade = null;
      });
      return pfade;
    };
    ({ basis } = await baue());
    const liest = await klicke();
    if (!liest.size) throw new Error(`${schritt.name}: der Klick liest nichts vom Zustand – öffnet er etwas?`);
    for (const pfad of liest) {
      gelesen.add(pfad);
      const neu = geaendert(basis, pfad);
      if (!neu) {
        ungeprueft.add(pfad);
        continue;
      }
      try {
        await setze(neu);
      } catch {
        ({ basis } = await baue());
        continue;
      }
      await klicke();
      await setze(basis);
    }
    // alles, was der Klick nicht liest, auf einmal
    await setze([...Object.keys(basis)].filter((k) => !NUR_ALLES.has(k) && !FELDWEISE.has(k) && !liest.has(k)).reduce((s, k) => geaendert(s, k) ?? s, basis));
    await klicke();
  }
  cleanup();
  return { luecken: [...luecken].sort(), veraltet: [...veraltet.values()].sort(), ungeprueft: [...ungeprueft].sort(), gelesen: [...gelesen].sort() };
}
// i18n-ignore-end
