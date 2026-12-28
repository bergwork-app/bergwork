// #364 (Windows-Abnahme 0.1.86, RB2): Die stille Prüfung läuft ca. 20 s nach dem Start. Ein Klick auf „Nach Updates
// suchen …“ in dieser Zeit tat sichtbar nichts (platform/update.ts `checkForUpdates` kehrte bei `checking` zurück),
// später erschien stumm „Update bereit“. Jetzt hängt sich die Suche von Hand an die laufende Prüfung und meldet deren
// Ende wie eine Suche von Hand: Fund → Update-Dialog, nichts → „aktuell“, Fehler → Fehlermeldung. Eine übersprungene
// Version (`skip`, nach dem Rückweg) lässt die stille Prüfung aus – dann sucht sie danach selbst von Hand.
import { expect, test, type Page } from "@playwright/test";

type Check = { manual?: boolean };
type W = {
  __bergworkMod(n: string): Promise<unknown>;
  __checks?: Check[];
  __finish?: (r: { info?: unknown; error?: string }) => void;
  __TAURI_INTERNALS__?: unknown;
};
type Update = { checkForUpdates(o?: { quiet?: boolean }): Promise<unknown> };
type Ui = { getUI(): { dialog: { type: string } | null } };
type Log = { recentLog(): string[] };

const INFO = { version: "0.1.86", currentVersion: "0.1.85", notes: { de: "- Suche von Hand", en: "- Manual check" }, stateVersions: [2, 3, 4] };

async function ruhe(page: Page) {
  for (let i = 0; i < 3; i += 1) {
    const tip = page.getByRole("button", { name: "Verstanden" }).first();
    if (!(await tip.isVisible().catch(() => false))) return;
    await tip.click({ timeout: 3_000 }).catch(() => undefined);
  }
}

/** Rust-Seite nachbilden: `update_check` wartet, bis der Test sie mit `__finish` beendet; dann die stille Prüfung starten */
async function stillePruefungLaeuft(page: Page, skip?: string) {
  await page.goto("#/personal/mail");
  await expect(page.locator(".titlebar-search")).toBeVisible();
  await ruhe(page);
  await page.evaluate(async (skip) => {
    const w = window as unknown as W;
    w.__checks = [];
    w.__TAURI_INTERNALS__ = {
      transformCallback: () => 0,
      invoke: async (cmd: string, args?: Check) => {
        if (cmd === "update_status") return { supported: true, channel: "stable", currentVersion: "0.1.85", skip };
        if (cmd !== "update_check") return null;
        w.__checks!.push({ manual: args?.manual });
        return new Promise((resolve, reject) => {
          w.__finish = (r) => (r.error ? reject(r.error) : resolve(r.info ?? null));
        });
      },
    };
    const u = (await w.__bergworkMod("platform/update")) as Update;
    // wie der Zeitgeber 20 s nach dem Start
    void u.checkForUpdates({ quiet: true });
  }, skip);
  await expect.poll(() => checks(page)).toEqual([{ manual: false }]);
}

const checks = (page: Page) => page.evaluate(() => (window as unknown as W).__checks ?? []);
const finish = (page: Page, r: { info?: unknown; error?: string }) => page.evaluate((r) => (window as unknown as W).__finish!(r), r);
const dialogTyp = (page: Page) => page.evaluate(async () => ((await (window as unknown as W).__bergworkMod("store/ui")) as Ui).getUI().dialog?.type ?? null);

/** echter Klick im Kontomenü; der Eintrag zeigt die laufende Suche */
async function handsuche(page: Page) {
  await page.getByRole("button", { name: "Konto", exact: true }).click();
  await page.getByRole("menuitem", { name: "Suche nach Updates…" }).click();
  // der Klick lädt platform/update nach: erst wenn die Suche von Hand angehängt ist, endet die stille Prüfung
  await expect.poll(() => page.evaluate(async () => ((await (window as unknown as W).__bergworkMod("platform/applog")) as Log).recentLog().some((l) => l.includes("Suche von Hand wartet auf die laufende stille Prüfung")))).toBe(true);
}

test("Handsuche während der stillen Prüfung, Fund: der Update-Dialog öffnet sich", async ({ page }) => {
  await stillePruefungLaeuft(page);
  await handsuche(page);
  await finish(page, { info: INFO });
  const dialog = page.getByRole("dialog", { name: "Update auf 0.1.86" });
  await expect(dialog).toBeVisible();
  await expect(dialog).toContainText("Suche von Hand");
  expect(await dialogTyp(page)).toBe("update");
  // angehängt, keine zweite Suche
  expect(await checks(page)).toEqual([{ manual: false }]);
});

test("Handsuche während der stillen Prüfung, nichts gefunden: Meldung „aktuell“", async ({ page }) => {
  await stillePruefungLaeuft(page);
  await handsuche(page);
  await finish(page, {});
  await expect(page.locator(".app-toast").filter({ hasText: "berg:work Projects ist aktuell (0.1.85)" })).toBeVisible();
  expect(await dialogTyp(page)).toBeNull();
  expect(await checks(page)).toEqual([{ manual: false }]);
});

test("Handsuche während der stillen Prüfung, Fehler: Fehlermeldung mit „Erneut versuchen“", async ({ page }) => {
  await stillePruefungLaeuft(page);
  await handsuche(page);
  await finish(page, { error: "Netzwerk weg" });
  const toast = page.locator(".app-toast").filter({ hasText: "Suche nach Updates fehlgeschlagen" });
  await expect(toast).toBeVisible();
  await expect(toast.getByRole("button", { name: "Erneut versuchen" })).toBeVisible();
  expect(await dialogTyp(page)).toBeNull();
});

test("Handsuche während der stillen Prüfung nach dem Rückweg (skip 0.1.86): sucht danach von Hand und zeigt das Update", async ({ page }) => {
  await stillePruefungLaeuft(page, "0.1.86");
  await handsuche(page);
  // still: Rust lässt die übersprungene Version aus
  await finish(page, {});
  await expect.poll(() => checks(page)).toEqual([{ manual: false }, { manual: true }]);
  await finish(page, { info: INFO });
  await expect(page.getByRole("dialog", { name: "Update auf 0.1.86" })).toBeVisible();
  await expect(page.locator(".app-toast").filter({ hasText: "ist aktuell" })).toHaveCount(0);
});
