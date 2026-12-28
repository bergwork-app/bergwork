// #261 (Rückmeldung 27.11.2026): Die Zeile „Nicht gesendet … Erneut senden“ an einer eigenen Chat-Nachricht trug die Klasse
// `cht-send` – dieselbe wie der 30×30-Sendeknopf des Eingabefelds, dessen Regel später im Stylesheet steht. Die Zeile
// schrumpfte auf einen dunklen 30×30-Kasten. Jetzt eigene Klasse: Zeile sichtbar in normaler Größe, „Erneut senden“
// klickbar, danach genau eine Nachricht bei den Empfängern.
// Echter Modus gegen den Mock-Graph (Zustellungen zählt der Mock, nur Nachbildung).
import { expect, test, type Page } from "@playwright/test";
import { freePort } from "./free-port";
import { spawn, type ChildProcess } from "node:child_process";

test.use({ viewport: { width: 1360, height: 860 } });
test.describe.configure({ timeout: 180_000 });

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
const stand = async (mock: string, topic: string) => {
  const r = (await (await fetch(`${mock}/$bergwork-post`)).json()) as { post: { art: string; betreff: string }[]; chats: { topic: string | null }[] };
  return { chats: r.chats.filter((c) => c.topic === topic).length, nachrichten: r.post.filter((p) => p.art === "message" && p.betreff === topic).length };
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

test("Chat: „Nicht gesendet“ in normaler Größe, „Erneut senden“ klickbar → genau eine Nachricht", async ({ page }) => {
  const mock = await startMock();
  const topic = "Messtrupp Nord";
  await signIn(page, mock);
  await page.evaluate(() => (location.hash = "#/personal/chat"));
  await page.getByRole("button", { name: /Neuer Chat/ }).first().click();
  const dialog = page.locator(".app-dialog");
  await expect(dialog).toBeVisible();
  const people = dialog.locator(".cht-person");
  await people.nth(0).locator(".cht-person-main").click();
  await people.nth(1).locator(".cht-person-main").click();
  await dialog.getByRole("textbox", { name: "Gruppenname" }).fill(topic);
  await dialog.getByRole("button", { name: "Chat starten" }).click();
  await expect.poll(async () => (await stand(mock, topic)).chats, { timeout: 30_000 }).toBe(1);

  // Teams lehnt die Nachricht einmal ab (nicht ausgeführt) → „Nicht gesendet“
  await post(mock, "$bergwork-inject", { method: "POST", path: "^/chats/[^/]+/messages$", status: 400 });
  const text = page.getByRole("textbox", { name: `Nachricht an ${topic}` });
  await text.click();
  await text.pressSequentially("Bitte Achse 7 prüfen.");
  await page.keyboard.press("Enter");
  const zeile = page.locator(".cht-msg-state.is-error");
  await expect(zeile).toBeVisible({ timeout: 30_000 });
  await expect(zeile).toContainText("Nicht gesendet");
  const box = (await zeile.boundingBox())!;
  // normale Zeile, kein 30×30-Kasten
  expect(box.width).toBeGreaterThan(150);
  expect(box.height).toBeLessThan(60);
  expect(await stand(mock, topic)).toMatchObject({ nachrichten: 0 });

  // klickbar (Playwright prüft, dass nichts darüberliegt) → gesendet, Zeile weg, genau eine Nachricht je Empfänger
  await zeile.getByRole("button", { name: "Erneut senden" }).click();
  await expect(page.locator(".cht-msg-state.is-error")).toHaveCount(0, { timeout: 30_000 });
  await expect.poll(async () => (await stand(mock, topic)).nachrichten, { timeout: 30_000 }).toBe(2);
  await page.waitForTimeout(2_000);
  expect(await stand(mock, topic)).toMatchObject({ chats: 1, nachrichten: 2 });
});
