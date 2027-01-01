// #255 (Rückmeldung 27.11.2026): kein Kontext-Tipp verdeckt ein bedienbares Element seiner Ansicht. Anlass: frei-gebucht
// hing dreimal 240 s – der Tipp „Einzusortieren“ (Anker: Bereichszeile der Seitenleiste) stand rechts daneben über
// „Kalenderliste einblenden“ und fing den Klick ab. Passt kein Platz, wartet der Tipp (unsichtbare Marke
// `data-tips-waiting`). Gewartet wird immer auf diesen Zustand, nie auf die Uhr.
import { expect, test, type Page } from "@playwright/test";

test.use({ viewport: { width: 1440, height: 900 } });

/**
 * Eigene Liste des Tests (nicht aus tipPlace.ts importiert – sonst sähe der Test nicht, was die App nicht mitzählt):
 * alles Bedienbare und Fokussierbare. Ausgenommen nur reine Listenflächen, deren Einträge einzeln zählen.
 */
const CONTROLS = [
  "button",
  "a[href]",
  "input",
  "select",
  "textarea",
  "summary",
  "[contenteditable='true']",
  "[tabindex]:not([tabindex='-1'])",
  ...["button", "link", "tab", "textbox", "searchbox", "combobox", "spinbutton", "slider", "separator", "checkbox", "radio", "switch", "menuitem", "menuitemcheckbox", "menuitemradio", "option", "treeitem", "row", "gridcell"].map((r) => `[role='${r}']`),
].join(", ");
const SURFACES = ".fx-body, [role='listbox'], [role='grid'], [role='treegrid'], [role='tree'], [role='list']";

const INTAKE = "Die Zahl an deinem Namen";

async function freshWithTips(page: Page) {
  await page.goto("?seed=neu");
  await page.getByRole("button", { name: "Los geht’s" }).click();
  await page.getByRole("button", { name: /Mit Microsoft 365 anmelden/ }).click();
  await expect(page.locator(".fr-root")).toBeVisible();
  await page.getByRole("button", { name: "Später einrichten" }).click();
  await expect(page.locator(".fr-root")).toHaveCount(0);
  // Rundgang später: dann kommen die Kontext-Tipps
  await page.locator(".tour-offer").getByRole("button", { name: "Später" }).click();
  await expect(page.locator(".tour-offer")).toHaveCount(0);
}

/** Beispielmandant (gefüllte Listen, Ordnerspalte, Termine) mit eingeschalteten Tipps: Einrichtung später, Rundgang übersprungen */
async function demoWithTips(page: Page) {
  await page.goto("#/personal/mail");
  await page.locator(".tabbar").waitFor();
  await page.evaluate(async () => {
    const store = await window.__bergworkMod("store/store");
    const ob = await window.__bergworkMod("domain/onboarding");
    const now = new Date().toISOString();
    store.mutate("Test", (d: unknown) => ob.updatePersonalSetup(d, { firstRun: { path: "owner", step: "done", startedAt: now, skippedAt: now, tour: { seen: [], skippedAt: now }, tips: { seen: [] } } }), { undoable: false });
  });
}

/**
 * Ansicht wechseln. Karte und Marke der vorigen Ansicht stehen noch, bis die App den Wechsel gezeichnet hat (ohne Trace
 * las `settled` sie nach 25 ms als Ergebnis der neuen Ansicht): kennzeichnen, `settled` zählt nur neue.
 */
async function go(page: Page, hash: string) {
  await page.evaluate((to) => {
    if (location.hash !== to) for (const el of document.querySelectorAll(".tip-card, [data-tips-waiting]")) el.setAttribute("data-previous", "");
  }, hash);
  await page.goto(`${page.url().split("#")[0]}${hash}`);
}

/** Bedienbare Elemente, die eine sichtbare Tipp-Karte berührt (Bounding-Boxen) */
async function covered(page: Page): Promise<string[]> {
  return page.evaluate(
    ({ controls, surfaces }) => {
      const cards = [...document.querySelectorAll<HTMLElement>(".tip-card")].filter((c) => getComputedStyle(c).visibility !== "hidden" && c.getBoundingClientRect().width > 0);
      const out: string[] = [];
      for (const card of cards) {
        const t = card.getBoundingClientRect();
        for (const el of document.querySelectorAll<HTMLElement>(controls)) {
          if (card.contains(el) || el.matches(surfaces)) continue;
          const r = el.getBoundingClientRect();
          if (r.width <= 0 || r.height <= 0 || r.bottom <= 0 || r.top >= innerHeight) continue;
          if (el.checkVisibility && !el.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true })) continue;
          if (t.left < r.right && t.right > r.left && t.top < r.bottom && t.bottom > r.top) out.push(`${card.textContent?.slice(0, 30)} → ${el.getAttribute("aria-label") ?? el.textContent?.trim().slice(0, 30) ?? el.tagName}`);
        }
      }
      return out;
    },
    { controls: CONTROLS, surfaces: SURFACES },
  );
}

/**
 * Warten, bis der Tipp-Zustand feststeht: Karte sichtbar und zweimal hintereinander an derselben Stelle (die Platzwahl
 * läuft nach Änderungen der Ansicht mit 200 ms Pause erneut), oder Tipps warten mangels Platz. Liefert den Zustand.
 */
async function settled(page: Page, where: string): Promise<{ shown: string; waits: string[] }> {
  let last = "";
  let result = { shown: "", waits: [] as string[] };
  await expect
    .poll(
      async () => {
        const s = await page.evaluate(() => {
          const c = document.querySelector<HTMLElement>(".tip-card:not([data-previous])");
          const vis = !!c && getComputedStyle(c).visibility !== "hidden";
          const r = c?.getBoundingClientRect();
          return { shown: vis ? (c!.querySelector("p")?.textContent ?? "") : "", at: vis && r ? `${Math.round(r.left)},${Math.round(r.top)}` : "", waits: (document.querySelector("[data-tips-waiting]:not([data-previous])")?.getAttribute("data-tips-waiting") ?? "").split(" ").filter(Boolean) };
        });
        const still = !!s.at && s.at === last;
        last = s.at;
        result = { shown: s.shown, waits: s.waits };
        return still || (!s.shown && s.waits.length > 0);
      },
      { message: `Tipp-Zustand steht fest: ${where}`, intervals: [300, 300, 300, 500, 1000], timeout: 25_000 },
    )
    .toBe(true);
  return result;
}

test("#255: Kalender mit Tipp – „Kalenderliste einblenden“ ist klickbar, der Tipp verdeckt nichts", async ({ page }) => {
  await freshWithTips(page);
  await go(page, "#/personal/calendar");
  const tip = page.locator(".tip-card");
  await expect(tip).toBeVisible({ timeout: 15_000 });
  await expect(tip).toContainText(INTAKE);
  await settled(page, "Kalender");
  expect(await covered(page)).toEqual([]);
  // derselbe Klick wie in frei-gebucht.spec.ts, ohne den Tipp vorher wegzuklicken
  const show = page.getByRole("button", { name: "Kalenderliste einblenden" });
  await expect(show).toBeVisible();
  await show.click({ timeout: 5_000 });
  await expect(page.locator(".cal-side")).toBeVisible();
  // aufgeklappte Liste: der Tipp rückt aus bzw. wartet, verdeckt auch jetzt nichts
  await settled(page, "Kalender mit Kalenderliste");
  expect(await covered(page)).toEqual([]);
});

/**
 * Erwartung nur, wo die Regel (tipPlace.ts) sie unabhängig von den geladenen Daten festlegt. Erwartet ist der Tipp
 * „Einzusortieren“ (Anker: Bereichszeile oben in der Seitenleiste); nah am Anker ist nie Platz – rechts Reiter und
 * Werkzeugleiste, darunter die Knöpfe der Seitenleiste, darüber das Fenster.
 */
const RULED: { route: string; want: "shows" | "waits"; why: string }[] = [
  // unter Werkzeugleiste und Tageköpfen nur das Zeitraster; Termin-Blöcke (role=button) sind im frischen Mandanten
  // auf einen Morgen beschränkt – rechts der Seitenleiste ist darüber bzw. darunter Platz → steht (Stufe 2, ohne Pfeil)
  { route: "#/personal/calendar", want: "shows", why: "Zeitraster rechts der Seitenleiste frei" },
  // jede Kontaktzeile ist über die ganze Breite bedienbar (role=option), die Lücken (Buchstaben, 38 px) sind kleiner als
  // die Karte (~110 px), auch im übrigen Fenster → wartet
  { route: "#/personal/contacts", want: "waits", why: "Kontaktzeilen voll breit, Lücken < Kartenhöhe" },
];

test("#255: Kalender steht, Kontakte wartet – aus der Regel, bei 1440 und 1024 px", async ({ page }) => {
  await freshWithTips(page);
  for (const [w, h] of [
    [1440, 900],
    [1024, 700],
  ] as const) {
    await page.setViewportSize({ width: w, height: h });
    for (const { route, want, why } of RULED) {
      await go(page, route);
      const where = `${route} bei ${w} px (${why})`;
      const s = await settled(page, where);
      if (want === "shows") expect(s.shown, where).toContain(INTAKE);
      else {
        expect(s.shown, where).toBe("");
        expect(s.waits, where).toContain("intakeCount");
      }
      expect(await covered(page), where).toEqual([]);
    }
  }
});

for (const [name, setup, routes] of [
  ["frischer Mandant", freshWithTips, ["#/personal/calendar", "#/personal/mail", "#/personal/files", "#/personal/tasks", "#/personal/contacts", "#/company/projects"]],
  ["Beispielmandant mit gefüllten Listen", demoWithTips, ["#/personal/mail", "#/project/p-sonnenhain/files", "#/personal/calendar", "#/project/p-sonnenhain/tasks", "#/personal/contacts", "#/company/projects"]],
] as const)
  test(`#255 (${name}): keine stehende Tipp-Karte berührt ein bedienbares Element – jede Ansicht, 1440 und 1024 px`, async ({ page }) => {
    test.setTimeout(240_000);
    await setup(page);
    for (const [w, h] of [
      [1440, 900],
      [1024, 700],
    ] as const) {
      await page.setViewportSize({ width: w, height: h });
      for (const route of routes) {
        await go(page, route);
        const where = `${route} bei ${w} px`;
        // der Zustand steht fest (Karte still oder wartet) – erst dann prüfen
        await settled(page, where);
        expect(await covered(page), where).toEqual([]);
      }
    }
  });
