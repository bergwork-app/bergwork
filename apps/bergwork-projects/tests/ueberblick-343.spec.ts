// #343 (Entwurf #342, interne Notiz monitor-konzept-342): Kontomenü › Überblick in den drei Lagen des Entwurfs.
// Desktop-Vorschau mit simulierter Platte (Prüfmandant `?seed=gross`, echter Dateiabgleich, nur Beispieldaten). Mock:
// Anfragen der letzten 24 h über den Rekorder (#329), Geräteberichte der Kollegen über den Stub von #340.
// - alles gut: „Alles aktuell“, grün, kein „Zu beheben“, Team aktuell
// - Problem bei mir: Projektordner auf der Platte umbenannt → „Ein Projektordner fehlt auf diesem PC“, eine Zeile mit
//   „Ordner zuordnen …“, der Pfeil springt zur Ablage und klappt sie auf; „Im Überblick zeigen“ am Hinweis ebenso
// - Problem im Team und Drosselung: Kollege mit anderem OneDrive-Konto → rot, „Nachricht an …“ öffnet nur den Teams-Chat;
//   Drosselung steht als Hinweis mit Endzeit unter dem Satz, nicht unter „Zu beheben“
// - Fehler aus einer Automation (#348): Unterzeile „Mail · Automation „…““, Klick führt zur Automation
// 1600 und 754 px. Bilder für die Abnahme mit BERGWORK_SHOTS=<ordner> (je Lage das ganze Fenster und der Ausschnitt).
import { expect, test, type Page } from "@playwright/test";
import { oeffneUeberblick } from "./laden";

test.describe.configure({ timeout: 180_000 });

const BASE = "?seed=gross&e2e=1&haupt=1";
const shots = process.env.BERGWORK_SHOTS;
const HOUR = 3_600_000;

type Root = { id: string; kind: string; projectId?: string; localPaths?: Record<string, string>; linked?: unknown };
type S = { me: string; people: { id: string; name: string; email: string }[]; fileRoots: Root[]; projects: { id: string; archived?: boolean }[] };
type Api = {
  store: { getState(): S; applyExternal(fn: (d: S & { graph?: Record<string, unknown> }) => void): void };
  platform: { files: { apply(ops: unknown[]): Promise<unknown> }; info: { version: string } };
  sync: { scanLevel(rootId: string, rel: string): Promise<void>; settled(): Promise<void> };
};
type Mod = (n: string) => Promise<unknown>;

async function api(page: Page) {
  await expect.poll(() => page.evaluate(() => !!(window as unknown as { __bergworkTest?: Api }).__bergworkTest), { timeout: 90_000 }).toBe(true);
}

/** Kontomenü › Überblick (nachgeladen, tests/laden.ts) */
const oeffnen = oeffneUeberblick;

/** Anfragen der letzten 24 h je Dienst (Arbeitszeit mehr), dazu eine Drosselung von heute früh (vorbei) */
async function anfragen(page: Page) {
  await page.evaluate(async (HOUR) => {
    const m = (await (window as unknown as { __bergworkMod: Mod }).__bergworkMod("graph/anfragen")) as { noteAnfrage(method: string, path: string, status: number, startedAt: number, extra?: { now?: number; retryAfterS?: number }): void };
    const wege = ["/me/mailFolders/inbox/messages/delta", "/me/calendarView/delta", "/teams/t1/channels/c1/messages/delta", "/planner/plans/p1/tasks", "/me/onenote/notebooks", "/drives/b1/root/delta"];
    const now = Date.now();
    let seed = 7;
    for (let h = 23; h >= 0; h -= 1) {
      const at = now - h * HOUR;
      const stunde = new Date(at).getHours();
      for (const [i, weg] of wege.entries()) {
        seed = (seed * 9301 + 49297) % 233280;
        const n = Math.round((stunde >= 7 && stunde <= 18 ? 4 : 1) + (seed / 233280) * (stunde >= 7 && stunde <= 18 ? 8 : 1));
        for (let k = 0; k < n; k += 1) {
          const t = Math.min(now - 1000, at - (k * 97 + i * 13) * 1000);
          m.noteAnfrage("GET", weg, 200, t - 30, { now: t });
        }
      }
    }
    // Drosselung heute früh, vier Minuten (Verlauf: vorbei)
    const frueh = now - 8 * HOUR;
    m.noteAnfrage("GET", wege[0]!, 429, frueh, { now: frueh, retryAfterS: 60 });
    m.noteAnfrage("GET", wege[0]!, 429, frueh + 3 * 60_000, { now: frueh + 3 * 60_000, retryAfterS: 60 });
  }, HOUR);
}

/** Version der Desktop-App und Kollegen (der Prüfmandant läuft im Browser: ohne `app_info`, ohne vollen Abgleich) */
const VERSION = "0.1.78";

/**
 * Geräteberichte der Kollegen, wie der Abgleich sie aus der Bibliothek übernimmt (#340, graph/geraete-sync.ts);
 * `problem`: der erste hat OneDrive mit anderem Konto, alte Version, 2 Konflikte. Dieses Gerät wie die Desktop-App
 * (#349): Version aus `app_info`, letzter voller Abgleich vor 3 Minuten – die Zeile „Ich“ zeigt beides wie bei den
 * Kollegen. Zurück kommt die erwartete Uhrzeit des Abgleichs.
 */
async function team(page: Page, problem: boolean) {
  return page.evaluate(
    async ({ problem, HOUR, VERSION }) => {
      const w = window as unknown as { __bergworkMod: Mod; __bergworkTest: Api };
      w.__bergworkTest.platform.info.version = VERSION;
      const s = w.__bergworkTest.store.getState();
      const archived = new Set(s.projects.filter((p) => p.archived).map((p) => p.id));
      const projekte = s.fileRoots.filter((r) => r.kind === "project" && !r.linked && !archived.has(r.projectId!)).map((r) => r.id);
      const firma = s.fileRoots.find((r) => r.kind === "company")?.id;
      const leute = s.people.filter((p) => p.id !== s.me).slice(0, 3);
      const now = Date.now();
      const ablagen = (lokal: number, haupt: string | null, liest: "lokal" | "online") => [
        { id: "main", art: "main", lokal: haupt, liest },
        ...projekte.slice(0, lokal).map((id) => ({ id, art: "project", lokal: "sync", liest: "lokal" })),
        ...(firma ? [{ id: firma, art: "company", lokal: liest === "lokal" ? "sync" : "keiner", liest }] : []),
      ];
      const berichte = leute.map((p, i) => ({
        geraet: `g-${p.id}`,
        person: { aad: p.id, name: p.name },
        name: i === 0 ? "Büro-PC 2" : "Laptop",
        app: problem && i === 1 ? "0.1.74" : VERSION,
        plattform: "windows",
        seen: new Date(problem && i === 1 ? now - 3 * 24 * HOUR : now - (5 + i * 30) * 60_000).toISOString(),
        drossel: false,
        ausweich24h: 0,
        angelegt: { n24h: 0 },
        ablagen: problem && i === 1 ? [{ id: "main", art: "main", lokal: "anderes Konto", liest: "lokal" }, ...(firma ? [{ id: firma, art: "company", lokal: "keiner", liest: "online" }] : [])] : ablagen(i === 0 ? projekte.length : 12 + i * 6, i === 0 ? "sync" : "keiner", i === 0 ? "lokal" : "online"),
        ...(problem && i === 1
          ? {
              konto: "privat@outlook.example",
              konflikte: [
                { datei: "projekt.json", staende: [{ name: p.name, at: new Date(now - 3 * 24 * HOUR + 28 * 60_000).toISOString() }, { name: leute[0]!.name, at: new Date(now - 3 * 24 * HOUR + 50 * 60_000).toISOString() }] },
                { datei: "Aufmaß.xlsx", staende: [{ name: p.name, at: new Date(now - 3 * 24 * HOUR + 2 * HOUR).toISOString() }] },
              ],
            }
          : {}),
      }));
      const abgleich = new Date(now - 3 * 60_000);
      w.__bergworkTest.store.applyExternal((d) => {
        d.graph = { pending: 0, ...d.graph, lastSync: abgleich.toISOString(), geraete: { at: new Date(now).toISOString(), berichte: Object.fromEntries(berichte.map((b) => [b.geraet, { format: 1, ...b }])) } };
      });
      const uhr = `${String(abgleich.getHours()).padStart(2, "0")}:${String(abgleich.getMinutes()).padStart(2, "0")}`;
      return { kollege: leute[1]!, personen: leute.length + 1, uhr };
    },
    { problem, HOUR, VERSION },
  );
}

/** Ablagen angemeldet (sonst legt das Anmelden beim Start einen umbenannten Ordner wieder an, #337) */
async function angemeldet(page: Page) {
  await expect
    .poll(() => page.evaluate(async () => ((await (window as unknown as { __bergworkMod: Mod }).__bergworkMod("platform/applog")) as { recentLog(): string[] }).recentLog().some((l) => l.includes("[ablage] Projektordner beim Start:"))), { timeout: 90_000 })
    .toBe(true);
  await page.evaluate(() => (window as unknown as { __bergworkTest: Api }).__bergworkTest.sync.settled());
}

async function umbenennen(page: Page) {
  const o = await page.evaluate(() => {
    const s = (window as unknown as { __bergworkTest: Api }).__bergworkTest.store.getState();
    const archived = new Set(s.projects.filter((p) => p.archived).map((p) => p.id));
    const r = s.fileRoots.find((x) => x.kind === "project" && !x.linked && x.localPaths?.web && !archived.has(x.projectId!))!;
    return { rootId: r.id, projectId: r.projectId!, path: r.localPaths!.web! };
  });
  await angemeldet(page);
  const r = await page.evaluate(async ({ path, rootId }) => {
    const w = (window as unknown as { __bergworkTest: Api }).__bergworkTest;
    const res = await w.platform.files.apply([{ op: "move", from: path, to: `${path} (alt)` }]);
    await w.sync.scanLevel(rootId, "");
    return res;
  }, o);
  expect(r).toEqual([{ ok: true }]);
  return o;
}

/** Abnahmebild: mit BERGWORK_SHOTS in den Ordner, sonst als Anhang im Bericht (Läufe auf Oracle) */
async function shot(page: Page, name: string) {
  const ablegen = async (datei: string, buf: Buffer) => {
    if (shots) {
      const { writeFileSync } = await import("node:fs");
      writeFileSync(`${shots}/${datei}`, buf);
    } else await test.info().attach(datei, { body: buf, contentType: "image/png" });
  };
  await page.evaluate(() => {
    for (const x of document.querySelectorAll<HTMLElement>(".app-toast, .tip-card")) x.style.display = "none";
  });
  await page.waitForTimeout(250);
  await ablegen(`${name}-fenster.png`, await page.screenshot());
  // ganzer Überblick wie im Entwurf (ohne Höhenbegrenzung des Fensters)
  const vp = page.viewportSize()!;
  await page.addStyleTag({ content: ".ueb-dialog{height:auto!important;max-height:none!important}.ueb-dialog .app-dialog-body{overflow:visible!important}.app-dialog-backdrop:has(>.ueb-dialog){position:absolute!important;padding-top:40px!important}", });
  const h = await page.locator(".ueb-dialog").evaluate((el) => el.getBoundingClientRect().height);
  await page.setViewportSize({ width: vp.width, height: Math.ceil(h) + 80 });
  await page.waitForTimeout(250);
  await ablegen(`${name}.png`, await page.screenshot({ fullPage: true }));
  await page.setViewportSize(vp);
  await page.evaluate(() => document.querySelectorAll("style").forEach((s) => s.textContent?.startsWith(".ueb-dialog{height:auto") && s.remove()));
}

async function seitlich(page: Page, dialog: ReturnType<Page["getByRole"]>, width: number) {
  const box = (await dialog.boundingBox())!;
  expect(box.x).toBeGreaterThanOrEqual(0);
  expect(box.x + box.width).toBeLessThanOrEqual(width);
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
}

test.beforeEach(({ page }) => {
  page.on("pageerror", (e) => console.log(`[pageerror] ${e.message}`));
  page.on("console", (m) => m.type() === "error" && console.log(`[console] ${m.text().slice(0, 300)}`));
});

for (const width of [1600, 754]) {
  const height = width > 1000 ? 1000 : 900;

  test(`Überblick, alles gut: ein Satz, grün, kein „Zu beheben“, Team aktuell (${width} px)`, async ({ page }) => {
    await page.setViewportSize({ width, height });
    await page.goto(`${BASE}#/company/projects`);
    await api(page);
    await anfragen(page);
    const t = await team(page, false);
    const dialog = await oeffnen(page);
    await expect(dialog.locator("[data-satz]")).toHaveText("Alles aktuell");
    await expect(dialog.locator(".ueb")).toHaveAttribute("data-stufe", "ok");
    await expect(dialog.locator('[data-abschnitt="fix"]')).toHaveCount(0);
    await expect(dialog.locator("[data-unterzeile]")).toContainText(`alle ${t.personen} im Team aktuell`);
    for (const b of ["ablagen", "m365", "team"]) await expect(dialog.locator(`[data-bereich="${b}"]`)).toHaveAttribute("data-stufe", "ok");
    // Ablagen: Zeilen mit Weg, die zwei Orte erst auf Klick
    await expect(dialog.locator('.ueb-ablagen [data-ablage="main"]')).toBeVisible();
    await expect(dialog.locator('.ueb-ablagen [data-ablage="projects"]')).toBeVisible();
    await expect(dialog.locator('[data-ort="m365"]')).toHaveCount(0);
    // Microsoft 365: sechs Dienste, 24-h-Linie, Summe im Fuß
    await expect(dialog.locator("[data-dienst]")).toHaveCount(6);
    await expect(dialog.locator('[data-dienst="mail"] .ueb-spark')).toBeVisible();
    await expect(dialog.locator(".ueb-foot")).toContainText("Anfragen in 24 h");
    // Team: Personen × Ablagen, ich zuerst – mit eigener Version und eigenem letzten Abgleich (#349: nicht „—“)
    await expect(dialog.locator("[data-person]")).toHaveCount(t.personen);
    await expect(dialog.locator("[data-person]").first()).toHaveAttribute("data-person", "me");
    const ich = dialog.locator('[data-person="me"]');
    if (width > 1000) await expect(ich.locator(".ueb-ver")).toHaveText(VERSION);
    await expect(ich).toContainText(t.uhr);
    await expect(ich).not.toContainText("—");
    // Verlauf: Drosselung von heute früh, vorbei
    await expect(dialog.locator('[data-ereignis="drossel"].is-past')).toContainText("Microsoft 365 drosselte Mail");
    await seitlich(page, dialog, width);
    await dialog.locator(".app-dialog-body").evaluate((el) => el.scrollTo(0, 0));
    await shot(page, `ueberblick-ok-${width}`);
  });

  test(`Überblick, Problem bei mir: fehlender Projektordner mit einem Knopf, Sprung zur Ablage, Hinweis „Im Überblick zeigen“ (${width} px)`, async ({ page }) => {
    await page.setViewportSize({ width, height });
    await page.goto(`${BASE}#/company/projects`);
    await api(page);
    await anfragen(page);
    await team(page, false);
    const o = await umbenennen(page);
    const dialog = await oeffnen(page);
    await expect(dialog.locator("[data-satz]")).toHaveText("Ein Projektordner fehlt auf diesem PC", { timeout: 30_000 });
    await expect(dialog.locator(".ueb")).toHaveAttribute("data-stufe", "hinweis");
    await expect(dialog.locator("[data-unterzeile]")).toContainText("sonst alles aktuell");
    await expect(dialog.locator('[data-bereich="ablagen"]')).toContainText("1 Ordner fehlt");
    const problem = dialog.locator(`[data-problem="ablage:${o.rootId}"]`);
    await expect(problem).toBeVisible();
    await expect(problem).toHaveAttribute("data-lage", "ordnerFehlt");
    await expect(problem).toContainText("Ordner fehlt auf diesem PC");
    await expect(problem.locator(".app-btn.is-primary")).toHaveCount(1);
    await expect(problem.locator(".app-btn.is-primary")).toHaveText("Ordner zuordnen …");
    // „Ich“ in der Team-Matrix: Projektordner „1 fehlt“
    if (width > 1000) await expect(dialog.locator('[data-person="me"]')).toContainText("1 fehlt");
    await dialog.locator(".app-dialog-body").evaluate((el) => el.scrollTo(0, 0));
    await shot(page, `ueberblick-ich-${width}`);

    // der Pfeil springt zu den Projektordnern und klappt sie auf; die Zeile des Ordners mit demselben Knopf
    await problem.getByRole("button", { name: "Zeigen" }).click();
    const projekte = dialog.locator('.ueb-ablagen [data-ablage="projects"]');
    await expect(projekte).toHaveClass(/is-open/);
    const zeile = projekte.locator(`[data-ablage="${o.rootId}"]`);
    await expect(zeile).toHaveAttribute("data-lage", "ordnerFehlt");
    await expect(zeile).toBeInViewport();
    await expect(projekte.locator("[data-projekt-zahlen]")).toContainText("1 fehlt");
    await dialog.locator(".app-dialog-close").click();

    // Einstieg aus dem Hinweis am Projektordner: „Im Überblick zeigen“ springt zur betroffenen Ablage
    // nur der Hash wechselt (kein Neuladen): der Ordner fehlt weiter, der Hinweis steht schon
    await page.goto(`${BASE}#/project/${o.projectId}/files`);
    await api(page);
    const hinweis = page.locator(`[data-hinweis="ordner:${o.rootId}"]`);
    await expect(hinweis).toBeVisible({ timeout: 30_000 });
    await hinweis.getByRole("button", { name: "Im Überblick zeigen" }).click();
    const d2 = page.getByRole("dialog", { name: "Überblick" });
    const ziel = d2.locator(`.ueb-ablagen [data-ablage="${o.rootId}"]`);
    await expect(ziel).toHaveClass(/is-target/);
    await expect(ziel).toBeInViewport();
  });

  // #348: schlägt eine Anfrage einer Automation dauerhaft fehl (Abnahme 0.1.80: „Nachholen Gesendet“ im freigegebenen
  // Postfach), nennt die Unterzeile die Automation, ein Klick führt zu ihr
  test(`Überblick, Fehler aus einer Automation: Unterzeile nennt sie, Klick führt zur Automation (${width} px)`, async ({ page }) => {
    await page.setViewportSize({ width, height });
    await page.goto(`${BASE}#/company/projects`);
    await api(page);
    await anfragen(page);
    await team(page, false);
    const id = await page.evaluate(async () => {
      const w = window as unknown as { __bergworkMod: Mod; __bergworkTest: Api };
      const id = "auto-e2e-348";
      const at = new Date().toISOString();
      w.__bergworkTest.store.applyExternal((d) => {
        const x = d as unknown as { me: string; personalSetup?: Record<string, { automations?: unknown[] }> };
        const mine = ((x.personalSetup ??= {})[x.me] ??= {});
        // ausgeschaltet: läuft im Test nicht wirklich, nur ihr Name zählt
        (mine.automations ??= []).push({ id, code: "", manifest: { name: "Nachholen Gesendet", trigger: { event: "mail.assigned" } }, enabled: false, createdBy: x.me, createdAt: at, updatedAt: at });
      });
      const m = (await w.__bergworkMod("graph/anfragen")) as { noteAnfrage(method: string, path: string, status: number, startedAt: number, extra?: { now?: number; quelle?: string }): void };
      const now = Date.now();
      for (let i = 0; i < 3; i += 1) m.noteAnfrage("GET", "/users/info%40beispiel.example/mailFolders/sentitems/messages", 400, now - 2_000 - i, { now: now - 1_000 - i, quelle: id });
      return id;
    });
    const dialog = await oeffnen(page);
    await expect(dialog.locator("[data-satz]")).toHaveText("Microsoft 365 meldet Fehler");
    await expect(dialog.locator(".ueb")).toHaveAttribute("data-stufe", "hinweis");
    await expect(dialog.locator("[data-unterzeile]")).toHaveText("Mail · Automation „Nachholen Gesendet“");
    await expect(dialog.locator('[data-bereich="m365"]')).toContainText("3 Fehler");
    const sprung = dialog.locator('[data-unterzeile] [data-sprung="automation"]');
    await expect(sprung).toHaveText("Automation „Nachholen Gesendet“");
    await seitlich(page, dialog, width);
    await dialog.locator(".app-dialog-body").evaluate((el) => el.scrollTo(0, 0));
    await shot(page, `ueberblick-automation-${width}`);
    await sprung.click();
    const auto = page.getByRole("dialog", { name: "Automationen" });
    await expect(auto).toBeVisible({ timeout: 30_000 });
    await expect(page.getByRole("dialog", { name: "Überblick" })).toHaveCount(0);
    if (width > 1000) await expect(auto.locator(".auto-row.is-on .auto-row-name")).toHaveText("Nachholen Gesendet");
    else await expect(auto).toContainText("Nachholen Gesendet");
    expect(id).toBe("auto-e2e-348");
  });

  test(`Überblick, Problem im Team und Drosselung: rot, „Nachricht an …“ öffnet nur den Chat, Drosselung als Hinweis (${width} px)`, async ({ page }) => {
    await page.setViewportSize({ width, height });
    const geoeffnet: string[] = [];
    await page.context().route(/teams\.microsoft\.com/, (r) => {
      geoeffnet.push(r.request().url());
      return r.abort();
    });
    await page.goto(`${BASE}#/company/projects`);
    await api(page);
    await anfragen(page);
    const t = await team(page, true);
    // Microsoft 365 drosselt Mail gerade (12 Minuten)
    const bis = await page.evaluate(async () => {
      const m = (await (window as unknown as { __bergworkMod: Mod }).__bergworkMod("graph/anfragen")) as { noteAnfrage(method: string, path: string, status: number, startedAt: number, extra?: { now?: number; retryAfterS?: number }): void };
      const now = Date.now();
      m.noteAnfrage("GET", "/me/mailFolders/inbox/messages/delta", 429, now - 20, { now, retryAfterS: 720 });
      const d = new Date(now + 720_000);
      return `${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`;
    });
    const dialog = await oeffnen(page);
    const vorname = t.kollege.name.split(/\s+/)[0]!;
    await expect(dialog.locator("[data-satz]")).toHaveText(`Bei ${t.kollege.name} stockt der Abgleich`);
    await expect(dialog.locator(".ueb")).toHaveAttribute("data-stufe", "fehler");
    await expect(dialog.locator("[data-unterzeile]")).toContainText("bei dir alles aktuell");
    await expect(dialog.locator("[data-hinweis-zeile]")).toHaveText(`Microsoft 365 drosselt Mail · geht um ${bis} weiter`);
    await expect(dialog.locator('[data-bereich="m365"]')).toHaveAttribute("data-stufe", "hinweis");
    await expect(dialog.locator('[data-bereich="team"]')).toContainText(`${t.personen - 1} von ${t.personen} aktuell`);
    await expect(dialog.locator('[data-dienst="mail"]')).toContainText(`Gedrosselt bis ${bis}`);
    // „Zu beheben“: nur der Kollege (die Drosselung hat keinen Knopf)
    const zeilen = dialog.locator("[data-problem]");
    await expect(zeilen).toHaveCount(1);
    const p = dialog.locator(`[data-problem="team:${t.kollege.id}"]`);
    await expect(p).toContainText(`${t.kollege.name}: OneDrive mit anderem Konto`);
    await expect(p).toContainText("2 Konflikte");
    // Personen mit Problem oben
    await expect(dialog.locator("[data-person]").first()).toHaveAttribute("data-person", t.kollege.id);
    await dialog.locator(".app-dialog-body").evaluate((el) => el.scrollTo(0, 0));
    await shot(page, `ueberblick-team-${width}`);

    // „Nachricht an …“ öffnet nur den Chat mit der Person (Deep Link), schickt nichts
    await p.getByRole("button", { name: `Nachricht an ${vorname}` }).click();
    await expect.poll(() => geoeffnet.length, { timeout: 10_000 }).toBeGreaterThan(0);
    const url = new URL(geoeffnet[0]!);
    expect(url.pathname).toBe("/l/chat/0/0");
    expect(url.searchParams.get("users")).toBe(t.kollege.email);
    expect(url.searchParams.has("message")).toBe(false);

    // Pfeil: zur Person, Konflikte aufgeklappt
    await p.getByRole("button", { name: "Zeigen" }).click();
    await expect(dialog.locator(".ueb-conf-c")).toHaveCount(2);
    await seitlich(page, dialog, width);
  });
}
