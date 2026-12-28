// Benachrichtigen (#174/#184, Rückmeldung 25.11.2026): Knopf an der Aufgabe → Kollegen wählen; beim Empfänger Glocke mit
// Zahl, ! vor der Zahl in der Projektleiste (Reihenfolge bleibt), beim Überfahren ein Haken – zur Kenntnis genommen,
// nicht erledigt; Klick in der Liste führt zur Aufgabe.
import { expect, test, type Page } from "@playwright/test";
import { klassischVorab } from "./darstellung";
// Mail in der klassischen Darstellung (Standard ist seit 27.11.2026 der Verlauf)
test.beforeEach(klassischVorab);

test.use({ viewport: { width: 1440, height: 900 } });

type Notice = { id: string; from: string; to: string; projectId: string; kind: "task"; item: string; title: string; at: string };
type S = { me: string; people: { id: string; name: string }[]; projects: { id: string; archived?: boolean; ownerId: string; memberIds: string[] }[]; tasks: { id: string; title: string; projectId: string; completedAt?: string; deleted?: boolean }[]; notices?: Notice[] };
type Api = { store: { getState(): S; applyExternal(fn: (d: S) => void): void } };
const api = (page: Page) => expect.poll(() => page.evaluate(() => !!(window as unknown as { __bergworkTest?: Api }).__bergworkTest), { timeout: 90_000 }).toBe(true);
// Prüfmandant mit Test-Schnittstelle (wie tests/ablagewechsel.spec.ts)
const BASE = "?seed=gross&e2e=1";
// nur, was die Tests brauchen (der ganze Prüfmandant ist zu groß für page.evaluate)
const state = (page: Page): Promise<S> =>
  page.evaluate(() => {
    const s = (window as unknown as { __bergworkTest: Api }).__bergworkTest.store.getState();
    return {
      me: s.me,
      people: s.people.map((p) => ({ id: p.id, name: p.name })),
      projects: s.projects.map((p) => ({ id: p.id, archived: p.archived, ownerId: p.ownerId, memberIds: p.memberIds })),
      tasks: s.tasks.filter((t) => !t.completedAt && !t.deleted).map((t) => ({ id: t.id, title: t.title, projectId: t.projectId, completedAt: t.completedAt, deleted: t.deleted })),
      notices: s.notices,
    };
  });
const taskDone = (page: Page, id: string) => page.evaluate((x) => !!(window as unknown as { __bergworkTest: Api }).__bergworkTest.store.getState().tasks.find((t) => t.id === x)?.completedAt, id);

/** offene Aufgabe in einem nicht archivierten Projekt, in dem ich Mitglied bin (steht unter „Meine“) */
const openTask = (s: S) => {
  const mine = new Set(s.projects.filter((p) => !p.archived && (p.ownerId === s.me || p.memberIds.includes(s.me))).map((p) => p.id));
  return s.tasks.find((t) => mine.has(t.projectId) && !t.completedAt && !t.deleted)!;
};

test("Aufgabe: Benachrichtigen → Kollegen wählen → Bestätigung, eigene Benachrichtigung im Zustand", async ({ page }) => {
  await page.goto(`${BASE}#/personal/mail`);
  await api(page);
  const pid = openTask(await state(page)).projectId;
  await page.goto(`${BASE}#/project/${pid}/tasks`);
  await page.locator(".tk-card").first().click();
  const peek = page.locator(".app-cpeek, .tk-peek").first();
  await peek.getByRole("button", { name: "Benachrichtigen", exact: true }).click();
  const item = page.getByRole("menuitem").first();
  // Eintrag = Avatar (Initialen) + Name: der Name ist die letzte Zeile
  const name = (await item.innerText()).trim().split("\n").pop()!.trim();
  await item.click();
  await expect(page.getByText(`${name} benachrichtigt`).first()).toBeVisible();
  const s = await state(page);
  expect(s.notices?.some((n) => n.from === s.me && s.people.find((p) => p.id === n.to)?.name === name)).toBe(true);
});

test("Empfänger: Zahl oben, ! am Projekt; Haken = gesehen, Aufgabe bleibt offen; Klick in der Liste führt zur Aufgabe, Eintrag bleibt", async ({ page }) => {
  await page.goto(`${BASE}#/personal/mail`);
  await api(page);
  const s = await state(page);
  const order = () => page.locator(".project-row").evaluateAll((rows) => rows.map((r) => r.getAttribute("data-project")));
  await expect(page.locator(".project-row").first()).toBeVisible();
  const before = await order();
  // die Leiste zeichnet lange Listen nur im sichtbaren Bereich: ein Projekt mit offener Aufgabe, dessen Zeile gerade da ist
  const task = s.tasks.find((t) => before.includes(t.projectId)) ?? openTask(s);
  const pid = task.projectId;
  const from = s.people.find((p) => p.id !== s.me)!;
  const inject = (id: string) =>
    page.evaluate(
      ([id, task, from]) =>
        (window as unknown as { __bergworkTest: Api }).__bergworkTest.store.applyExternal((d) => {
          d.notices = [...(d.notices ?? []), { id, from, to: d.me, projectId: task.projectId, kind: "task", item: task.id, title: task.title, at: new Date().toISOString() }];
        }),
      [id, task, from.id] as const,
    );
  const shownBefore = before.includes(pid);
  await inject("n-e2e-1");
  const bell = page.locator(".titlebar-notices");
  await expect(bell.locator(".bell-count")).toHaveText("1", { timeout: 10_000 });
  // Reihenfolge bleibt (Rückmeldung 27.11.2026: die Einträge müssen nicht nach oben rücken) – das ! zeigt nur „hat sich was geändert“:
  // die schon sichtbaren Projekte stehen in derselben Reihenfolge; ein Projekt ohne Platz unter „Meine“ kommt in den Hauptblock
  const after = await order();
  expect(after.filter((id) => before.includes(id))).toEqual(before);
  if (!after.includes(pid)) {
    // Projekt in einer zugeklappten Gruppe: ! am Gruppenkopf, aufklappen zeigt es am Projekt
    const head = page.locator(".sidebar-group:has(.app-group-flag) .app-group-head button");
    await expect(head).toHaveCount(1);
    await head.click();
  } else if (!shownBefore) {
    // vorher nirgends unter „Meine“ (fremdes Projekt): jetzt im Hauptblock, nicht ganz oben vorgezogen
    expect(after.filter((id) => id !== pid)).toEqual(before);
  }
  const row = page.locator(`.project-row[data-project="${pid}"]`);
  const flag = row.locator(".project-flag");
  await expect(flag).toBeVisible();
  // Überfahren: Haken statt !
  await flag.hover();
  await expect(flag.locator(".notice-flag-tick")).toBeVisible();
  await expect(flag.locator(".notice-flag-bang")).toBeHidden();
  await flag.click();
  await expect(flag).toHaveCount(0);
  await expect(bell.locator(".bell-count")).toHaveCount(0);
  expect(await taskDone(page, task.id)).toBe(false);

  // zweite Benachrichtigung: Liste → Klick führt zur Aufgabe; der Eintrag bleibt bis zum Haken (#278)
  await inject("n-e2e-2");
  await expect(bell.locator(".bell-count")).toHaveText("1", { timeout: 10_000 });
  await bell.click();
  const entry = page.locator(".bell-row").first();
  await expect(entry).toContainText(from.name);
  await expect(entry).toContainText(task.title);
  await entry.locator(".bell-main").click();
  await expect(page).toHaveURL(new RegExp(`#/project/${pid}/tasks.*${task.id}`));
  await page.waitForTimeout(600);
  await expect(bell.locator(".bell-count")).toHaveText("1");
});

test("! in einer zugeklappten Gruppe: am Gruppenkopf sichtbar, aufgeklappt am Projekt (Reihenfolge bleibt)", async ({ page }) => {
  await page.goto(`${BASE}#/personal/mail`);
  await api(page);
  const s = await state(page);
  // eine beschriftete Gruppe, die ab Werk aufgeklappt ist („Geplant“), mit einem Projekt darin – fest aus der Anzeige gewählt
  const g = await page.locator(".sidebar-group[data-group]").evaluateAll((els) =>
    els
      .map((x) => ({ key: x.getAttribute("data-group")!, labeled: !!x.querySelector(".app-group-head"), ids: [...x.querySelectorAll(".project-row")].map((r) => r.getAttribute("data-project")!) }))
      .find((x) => x.labeled && x.ids.length > 0),
  );
  expect(g, "eine aufgeklappte beschriftete Gruppe mit Projekten").toBeTruthy();
  const pid = g!.ids[0];
  const from = s.people.find((p) => p.id !== s.me)!;
  // offene Aufgabe eines Kollegen in diesem Projekt anlegen (zählt nicht für mich → die Gruppe unter „Meine“ bleibt dieselbe)
  await page.evaluate(
    ([pid, from]) =>
      (window as unknown as { __bergworkTest: Api }).__bergworkTest.store.applyExternal((d) => {
        const t = d.tasks.find((x) => x.projectId === pid) ?? d.tasks[0];
        d.tasks = [...d.tasks, { ...structuredClone(t), id: "t-e2e-gruppe", title: "e2e Gruppe", projectId: pid, completedAt: undefined, deleted: false, assigneeIds: [from] } as (typeof d.tasks)[number]];
      }),
    [pid, from.id] as const,
  );
  const head = page.locator(`.sidebar-group[data-group="${g!.key}"] .app-group-head button`);
  await head.click(); // zuklappen
  await expect(page.locator(`.project-row[data-project="${pid}"]`)).toHaveCount(0);
  await page.evaluate(
    ([pid, from]) =>
      (window as unknown as { __bergworkTest: Api }).__bergworkTest.store.applyExternal((d) => {
        d.notices = [...(d.notices ?? []), { id: "n-e2e-gruppe", from, to: d.me, projectId: pid, kind: "task", item: "t-e2e-gruppe", title: "e2e Gruppe", at: new Date().toISOString() }];
      }),
    [pid, from.id] as const,
  );
  await expect(page.locator(`.sidebar-group[data-group="${g!.key}"] .app-group-flag`)).toBeVisible({ timeout: 10_000 });
  await head.click(); // aufklappen
  const rows = await page.locator(`.sidebar-group[data-group="${g!.key}"] .project-row`).evaluateAll((els) => els.map((r) => r.getAttribute("data-project")));
  expect(rows).toEqual(g!.ids);
  await expect(page.locator(`.project-row[data-project="${pid}"] .project-flag`)).toBeVisible();
  await expect(page.locator(`.sidebar-group[data-group="${g!.key}"] .app-group-flag`)).toHaveCount(0);
});
