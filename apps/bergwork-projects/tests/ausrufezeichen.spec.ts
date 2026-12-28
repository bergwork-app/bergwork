// #262 (Rückmeldung 27.11.2026: die Ausrufezeichen auch an Reitern und Tabs zeigen, damit sie bis zum Eintrag führen): das ! einer offenen Benachrichtigung steht an der Projektzeile, am Reiter, unter dem der Eintrag liegt,
// und am Eintrag selbst. Haken am Reiter = alle darunter zur Kenntnis genommen. Öffnen allein nimmt nichts weg (#278,
// Rückmeldung 30.11.2026: solange niemand abhakt, darf der Eintrag nicht verschwinden – ersetzt „Öffnen = gesehen“).
import { expect, test, type Page } from "@playwright/test";

test.use({ viewport: { width: 1440, height: 900 } });

type S = { me: string; people: { id: string; name: string }[]; projects: { id: string; archived?: boolean; ownerId: string; memberIds: string[] }[]; tasks: { id: string; title: string; projectId: string; completedAt?: string; deleted?: boolean }[] };
type Api = { store: { getState(): S & { notices?: unknown[] }; applyExternal(fn: (d: S & { notices?: unknown[] }) => void): void } };
// Prüfmandant mit Test-Schnittstelle (wie tests/benachrichtigen.spec.ts)
const BASE = "?seed=gross&e2e=1";
const api = (page: Page) => expect.poll(() => page.evaluate(() => !!(window as unknown as { __bergworkTest?: Api }).__bergworkTest), { timeout: 90_000 }).toBe(true);
const state = (page: Page): Promise<S> =>
  page.evaluate(() => {
    const s = (window as unknown as { __bergworkTest: Api }).__bergworkTest.store.getState();
    return {
      me: s.me,
      people: s.people.map((p) => ({ id: p.id, name: p.name })),
      projects: s.projects.map((p) => ({ id: p.id, archived: p.archived, ownerId: p.ownerId, memberIds: p.memberIds })),
      tasks: s.tasks.filter((t) => !t.completedAt && !t.deleted).map((t) => ({ id: t.id, title: t.title, projectId: t.projectId })),
    };
  });

/** zwei offene Aufgaben in einem eigenen, nicht archivierten Projekt */
async function setup(page: Page) {
  await page.goto(`${BASE}#/personal/mail`);
  await api(page);
  const s = await state(page);
  const mine = new Set(s.projects.filter((p) => !p.archived && (p.ownerId === s.me || p.memberIds.includes(s.me))).map((p) => p.id));
  const byProject = new Map<string, S["tasks"]>();
  for (const t of s.tasks) if (mine.has(t.projectId)) byProject.set(t.projectId, [...(byProject.get(t.projectId) ?? []), t]);
  // die Leiste zeichnet lange Listen nur im sichtbaren Bereich: ein Projekt, dessen Zeile gerade da ist
  await expect(page.locator(".project-row").first()).toBeVisible();
  const shown = await page.locator(".project-row").evaluateAll((rows) => rows.map((r) => r.getAttribute("data-project")));
  const [pid, tasks] = [...byProject.entries()].find(([id, list]) => list.length >= 2 && shown.includes(id))!;
  const from = s.people.find((p) => p.id !== s.me)!.id;
  const inject = (id: string, task: S["tasks"][number]) =>
    page.evaluate(
      ([id, task, from]) =>
        (window as unknown as { __bergworkTest: Api }).__bergworkTest.store.applyExternal((d) => {
          d.notices = [...(d.notices ?? []), { id, from, to: d.me, projectId: task.projectId, kind: "task", item: task.id, title: task.title, at: new Date().toISOString() }];
        }),
      [id, task, from] as const,
    );
  return { pid, tasks, inject };
}

const bellCount = (page: Page) => page.locator(".titlebar-notices .bell-count");

test("#262/#278: ! an Projekt, Reiter und Aufgabe – Öffnen der Aufgabe lässt alle drei stehen, der Haken nimmt sie weg", async ({ page }) => {
  const { pid, tasks, inject } = await setup(page);
  const task = tasks[0]!;
  await page.goto(`${BASE}#/project/${pid}/files`);
  await inject("n-262-open", task);
  await expect(bellCount(page)).toHaveText("1", { timeout: 10_000 });
  // Projektzeile (wie bisher)
  const projectFlag = page.locator(`.project-row[data-project="${pid}"] .project-flag`);
  await expect(projectFlag).toBeVisible();
  // Reiter: nur „Aufgaben“, nicht die anderen
  const tabFlag = (tab: string) => page.locator(`.tabbar .tab[data-tab="${tab}"] .notice-flag`);
  await expect(tabFlag("tasks")).toBeVisible();
  for (const other of ["mail", "files", "calendar", "chat"]) await expect(tabFlag(other)).toHaveCount(0);
  // Reiter öffnen: die Aufgabe trägt das !, die anderen nicht
  await page.locator('.tabbar .tab[data-tab="tasks"]').click();
  const card = page.locator(`[data-task-id="${task.id}"]`).first();
  await card.scrollIntoViewIfNeeded();
  await expect(card.locator(".notice-flag.is-row")).toBeVisible();
  await expect(page.locator(`[data-task-id="${tasks[1]!.id}"] .notice-flag.is-row`)).toHaveCount(0);
  // Aufgabe öffnen: alle ! bleiben (#278)
  // Karte anklicken öffnet die Aufgabe (wie in benachrichtigen.spec.ts; der Titel selbst ist zum Bearbeiten)
  await card.click();
  await expect(page).toHaveURL(new RegExp(`#/project/${pid}/tasks.*${task.id}`));
  await page.waitForTimeout(600);
  await expect(bellCount(page)).toHaveText("1");
  await expect(tabFlag("tasks")).toBeVisible();
  await expect(projectFlag).toBeVisible();
  // Haken am Reiter (geöffnete Aufgabe vorher schließen): alle drei weg, die Aufgabe bleibt offen
  for (let i = 0; i < 3 && (await page.locator("[role=dialog]").count()); i += 1) await page.keyboard.press("Escape");
  await expect(page.locator("[role=dialog]")).toHaveCount(0);
  await tabFlag("tasks").click();
  await expect(bellCount(page)).toHaveCount(0, { timeout: 10_000 });
  await expect(card.locator(".notice-flag.is-row")).toHaveCount(0);
  await expect(tabFlag("tasks")).toHaveCount(0);
  await expect(projectFlag).toHaveCount(0);
});

test("#262: Haken am Reiter nimmt alle offenen ! darunter zur Kenntnis (ohne zu wechseln)", async ({ page }) => {
  const { pid, tasks, inject } = await setup(page);
  await page.goto(`${BASE}#/project/${pid}/files`);
  await inject("n-262-a", tasks[0]!);
  await inject("n-262-b", tasks[1]!);
  await expect(bellCount(page)).toHaveText("2", { timeout: 10_000 });
  const flag = page.locator('.tabbar .tab[data-tab="tasks"] .notice-flag');
  await expect(flag).toBeVisible();
  // Überfahren: Haken statt ! (wie an der Projektzeile)
  await flag.hover();
  await expect(flag.locator(".notice-flag-tick")).toBeVisible();
  await expect(flag.locator(".notice-flag-bang")).toBeHidden();
  await flag.click();
  await expect(bellCount(page)).toHaveCount(0, { timeout: 10_000 });
  await expect(flag).toHaveCount(0);
  await expect(page.locator(`.project-row[data-project="${pid}"] .project-flag`)).toHaveCount(0);
  // kein Reiterwechsel: weiter in „Dateien“
  await expect(page).toHaveURL(new RegExp(`#/project/${pid}/files`));
});
