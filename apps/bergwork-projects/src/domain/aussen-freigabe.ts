// Freigaben der Außenwirkung (domain/aussen.ts): Der Nutzer hat ausdrücklich etwas gewählt, das anderen Post schickt
// (Person zugewiesen, „Einladung senden“). Ohne Abhängigkeiten, damit die Oberfläche es statisch importiert: Die Freigabe
// steht fest, bevor die Änderung läuft (#356; früher kam sie über einen nicht abgewarteten `import()` und galt, wenn sie zu
// spät kam, 60 s für alles an diesem Eintrag).
//
// Eine Freigabe gilt nur für genau diese eine Aktion:
// - an den Eintrag gebunden und, wenn angegeben, an die Art (Planner-Zuweisung) und die gewählten Personen;
// - einmalig: der nächste Abgleich der Änderungen (graph/sync.ts `holdAussen`) nimmt alle offenen Freigaben, ob benutzt
//   oder nicht; was dort nicht gedeckt ist, wird erfragt;
// - höchstens `FREIGABE_MS` alt (läuft kein Abgleich, z. B. Vorschau ohne Konto).

/** Art wie `AussenArt` in domain/aussen.ts (hier ohne Import) */
type Art = "invite" | "update" | "cancel" | "assign" | "response";

export interface FreigabeBindung {
  art: Art;
  /** Personen-IDs bzw. Adressen, an die genau diese Aktion geht */
  an: readonly string[];
}

interface Freigabe {
  at: number;
  art?: Art;
  an?: Set<string>;
}

export const FREIGABE_MS = 10_000;
let offen = new Map<string, Freigabe[]>();

const low = (x: string) => x.trim().toLowerCase();

/**
 * Der Nutzer hat gerade ausdrücklich „Senden“ bzw. „Zuweisen“ gewählt (Knopf mit sichtbaren Empfängern, Person mit
 * angekündigter Mail). Ohne `nur`: alles, was diese Änderung des Eintrags verschickt (die Empfänger standen am Knopf).
 */
export function aussenFreigeben(ref: string | undefined, nur?: FreigabeBindung) {
  if (!ref) return;
  const f: Freigabe = { at: Date.now(), ...(nur ? { art: nur.art, an: new Set(nur.an.map(low)) } : {}) };
  offen.set(ref, [...(offen.get(ref) ?? []), f]);
}

export type Freigaben = ReadonlyMap<string, readonly Freigabe[]>;

/** Die Änderung am Sendeknopf vor dem nächsten Tastendruck erfassen (#430). */
export const hatOffeneFreigabe = () => offen.size > 0;

/** Alle offenen Freigaben nehmen (verbraucht, ob benutzt oder nicht); zu alte fallen weg */
export function nimmAussenFreigaben(now = Date.now()): Freigaben {
  const out = new Map<string, Freigabe[]>();
  for (const [ref, list] of offen) {
    const frisch = list.filter((f) => now - f.at < FREIGABE_MS);
    if (frisch.length) out.set(ref, frisch);
  }
  offen = new Map();
  return out;
}

type Empfaenger = { art: string; email: string; ref?: string };

/** Deckt eine der Freigaben dieser Einträge diesen Empfänger (Art und Person bzw. Adresse)? */
export function deckt(frei: Freigaben, refs: readonly string[], x: Empfaenger): boolean {
  return refs.some((r) => (frei.get(r) ?? []).some((f) => (!f.art || f.art === x.art) && (!f.an || (!!x.ref && f.an.has(low(x.ref))) || f.an.has(low(x.email)))));
}

/** Deckt eine der Freigaben dieser Einträge jeden Empfänger? */
export function deckenFreigaben(frei: Freigaben, refs: readonly string[], an: readonly Empfaenger[]): boolean {
  return an.length > 0 && an.every((x) => deckt(frei, refs, x));
}

/** Für Tests */
export function vergissAussenFreigaben() {
  offen = new Map();
}
