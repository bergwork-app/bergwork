// #304 (Rückmeldung 03.12.2026: „nach A“): am echten Windows fehlte nach dem
// Hinausziehen einer Mail in den Explorer der Punkt „neu fertig“ am Aktivitäten-Knopf, obwohl das Protokoll
// `[mail-drag] … result=copy` meldete und die Datei im Explorer lag. Im Bild stand stattdessen der rote Fehlerpunkt: dort
// stand der Update-Fehler der Testumgebung (http-Endpunkt) in der Liste. Regel (Rückmeldung 03.12.): ein Anzeiger am Knopf,
// Fehler (rot) vor „läuft“ (Ring) vor „neu fertig“ (blau) – der blaue Punkt fehlt nur, solange ein Fehler in der Liste
// steht oder etwas läuft.
// Nachgebildet wie unter Windows: ein Fehler steht schon; die Brücke hält das Ziehen wie `DoDragDrop`, bis im Explorer
// losgelassen wird (≈ 3,5 s, Protokoll prepare 19:38:21 → copy 19:38:25), und meldet dann „copy“; das Loslassen bekommt
// der Explorer, die Seite erst danach wieder die Maus.
import { expect, test, type BrowserContext, type Page } from "@playwright/test";
import { klassisch } from "./darstellung";
import { freePort } from "./free-port";
import { spawn, type ChildProcess } from "node:child_process";

test.describe.configure({ timeout: 240_000 });
test.use({ viewport: { width: 1440, height: 900 } });

const mocks: ChildProcess[] = [];
async function startMock() {
  const port = await freePort();
  const child = spawn("npx", ["vite-node", "mock-graph/serve.ts", "--", "--port", String(port)], { stdio: "ignore", detached: true });
  mocks.push(child);
  const until = Date.now() + 60_000;
  while (Date.now() < until) {
    if (child.exitCode !== null) throw new Error(`Mock-Graph auf ${port} beendet (Code ${child.exitCode})`);
    const info = await fetch(`http://127.0.0.1:${port}/v1.0/$bergwork-mock`).then((r) => (r.ok ? r.json() : null)).catch(() => null);
    if (info) return { url: `http://127.0.0.1:${port}`, users: (info as { users: string[] }).users };
    await new Promise((r) => setTimeout(r, 300));
  }
  throw new Error(`Mock-Graph auf ${port} startet nicht`);
}
test.afterAll(() => {
  for (const m of mocks) {
    try {
      process.kill(-m.pid!, "SIGTERM");
    } catch {
      m.kill();
    }
  }
});

async function signIn(page: Page, mock: string, user: string) {
  await page.goto(`?seed=neu&graphMock=${encodeURIComponent(mock)}&graphUser=${encodeURIComponent(user)}`);
  await page.getByRole("button", { name: "Los geht’s" }).click();
  await page.getByRole("button", { name: /Mit Microsoft 365 anmelden/ }).click();
  await expect(page.locator(".fr-root")).toBeVisible({ timeout: 45_000 });
  for (let i = 0; i < 12 && (await page.locator(".fr-root").count()); i += 1) {
    const go = page.getByRole("button", { name: /Ohne Rundgang loslegen|Später einrichten/ }).first();
    if (await go.isVisible().catch(() => false)) {
      await go.click();
      continue;
    }
    const next = page.locator(".fr-foot").getByRole("button", { name: /Weiter|Überspringen/ }).first();
    if (await next.isVisible().catch(() => false)) await next.click();
    await page.waitForTimeout(400);
  }
  await expect(page.locator(".fr-root")).toHaveCount(0);
  const offer = page.locator(".tour-offer");
  if (await offer.isVisible().catch(() => false)) await offer.getByRole("button", { name: /Später|Nein|Schließen/ }).first().click().catch(() => undefined);
}

const ole = (page: Page) => page.evaluate(() => (window as unknown as { __ole: { started: number; ended?: number; paths: string[] }[] }).__ole);

/** Mail erst nach dem Nachbilden der Brücke zeichnen: im Build steht nach der Anmeldung schon die Mail-Ansicht, die
 * Zeilen tragen dann noch `draggable="true"` (Browser-Weg), und dasselbe Hash zeichnet nicht neu (Trace 4da881ab8, wie
 * #298). Darum über eine andere Ansicht zurück, bis keine Mail-Zeile mehr steht. */
async function zurMail(page: Page) {
  await page.evaluate(() => void (location.hash = "#/personal/tasks"));
  await expect(page.locator(".vl-row, .ml-row")).toHaveCount(0, { timeout: 30_000 });
  await page.evaluate(() => void (location.hash = "#/personal/mail"));
}

test("Hinausziehen bei stehendem Fehler: rot hat Vorrang; ist der Fehler weg, steht der Punkt „neu fertig“", async ({ page }) => {
  const mock = await startMock();
  await signIn(page, mock.url, mock.users[0]!);
  // Windows-Brücke wie DoDragDrop: hält, bis im Explorer losgelassen wird, dann „copy“ (vor dem Zeichnen der Liste, s. #298)
  await page.evaluate(async () => {
    const { platform } = await window.__bergworkMod("platform");
    const w = window as unknown as { __ole: { started: number; ended?: number; paths: string[] }[] };
    w.__ole = [];
    platform.kind = "tauri";
    platform.info.platform = "win32";
    platform.files = {
      ...(platform.files ?? {}),
      dragOut: (paths: string[]) =>
        new Promise<"copy">((resolve) => {
          const entry = { started: Date.now(), paths } as { started: number; ended?: number; paths: string[] };
          w.__ole.push(entry);
          setTimeout(() => ((entry.ended = Date.now()), resolve("copy")), 3500);
        }),
      preview: { ...(platform.files?.preview ?? {}), tempFile: async (name: string) => `C:\\Temp\\${name}` },
    };
  });
  // ein älterer Fehler steht schon (unter Windows: Update-Lauf fehlgeschlagen) – roter Punkt am Knopf
  await page.evaluate(async () => {
    const { startActivity } = await window.__bergworkMod("platform/activity");
    startActivity({ key: "update", kind: "update" }).fail(new Error("The configured updater endpoint must use a secure protocol like `https`."));
  });
  await zurMail(page);
  const rows = page.locator(".vl-row");
  await expect(rows.nth(1)).toBeVisible({ timeout: 90_000 });
  await expect.poll(() => page.evaluate(async () => !!(await window.__bergworkMod("store/store")).getState().graph?.lastSync), { timeout: 90_000 }).toBe(true);
  const button = page.locator(".titlebar-transfers");
  await expect(button.locator(".tr-dot")).toBeVisible();
  await expect(rows.first()).toHaveAttribute("draggable", "false");

  const b = (await rows.first().boundingBox())!;
  const x = b.x + Math.min(80, b.width / 2);
  const y = b.y + b.height / 2;
  await page.mouse.move(x, y);
  await page.mouse.down();
  await page.mouse.move(x + 12, y + 8, { steps: 3 });
  await page.mouse.move(x + 400, y + 40, { steps: 8 });
  // Übergabe an Windows: die Brücke hält das Ziehen; solange keine Rückmeldung über Fertiges
  await expect.poll(async () => (await ole(page)).length, { timeout: 30_000 }).toBe(1);
  await expect(button.locator(".tr-new")).toHaveCount(0);
  // das Hinausziehen läuft noch, der Fehler steht: genau ein Anzeiger – nur Rot, kein Ring daneben (#306)
  await expect.poll(() => page.evaluate(async () => (await window.__bergworkMod("platform/transfers")).getTransfers()[0]?.state)).toBe("running");
  await expect(button.locator(".tr-dot")).toBeVisible();
  await expect(button.locator(".tr-ring")).toHaveCount(0);
  // im Explorer losgelassen: die Brücke meldet „copy“; erst danach hat die Seite die Maus wieder
  await expect.poll(async () => !!(await ole(page))[0]!.ended, { timeout: 10_000 }).toBe(true);
  await page.mouse.up();
  expect((await ole(page))[0]!.paths[0]).toMatch(/\.eml$/);
  // ein Anzeiger: der Fehler steht noch – rot, kein blauer Punkt daneben; die Liste bleibt zu
  await expect.poll(() => page.evaluate(async () => (await window.__bergworkMod("platform/transfers")).getTransfers()[0]?.state)).toBe("done");
  await expect(button.locator(".tr-dot")).toBeVisible();
  await expect(button.locator(".tr-new")).toHaveCount(0);
  await expect(button).toHaveAttribute("aria-expanded", "false");
  // der nächste Update-Lauf gelingt (löst den Fehler ab): jetzt zeigt der Knopf, dass etwas Neues fertig ist
  await page.evaluate(async () => {
    const { startActivity } = await window.__bergworkMod("platform/activity");
    startActivity({ key: "update", kind: "update" }).done();
  });
  await expect(button.locator(".tr-dot")).toHaveCount(0);
  // (läuft gerade ein Abgleich, steht erst der Ring – danach der Punkt)
  await expect(button.locator(".tr-new")).toBeVisible({ timeout: 30_000 });
});

test("Ring vor Punkt: läuft etwas, zeigt der Knopf nur den Ring; danach wieder den Punkt „neu fertig“", async ({ page }) => {
  await page.goto("#/personal/mail");
  await expect(page.locator(".titlebar")).toBeVisible({ timeout: 60_000 });
  const button = page.locator(".titlebar-transfers");
  // fertig, noch nicht angesehen: blauer Punkt
  await page.evaluate(async () => {
    const { startTransfer } = await window.__bergworkMod("platform/transfers");
    startTransfer({ name: "2 .eml", kind: "download", outbound: true }).done();
  });
  await expect(button.locator(".tr-new")).toBeVisible();
  // eine Arbeit läuft (Abgleich): nur der Ring
  await page.evaluate(async () => {
    const { startActivity } = await window.__bergworkMod("platform/activity");
    (window as unknown as { __run: { done(): void } }).__run = startActivity({ key: "sync-304", kind: "sync", showAfter: 0 });
  });
  await expect(button.locator(".tr-ring")).toBeVisible();
  await expect(button.locator(".tr-new")).toHaveCount(0);
  await expect(button.locator(".tr-dot")).toHaveCount(0);
  // fertig: der Ring geht, der Punkt kommt wieder (noch nicht angesehen)
  await page.evaluate(() => (window as unknown as { __run: { done(): void } }).__run.done());
  await expect(button.locator(".tr-ring")).toHaveCount(0);
  await expect(button.locator(".tr-new")).toBeVisible();
});

test("Fehler vor Ring: steht ein Fehler, zeigt der Knopf nur Rot, auch wenn etwas läuft (#306)", async ({ page }) => {
  await page.goto("#/personal/mail");
  await expect(page.locator(".titlebar")).toBeVisible({ timeout: 60_000 });
  const button = page.locator(".titlebar-transfers");
  await page.evaluate(async () => {
    const { startActivity } = await window.__bergworkMod("platform/activity");
    startActivity({ key: "update", kind: "update" }).fail(new Error("Update fehlgeschlagen"));
    (window as unknown as { __run: { done(): void } }).__run = startActivity({ key: "sync-306", kind: "sync", showAfter: 0 });
    const { startTransfer } = await window.__bergworkMod("platform/transfers");
    (window as unknown as { __tr: { done(): void } }).__tr = startTransfer({ name: "1 .eml", kind: "download", outbound: true });
  });
  await expect(button.locator(".tr-dot")).toBeVisible();
  await expect(button.locator(".tr-ring")).toHaveCount(0);
  await expect(button.locator(".tr-new")).toHaveCount(0);
  // fertig, der Fehler steht weiter: weiter nur Rot
  await page.evaluate(() => {
    (window as unknown as { __run: { done(): void } }).__run.done();
    (window as unknown as { __tr: { done(): void } }).__tr.done();
  });
  await expect(button.locator(".tr-dot")).toBeVisible();
  await expect(button.locator(".tr-ring")).toHaveCount(0);
  await expect(button.locator(".tr-new")).toHaveCount(0);
});

// Windows 04.12. 00:03 (e-304-A2): nach dem ersten Hinausziehen war der Text der Verlauf-Liste markiert (Bild nach A);
// das zweite Hinausziehen derselben Unterhaltung kam nicht an – im Protokoll kein zweites `phase=prepare`, nur der
// Zieh-Geist der App: Chromium zog die markierte Auswahl statt der Mail.
test("Dieselbe Unterhaltung zweimal hinausziehen – auch wenn danach Text in der Liste markiert ist", async ({ page }) => {
  const mock = await startMock();
  await signIn(page, mock.url, mock.users[0]!);
  await page.evaluate(async () => {
    const { platform } = await window.__bergworkMod("platform");
    const w = window as unknown as { __ole: { started: number; ended?: number; paths: string[] }[] };
    w.__ole = [];
    platform.kind = "tauri";
    platform.info.platform = "win32";
    platform.files = {
      ...(platform.files ?? {}),
      dragOut: (paths: string[]) =>
        new Promise<"copy">((resolve) => {
          const entry = { started: Date.now(), paths } as { started: number; ended?: number; paths: string[] };
          w.__ole.push(entry);
          setTimeout(() => ((entry.ended = Date.now()), resolve("copy")), 1500);
        }),
      preview: { ...(platform.files?.preview ?? {}), tempFile: async (name: string) => `C:\\Temp\\${name}` },
    };
  });
  await zurMail(page);
  const rows = page.locator(".vl-row");
  await expect(rows.nth(1)).toBeVisible({ timeout: 90_000 });
  await expect.poll(() => page.evaluate(async () => !!(await window.__bergworkMod("store/store")).getState().graph?.lastSync), { timeout: 90_000 }).toBe(true);
  // Windows-Weg aktiv: kein HTML5-Ziehen an der Zeile (sonst bräche Chromium das Zeiger-Ziehen ab)
  await expect(rows.first()).toHaveAttribute("draggable", "false");
  const ziehen = async (n: number) => {
    const b = (await rows.first().boundingBox())!;
    const x = b.x + Math.min(80, b.width / 2);
    const y = b.y + b.height / 2;
    await page.mouse.move(x, y);
    await page.mouse.down();
    await page.mouse.move(x + 12, y + 8, { steps: 3 });
    await page.mouse.move(x + 400, y + 40, { steps: 8 });
    await expect.poll(async () => (await ole(page)).length, { timeout: 20_000, message: `${n}. Hinausziehen ging nicht an Windows` }).toBe(n);
    await expect.poll(async () => !!(await ole(page))[n - 1]!.ended, { timeout: 10_000 }).toBe(true);
    await page.mouse.up();
  };
  await ziehen(1);
  // so stand es am Windows nach dem ersten Zug: Text der Liste markiert
  await page.evaluate(() => {
    const list = document.querySelector(".vl-row")!.parentElement!;
    getSelection()!.selectAllChildren(list);
  });
  await ziehen(2);
  const [a, b] = await ole(page);
  expect(b!.paths).toEqual(a!.paths);
});

// #304, Rückmeldung 04.12. (Wache 00:10, FUND 113): Text der Verlaufszeile bleibt markierbar (Rückmeldung 30.11.2026:
// markierter Text muss sich überall kopieren lassen) – wie in Outlook per Doppel-/Dreifachklick, dann
// Strg C, dazu „Betreff und Absender kopieren“ im Kontextmenü. Der Zug beginnt weiter nach der Schwelle (5 px), für
// Zeile, Kopf und klassische Liste gleich; eine Markierung über der Quelle wird beim Zugbeginn aufgehoben.
// Zug in der App (Projekt in der Seitenleiste): die App zieht selbst, bis das Mail-Original bereit ist, dann übernimmt
// Windows (OLE, dort kommt ein Ablegen in der App über das OS-Ziehen zurück – im Browser nicht nachbildbar). Darum hält
// die Brücke hier das Original an, bis losgelassen wurde (wie ein noch ladendes Original): der Zug bleibt in der App.
async function windowsMail(page: Page, context: BrowserContext, art: "Verlauf" | "klassische Liste") {
  await context.grantPermissions(["clipboard-read", "clipboard-write"]);
  if (art === "klassische Liste") await klassisch(context);
  const mock = await startMock();
  await signIn(page, mock.url, mock.users[0]!);
  await page.evaluate(async () => {
    const { platform } = await window.__bergworkMod("platform");
    const w = window as unknown as { __ole: { started: number; ended?: number; paths: string[] }[] };
    w.__ole = [];
    platform.kind = "tauri";
    platform.info.platform = "win32";
    platform.files = {
      ...(platform.files ?? {}),
      dragOut: (paths: string[]) => new Promise<"copy">((resolve) => (w.__ole.push({ started: Date.now(), paths }), setTimeout(() => resolve("copy"), 800))),
      // Original „lädt noch“, bis die Seite wieder losgelassen hat
      preview: {
        ...(platform.files?.preview ?? {}),
        tempFile: (name: string) =>
          new Promise<string>((resolve) =>
            window.addEventListener("pointerup", () => setTimeout(() => ((w as unknown as { __freigegeben: number }).__freigegeben = ((w as unknown as { __freigegeben?: number }).__freigegeben ?? 0) + 1, resolve(`C:\\Temp\\${name}`)), 3000), { once: true }),
          ),
      },
    };
  });
  await zurMail(page);
  const rows = page.locator(art === "Verlauf" ? ".vl-row" : ".ml-row[data-conv]");
  await expect(rows.nth(1)).toBeVisible({ timeout: 90_000 });
  await expect.poll(() => page.evaluate(async () => !!(await window.__bergworkMod("store/store")).getState().graph?.lastSync), { timeout: 90_000 }).toBe(true);
  await expect(rows.first()).toHaveAttribute("draggable", "false");
  return rows;
}

/** 10 px Richtung Seitenleiste: der Zug beginnt, solange der Zeiger noch in der Zeile ist; dann auf das Projekt: zugeordnet */
async function zumProjekt(page: Page, row: ReturnType<Page["locator"]>) {
  const conv = (await row.getAttribute("data-conv"))!;
  // ein Projekt, dem die Unterhaltung noch nicht zugeordnet ist
  const before = await page.evaluate(async (id) => (await window.__bergworkMod("store/store")).getState().conversations?.[id] ?? null, conv);
  const ids = await page.locator(".sidebar [data-project]").evaluateAll((els) => els.map((e) => e.getAttribute("data-project")!));
  const project = ids.find((id) => id !== before)!;
  const target = page.locator(`.sidebar [data-project="${project}"]`).first();
  const r = (await row.boundingBox())!;
  const x = r.x + Math.min(120, r.width / 2);
  const y = r.y + r.height / 2;
  await page.mouse.move(x, y);
  await page.mouse.down();
  await page.mouse.move(x - 10, y, { steps: 2 });
  // der Zeiger steht noch in der Zeile (der Zug beginnt nach der Schwelle, nicht erst am Rand)
  expect(x - 10).toBeGreaterThan(r.x);
  await expect(page.locator(".app-drag-card")).toBeVisible();
  await expect(page.locator("body")).toHaveClass(/app-dnd-active/);
  const t = (await target.boundingBox())!;
  await page.mouse.move(t.x + t.width / 2, t.y + t.height / 2, { steps: 10 });
  await page.mouse.up();
  await expect.poll(() => page.evaluate(async (id) => (await window.__bergworkMod("store/store")).getState().conversations?.[id] ?? null, conv), { timeout: 10_000 }).toBe(project);
  // in der App abgelegt: auch nachdem das Original (3 s nach dem Loslassen) bereit ist, geht nichts mehr an Windows
  await expect.poll(() => page.evaluate(() => (window as unknown as { __freigegeben?: number }).__freigegeben ?? 0), { timeout: 15_000 }).toBeGreaterThan(0);
  await page.waitForTimeout(1500);
  expect((await ole(page)).length).toBe(0);
}

test("Verlauf: Wort im Betreff per Doppelklick markieren und mit Strg C kopieren; Zug nach 10 px, Ablegen auf ein Projekt ordnet zu", async ({ page, context }) => {
  const rows = await windowsMail(page, context, "Verlauf");
  const row = rows.nth(1);
  const subject = row.locator(".vl-row-title");
  const b = (await subject.boundingBox())!;
  await page.mouse.dblclick(b.x + 6, b.y + b.height / 2);
  const word = (await page.evaluate(() => getSelection()?.toString() ?? "")).trim();
  expect(word.length).toBeGreaterThan(1);
  expect((await subject.textContent())!).toContain(word);
  await page.keyboard.press("Control+c");
  expect((await page.evaluate(() => navigator.clipboard.readText())).trim()).toBe(word);
  // Kontextmenü: Betreff und Absender als Text
  await row.click({ button: "right" });
  await page.getByRole("menuitem", { name: "Betreff und Absender kopieren" }).click();
  const copied = await page.evaluate(() => navigator.clipboard.readText());
  expect(copied).toContain((await subject.textContent())!.trim());
  expect(copied).toContain((await row.locator(".vl-row-who").textContent())!.split(",")[0]!.trim());
  await zumProjekt(page, row);
  expect(await page.evaluate(() => getSelection()?.toString() ?? "")).toBe("");
});

test("klassische Liste: Zug nach 10 px, Ablegen auf ein Projekt ordnet zu", async ({ page, context }) => {
  const rows = await windowsMail(page, context, "klassische Liste");
  await zumProjekt(page, rows.nth(1));
});
