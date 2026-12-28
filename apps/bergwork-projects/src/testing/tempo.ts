// Tempo-Prüfungen in vitest (#385): `tempoIt` statt `it`, Grenze über `t.unter`, nie `expect(ms).toBeLessThan`.
// Eichung, Urteil (gruen, rot, nicht-gemessen) und Nachhol-Liste stehen in packages/test-tempo. „Nicht gemessen“ ist
// übersprungen mit Grund und Messwerten (auch im JSON-Bericht, `meta.nichtGemessen`). Mit `TEMPO_STRENG=1`
// (npm run test:tempo, docs/PERFORMANCE.md) wartet die Prüfung erst auf Ruhe, und „nicht gemessen“ ist rot.
import process from "node:process";
import { it } from "vitest";
import { melde } from "../../../../packages/test-tempo/liste.mjs";
import { alsEintrag, alsText, eiche, RUHIG, ruhewert, UNGEEICHT, urteile, type Messwert, type Urteil } from "../../../../packages/test-tempo/tempo.mjs";

export { faktorVon, schnellster, starte, uhr, type Messwert } from "../../../../packages/test-tempo/tempo.mjs";

declare module "vitest" {
  interface TaskMeta {
    /** Tempo-Prüfung ohne Urteil: Grund und Messwerte */
    nichtGemessen?: string;
  }
}

export const STRENG = !!process.env.TEMPO_STRENG;

export interface Tempo {
  /** Messwert gegen seine Grenze (ms auf ruhiger Maschine) prüfen; das Urteil fällt am Ende des Tests */
  unter(name: string, wert: Messwert, grenze: number): void;
}

const RANG: Urteil[] = ["gruen", "nicht-gemessen", "rot"];
const warte = (ms: number) => new Promise((r) => setTimeout(r, ms));
const belastet = () => eiche().wand > (ruhewert()?.wand ?? Infinity) * RUHIG;
let gewarnt = false;
/** Warten auf Ruhe beim Nachholen, je Datei zusammen höchstens 1 min: der Lauf belegt die ganze heavy-Schlange */
let geduld = 30;

// i18n-ignore-start (Meldungen im Testbericht, keine Anzeige)
/** `it` mit Tempo-Grenze: rot, sobald ein Wert zu langsam ist; sonst übersprungen mit Grund, wenn einer kein Urteil hat */
export function tempoIt(name: string, fn: (t: Tempo) => void | Promise<void>, frist = 30_000) {
  it(name, async (ctx) => {
    if (!ruhewert()) {
      if (STRENG) throw new Error(UNGEEICHT);
      if (!gewarnt) console.error(UNGEEICHT);
      gewarnt = true;
    }
    if (STRENG) for (; geduld > 0 && belastet(); geduld -= 1) await warte(2000);
    const werte: { was: string; wert: Messwert; grenze: number; urteil: Urteil }[] = [];
    await fn({ unter: (was, wert, grenze) => void werte.push({ was, wert, grenze, urteil: urteile(wert, grenze) }) });
    // eine Zeile je Test für die Nachhol-Liste: das schlechteste Urteil, darin der Wert am weitesten an der Grenze
    const [schlechtester] = [...werte].sort((a, b) => RANG.indexOf(b.urteil) - RANG.indexOf(a.urteil) || b.wert.ms / b.grenze - a.wert.ms / a.grenze);
    if (!schlechtester) return;
    const { urteil, wert, grenze } = schlechtester;
    melde({ projekt: "projects", test: `${ctx.task.file.name} › ${ctx.task.name}`, ergebnis: urteil, ...alsEintrag(wert, grenze) });
    if (urteil === "gruen") return;
    const text = werte.filter((w) => w.urteil === urteil).map((w) => alsText(w.was, w.wert, w.grenze)).join("; ");
    if (urteil === "rot") throw new Error(`ZU LANGSAM: ${text}`);
    const grund = `${ruhewert() ? "NICHT GEMESSEN, Maschine zu voll" : UNGEEICHT}: ${text}`;
    ctx.task.meta.nichtGemessen = grund;
    if (STRENG) throw new Error(grund);
    console.warn(`${name}: ${grund}`);
    ctx.skip(grund);
  }, STRENG ? frist + 120_000 : frist);
}
// i18n-ignore-end
