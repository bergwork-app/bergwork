// #261, Frage der Wache 27.11.2026: Gruppenchat anlegen, die Antwort geht verloren (503 nach der Ausführung) und die
// Suche nach dem schon Angelegten scheitert dauerhaft (403 auf /me/chats). Vorher stand der Auftrag ohne Ende in der
// Warteschlange und der Nutzer sah nichts. Jetzt: nach fester Zahl gescheiterter Suchen am Chat „Gruppenchat nicht
// angelegt“ mit „Erneut versuchen“; das sucht zuerst und findet den Chat vom ersten Versuch – keiner doppelt.
// Zwei Fälle (Wache 27.11.): (a) nur die Suche scheitert, der Abgleich liest die Liste → ein Eintrag; (b) alles scheitert.
// Echter Modus gegen den Mock-Graph; Zeitsprünge über die Uhr der Seite (Backoff der Warteschlange).
import { expect, test, type Page } from "@playwright/test";
import { freePort } from "./free-port";
import { spawn, type ChildProcess } from "node:child_process";

test.use({ viewport: { width: 1360, height: 860 } });
test.describe.configure({ timeout: 300_000 });

const mocks: ChildProcess[] = [];
async function startMock() {
  const port = await freePort();
  const child = spawn("npx", ["vite-node", "mock-graph/serve.ts", "--", "--port", String(port), "--fresh"], { stdio: "ignore", detached: true });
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

const post = (mock: string, path: string, body?: unknown) => fetch(`${mock}/${path}`, { method: "POST", body: body === undefined ? undefined : JSON.stringify(body) }).then((r) => expect(r.ok).toBe(true));
/**
 * Stand im Mock (`GET /$bergwork-post`, nur Mock-Nachbildung): Chats mit diesem Thema, Anlage-Aufrufe, Status der
 * Gruppenchat-Suche (Anfragen mit client-request-id) und des Chat-Abgleichs (ohne)
 */
const chatStand = async (mock: string, topic: string) => {
  const r = (await (await fetch(`${mock}/$bergwork-post`)).json()) as { chats: { topic: string | null }[]; chatCreates: number; chatLists: { search: boolean; status: number }[] };
  const firstSearch = r.chatLists.findIndex((x) => x.search);
  return {
    chats: r.chats.filter((c) => c.topic === topic).length,
    creates: r.chatCreates,
    searches: r.chatLists.filter((x) => x.search).map((x) => x.status),
    /** Abgleich hat die Liste gelesen, nachdem die Suche schon lief */
    pullReadAfterSearch: firstSearch >= 0 && r.chatLists.slice(firstSearch).some((x) => !x.search && x.status === 200),
  };
};

async function signIn(page: Page, mock: string) {
  await page.goto(`?seed=neu&graphMock=${encodeURIComponent(mock)}`);
  await page.getByRole("button", { name: "Los geht’s" }).click();
  await page.getByRole("button", { name: /Mit Microsoft 365 anmelden/ }).click();
  await expect(page.locator(".fr-root")).toBeVisible({ timeout: 45_000 });
  await page.getByRole("button", { name: "Später einrichten" }).click();
  await expect(page.locator(".fr-root")).toHaveCount(0);
  const offer = page.locator(".tour-offer");
  if (await offer.isVisible().catch(() => false)) await offer.getByRole("button", { name: /Später|Nein|Schließen/ }).first().click().catch(() => undefined);
}

/** Gruppenchat mit den ersten zwei Kollegen und diesem Thema über „Neuer Chat“; POST /chats antwortet 503 nach der Ausführung */
async function gruppenchat(page: Page, mock: string, topic: string) {
  await page.evaluate(() => (location.hash = "#/personal/chat"));
  await post(mock, "$bergwork-inject", { method: "POST", path: "^/chats$", status: 503, after: true });
  await page.getByRole("button", { name: /Neuer Chat/ }).first().click();
  const dialog = page.locator(".app-dialog");
  await expect(dialog).toBeVisible();
  const people = dialog.locator(".cht-person");
  await people.nth(0).locator(".cht-person-main").click();
  await people.nth(1).locator(".cht-person-main").click();
  await dialog.getByRole("textbox", { name: "Gruppenname" }).fill(topic);
  await dialog.getByRole("button", { name: "Chat starten" }).click();
}
const eintraege = (page: Page, topic: string) => page.getByRole("option", { name: new RegExp(`^${topic}`) });

// (a) Der Fall, der den doppelten Eintrag zeigte: die Suche scheitert, der Abgleich liest die Liste aber und holt den Chat
// aus dem ersten Versuch → er übernimmt den wartenden Eintrag, kein zweiter
test("Gruppenchat (a): Antwort verloren, Suche scheitert, Abgleich liest die Liste → genau ein Eintrag, ein Chat", async ({ page }) => {
  const mock = await startMock();
  const topic = "Absteckung Nord";
  await page.clock.install();
  await signIn(page, mock);
  // nur die Suche (client-request-id) scheitert, der Abgleich nicht
  await post(mock, "$bergwork-inject", { method: "GET", path: "^/me/chats", status: 403, times: 100_000, header: "client-request-id" });
  await gruppenchat(page, mock, topic);
  await expect.poll(async () => (await chatStand(mock, topic)).searches.length, { timeout: 30_000 }).toBeGreaterThan(0);
  // Abgleich (alle 60 s) holt die Liste samt dem Chat aus dem ersten Versuch
  for (let i = 0; i < 6 && !(await chatStand(mock, topic)).pullReadAfterSearch; i += 1) {
    await page.clock.fastForward("01:10");
    // den Abgleich dieses Takts abwarten statt fest 1 s: unter Last kam er später beim Mock an, nach sechs Takten war
    // die Schleife durch, ohne dass er gelesen hatte (#361). Kommt in diesem Takt keiner, geht es zum nächsten.
    await expect.poll(async () => (await chatStand(mock, topic)).pullReadAfterSearch, { timeout: 5_000 }).toBe(true).catch(() => undefined);
  }
  expect((await chatStand(mock, topic)).pullReadAfterSearch).toBe(true);
  await page.clock.fastForward("05:00");
  await page.waitForTimeout(1_000);
  await expect(eintraege(page, topic)).toHaveCount(1);
  await expect(page.locator(".cht-create-error")).toHaveCount(0);
  const stand = await chatStand(mock, topic);
  expect(stand).toMatchObject({ chats: 1, creates: 1 });
  expect(stand.searches.length).toBeGreaterThan(0);
  expect(stand.searches.every((s) => s === 403)).toBe(true);
});

// (b) Alles scheitert dauerhaft (403 auf /me/chats trifft auch den Abgleich, wie bei einem Mandanten, der die Liste
// verweigert) → nach fester Zahl „Gruppenchat nicht angelegt“ + „Erneut versuchen“; das sucht zuerst → ein Chat
test("Gruppenchat (b): alles scheitert dauerhaft → „Gruppenchat nicht angelegt“ + „Erneut versuchen“ → ein Chat", async ({ page }) => {
  const mock = await startMock();
  const topic = "Absteckung Süd";
  await page.clock.install();
  await signIn(page, mock);
  await post(mock, "$bergwork-inject", { method: "GET", path: "^/me/chats", status: 403, times: 100_000 });
  await gruppenchat(page, mock, topic);
  const hinweis = page.locator(".cht-create-error");
  for (let i = 0; i < 20 && !(await hinweis.isVisible()); i += 1) {
    await page.clock.fastForward("16:00");
    await page.waitForTimeout(500);
  }
  await expect(hinweis).toContainText("Gruppenchat nicht angelegt");
  await expect(hinweis.getByRole("button", { name: "Erneut versuchen" })).toBeVisible();
  await expect(eintraege(page, topic)).toHaveCount(1);
  expect(await chatStand(mock, topic)).toMatchObject({ chats: 1, creates: 1 });
  // die Liste ist wieder lesbar; „Erneut versuchen“ sucht zuerst und findet den Chat vom ersten Versuch
  await fetch(`${mock}/$bergwork-inject`, { method: "DELETE" });
  await hinweis.getByRole("button", { name: "Erneut versuchen" }).click();
  await expect(hinweis).toHaveCount(0, { timeout: 20_000 });
  await page.clock.fastForward("05:00");
  await page.waitForTimeout(1_000);
  await expect(eintraege(page, topic)).toHaveCount(1, { timeout: 20_000 });
  expect(await chatStand(mock, topic)).toMatchObject({ chats: 1, creates: 1 });
});
