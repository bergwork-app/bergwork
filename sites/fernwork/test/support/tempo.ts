// Time guards that measure the machine's capacity along with the product (docs/testing/STRATEGY.md, "Tempo-Tests"). The
// core is shared with berg:work Projects (packages/test-tempo): a fixed task before and after the measurement, compared
// with this machine's quiet value, and the share of the machine other processes used in between (browser.mjs judges). In a spec:
//
//   import { tempo } from './support/tempo';   (from test/support/)
//   const messung = tempo.start();             // while the editor is idle, before the action starts
//   const ms = …;                              // measured as before
//   messung.ende();                            // optional: once the editor is idle again, when the limits are checked later
//   messung.unter('zoom sharp', ms, 500);      // instead of expect(ms).toBeLessThanOrEqual(500)
//
// Within the limit: green, on any machine. Over it on a machine with room: red, at once (a soft expect). Over it on a
// machine that was too full: the rest of the test still runs and can turn it red; otherwise the test ends as skipped
// with the annotation `nicht-gemessen`, counts as neither red nor green (test/reporters/history.ts) and stays on the
// catch-up list (packages/test-tempo/liste.mjs, `npm run test:nachholen -w fernwork`) until it was measured.
// Never start() or ende() between the action and what is measured: the task blocks this process for about 50 ms (the
// first one in a worker about 0.5 s, it compiles).
import { availableParallelism, loadavg } from 'node:os';
import { relative } from 'node:path';
import type { TestInfo } from 'playwright/test';
import { expect, test } from 'playwright/test';
import { FREI, urteileImBrowser } from '../../../../packages/test-tempo/browser.mjs';
import { fenster, type Anteile } from '../../../../packages/test-tempo/fremdlast.mjs';
import { melde, NICHT_GEMESSEN, type Ergebnis } from '../../../../packages/test-tempo/liste.mjs';
import { alsEintrag, eiche, RUHIG, ruhewert, UNGEEICHT } from '../../../../packages/test-tempo/tempo.mjs';
import { testNameFromTitlePath } from './known-failures.mjs';

export interface Messung {
  /** Ends the capacity measurement. `unter` does it when nobody did. */
  ende(): void;
  /** Judges `ms` against `limit` (milliseconds on a quiet machine). */
  unter(name: string, ms: number, limit: number): Ergebnis;
}
interface Wert { name: string; ms: number; limit: number; ergebnis: Ergebnis; text: string; eintrag: ReturnType<typeof alsEintrag> & Partial<Anteile> }

const RANG: Record<Ergebnis, number> = { gruen: 0, 'nicht-gemessen': 1, rot: 2 };
const prozent = (x: number) => `${Math.round(x * 100)} %`;

class Sammler {
  readonly werte: Wert[] = [];

  start(): Messung {
    const vor = eiche().wand;
    const fertig = fenster();
    let rahmen: { vor: number; nach: number; ruhe: number | null; load: number; anteile: Anteile | null } | undefined;
    const ende = () => {
      if (rahmen) return rahmen;
      // FW_TEMPO_PROBE: the shares of a made-up machine, only for test/unit/pdf-editor/tempo.test.mjs.
      const anteile = process.env.FW_TEMPO_PROBE ? JSON.parse(process.env.FW_TEMPO_PROBE) as Anteile : fertig();
      rahmen = { vor, nach: eiche().wand, ruhe: ruhewert()?.wand ?? null, load: loadavg()[0] / availableParallelism(), anteile };
      return rahmen;
    };
    return {
      ende,
      unter: (name, ms, limit) => {
        const { anteile, ...eichung } = ende();
        const wert = { ms, ...eichung };
        const ergebnis = ms <= limit ? 'gruen' : urteileImBrowser(wert, anteile, limit);
        const text = `${name}: ${ms.toFixed(0)} ms (limit ${limit} ms), calibration ${vor.toFixed(1)}/${eichung.nach.toFixed(1)} ms ` +
          `(${eichung.ruhe === null ? UNGEEICHT : `quiet ${eichung.ruhe.toFixed(1)} ms`})` +
          `${anteile ? `, machine: others ${prozent(anteile.fremd)}, own ${prozent(anteile.eigen)}, steal ${prozent(anteile.steal)}` : ''}`;
        this.werte.push({ name, ms, limit, ergebnis, text, eintrag: { ...alsEintrag(wert, limit), ...anteile } });
        if (ergebnis === 'rot') expect.soft(ms, text).toBeLessThanOrEqual(limit);
        return ergebnis;
      },
    };
  }

  /** At the end of the test: one line for the catch-up list, and `nicht-gemessen` as the status of a test without a verdict. */
  abschluss(testInfo: TestInfo): void {
    if (!this.werte.length) return;
    const anteil = (wert: Wert) => wert.ms / wert.limit;
    const schlecht = [...this.werte].sort((a, b) => RANG[b.ergebnis] - RANG[a.ergebnis] || anteil(b) - anteil(a))[0];
    const file = relative(testInfo.config.rootDir, testInfo.file).split('\\').join('/');
    melde({
      projekt: 'fernwork', test: `${file} › ${testNameFromTitlePath(testInfo.titlePath)} [${testInfo.project.name}]`,
      zeile: testInfo.line, ergebnis: schlecht.ergebnis, messung: schlecht.name, ...schlecht.eintrag, art: process.env.FW_TEST_KIND ?? 'agent',
    });
    for (const wert of this.werte) testInfo.annotations.push({ type: 'tempo', description: `${wert.ergebnis}: ${wert.text}` });
    if (schlecht.ergebnis !== NICHT_GEMESSEN) return;
    const grund = this.werte.filter(wert => wert.ergebnis === NICHT_GEMESSEN).map(wert => wert.text).join('; ');
    testInfo.annotations.push({ type: NICHT_GEMESSEN, description: grund });
    if (testInfo.status === 'passed') testInfo.skip(true, `not measured, the machine had no capacity for a verdict: ${grund}`);
  }
}

const sammler = new WeakMap<TestInfo, Sammler>();

export const tempo = {
  start(): Messung {
    const info = test.info();
    if (!sammler.has(info)) sammler.set(info, new Sammler());
    return sammler.get(info)!.start();
  },
};

/**
 * A catch-up run holds only time guards: each waits up to 2 min for a machine with room. `heavy --exclusive` alone is no
 * quiet (PC, 2026-12-22: jobs outside the queue used up to 82 %), so this looks at the other processes too.
 */
async function ruheAbwarten(): Promise<void> {
  const grenze = (ruhewert()?.wand ?? Infinity) * RUHIG;
  for (const bis = Date.now() + 120_000; Date.now() < bis;) {
    const ende = fenster();
    await new Promise(resolve => setTimeout(resolve, 2_000));
    const anteile = ende();
    if ((!anteile || anteile.fremd + anteile.steal <= FREI) && eiche().wand <= grenze) return;
  }
}

/** The automatic fixture around every test (./playwright-test.ts); costs nothing in a test that measures no time. */
export async function mitTempo(use: () => Promise<void>, testInfo: TestInfo): Promise<void> {
  if (process.env.TEMPO_STRENG) await ruheAbwarten();
  await use();
  sammler.get(testInfo)?.abschluss(testInfo);
}
