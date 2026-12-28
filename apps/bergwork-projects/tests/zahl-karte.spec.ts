// #275 (Rückmeldung 28.11.2026: beim Darüberfahren über ein Projekt mit Ausrufezeichen und Zahl die einzelnen offenen
// Punkte auflisten, jeder anklickbar): Karte an Zahl und ! – Überfahren zeigt die Einträge, Klick öffnet den Eintrag ausgewählt,
// Tastatur (↓ hinein, Enter öffnet, Esc schließt). Mit BERGWORK_SHOTS=<ordner> zusätzlich Bilder hell/dunkel.
import { expect, test, type Page } from "@playwright/test";

test.use({ viewport: { width: 1440, height: 900 } });

type T = { id: string; title: string; projectId: string; completedAt?: string; deleted?: boolean };
type S = { me: string; people: { id: string }[]; projects: { id: string; archived?: boolean; ownerId: string; memberIds: string[] }[]; tasks: T[]; notices?: unknown[] };
type Store = { getState(): S; applyExternal(fn: (d: S) => void): void };
type Mod = (name: string) => Promise<unknown>;

const BASE = "?seed=gross&e2e=1";
const store = (page: Page) => page.evaluate(async () => !!(await (window as unknown as { __bergworkMod: Mod }).__bergworkMod("store/store")));
const card = (page: Page) => page.locator(".cc-card");

/** eigenes Projekt mit sichtbarer Zeile, Zahl und mindestens zwei offenen Aufgaben; ein ! auf der zweiten */
async function setup(page: Page) {
  await page.goto(`${BASE}#/personal/mail`);
  await expect.poll(() => store(page).catch(() => false), { timeout: 90_000 }).toBe(true);
  await expect(page.locator(".project-row .project-open").first()).toBeVisible({ timeout: 30_000 });
  const pid = await page.evaluate(async () => {
    const st = (await (window as unknown as { __bergworkMod: Mod }).__bergworkMod("store/store")) as { getState(): S };
    const s = st.getState();
    const shown = [...document.querySelectorAll(".project-row")].filter((r) => r.querySelector(".project-open")).map((r) => r.getAttribute("data-project"));
    const open = (id: string) => s.tasks.filter((t) => t.projectId === id && !t.completedAt && !t.deleted).length;
    return shown.find((id) => id && open(id) >= 2) ?? shown[0]!;
  });
  const task = await page.evaluate(async (pid) => {
    const st = (await (window as unknown as { __bergworkMod: Mod }).__bergworkMod("store/store")) as Store;
    const s = st.getState();
    const t = s.tasks.find((x) => x.projectId === pid && !x.completedAt && !x.deleted)!;
    const from = s.people.find((p) => p.id !== s.me)!.id;
    st.applyExternal((d) => {
      d.notices = [...(d.notices ?? []), { id: "n-275", from, to: d.me, projectId: pid, kind: "task", item: t.id, title: t.title, at: new Date().toISOString() }];
    });
    return { id: t.id, title: t.title };
  }, pid!);
  await expect(page.locator(`.project-row[data-project="${pid}"] .project-flag`)).toBeVisible({ timeout: 10_000 });
  return { pid: pid!, task };
}

async function shots(page: Page, name: string) {
  const dir = process.env.BERGWORK_SHOTS;
  if (!dir) return;
  const box = await card(page).boundingBox();
  if (!box) return;
  const clip = { x: Math.max(0, box.x - 380), y: Math.max(0, box.y - 120), width: Math.min(1440 - Math.max(0, box.x - 380), box.width + 440), height: box.height + 240 };
  for (const dark of [false, true]) {
    await page.evaluate((d) => {
      document.documentElement.classList.toggle("hc-theme-light", !d);
      document.documentElement.classList.toggle("hc-theme-dark", d);
    }, dark);
    await page.waitForTimeout(150);
    await page.screenshot({ path: `${dir}/${name}-${dark ? "dunkel" : "hell"}.png`, clip });
  }
}

test("#275: Projektzeile – Karte zeigt ! und Einträge, Summe = Zahl, Klick öffnet die Aufgabe ausgewählt", async ({ page }) => {
  const { pid, task } = await setup(page);
  const row = page.locator(`.project-row[data-project="${pid}"]`);
  const count = Number(await row.locator(".project-open").textContent());
  await row.locator(".project-open").hover();
  await expect(card(page)).toBeVisible();
  // ! oben mit Titel, dann die gezählten Einträge
  await expect(card(page).locator(".cc-row.is-notice").first()).toContainText(task.title);
  // Summe der Karte = Zahl an der Zeile
  await expect(card(page)).toHaveAttribute("data-total", String(count));
  await shots(page, "projektzeile");
  // Maus wandert in die Karte: sie bleibt offen
  const target = card(page).locator(".cc-row:not(.is-notice)").filter({ hasText: task.title }).first();
  const hit = (await target.count()) ? target : card(page).locator(".cc-row.is-notice").first();
  await hit.hover();
  // länger als die Schonfrist (250 ms): die Karte bleibt, weil der Zeiger in ihr ist
  await page.waitForTimeout(400);
  await expect(card(page)).toBeVisible();
  await hit.click();
  await expect(card(page)).toHaveCount(0);
  await expect(page).toHaveURL(new RegExp(`#/project/${pid}/tasks.*${task.id}`));
  await expect(page.locator(`[data-task-id="${task.id}"].is-selected`).first()).toBeVisible({ timeout: 10_000 });
  // Fokus auf genau dieser Aufgabe (Karte in der Liste oder ihre Detailkarte samt Dialog), nie body (Wache 19:04)
  await expect
    .poll(() => page.evaluate((id) => {
      const a = document.activeElement;
      // Detailkarte: der Dialog um sie (.app-cpeek) nimmt den Fokus
      return !!a && a !== document.body && !!(a.closest(`[data-task-id="${id}"]`) || a.closest(`[data-open-id="${id}"]`) || a.querySelector(`[data-open-id="${id}"]`));
    }, task.id), { timeout: 5_000 })
    .toBe(true);
});

test("#275: Reiter und Glocke – Karte; Tastatur ↓ hinein, Esc schließt, Enter öffnet", async ({ page }) => {
  const { pid } = await setup(page);
  // ohne Neuladen (das ! steht nur im Speicher): Ansicht über den Ort wechseln
  await page.evaluate((pid) => void (location.hash = `#/project/${pid}/files`), pid);
  await expect(page.locator(".titlebar-notices .bell-count")).toBeVisible();
  const tab = page.locator('.tabbar .tab[data-tab="tasks"] .tab-count');
  await expect(tab).toBeVisible();
  await tab.hover();
  await expect(card(page)).toBeVisible();
  expect(await card(page).locator(".cc-row:not(.is-notice)").count()).toBeGreaterThan(0);
  await shots(page, "reiter");
  // Esc schließt
  await page.keyboard.press("Escape");
  await expect(card(page)).toHaveCount(0);
  // Glocke
  await page.mouse.move(700, 600);
  const bell = page.locator(".titlebar-notices");
  await bell.hover();
  await expect(card(page)).toBeVisible();
  await shots(page, "glocke");
  // Tastatur: Fokus auf die Glocke, ↓ in die Karte, Enter öffnet den ersten Eintrag
  await page.mouse.move(700, 600);
  await page.keyboard.press("Escape");
  await bell.focus();
  await page.keyboard.press("Shift+Tab");
  await page.keyboard.press("Tab");
  await expect(card(page)).toBeVisible();
  await page.keyboard.press("ArrowDown");
  await expect(card(page).locator(".cc-row").first()).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(card(page)).toHaveCount(0);
  await expect(page).toHaveURL(new RegExp(`#/project/${pid}/tasks`));
});

test("#275: Klick auf die Projektzeile öffnet das Projekt, auch wenn die Karte offen ist", async ({ page }) => {
  const { pid } = await setup(page);
  // Bereich (Zahl am eigenen Namen) und die Zeile mit der größten Zahl: Karte mit mehreren Arten
  const area = page.locator('.area-row .app-count[data-count-card="area|personal"]');
  if (await area.count()) {
    await area.hover();
    await expect(card(page)).toBeVisible();
    await expect(card(page)).toHaveAttribute("data-total", (await area.textContent()) ?? "");
    await shots(page, "bereich");
    await page.mouse.move(700, 600);
    await expect(card(page)).toHaveCount(0);
  }
  // Zeile über ihre Kennung, nicht über die Stelle: die Leiste ist gefenstert, nach dem Scrollen zeigte `nth(i)` auf eine
  // andere Zeile (#292, Build 1548: Karte mit 1 statt 22)
  const [bigId, bigN] = await maxRow(page);
  await page.locator(`.sidebar-list .project-row[data-project="${bigId}"] .project-open`).hover();
  // ein Hover reicht: scrollt die Leiste dabei unter dem ruhenden Zeiger, beginnt die Ruhe neu (#292, Build 1341)
  await expect(card(page)).toBeVisible();
  await expect(card(page)).toHaveAttribute("data-total", String(bigN));
  await shots(page, "projektzeile-voll");
  await page.mouse.move(700, 600);
  await expect(card(page)).toHaveCount(0);
  const row = page.locator(`.project-row[data-project="${pid}"]`);
  await row.locator(".project-open").hover();
  await expect(card(page)).toBeVisible();
  await row.locator(".project-name").click();
  await expect(card(page)).toHaveCount(0);
  await expect(page).toHaveURL(new RegExp(`#/project/${pid}/`));
});

/** Projektzeile mit der größten Zahl unter den gezeichneten: Kennung und Zahl */
const maxRow = (page: Page) =>
  page.locator(".sidebar-list .project-row:has(.project-open)").evaluateAll((rows) =>
    rows.map((r) => [r.getAttribute("data-project")!, Number(r.querySelector(".project-open")!.textContent)] as const).reduce((a, b) => (b[1] > a[1] ? b : a)),
  );

test("#292: Leiste scrollt unter dem ruhenden Zeiger – die Karte kommt nach der Ruhe und zeigt die Zeile darunter", async ({ page }) => {
  // niedriges Fenster: die Leiste scrollt sicher
  await page.setViewportSize({ width: 1440, height: 420 });
  await setup(page);
  // zwei gezeichnete Zeilen mit verschiedener Zahl, die zweite unterhalb der ersten
  const pair = await page.locator(".sidebar-list .project-row:has(.project-open)").evaluateAll((rows) => {
    const all = rows.map((r) => ({ id: r.getAttribute("data-project")!, n: Number(r.querySelector(".project-open")!.textContent), y: r.querySelector(".project-open")!.getBoundingClientRect().top }));
    let sc = rows[0]!.parentElement;
    while (sc && !(/(auto|scroll)/.test(getComputedStyle(sc).overflowY) && sc.scrollHeight > sc.clientHeight)) sc = sc.parentElement;
    const room = sc ? sc.scrollHeight - sc.clientHeight - sc.scrollTop : 0;
    // a sichtbar, b darunter und so nah, dass die Leiste weit genug scrollen kann
    const vis = all.filter((r) => r.y > 100 && r.y < 300);
    for (const a of vis) for (const b of all) if (b.y > a.y + 20 && b.y - a.y <= room && b.n !== a.n) return { a, b };
    return null;
  });
  expect(pair).not.toBeNull();
  const { a, b } = pair!;
  const countOf = (id: string) => page.locator(`.sidebar-list .project-row[data-project="${id}"] .project-open`);
  await countOf(a.id).hover();
  // gleich danach (vor Ablauf der Sekunde) scrollt die Leiste: unter dem Zeiger liegt jetzt die Zahl von b
  await page.evaluate(([aid, bid]) => {
    const at = (id: string) => document.querySelector(`.sidebar-list .project-row[data-project="${id}"] .project-open`)!.getBoundingClientRect();
    let sc = document.querySelector(`.sidebar-list .project-row[data-project="${aid}"]`)!.parentElement;
    // die Fläche, die wirklich scrollt (nicht nur `overflow: auto` ohne Überhang)
    while (sc && !(/(auto|scroll)/.test(getComputedStyle(sc).overflowY) && sc.scrollHeight > sc.clientHeight)) sc = sc.parentElement;
    sc!.scrollTop += at(bid).top - at(aid).top;
  }, [a.id, b.id] as const);
  await expect(card(page)).toBeVisible();
  await expect(card(page)).toHaveAttribute("data-total", String(b.n));
});

// Tastatur (Wache 28.11. 18:08): die Karte nimmt keiner Taste ihre Bedeutung – in der Leiste hinein mit →, ↑/↓ und
// Alt ↑/↓ bleiben bei der Liste; nach Enter steht der Fokus auf dem geöffneten Eintrag
test.describe("#275 Tastatur", () => {
  const rowWithCount = (page: Page) => page.locator(".sidebar-list .project-row:has(.project-open)");

  test("Leiste: Fokus auf Zeile mit Zahl, Karte offen, ↓ geht nicht in die Karte; Suche mit offener Karte: ↓ wandert weiter", async ({ page }) => {
    await page.goto("#/personal/mail");
    await rowWithCount(page).first().waitFor();
    await page.keyboard.press("Shift");
    await rowWithCount(page).first().focus();
    await expect(card(page)).toBeVisible();
    await page.keyboard.press("ArrowDown");
    await expect(rowWithCount(page).first()).toBeFocused();
    await expect(page.locator(".cc-card :focus")).toHaveCount(0);
    // Projektsuche, während die Karte an einer Zahl offen ist (Zeiger darauf): ↓ bewegt den Cursor der Liste
    await page.getByRole("button", { name: "Projekte durchsuchen" }).click();
    const input = page.getByRole("textbox", { name: "Projekt suchen" });
    await expect(input).toBeFocused();
    await rowWithCount(page).first().locator(".project-open").hover();
    await expect(card(page)).toBeVisible();
    const ids = await page.locator(".sidebar-list .project-row").evaluateAll((rows) => rows.map((r) => r.getAttribute("data-project")));
    await page.keyboard.press("ArrowDown");
    await expect(input).toHaveAttribute("aria-activedescendant", `sb-project-${ids[0]}`);
    await page.keyboard.press("ArrowDown");
    await expect(input).toHaveAttribute("aria-activedescendant", `sb-project-${ids[1]}`);
    await expect(input).toBeFocused();
    await expect(card(page)).toBeVisible();
    await expect(page.locator(".cc-card :focus")).toHaveCount(0);
  });

  test("Alt ↓ auf einer angehefteten Zeile mit Zahl verschiebt sie, auch bei offener Karte", async ({ page }) => {
    await page.goto("#/personal/mail");
    await page.locator(".sidebar-list .project-row").first().waitFor();
    await page.getByRole("radio", { name: "Alle" }).click();
    for (const id of ["p-sonnenhain", "p-uferbogen"]) {
      await page.locator(`.sidebar-list [data-project="${id}"]`).first().click({ button: "right" });
      await page.getByRole("menuitem", { name: "Anheften", exact: true }).click();
    }
    const pinned = () => page.locator('.sidebar-list [data-group="pinned"] .project-row').evaluateAll((rows) => rows.map((r) => r.getAttribute("data-project")));
    await expect.poll(pinned).toEqual(["p-sonnenhain", "p-uferbogen"]);
    const first = page.locator('[data-group="pinned"] [data-project="p-sonnenhain"]');
    await expect(first.locator(".project-open")).toBeVisible();
    await page.keyboard.press("Shift");
    await first.focus();
    await expect(card(page)).toBeVisible();
    await page.keyboard.press("Alt+ArrowDown");
    await expect.poll(pinned).toEqual(["p-uferbogen", "p-sonnenhain"]);
    await expect(page.locator('[data-group="pinned"] [data-project="p-sonnenhain"]')).toBeFocused();
  });

  /** ID des Elements, das den Fokus hat (Aufgabe, Mail-Gespräch, Termin/Chat, Detailkarte einer Aufgabe) */
  const focusedId = (page: Page) =>
    page.evaluate(() => {
      const a = document.activeElement as HTMLElement | null;
      if (!a || a === document.body) return "body";
      const own = a.getAttribute("data-task-id") ?? a.getAttribute("data-conv") ?? a.getAttribute("data-clip-id");
      return own ?? a.querySelector("[data-open-id]")?.getAttribute("data-open-id") ?? a.closest("[data-open-id]")?.getAttribute("data-open-id") ?? a.tagName;
    });

  test("Überfahren ohne Anhalten öffnet keine Karte; Ruhen ab 1 s schon", async ({ page }) => {
    await page.goto("#/personal/mail");
    const counts = page.locator(".sidebar-list .project-open");
    await counts.first().waitFor();
    const a = (await counts.first().boundingBox())!;
    const b = (await counts.last().boundingBox())!;
    // quer über alle Zahlen der Leiste, ohne anzuhalten, und weiter in die Ansicht
    await page.mouse.move(a.x + a.width / 2, a.y - 20);
    await page.mouse.move(b.x + b.width / 2, b.y + b.height + 20, { steps: 25 });
    await page.mouse.move(700, 500, { steps: 10 });
    // Abwesenheit lässt sich nur nach Ablauf der Zeit prüfen: länger als 1 s nach der letzten Bewegung über einer Zahl
    await page.waitForTimeout(1300);
    await expect(card(page)).toHaveCount(0);
    // Ruhen auf einer Zahl: öffnet (nicht vor ~1 s)
    const started = Date.now();
    await counts.first().hover();
    await expect(card(page)).toBeVisible();
    expect(Date.now() - started).toBeGreaterThanOrEqual(900);
  });

  for (const preselect of [false, true]) {
    test(`→ in die Karte, Enter: Fokus auf genau dem geöffneten Eintrag${preselect ? " (in der Ausgangsansicht ist schon etwas ausgewählt)" : ""}`, async ({ page }) => {
      await page.goto("#/personal/mail");
      const row = rowWithCount(page).first();
      await row.waitFor();
      if (preselect) {
        const mail = page.locator("main [data-conv]").first();
        await mail.click();
        await expect(mail).toHaveClass(/is-selected/);
      }
      await page.keyboard.press("Shift");
      await row.focus();
      // Einstiegstaste öffnet sofort (ohne die Sekunde abzuwarten) und führt hinein
      await page.keyboard.press("ArrowRight");
      const first = card(page).locator(".cc-row").first();
      await expect(first).toBeFocused();
      const id = await first.getAttribute("data-item");
      expect(id).toBeTruthy();
      await page.keyboard.press("Enter");
      await expect(card(page)).toHaveCount(0);
      await expect.poll(() => focusedId(page)).toBe(id);
    });
  }
});
