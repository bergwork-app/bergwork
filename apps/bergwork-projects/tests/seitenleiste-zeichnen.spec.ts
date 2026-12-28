// Reiterwechsel zeichnet die Projektleiste nicht neu, ein Projektwechsel höchstens einmal (interne Notiz/
// reiterwechsel-0119.md): 0.1.18 zeichnete sie bei jedem Reiterwechsel zweimal (Ref-Rückruf setzte denselben Zustand)
// und rechnete dabei jedes Mal die Gruppen aller Projekte – die Reiterwechsel wurden 5–20 ms langsamer als 0.1.17.
// Gezählt wird über den Haken der React-Entwicklerwerkzeuge: nach jedem Übernehmen (Commit) prüfen, ob die
// Seitenleiste neue Hook-Objekte hat (= ihre Funktion lief und wurde übernommen).
import { expect, test, type Page } from "@playwright/test";

test.use({ viewport: { width: 1440, height: 900 } });

test.beforeEach(async ({ page }) => {
  await page.addInitScript(() => {
    type Fiber = { memoizedState: object | null; alternate: Fiber | null; return: Fiber | null };
    const w = window as unknown as { __sidebarRenders: number; __REACT_DEVTOOLS_GLOBAL_HOOK__: unknown };
    const seen = new WeakSet<object>();
    w.__sidebarRenders = 0;
    const check = () => {
      const el = document.querySelector(".sidebar");
      if (!el) return;
      const key = Object.keys(el).find((k) => k.startsWith("__reactFiber$"));
      // <aside class="sidebar"> ist das oberste Element der Komponente: deren Faser liegt direkt darüber
      const sidebar = key ? (el as unknown as Record<string, Fiber>)[key]!.return : null;
      for (const f of [sidebar, sidebar?.alternate]) {
        const hooks = f?.memoizedState;
        if (hooks && !seen.has(hooks)) {
          seen.add(hooks);
          w.__sidebarRenders += 1;
        }
      }
    };
    const noop = () => {};
    w.__REACT_DEVTOOLS_GLOBAL_HOOK__ = { supportsFiber: true, renderers: new Map(), inject: () => 1, onCommitFiberRoot: check, onCommitFiberUnmount: noop, onPostCommitFiberRoot: noop, onScheduleFiberRoot: noop, checkDCE: noop };
  });
});

const renders = (page: Page) => page.evaluate(() => (window as unknown as { __sidebarRenders: number }).__sidebarRenders);

/**
 * bis alle Bereiche geparst sind (store.ts `whenHydrated`) und sich die Zahl 3 s nicht mehr ändert (Vorladen). Unter
 * Last (Oracle, 8 Worker) kam das Parsen im Leerlauf erst nach den früheren 1,5 s und zeichnete im zweiten Rundgang.
 * Nicht über die Marke `bw:hydrated`: `page.clock` ersetzt `performance.mark`/`getEntriesByName` (gibt nichts zurück),
 * das Warten lief immer 15 s ins Leere und der Test an die 30-s-Grenze (Oracle 26.11.: 5 von 15 Läufen 31–33 s).
 */
async function settled(page: Page): Promise<number> {
  await page.evaluate(async () => {
    const { whenHydrated } = await window.__bergworkMod("store/store");
    await Promise.race([whenHydrated(), new Promise((r) => setTimeout(r, 15_000))]);
  });
  let last = -1;
  for (let i = 0; i < 40; i += 1) {
    const now = await renders(page);
    if (now === last) return now;
    last = now;
    await page.waitForTimeout(3000);
  }
  return last;
}

test("Reiterwechsel zeichnet die Projektleiste nicht neu, Projektwechsel höchstens einmal", async ({ page }) => {
  // Uhr fest: Endet ein Termin der Beispieldaten mitten im Rundgang, zeichnet die Leiste zu Recht neu
  // (shell/useCountClock.ts) – auf Oracle traf das je nach Uhrzeit (4 statt 3). Zeitgeber laufen weiter.
  await page.clock.setFixedTime(new Date());
  await page.goto("#/project/p-sonnenhain/tasks");
  await page.locator(".sidebar .project-row").first().waitFor();
  const tabs = ["mail", "files", "calendar", "notes", "tasks"];
  const tour = async () => {
    for (const tab of tabs) {
      await page.click(`.tabbar [data-tab='${tab}']`);
      await expect(page.locator(`.tabbar [data-tab='${tab}'][aria-selected='true']`)).toBeVisible();
      await page.waitForTimeout(300);
    }
  };
  // erste Runde: Reiter legen beim ersten Öffnen ggf. etwas an (Notizen: Notizbuch des Projekts) – das zeichnet zu Recht
  await tour();
  const base = await settled(page);
  expect(base).toBeGreaterThan(0);
  await tour();
  expect(await renders(page)).toBe(base);
  // anderes Projekt: die gewählte Zeile wechselt – einmal zeichnen, nicht zweimal
  const other = page.locator(".sidebar .project-row:not(.is-selected)").first();
  const id = await other.getAttribute("data-project");
  await other.click();
  await expect(page).toHaveURL(new RegExp(`/project/${id}/`));
  await page.waitForTimeout(500);
  expect(await renders(page)).toBeLessThanOrEqual(base + 1);
});
