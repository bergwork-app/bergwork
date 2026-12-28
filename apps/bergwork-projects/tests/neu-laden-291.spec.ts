// #291 (Rückmeldung 30.11.2026: „Neu aus Microsoft 365 laden“ – zuerst ist alles weg, fast ohne Ladezeichen, dann kommen Projekte wieder, aber fast alle offenen Punkte fehlen. Jetzt: der bisherige Stand
// bleibt sichtbar, bis der neue vollständig gelesen ist; solange zeigen Reiterleiste und Projektleiste die Ladeleiste;
// danach gleich viele Einträge. Echter Modus gegen den Mock-Graph, Planner absichtlich langsam (wie im Büro gedrosselt).
import { expect, test, type Page } from "@playwright/test";
import { freePort } from "./free-port";
import { spawn, type ChildProcess } from "node:child_process";

test.use({ viewport: { width: 1360, height: 860 } });
test.describe.configure({ timeout: 240_000 });

const mocks: ChildProcess[] = [];
async function startMock() {
  const port = await freePort();
  const child = spawn("npx", ["vite-node", "mock-graph/serve.ts", "--", "--port", String(port)], { stdio: "ignore", detached: true });
  mocks.push(child);
  const until = Date.now() + 60_000;
  while (Date.now() < until) {
    if (child.exitCode !== null) throw new Error(`Mock-Graph auf ${port} beendet (Code ${child.exitCode})`);
    if (await fetch(`http://127.0.0.1:${port}/v1.0/$bergwork-mock`).then((r) => r.ok).catch(() => false)) return `http://127.0.0.1:${port}`;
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

const shots = process.env.BERGWORK_SHOTS;
const shot = async (page: Page, name: string) => {
  if (shots) await page.screenshot({ path: `${shots}/${name}.png` });
};

async function signIn(page: Page, mock: string) {
  await page.goto(`?seed=neu&graphMock=${encodeURIComponent(mock)}`);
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

/** Einträge im Zustand (offene Aufgaben, Mails, Termine) und gezeigte Zeilen (Aufgabenliste, Projektleiste) */
const stand = (page: Page) =>
  page.evaluate(async () => {
    const { getState } = (await window.__bergworkMod("store/store")) as { getState: () => { tasks: { deleted?: boolean }[]; mails: unknown[]; events: unknown[] } };
    const s = getState();
    return {
      aufgaben: s.tasks.filter((x) => !x.deleted).length,
      mails: s.mails.length,
      termine: s.events.length,
      zeilen: document.querySelectorAll("main [data-task-id]").length,
      projekte: document.querySelectorAll(".sidebar .project-row").length,
      namen: [...document.querySelectorAll(".sidebar .project-row")].map((x) => (x.textContent ?? "").trim().slice(0, 40)),
      leer: document.querySelectorAll("main .app-empty").length,
    };
  });

test("Neu aus Microsoft 365 laden: alter Stand bleibt sichtbar mit Ladeleiste, danach gleich viele Einträge", async ({ page }) => {
  const mock = await startMock();
  await signIn(page, mock);
  // alle Aufgaben des Teams (Liste), ruhig: erster Abgleich der Sitzung fertig (keine Ladeleiste mehr)
  await page.evaluate(() => (location.hash = "#/company/tasks"));
  await expect(page.locator(".app-ladeleiste")).toHaveCount(0, { timeout: 90_000 });
  // ein normaler Abgleich nach dem Einstieg: hält den Beginn mit berg:work fest (graph/map.ts), ältere Mails zählen ab
  // dann als erledigt – Ausgangslage wie im Büro, nicht erst durch das Neuladen
  // Zweiter Abgleich: der beim ersten Start angekündigte info@-Nachzug ist danach geteilt (FUND 91, einen Abgleich nach
  // der Ankündigung) – sonst zählte das Neuladen ihn als neue Einträge mit
  await page.evaluate(async () => {
    const { graphSync } = (await window.__bergworkMod("graph/boot")) as { graphSync: () => { syncNow: () => Promise<void> } | null };
    await graphSync()!.syncNow();
    await graphSync()!.syncNow();
  });
  await page.waitForTimeout(1500);
  await expect.poll(async () => (await stand(page)).zeilen, { timeout: 30_000 }).toBeGreaterThan(0);
  const vorher = await stand(page);
  expect(vorher.aufgaben).toBeGreaterThan(0);
  expect(vorher.projekte).toBeGreaterThan(0);
  await shot(page, "1-vorher");

  // Planner gedrosselt wie im Büro: jede Planner-Anfrage braucht 6 s – das Neuladen dauert
  await fetch(`${mock}/$bergwork-slow?match=${encodeURIComponent("planner")}&ms=6000`, { method: "POST" });
  await page.locator(".titlebar-account").click();
  await page.getByRole("menuitem", { name: "Neu aus Microsoft 365 laden" }).click();
  await page.locator(".app-dialog").getByRole("button", { name: "Neu laden", exact: true }).click();

  // während des Lesens: Ladeleiste in Reiterleiste und Projektleiste, alte Einträge sichtbar, keine Leere
  await page.waitForTimeout(4000);
  await shot(page, "2-waehrend");
  await expect(page.locator(".tabbar .app-ladeleiste")).toBeVisible();
  await expect(page.locator(".sidebar .app-ladeleiste")).toBeVisible();
  const proben: Awaited<ReturnType<typeof stand>>[] = [];
  while (await page.locator(".app-ladeleiste").count()) {
    proben.push(await stand(page));
    await page.waitForTimeout(500);
    if (proben.length > 300) break;
  }
  expect(proben.length).toBeGreaterThan(3);
  for (const p of proben) {
    expect(p.aufgaben).toBeGreaterThanOrEqual(vorher.aufgaben);
    expect(p.mails).toBeGreaterThanOrEqual(vorher.mails);
    expect(p.termine).toBeGreaterThanOrEqual(vorher.termine);
    expect(p.zeilen).toBeGreaterThanOrEqual(vorher.zeilen);
    expect(p.projekte, `vorher ${JSON.stringify(vorher.namen)} jetzt ${JSON.stringify(p.namen)}`).toBeGreaterThanOrEqual(vorher.projekte);
    expect(p.leer).toBe(0);
  }

  // danach: gleich viele Einträge, Ladeleiste weg
  await fetch(`${mock}/$bergwork-slow`, { method: "POST" });
  await expect(page.locator(".app-ladeleiste")).toHaveCount(0);
  await page.waitForTimeout(3000);
  const nachher = await stand(page);
  // Namen im Fehlerfall sichtbar (Projektleiste gruppiert nach Beteiligung)
  expect(nachher.namen).toEqual(vorher.namen);
  expect({ aufgaben: nachher.aufgaben, mails: nachher.mails, termine: nachher.termine, zeilen: nachher.zeilen, projekte: nachher.projekte }).toEqual({ aufgaben: vorher.aufgaben, mails: vorher.mails, termine: vorher.termine, zeilen: vorher.zeilen, projekte: vorher.projekte });
  await shot(page, "3-nachher");
});
