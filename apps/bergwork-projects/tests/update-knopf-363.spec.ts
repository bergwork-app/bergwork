// #363 (Windows-Abnahme RB2, 0.1.84 → 0.1.85): Nach „Nach Updates suchen …“ öffnete ein echter Klick auf „Update bereit –
// neu starten“ (Titelleiste, Kontomenü) keinen Dialog. Ursache: Die Suche von Hand öffnet den Update-Dialog selbst
// (platform/update.ts `check`); der Klick traf dessen Hintergrund, der schließt (ui/primitives `Dialog`), nicht den
// Knopf dahinter. Hier: Stand „geladen“ wie nach dem Rückweg (skip = die geladene Version) und ohne, echte Klicks auf
// beide Wege, „Jetzt neu starten“ ruft `update_install`. Dazu die Titelleiste mit dem Knopf bei 1100–1600 px.
// Bilder mit BERGWORK_SHOTS=<ordner>.
import { expect, test, type Page } from "@playwright/test";

const shots = process.env.BERGWORK_SHOTS;
type W = { __bergworkMod(n: string): Promise<unknown>; __invoked?: string[]; __TAURI_INTERNALS__?: unknown };
type UpdateState = { setUpdateState(p: Record<string, unknown>): void };
type Ui = { openDialog(d: { type: string }): void; getUI(): { dialog: { type: string } | null } };

async function ruhe(page: Page) {
  for (let i = 0; i < 3; i += 1) {
    const tip = page.getByRole("button", { name: "Verstanden" }).first();
    if (!(await tip.isVisible().catch(() => false))) return;
    await tip.click({ timeout: 3_000 }).catch(() => undefined);
  }
}

/** Stand wie nach „Nach Updates suchen …“ auf 0.1.84: 0.1.85 geladen; `skip` = nach dem Rückweg übersprungen */
async function geladen(page: Page, skip?: string) {
  await page.goto("#/personal/mail");
  await expect(page.locator(".titlebar-search")).toBeVisible();
  await ruhe(page);
  await page.evaluate(async (skip) => {
    const w = window as unknown as W;
    const u = (await w.__bergworkMod("platform/update-state")) as UpdateState;
    u.setUpdateState({
      loaded: true,
      supported: true,
      channel: "stable",
      currentVersion: "0.1.84",
      skip,
      phase: "ready",
      info: { version: "0.1.85", currentVersion: "0.1.84", notes: { de: "- Mail-Zeichen an jedem Kollegen", en: "- Mail sign on every colleague" }, stateVersions: [2, 3] },
    });
    // Rust-Seite nachbilden: nur mitschreiben, welche Befehle kommen
    w.__invoked = [];
    w.__TAURI_INTERNALS__ = { invoke: async (cmd: string) => (w.__invoked!.push(cmd), null), transformCallback: () => 0 };
  }, skip);
  await expect(page.locator("button.titlebar-update")).toBeVisible();
}

const dialogTyp = (page: Page) => page.evaluate(async () => ((await (window as unknown as W).__bergworkMod("store/ui")) as Ui).getUI().dialog?.type ?? null);
const invoked = (page: Page) => page.evaluate(() => (window as unknown as W).__invoked ?? []);

async function jetztNeuStarten(page: Page) {
  const dialog = page.getByRole("dialog", { name: "Update auf 0.1.85" });
  await expect(dialog).toBeVisible();
  await expect(dialog).toContainText("Mail-Zeichen an jedem Kollegen");
  await dialog.getByRole("button", { name: "Jetzt neu starten" }).click();
  await expect.poll(() => invoked(page)).toContain("update_install");
}

for (const skip of [undefined, "0.1.85"]) {
  const fall = skip ? "nach dem Rückweg (skip 0.1.85)" : "ohne Rückweg";
  test(`Titelleiste „Update bereit – neu starten“ ${fall}: Klick öffnet den Dialog, „Jetzt neu starten“ installiert`, async ({ page }) => {
    await geladen(page, skip);
    await expect(page.locator("button.titlebar-update")).toHaveAttribute("data-tip", "Update auf 0.1.85");
    await page.locator("button.titlebar-update").click();
    expect(await dialogTyp(page)).toBe("update");
    await jetztNeuStarten(page);
  });

  test(`Kontomenü „Update bereit – neu starten“ ${fall}: Klick öffnet den Dialog, „Jetzt neu starten“ installiert`, async ({ page }) => {
    await geladen(page, skip);
    await page.getByRole("button", { name: "Konto", exact: true }).click();
    await page.getByRole("menuitem", { name: "Update bereit – neu starten" }).click();
    expect(await dialogTyp(page)).toBe("update");
    await jetztNeuStarten(page);
  });
}

test("Abnahme RB2 nachgestellt: Update-Dialog schon offen (Suche von Hand), Klick auf den Knopf dahinter schließt ihn nur", async ({ page }) => {
  await page.setViewportSize({ width: 1186, height: 752 });
  await geladen(page, "0.1.85");
  // wie `check` nach „Nach Updates suchen …“ mit Fund
  await page.evaluate(async () => ((await (window as unknown as W).__bergworkMod("store/ui")) as Ui).openDialog({ type: "update" }));
  await expect(page.getByRole("dialog", { name: "Update auf 0.1.85" })).toBeVisible();
  // Mausklick auf die Stelle des Knopfs (wie die Abnahme: Bildschirmklick, keine Prüfung, was obenauf liegt)
  const box = (await page.locator("button.titlebar-update").boundingBox())!;
  await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2);
  await expect(page.getByRole("dialog")).toHaveCount(0);
  expect(await dialogTyp(page)).toBeNull();
  // genau der Befund der Abnahme; der nächste Klick öffnet ihn
  await page.locator("button.titlebar-update").click();
  await jetztNeuStarten(page);
});

for (const width of [1101, 1186, 1300, 1440, 1536, 1600, 1920]) {
  test(`Titelleiste ${width} px mit „Update bereit“: nichts liegt über dem Suchfeld`, async ({ page }) => {
    await page.setViewportSize({ width, height: 800 });
    await geladen(page);
    // Fensterknöpfe der Desktop-App (je 46 px) und der Aktivitäten-Knopf (Laden des Updates) nachbilden
    await page.evaluate(() => {
      const bar = document.querySelector("header.titlebar")!;
      const wc = document.createElement("div");
      wc.className = "winctl";
      wc.style.cssText = "flex:0 0 138px;height:30px";
      bar.appendChild(wc);
      const act = document.createElement("button");
      act.className = "app-icon-btn";
      act.setAttribute("aria-label", "Aktivitäten (nachgebildet)");
      act.style.cssText = "flex:0 0 32px;height:32px";
      bar.insertBefore(act, bar.querySelector(".titlebar-update"));
    });
    await page.evaluate(() => new Promise<void>((r) => requestAnimationFrame(() => requestAnimationFrame(() => r()))));
    const overlap = await page.evaluate(() => {
      const search = document.querySelector<HTMLElement>(".titlebar-search")!;
      const s = search.getBoundingClientRect();
      const out: string[] = [];
      for (const el of search.querySelectorAll<HTMLElement>("*")) {
        const r = el.getBoundingClientRect();
        if (r.width && getComputedStyle(el).display !== "none" && r.right > s.right + 0.5) out.push(`ragt heraus: ${el.tagName}`);
      }
      for (const el of document.querySelectorAll<HTMLElement>(".titlebar button:not(.titlebar-search), .titlebar .winctl")) {
        const r = el.getBoundingClientRect();
        if (r.width && r.left < s.right - 0.5 && r.right > s.left + 0.5) out.push(`über dem Suchfeld: ${el.getAttribute("aria-label") ?? el.className}`);
      }
      return out;
    });
    if (width === 1186) await page.locator("header.titlebar").screenshot({ path: shots ? `${shots}/titelleiste-update-1186.png` : test.info().outputPath("titelleiste-update-1186.png") });
    expect(overlap).toEqual([]);
    await expect(page.locator("button.titlebar-update")).toContainText("Update bereit – neu starten");
  });
}
