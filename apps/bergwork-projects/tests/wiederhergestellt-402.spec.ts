// #402 in der Oberfläche: Nach einem älteren Stand (Sicherung wiederhergestellt) warten Automationen, die andere
// erreichen, im ⚡-Menü auf eine Entscheidung – mit den Namen von Projekt, Aufgaben und Mail statt Kennungen; ein
// verpasster Zeitplan meldet sich genau einmal mit „Erneut ausführen“. Dass ein Stand älter ist, erkennt persist.ts nur in
// der App (wiederherstellung-402.test.ts); hier trägt der geladene Stand diesen Zeitpunkt schon.
// Bilder am Bericht, mit BERGWORK_SHOTS=<ordner> zusätzlich als Dateien.
import { expect, test, type Locator, type Page } from "@playwright/test";
import { LADEN_MS, geladen, tippsWeg } from "./laden";

const shots = process.env.BERGWORK_SHOTS;
const WEB_KEY = "bergwork-projects:v3";
const TAG = 86_400_000;
const NACHRICHT = "Automatisch 402";
const N = { projekt: "Kunde: Projekt angelegt", aufgabe: "Kunde: Aufgabe erledigt", mail: "Kunde: Mail zugeordnet", plan: "Kunde: Wochenbericht" };

type Def = { id: string } & Record<string, unknown>;
type S = {
  me: string;
  wiederhergestellt?: string;
  personalSetup?: Record<string, { automations?: Def[]; automationApprovals?: unknown }>;
  automationQueue?: unknown[];
  automationRuns?: { automationId: string; interrupted?: boolean; retriedBy?: string; status: string }[];
  projects: { id: string; name: string; archived?: boolean }[];
  tasks: { id: string; title: string; projectId: string; deleted?: boolean }[];
  mails: { id: string; subject: string; direction: string; conversationId: string; isDraft?: boolean; shared?: unknown }[];
  conversations: Record<string, string | null>;
  channels: { id: string; kind: string }[];
  chat: { text: string }[];
};

const lies = <T,>(page: Page, was: "chat" | "schlange" | "plan") =>
  page.evaluate(
    async ([was, text]) => {
      const s = (await window.__bergworkMod("store/store")).getState() as S;
      if (was === "chat") return s.chat.filter((m) => m.text.startsWith(text!)).map((m) => m.text).sort();
      if (was === "schlange") return (s.automationQueue ?? []).length;
      return (s.automationRuns ?? []).filter((r) => r.automationId === "e2e-plan").map((r) => ({ unterbrochen: !!r.interrupted, status: r.status }));
    },
    [was, NACHRICHT] as const,
  ) as Promise<T>;
const chat = (page: Page) => lies<string[]>(page, "chat");
const tick = (page: Page) => page.evaluate(async () => (await window.__bergworkMod("features/automations/engine")).__test.tick());

/** Beispielstand mit vier Automationen und offenen Ereignissen von davor laden, als wäre er wiederhergestellt */
async function aeltererStand(page: Page) {
  await page.goto("#/personal/tasks");
  await geladen(page.locator(".titlebar-search, .titlebar").first());
  const raw = await page.evaluate(async (key) => {
    const store = await window.__bergworkMod("store/store");
    store.mutate("", (d: S) => void (d.wiederhergestellt = undefined), { undoable: false });
    await store.flush();
    return localStorage.getItem(key);
  }, WEB_KEY);
  const s = JSON.parse(raw!) as S;
  const seit = Date.now();
  const vorher = new Date(seit - 3 * TAG).toISOString();
  const kanal = s.channels.find((c) => c.kind === "channel")!.id;
  const def = (id: string, name: string, trigger: unknown): Def => ({
    id,
    code: `export const manifest = ${JSON.stringify({ name, trigger, permissions: ["chat.write"] })};\nexport default async function (event, bw) {\n  await bw.chat_send({ channelId: ${JSON.stringify(kanal)}, text: ${JSON.stringify(`${NACHRICHT} ${id}`)} });\n}`,
    manifest: { name, trigger, permissions: ["chat.write"] },
    enabled: true,
    createdBy: s.me,
    createdAt: vorher,
    updatedAt: vorher,
  });
  const projekt = s.projects.find((p) => !p.archived)!;
  const aufgaben = s.tasks.filter((t) => !t.deleted && t.projectId === projekt.id).slice(0, 2);
  const mail = s.mails.find((m) => m.direction === "in" && !m.isDraft && !m.shared && m.subject && s.conversations[m.conversationId])!;
  expect(aufgaben).toHaveLength(2);
  s.personalSetup = { ...s.personalSetup, [s.me]: { ...s.personalSetup?.[s.me], // Freigabe von damals (sonst legt der Start sie mit der heutigen Zeit an: kein Termin wäre verpasst)
    automationApprovals: Object.fromEntries(["e2e-projekt", "e2e-aufgabe", "e2e-mail", "e2e-plan"].map((id) => [id, { fp: "", at: vorher, values: {} }])),
    automations: [def("e2e-projekt", N.projekt, { event: "project.created" }), def("e2e-aufgabe", N.aufgabe, { event: "task.completed" }), def("e2e-mail", N.mail, { event: "mail.assigned" }), def("e2e-plan", N.plan, { schedule: "0 6 * * *" })] } };
  const at = new Date(seit - 60_000).toISOString();
  const ereignis = (automationId: string, trigger: string, kind: string, id: string) => ({ key: `${automationId}|${trigger}|${id}`, automationId, trigger, target: { kind, id }, at, depth: 0 });
  s.automationQueue = [ereignis("e2e-projekt", "project.created", "project", projekt.id), ...aufgaben.map((t) => ereignis("e2e-aufgabe", "task.completed", "task", t.id)), ereignis("e2e-mail", "mail.assigned", "mail", mail.id)];
  s.wiederhergestellt = new Date(seit).toISOString();
  // einmal vor dem Start der App einsetzen; jeder weitere Start liest, was sie selbst gespeichert hat
  await page.addInitScript(
    ([key, text]) => {
      if (sessionStorage.getItem("e2e-402")) return;
      sessionStorage.setItem("e2e-402", "1");
      localStorage.setItem(key!, text!);
    },
    [WEB_KEY, JSON.stringify(s)] as const,
  );
  await page.reload();
  await geladen(page.locator(".titlebar").first());
  await tippsWeg(page);
  return { projekt: projekt.name, aufgaben: aufgaben.map((t) => t.title), mail: mail.subject, kennungen: [projekt.id, ...aufgaben.map((t) => t.id), mail.id] };
}

async function bild(page: Page, name: string) {
  const vorher = await page.evaluate(() => document.documentElement.className);
  for (const dunkel of [false, true]) {
    await page.evaluate((d) => {
      document.documentElement.classList.toggle("hc-theme-light", !d);
      document.documentElement.classList.toggle("hc-theme-dark", d);
    }, dunkel);
    await page.waitForTimeout(200);
    const datei = `402-${name}-${dunkel ? "dunkel" : "hell"}.png`;
    const body = await page.screenshot({ ...(shots ? { path: `${shots}/${datei}` } : {}) });
    await test.info().attach(datei, { body, contentType: "image/png" });
  }
  await page.evaluate((c) => void (document.documentElement.className = c), vorher);
}

/** Nichts abgeschnitten: Text passt in seinen Kasten, der Kasten in das Fenster */
async function passt(orte: Locator) {
  const breite = orte.page().viewportSize()!.width;
  for (const el of await orte.all()) {
    const m = await el.evaluate((e) => ({ text: e.textContent, zu: e.scrollWidth - e.clientWidth, rechts: e.getBoundingClientRect().right, links: e.getBoundingClientRect().left }));
    expect.soft(m.zu, `abgeschnitten: ${m.text}`).toBeLessThanOrEqual(1);
    expect.soft(m.links, `links hinaus: ${m.text}`).toBeGreaterThanOrEqual(0);
    expect.soft(m.rechts, `rechts hinaus: ${m.text}`).toBeLessThanOrEqual(breite);
  }
}

test("⚡-Menü: Sammelfrage je Automation, „alle“ führt genau einmal aus, „überspringen“ nichts; Zeitplan meldet sich einmal", async ({ page }) => {
  test.setTimeout(120_000);
  await page.setViewportSize({ width: 1280, height: 800 });
  const namen = await aeltererStand(page);
  const knopf = page.locator("button.titlebar-auto");
  await expect(knopf).toBeVisible({ timeout: LADEN_MS });
  await knopf.click();
  const menue = page.locator(".auto-menu");
  const zeile = (name: string) => menue.locator("li.tr-row", { hasText: name }).filter({ has: page.getByRole("button", { name: "Überspringen" }) });
  await expect(zeile(N.aufgabe)).toContainText("2 Ereignisse von vor der Wiederherstellung", { timeout: 30_000 });
  await expect(zeile(N.projekt)).toContainText("1 Ereignis von vor der Wiederherstellung");
  await expect(zeile(N.mail)).toContainText("1 Ereignis von vor der Wiederherstellung");
  expect(await chat(page), "nichts von selbst hinaus").toEqual([]);

  // Zeitplan: verpasster Termin von davor, auch bei mehrmaligem Prüfen genau ein Hinweis
  await tick(page);
  await tick(page);
  const hinweis = page.locator(".app-toast", { hasText: N.plan });
  await expect(hinweis).toHaveCount(1);
  // Maus darauf: der Hinweis bleibt stehen
  await hinweis.hover();
  await expect(hinweis).toContainText(`„${N.plan}“ nicht ausgeführt`);
  expect(await lies(page, "plan")).toEqual([{ unterbrochen: true, status: "error" }]);
  await expect(menue).toBeVisible();
  for (const id of namen.kennungen) await expect(menue).not.toContainText(id);
  await expect(menue.locator("li.is-error", { hasText: N.plan })).toContainText("Von vor der Wiederherstellung");
  await bild(page, "menue");
  await passt(hinweis.locator(".app-toast-text > span"));
  await passt(menue.locator(".tr-name, .tr-status, .tr-actions, .tr-actions button"));
  // die drei Knöpfe stehen nebeneinander
  const oben = await zeile(N.aufgabe).locator(".tr-actions button").evaluateAll((l) => l.map((b) => Math.round(b.getBoundingClientRect().top)));
  expect.soft(new Set(oben).size, `Knöpfe umgebrochen: ${oben.join(", ")}`).toBe(1);

  await hinweis.getByRole("button", { name: "Erneut ausführen" }).click();
  await expect.poll(() => chat(page)).toEqual([`${NACHRICHT} e2e-plan`]);
  // der Hinweis geht; danach meldet der gelungene Lauf „1 Änderung“ unter demselben Namen
  await expect(hinweis.filter({ hasText: "nicht ausgeführt" })).toHaveCount(0);

  if (!(await menue.isVisible())) await knopf.click();
  // „Anzeigen“: welche Ereignisse es sind, mit Namen
  await zeile(N.aufgabe).getByRole("button", { name: "Anzeigen" }).click();
  const liste = page.locator(".auto-held-list");
  await expect(liste.locator("li")).toHaveText(namen.aufgaben, { timeout: LADEN_MS });
  await bild(page, "einzelheiten");
  await passt(page.locator(".auto-held-list li, .auto-catchup .auto-actions button"));
  for (const [name, text] of [[N.projekt, namen.projekt], [N.mail, namen.mail]] as const) {
    await page.locator(".auto-row-main", { hasText: name }).click();
    await expect(liste.locator("li")).toHaveText([text]);
  }
  await page.keyboard.press("Escape");
  await expect(page.locator(".auto-dialog")).toHaveCount(0);

  if (!(await menue.isVisible())) await knopf.click();
  await zeile(N.aufgabe).getByRole("button", { name: "Alle 2 nachholen" }).click();
  await expect.poll(() => chat(page)).toEqual([`${NACHRICHT} e2e-aufgabe`, `${NACHRICHT} e2e-aufgabe`, `${NACHRICHT} e2e-plan`]);
  await expect(zeile(N.aufgabe)).toHaveCount(0);
  await zeile(N.mail).getByRole("button", { name: "Überspringen" }).click();
  await expect(zeile(N.mail)).toHaveCount(0);
  await expect(zeile(N.projekt), "die übrige Frage bleibt").toHaveCount(1);
  await expect.poll(() => lies(page, "schlange")).toBe(1);

  // Neustart: Entschiedenes kommt nicht wieder, Offenes wartet weiter, kein zweiter Hinweis
  await page.evaluate(async () => (await window.__bergworkMod("store/store")).flush());
  await page.reload();
  await knopf.click({ timeout: LADEN_MS });
  await expect(zeile(N.projekt)).toHaveCount(1, { timeout: LADEN_MS });
  await tick(page);
  await expect(zeile(N.aufgabe)).toHaveCount(0);
  await expect(zeile(N.mail)).toHaveCount(0);
  await expect(page.locator(".app-toast", { hasText: N.plan })).toHaveCount(0);
  expect(await chat(page)).toHaveLength(3);
  expect((await lies<unknown[]>(page, "plan")).length).toBe(2);
});

test.describe("Handy 390 px", () => {
  test.use({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });
  test("Automationen: die Frage mit Namen, nichts abgeschnitten, „Nachholen“ führt aus", async ({ page }) => {
    test.setTimeout(120_000);
    const namen = await aeltererStand(page);
    await expect.poll(() => page.evaluate(async () => ((await window.__bergworkMod("store/store")).getState().automationQueue ?? []).filter((q: { held?: string }) => q.held).length), { timeout: 30_000 }).toBe(4);
    await tick(page);
    const hinweis = page.locator(".app-toast", { hasText: N.plan });
    await expect(hinweis).toHaveCount(1);
    await hinweis.hover();
    await bild(page, "handy-hinweis");
    await passt(hinweis);
    await passt(hinweis.locator(".app-toast-text > span"));
    await passt(hinweis.getByRole("button"));
    await page.evaluate(async () => (await window.__bergworkMod("store/ui")).openDialog({ type: "automations", select: "e2e-projekt" }));
    const liste = page.locator(".auto-held-list");
    await expect(liste.locator("li")).toHaveText([namen.projekt], { timeout: LADEN_MS });
    await liste.scrollIntoViewIfNeeded();
    await bild(page, "handy");
    const einzelheiten = page.locator(".auto-detail");
    const nachholen = einzelheiten.getByRole("button", { name: "Nachholen", exact: true });
    await passt(einzelheiten.locator(".auto-held-list, .auto-held-list li"));
    await passt(nachholen);
    await passt(einzelheiten.getByRole("button", { name: "Überspringen" }));
    await nachholen.click();
    await expect.poll(() => chat(page)).toEqual([`${NACHRICHT} e2e-projekt`]);
    await expect(liste).toHaveCount(0);
  });
});
