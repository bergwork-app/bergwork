// Eigener Unterschied auf eine frisch gelesene Liste (#417): Zuständige, Teilnehmer, Nummern, Adressen, Kategorien. Microsoft 365
// ersetzt solche Listen beim Schreiben ganz. Aus dem eigenen Stand geschrieben, nähme die App still zurück, was jemand anderes
// inzwischen ergänzt hat (bei Terminen samt Absage an die Person) bzw. holte Entferntes zurück.

import type { ExecContext } from "./exec";
import type { GraphOp } from "./ops";
import { appLog } from "../platform/applog";

export interface Unterschied<T> {
  dazu: T[];
  /** Schlüssel der entfernten Einträge */
  weg: Set<string>;
}

/** Was ich geändert habe. Ohne Stand von vorher (Auftrag aus einer früheren Fassung): nichts entfernt */
export function unterschied<T>(vorher: readonly T[] | undefined, nachher: readonly T[], key: (x: T) => string): Unterschied<T> {
  const war = new Set((vorher ?? []).map(key));
  const ist = new Set(nachher.map(key));
  return { dazu: nachher.filter((x, i) => !war.has(key(x)) && nachher.findIndex((y) => key(y) === key(x)) === i), weg: new Set([...war].filter((k) => !ist.has(k))) };
}

/**
 * Unterschied auf die frische Liste: Entferntes fällt weg, alles Übrige bleibt unverändert und in seiner Reihenfolge, Neues
 * kommt ans Ende (was schon da ist, nicht noch einmal). `null` = nichts zu tun
 */
export function anwenden<T, R>(frisch: readonly R[], u: Unterschied<T>, key: { mein: (x: T) => string; frisch: (x: R) => string }, neu: (x: T) => R): R[] | null {
  const da = new Set(frisch.map(key.frisch));
  const dazu = u.dazu.filter((x) => !da.has(key.mein(x)));
  if (!dazu.length && !frisch.some((x) => u.weg.has(key.frisch(x)))) return null;
  return [...frisch.filter((x) => !u.weg.has(key.frisch(x))), ...dazu.map(neu)];
}

/**
 * Ergebnis der Antwort in den eigenen Stand: `gesendet` = eigene Liste beim Ausführen, `ergebnis` = was jetzt dort steht. Was der
 * Nutzer seitdem selbst geändert hat, bleibt
 */
export function uebernehmen<T>(jetzt: readonly T[], gesendet: readonly T[], ergebnis: readonly T[], key: (x: T) => string): T[] {
  const { dazu, weg } = unterschied(gesendet, ergebnis, key);
  const ist = new Set(jetzt.map(key));
  return [...jetzt.filter((x) => !weg.has(key(x))), ...dazu.filter((x) => !ist.has(key(x)))];
}

/** Pause vor dem zweiten Lesen in ms; Tests setzen 0 */
export const nachlesen = { ms: 1500 };

/**
 * Aktuelle Fassung vor dem Schreiben. Kurz nach einem eigenen Schreiben liefert Microsoft 365 manchmal noch die vorige: Weicht die
 * gelesene von der bekannten ab (`fassung`), und zwar in etwas, das diesen Auftrag betrifft (`auffaellig`), nach kurzer Pause
 * einmal neu lesen. Erst was dann noch abweicht, hat jemand anderes geändert. `abgelehnt`: diese Fassung wies der Dienst eben
 * als veraltet zurück (412), kommt sie noch einmal, ebenso
 */
export async function frischLesen<T>(lesen: () => Promise<T | null>, o: { fassung: (x: T) => string | undefined; bekannt?: string; abgelehnt?: string; auffaellig: (x: T) => boolean }): Promise<T | null> {
  const x = await lesen();
  if (!x) return null;
  const f = o.fassung(x);
  if (!(o.abgelehnt !== undefined && f === o.abgelehnt) && (f === o.bekannt || !o.auffaellig(x))) return x;
  await new Promise<void>((r) => setTimeout(r, nachlesen.ms));
  return lesen();
}

/** So oft lesen und schreiben, wenn der Dienst die Fassung ablehnt (412) */
export const VERSUCHE = 3;

/**
 * Teilnehmer, Kontakte und Kategorien: So lange muss dieselbe Fassung gelesen und abgelehnt werden. Vorher
 * liefert das Lesen eher noch einen alten Stand; ohne If-Match geschrieben, bekäme eine Absage, wer im neueren eingeladen ist
 */
export const KENNUNG_MS = 10 * 60_000;

/**
 * Ein gemeinsames Postfach lehnt teils dieselbe Kennung dauerhaft ab. Erst nach Freigabe durch den Aufrufer
 * (siehe `KENNUNG_MS`) im letzten Versuch einmal ohne If-Match schreiben, mit dem gerade gelesenen Stand.
 */
export function ifMatch(fassung: string | undefined, abgelehnt: string | undefined, versuch: number, art: string, ohneErlaubt = true): Record<string, string> {
  if (!fassung) return {};
  if (versuch < VERSUCHE - 1 || fassung !== abgelehnt || !ohneErlaubt) return { "if-match": `W/"${fassung}"` };
  // i18n-ignore (Protokoll, nicht für Nutzer)
  appLog("warn", "abgleich", `${art}: dieselbe Fassung mehrfach abgelehnt (412), ohne If-Match geschrieben`);
  return {};
}

/** Gemeinsame Postfächer: erst nach einer weiteren Runde mit derselben abgewiesenen Kennung wie bei Teilnehmern. */
export function kennungsSchutz(op: GraphOp, ctx: ExecContext) {
  const jetzt = ctx.now ?? Date.now;
  let abgewiesen = op.data?.abgewiesen as { fassung: string; seit: number } | undefined;
  const merken = async (neu: typeof abgewiesen) => {
    abgewiesen = neu;
    await ctx.merke?.({ data: { abgewiesen: neu }, nurAuftrag: true });
  };
  return {
    gelesen: async (fassung?: string) => {
      if (abgewiesen && abgewiesen.fassung !== fassung) await merken(undefined);
    },
    ohneErlaubt: (fassung?: string) => !!abgewiesen && abgewiesen.fassung === fassung && jetzt() - abgewiesen.seit >= KENNUNG_MS,
    abgelehnt: async (fassung?: string) => {
      if (fassung && (!abgewiesen || abgewiesen.seit > jetzt())) await merken({ fassung, seit: jetzt() });
    },
  };
}

export const klein = (x: string) => x.trim().toLowerCase();
