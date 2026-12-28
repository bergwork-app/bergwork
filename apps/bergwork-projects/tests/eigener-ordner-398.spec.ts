// #398: Hauptablage als selbst gewählter Ordner, der weg ist – was der Überblick zeigt. Bis 0.1.100 stand dort „Aktuell,
// Eigener Ordner“. Desktop-Vorschau mit simulierter Platte (Prüfmandant); den Stand des Ordners gibt
// demo/gross-disk.ts `__bwOrdnerStand` vor. Bilder mit BERGWORK_SHOTS=<ordner>.
import { expect, test, type Page } from "@playwright/test";
import { oeffneUeberblick, startRuhig } from "./laden";

test.describe.configure({ timeout: 120_000 });
const ORDNER = "/Eigene Platte/Bauprojekte";

/** Hauptablage selbst wählen; ihr Ordner hat auf der Platte diesen Stand */
async function gewaehlt(page: Page, stand: string) {
  await page.goto("?seed=gross&e2e=1&haupt=1#/company/projects");
  await startRuhig(page);
  await page.evaluate(
    async ({ stand, ORDNER }) => {
      const w = window as unknown as { __bwOrdnerStand: Record<string, string>; __bergworkMod(n: string): Promise<unknown>; __bergworkTest: { store: { applyExternal(fn: (d: unknown) => void): void } } };
      w.__bwOrdnerStand = { [ORDNER]: stand };
      const m = (await w.__bergworkMod("platform/sync-scopes")) as { chooseMainFolder(d: unknown, id: string, path: string): boolean };
      w.__bergworkTest.store.applyExternal((d) => void m.chooseMainFolder(d, "web", ORDNER));
    },
    { stand, ORDNER },
  );
  return oeffneUeberblick(page);
}

for (const [stand, text, knopf] of [
  ["fehlt", "Ordner fehlt auf diesem PC", "Ordner zuordnen …"],
  ["laufwerk", "Nicht verbunden", "Neu einlesen"],
  ["zugriff", "Kein Zugriff", "Neu einlesen"],
] as const) {
  test(`selbst gewählter Ordner, Stand „${stand}“: „${text}“ mit „${knopf}“`, async ({ page }) => {
    const dialog = await gewaehlt(page, stand);
    const problem = dialog.locator('[data-problem="ablage:main"]');
    await expect(problem).toContainText(text);
    await expect(problem.locator(".app-btn.is-primary")).toHaveText(knopf);
    // der Bereich oben zählt nur Gelöschtes als „fehlt“
    await expect(dialog.locator('[data-bereich="ablagen"]')).toContainText(stand === "fehlt" ? "1 Ordner fehlt" : "1 zu beheben");
    if (process.env.BERGWORK_SHOTS) await page.screenshot({ path: `${process.env.BERGWORK_SHOTS}/398-${stand}.png` });
    if (stand === "laufwerk") {
      // eingesteckt: „Neu einlesen“ räumt auf. Einstecken und Klick im selben Augenblick: Die App sieht auch von selbst nach
      // und nahm den Hinweis unter Last vor dem Klick weg, der Klick wartete dann bis zum Test-Ende (Oracle 24.12.2026)
      await problem.locator(".app-btn.is-primary").evaluate((el, ordner) => {
        (window as unknown as { __bwOrdnerStand: Record<string, string> }).__bwOrdnerStand[ordner] = "da";
        (el as HTMLElement).click();
      }, ORDNER);
      await expect(problem).toHaveCount(0);
      await expect(dialog.locator('.ueb-ablagen [data-ablage="main"]')).toContainText("Aktuell");
    }
  });
}
