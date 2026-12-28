// Büro-Tag (docs/BUERO-TAG.md): Florians und Martin' echte Abläufe als Prüfstrecke vor jedem Release.
// Florian = Konto Alex (PC und Laptop: zwei Geräte derselben Person), Martin = Konto Tobias. Gemeinsamer Mock-Mandant,
// je Gerät ein Browser-Kontext. Jeder Ablauf ist ein eigener Test (eigener Mandant), damit der Bericht je Ablauf
// rot/grün zeigt; Schritte werden über die Oberfläche bedient, danach prüft `Day.check` die Invarianten auf ALLEN
// Geräten. Ein Bedienfehler bricht den Ablauf nicht ab, er wird Fund; der Test ist rot, solange es einen Fund gibt.
// Anlass: Rückmeldung 23.11.2026 (dieselbe Art Fehler kam trotz vieler Prüfungen wieder) und die Abläufe vom 24.11. (Kanal, Ablage je Gerät, Plan in projekt.json, Planner verzögert, Dateien von
// Hand, lange Abgleiche). Büro-Takt und verzögertes Auflisten: tests/buero-tag-lib.ts.
import { expect, test, type Browser, type TestInfo } from "@playwright/test";
import { Day, disturb, go, graph, libraryFolders, listFilter, menuItem, newTask, openDevice, openProject, play, projectDoc, projectId, projectRow, revealProject, putProjectDoc, queueSummary, readItem, restart, setOffline, settle, setupCompany, signIn, startTakt, startTenant, state, stopTenants, syncNow, TEMPO, type Device, type Tenant } from "./buero-tag-lib";
import { klassischVorab } from "./darstellung";
// Mail in der klassischen Darstellung (Standard ist seit 27.11.2026 der Verlauf)
test.beforeEach(klassischVorab);

test.skip(!process.env.BUERO_TAG, "Büro-Tag nur ausdrücklich (tests/buero-tag.spec.ts nennen)");
test.use({ viewport: { width: 1440, height: 900 }, actionTimeout: 20_000 });
test.describe.configure({ mode: "parallel", timeout: 1_200_000 });
test.afterAll(stopTenants);

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

interface Team {
  t: Tenant;
  day: Day;
  FLO: string;
  MOR: string;
  pc: Device;
  mor: Device;
  lap?: Device;
}

/** Mandant mit Einrichtung, Florian (PC) und Martin angemeldet; `laptop`: Florians zweites Gerät dazu */
async function team(browser: Browser, info: TestInfo, opts: { laptop?: boolean; flags?: string[] } = {}): Promise<Team> {
  const t = await startTenant(opts.flags ?? ["--fresh"]);
  const FLO = t.users.find((u) => u.startsWith("alex."))!;
  const MOR = t.users.find((u) => u.startsWith("tobias."))!;
  const pc = await openDevice(browser, t, FLO, "Florian (PC)");
  const mor = await openDevice(browser, t, MOR, "Martin");
  const day = new Day([pc], t, info);
  // Vorbereitung wie im Büro: Florian hat eingerichtet, Martin ist beigetreten (BT01 prüft das selbst)
  await setupCompany(pc, t);
  await signIn(mor, t, { join: true });
  day.devices.push(mor);
  let lap: Device | undefined;
  if (opts.laptop) {
    lap = await openDevice(browser, t, FLO, "Florian (Laptop)");
    await signIn(lap, t, { join: true });
    day.devices.push(lap);
  }
  await settle(day.devices, 1);
  return { t, day, FLO, MOR, pc, mor, lap };
}

/** Ordner-Projekt ohne Plan (Board zeigt nur die Vorschau): dort entstehen Plan und Buckets mit der ersten Aufgabe */
const folderProject = (d: Device, skip: string[] = []) =>
  state<string>(d, `(s) => { const skip = ${JSON.stringify(skip)}; const p = s.projects.find((p) => !p.archived && p.folderOnly && !p.graph?.extra?.planId && !s.buckets.some((b) => b.projectId === p.id) && !skip.includes(p.name)) ?? s.projects.find((p) => !p.archived && !p.graph?.extra?.planId && !skip.includes(p.name)); return p?.name ?? ""; }`);
/** Projekt mit Plan und Buckets */
const plannedProject = (d: Device, skip: string[] = []) =>
  state<string>(d, `(s) => { const skip = ${JSON.stringify(skip)}; const p = s.projects.find((p) => !p.archived && p.graph?.extra?.planId && s.buckets.some((b) => b.projectId === p.id) && !skip.includes(p.name)); return p?.name ?? ""; }`);
const projectNames = (d: Device) => state<string[]>(d, `(s) => s.projects.filter((p) => !p.archived).map((p) => p.name).sort()`);
const planOf = (d: Device, name: string) => state<string | null>(d, `(s) => s.projects.find((p) => !p.archived && p.name === ${JSON.stringify(name)})?.graph?.extra?.planId ?? null`);

/** Steht eine Karte irgendwo im Board? (Spalten scrollen; lange Spalten zeichnen nur den sichtbaren Teil) */
async function boardHas(page: import("@playwright/test").Page, title: string): Promise<boolean> {
  for (let round = 0; round < 3; round++) {
    const found = await page.evaluate(async (t) => {
      const has = () => [...document.querySelectorAll("[data-task-id], .tk-card, .tk-row")].some((e) => e.textContent?.includes(t));
      if (has()) return true;
      for (const body of document.querySelectorAll<HTMLElement>(".tk-col-body, .tk-list, .tk-board")) {
        for (let y = 0; y <= body.scrollHeight; y += Math.max(200, body.clientHeight - 50)) {
          body.scrollTop = y;
          await new Promise((r) => setTimeout(r, 120));
          if (has()) return true;
        }
      }
      return false;
    }, title);
    if (found) return true;
    await page.waitForTimeout(2_000);
  }
  return false;
}

async function finish(day: Day, name: string) {
  day.report(name);
  await day.close();
}

// ================================================================ 23.11.: was Florian an einem Vormittag fand

test("BT01 Einrichten, Kollege tritt bei, zweites Gerät: alle sehen dieselben Projekte, nichts doppelt", async ({ browser }, info) => {
  const t = await startTenant(["--fresh"]);
  const FLO = t.users.find((u) => u.startsWith("alex."))!;
  const MOR = t.users.find((u) => u.startsWith("tobias."))!;
  const pc = await openDevice(browser, t, FLO, "Florian (PC)");
  const day = new Day([pc], t, info);
  const before = await libraryFolders(t, FLO);
  await day.step("Florian richtet die Firma ein (Hauptablage per Link, Firmenpostfach, Team)", () => setupCompany(pc, t), { projectFolders: before });
  const projects = await projectNames(pc);
  day.soft("Einrichten", pc.label, "Projekte aus der Hauptablage", projects.length >= Math.min(3, before.length), `${projects.length} Projekte bei ${before.length} Ordnern`);
  const mor = await openDevice(browser, t, MOR, "Martin");
  day.devices.push(mor);
  await day.step("Martin tritt bei", () => signIn(mor, t, { join: true }), { projectFolders: before });
  const lap = await openDevice(browser, t, FLO, "Florian (Laptop)");
  day.devices.push(lap);
  await day.step("Florians Laptop meldet sich an (zweites Gerät)", () => signIn(lap, t, { join: true }), { projectFolders: before });
  await day.step("Alle sehen dieselben Projekte", async () => {
    await settle(day.devices);
    for (const d of [mor, lap]) day.soft("Alle sehen dieselben Projekte", d.label, "Projekte wie Florians PC", JSON.stringify(await projectNames(d)) === JSON.stringify(projects), `${(await projectNames(d)).length} statt ${projects.length}`);
  }, { projectFolders: before });
  await day.step("Geteilte Dateien ohne lokale Pfade (Ablage je Gerät)", async () => {
    const id = (await state<string | null>(pc, `(s) => s.projects.find((p) => !p.archived)?.id ?? null`))!;
    const doc = await projectDoc(t, FLO, id).catch(() => null);
    if (doc) day.soft("Geteilte Dateien", "SharePoint", "projekt.json ohne lokalen Pfad", !/[A-Z]:\\\\|OneDrive - |localPath/.test(doc.text), doc.text.slice(0, 120));
  });
  await finish(day, "BT01");
});

test("BT02 Vorlage bearbeiten (Buckets umbenennen, Status) und Projekt aus der Vorlage: Ordner und Buckets genau einmal", async ({ browser }, info) => {
  const { t, day, pc, mor } = await team(browser, info);
  const base = await libraryFolders(t, pc.user);
  const NAME = "26-040 Neubau Ried";
  let expected: string[] = [];
  await day.step("Vorlage aus einem Projekt, Buckets umbenennen und Status ändern (Rückmeldung 23.11.: mindestens eine muss als erledigt gelten)", async () => {
    const page = pc.page;
    const source = await plannedProject(pc);
    await listFilter(page, "Alle");
    await (await revealProject(page, source)).click({ button: "right" });
    await menuItem(page, "Als Vorlage speichern").click();
    await page.getByRole("dialog").getByRole("textbox").first().fill("Büro-Vorlage");
    await page.getByRole("button", { name: "Vorlage speichern" }).click();
    const rows = page.locator(".st-list > .st-row");
    if (!(await rows.first().isVisible({ timeout: 5_000 }).catch(() => false))) {
      await go(page, "#/company/templates");
      await page.locator(".tv-row", { hasText: "Büro-Vorlage" }).first().click();
    }
    await expect(rows.first()).toBeVisible();
    const n = await rows.count();
    const rename = async (i: number, name: string) => {
      const input = rows.nth(i).locator("input.st-name");
      await input.fill(name);
      await input.press("Enter");
      await expect(rows.nth(i).locator("input.st-name"), `Bucket ${i + 1} heißt „${name}“`).toHaveValue(name);
    };
    const kind = async (i: number, label: string) => {
      await rows.nth(i).locator(".st-kind").click();
      await menuItem(page, new RegExp(`^\\s*${label}\\s*$`)).click();
      await expect(rows.nth(i).locator(".st-kind"), `Bucket ${i + 1} ist „${label}“`).toContainText(label);
    };
    // der einzige erledigte Bucket wird umbenannt (blockierte am 23.11.), dann wandert „Erledigt“ hin und her
    await rename(n - 1, "Fertig");
    await rename(0, "Anfrage");
    await kind(1, "Erledigt");
    await kind(n - 1, "Offen");
    await kind(n - 1, "Erledigt");
    await kind(1, "Offen");
    await rename(1, "Zu erledigen");
    expected = await rows.locator("input.st-name").evaluateAll((els) => els.map((e) => (e as HTMLInputElement).value));
  });
  await day.step("Projekt aus der Vorlage anlegen", async () => {
    const page = pc.page;
    // aus der offenen Vorlage („Projekt erstellen“), sonst über „Neues Projekt“ › Vorlage
    const fromTemplate = page.getByRole("button", { name: "Projekt erstellen" });
    if (await fromTemplate.isVisible().catch(() => false)) await fromTemplate.click();
    else {
      await page.locator(".new-project").first().click();
      const d = page.getByRole("dialog", { name: "Neues Projekt" });
      await d.getByRole("radio", { name: /^Vorlage/ }).first().click().catch(() => undefined);
      await d.getByText("Büro-Vorlage").first().click();
    }
    const dlg = page.getByRole("dialog", { name: "Neues Projekt" });
    const name = dlg.getByRole("textbox", { name: "Bezeichnung" });
    for (let i = 0; i < 4 && !(await name.isVisible().catch(() => false)); i++) await dlg.getByRole("button", { name: "Weiter" }).click();
    await name.fill(NAME);
    await dlg.getByRole("button", { name: "Projekt anlegen" }).click();
    await expect(dlg).toHaveCount(0);
    await settle(day.devices);
    // wo liegt der Ordner des neuen Projekts? (Beleg, wenn er in der Hauptablage fehlt)
    const where = await state<string>(pc, `(s) => { const p = s.projects.find((x) => !x.archived && x.name.includes("Neubau Ried")); const r = s.fileRoots.find((f) => f.projectId === p?.id && !f.linked); return JSON.stringify({ projekt: !!p, ordnerOnly: !!p?.folderOnly, ablage: r?.storage ? { pfad: r.storage.path, url: String(r.storage.url ?? "").replace(/^https?:\\/\\/[^/]+/, "") } : null, graph: !!r?.graph }); }`).catch((e) => String(e).slice(0, 100));
    const folders = await libraryFolders(t, pc.user);
    day.soft("Projekt aus der Vorlage", "SharePoint", "Ordner des neuen Projekts in der Hauptablage", folders.includes(NAME), `Florians Gerät: ${where}`);
    for (const d of day.devices) {
      const buckets = await state<string[]>(d, `(s) => { const p = s.projects.find((x) => !x.archived && x.name.includes("Neubau Ried")); return s.buckets.filter((b) => b.projectId === p?.id).sort((a, b) => a.order - b.order).map((b) => b.name); }`);
      day.soft("Projekt aus der Vorlage", d.label, "Buckets wie die Vorlage, je einmal", JSON.stringify(buckets) === JSON.stringify(expected), `${JSON.stringify(buckets)} statt ${JSON.stringify(expected)}`);
    }
  }, () => ({ projectFolders: [...base, NAME] }));
  await day.step("Martin legt im neuen Projekt eine Aufgabe an", async () => {
    await openProject(mor.page, NAME);
    await newTask(mor.page, "Vermarkung prüfen");
    await settle(day.devices);
  }, () => ({ tasksInBoard: [{ project: NAME, title: "Vermarkung prüfen" }], activeFor: { [mor.user]: [NAME] }, projectFolders: [...base, NAME] }));
  await finish(day, "BT02");
});

test("BT03 Aufgabe anlegen und starten (Play): im Board, nicht „Erledigt“, Kollege sieht sie unter „Alle“", async ({ browser }, info) => {
  const { day, pc, mor, FLO, MOR } = await team(browser, info);
  const P = await folderProject(pc);
  // bis zum Abgleich nur auf Florians PC, danach bei allen
  const early = () => ({ activeFor: { [FLO]: [P] }, tasksInBoard: [{ project: P, title: "Absteckung vorbereiten", on: [pc.label] }] });
  const exp = () => ({ activeFor: { [FLO]: [P] }, tasksInBoard: [{ project: P, title: "Absteckung vorbereiten" }] });
  await day.step(`Aufgabe anlegen im Projekt ohne Buckets (${P})`, async () => {
    await openProject(pc.page, P);
    await newTask(pc.page, "Absteckung vorbereiten");
  }, early);
  await day.step("Aufgabe starten (Play) – der Play-Knopf verschiebt die Aufgabe nach „Erledigt“", () => play(pc.page, "Absteckung vorbereiten"), early);
  await day.step("Abgleich bei beiden", () => settle(day.devices), exp);
  await day.step("Pause, Abgleich: Projekt bleibt offen", async () => {
    const card = pc.page.locator(".tk-card", { hasText: "Absteckung vorbereiten" }).first();
    await card.hover();
    await card.getByRole("button", { name: "Tätigkeit pausieren" }).click();
    await settle(day.devices);
  }, exp);
  await day.step("Martin sieht Florians Aufgabe (Unternehmen › Aufgaben und „Alle“)", async () => {
    await go(mor.page, "#/company/tasks");
    await mor.page.locator(".tk-board, .tk-list").first().waitFor({ timeout: 20_000 }).catch(() => undefined);
    const seen = await boardHas(mor.page, "Absteckung vorbereiten");
    day.soft("Kollege sieht die Aufgabe", mor.label, "Unternehmen › Aufgaben zeigt Florians Aufgabe", seen, "nicht zu sehen");
    await listFilter(mor.page, "Alle");
    const group = await mor.page.locator(".sidebar .project-row", { has: mor.page.locator(".project-name", { hasText: P }) }).first().evaluate((r) => r.closest<HTMLElement>(".sidebar-group")?.dataset.group ?? "").catch(() => "fehlt");
    day.soft("Kollege sieht die Aufgabe", mor.label, "„Alle“: Projekt mit offener Aufgabe oben", group === "active", `Gruppe „${group}“`);
  }, () => ({ ...exp(), activeFor: { [FLO]: [P], [MOR]: [] } }));
  await finish(day, "BT03");
});

test("BT04 Gleichzeitig: zwei Personen und zwei Geräte legen die ersten Aufgaben an, Zeitüberschreitung und 429", async ({ browser }, info) => {
  const { day, pc, mor, lap } = await team(browser, info, { laptop: true });
  const P = await folderProject(pc);
  const Q = await folderProject(pc, [P]);
  await day.step(`Martin und Florians Laptop gleichzeitig im selben Projekt (${P})`, async () => {
    await Promise.all([openProject(mor.page, P), openProject(lap!.page, P)]);
    await Promise.all([newTask(mor.page, "Grenzpunkte suchen"), newTask(lap!.page, "Antrag prüfen")]);
    await settle(day.devices, 3);
  }, () => ({ tasksInBoard: [{ project: P, title: "Grenzpunkte suchen" }, { project: P, title: "Antrag prüfen" }] }));
  await day.step(`Erster Bucket: Zeitüberschreitung nach Ausführung, dann 429 (${Q})`, async () => {
    disturb(pc, { match: /\/planner\/buckets/, method: "POST", kind: "timeout-after", times: 1 });
    disturb(pc, { match: /\/planner\/plans(\?|$)/, method: "POST", kind: "timeout-after", times: 1 });
    await openProject(pc.page, Q);
    await newTask(pc.page, "Angebot Müller");
    disturb(pc, { match: /\/planner\//, kind: "429", times: 3 });
    await syncNow(pc).catch(() => undefined);
    disturb(pc, null);
    await settle(day.devices, 3);
    const plans = await state<number>(pc, `(s) => new Set(s.projects.filter((p) => !p.archived && p.name === ${JSON.stringify(Q)}).map((p) => p.graph?.extra?.planId)).size`);
    day.soft("Zeitüberschreitung", pc.label, "ein Plan je Projekt", plans <= 1, `${plans} Pläne`);
  }, () => ({ tasksInBoard: [{ project: Q, title: "Angebot Müller" }], allowToast: [/429|Microsoft 365 antwortet langsam|später/i] }));
  await finish(day, "BT04");
});

test("BT05 Mail falsch zuordnen und umordnen: Mail im richtigen Projekt, kein Projekt „Erledigt“", async ({ browser }, info) => {
  const { day, pc, FLO } = await team(browser, info);
  const page = pc.page;
  let subject = "";
  let target = "";
  let first = "";
  await day.step("Mail einem Projekt zuordnen", async () => {
    await go(page, "#/personal/mail");
    const row = page.locator(".ml-row").first();
    await expect(row).toBeVisible({ timeout: 30_000 });
    subject = (await row.locator(".ml-subject, [class*='subject']").first().innerText().catch(() => "")).trim() || (await row.innerText()).split("\n")[1]!.trim();
    const [a, b] = await state<string[]>(pc, `(s) => s.projects.filter((p) => !p.archived).slice(0, 2).map((p) => p.name)`);
    target = b!;
    first = a!;
    await row.click({ button: "right" });
    await menuItem(page, "Projekt zuordnen").click();
    await page.locator(".pp-dialog input, [role='dialog'] input").first().fill(a!);
    await page.keyboard.press("Enter");
    await settle([pc]);
  });
  await day.step("Mail ins richtige Projekt umordnen (Florian ~17:00 mit Martin)", async () => {
    // die zugeordnete Mail steht jetzt im Projekt (nicht mehr im Posteingang): dort umordnen
    await openProject(page, first, "mail");
    const row = page.locator(".ml-row", { hasText: subject }).first();
    await row.click({ button: "right" });
    await menuItem(page, /Projekt zuordnen|Anderem Projekt zuordnen|Projekt ändern/).click();
    await page.locator(".pp-dialog input, [role='dialog'] input").first().fill(target);
    await page.keyboard.press("Enter");
    await settle(day.devices);
    const where = await state<string[]>(pc, `(s) => { const ms = s.mails.filter((x) => x.subject && ${JSON.stringify(subject)}.includes(x.subject.slice(0, 20))); return ms.map((m) => s.projects.find((p) => p.id === s.conversations?.[m.conversationId])?.name ?? m.projectId ?? "?"); }`).catch(() => [] as string[]);
    day.soft("Umordnen", pc.label, "Mail liegt im richtigen Projekt", where.length > 0 && where.every((x) => x === target), JSON.stringify(where));
  }, () => ({ activeFor: { [FLO]: target ? [target] : [] } }));
  await finish(day, "BT05");
});

test("BT06 Einstellungen ändern, Neustart, offline arbeiten: Stempeluhr-Leiste bleibt, nichts doppelt, nichts weg", async ({ browser }, info) => {
  const { day, pc, lap, t } = await team(browser, info, { laptop: true });
  const P = await plannedProject(pc);
  const folders = await libraryFolders(t, pc.user);
  await day.step("Meine Einstellungen ändern (Benachrichtigung) auf dem Laptop", async () => {
    const page = lap!.page;
    await page.locator(".sidebar-areas .area-row").first().click({ button: "right" });
    await menuItem(page, "Meine Einstellungen").click();
    const sw = page.getByRole("switch").first();
    await sw.click();
    await page.keyboard.press("Escape");
    await settle(day.devices);
  });
  await day.step("Laptop offline: Aufgabe anlegen, wieder online", async () => {
    await openProject(lap!.page, P);
    await setOffline(lap!, true);
    await newTask(lap!.page, "Unterwegs notiert");
    await lap!.page.waitForTimeout(3000);
    await setOffline(lap!, false);
    // wieder online: bis 2 min, bis die Aufgabe beim PC ist (eine Wiederholung nach dem Netzausfall darf warten)
    const t0 = Date.now();
    while (Date.now() - t0 < 120_000) {
      await settle(day.devices, 1);
      if ((await state<number>(pc, `(s) => s.tasks.filter((t) => !t.deleted && t.title === "Unterwegs notiert").length`)) > 0) break;
      await pc.page.waitForTimeout(5_000);
    }
    const arrived = (await state<number>(pc, `(s) => s.tasks.filter((t) => !t.deleted && t.title === "Unterwegs notiert").length`)) > 0;
    // Beleg: hat der Laptop sie mit Planner-ID? Steht sie in Planner?
    const onLap = await state<string>(lap!, `(s) => { const t = s.tasks.find((x) => x.title === "Unterwegs notiert"); const p = s.projects.find((x) => x.id === t?.projectId); return JSON.stringify({ da: !!t, geloescht: !!t?.deleted, plannerId: t?.graph?.id ?? null, plan: p?.graph?.extra?.planId ?? null }); }`).catch((e) => String(e).slice(0, 80));
    let inPlanner = "?";
    try {
      const plan = JSON.parse(onLap).plan as string | null;
      if (plan) inPlanner = String(((await graph(t, pc.user, `/planner/plans/${plan}/tasks`)).value as { title: string }[]).some((x) => x.title === "Unterwegs notiert"));
    } catch {
      inPlanner = "nicht lesbar";
    }
    const pcSync = await pc.page.evaluate(async () => {
      const { graphSync } = await window.__bergworkMod("graph/boot");
      const { getState } = await window.__bergworkMod("store/store");
      return JSON.stringify({ abgleich: !!graphSync(), zuletzt: getState().graph?.lastSync ?? null, jetzt: new Date().toISOString() });
    }).catch((e) => String(e).slice(0, 80));
    day.soft("Offline", lap!.label, "Offline-Aufgabe 2 min nach dem Netz übertragen", arrived, `Laptop ${onLap}, in Planner: ${inPlanner}, Warteschlange: ${await queueSummary(lap!)}, PC ${pcSync}`);
    for (const d of day.devices) {
      const n = await state<number>(d, `(s) => s.tasks.filter((t) => !t.deleted && t.title === "Unterwegs notiert").length`);
      day.soft("Offline", d.label, "Offline-Aufgabe genau einmal", n === 1, `${n}×`);
    }
  }, () => ({ tasksInBoard: [{ project: P, title: "Unterwegs notiert" }], allowToast: [/offline|keine Verbindung/i] }));
  await day.step("Neustart (PC): dieselben Projekte, Abgleich läuft wieder", async () => {
    const before = await projectNames(pc);
    await restart(pc);
    await settle([pc]);
    day.soft("Neustart", pc.label, "nach dem Neustart dieselben Projekte", JSON.stringify(await projectNames(pc)) === JSON.stringify(before), "Projektliste anders");
    // was Florian sieht: eine Aufgabe vom Laptop kommt nach dem Neustart innerhalb von 2 min auf dem PC an
    await openProject(lap!.page, P);
    await newTask(lap!.page, "Nach dem Neustart notiert");
    const t0 = Date.now();
    let seen = false;
    while (!seen && Date.now() - t0 < 120_000) {
      await settle([lap!, pc], 1);
      seen = (await state<number>(pc, `(s) => s.tasks.filter((t) => !t.deleted && t.title === "Nach dem Neustart notiert").length`)) > 0;
      if (!seen) await pc.page.waitForTimeout(5_000);
    }
    day.soft("Neustart", pc.label, "nach dem Neustart kommt Neues vom anderen Gerät an", seen, `nach ${Math.round((Date.now() - t0) / 1000)} s nicht da`);
  }, { projectFolders: folders });
  await finish(day, "BT06");
});

// ================================================================ 24.11.: neue echte Abläufe

test("BT10 Kanal: Martin legt ihn an, Florian sieht ihn verzögert – nie ein Doppel", async ({ browser }, info) => {
  const { t, day, pc, mor } = await team(browser, info);
  // Teams listet einen neuen Kanal erst nach einer Weile (Rückmeldung 24.11.: es hat nur eine Weile gedauert)
  t.lag.channel = 180_000;
  const P = await folderProject(pc);
  await day.step(`Martin legt im Projekt den Kanal an (${P})`, async () => {
    await openProject(mor.page, P, "chat");
    await mor.page.getByRole("button", { name: "Kanal anlegen" }).click();
    await settle([mor]);
  }, { oneChannel: [P] });
  await day.step("Florian gleicht ab und öffnet den Chat: sieht Martin' Kanal, kein „Kanal anlegen“", async () => {
    await settle([pc]);
    const known = await state<boolean>(pc, `(s) => { const p = s.projects.find((x) => !x.archived && x.name === ${JSON.stringify(P)}); return !!p && s.channels.some((c) => c.kind === "channel" && c.projectId === p.id && c.graph?.id); }`);
    day.soft("Kanal sichtbar", pc.label, "Kanal des Kollegen nach einem Abgleich am Projekt", known, "Florians Gerät kennt keinen Kanal am Projekt");
    await openProject(pc.page, P, "chat");
    await pc.page.waitForTimeout(3000);
    await pc.page.screenshot({ path: info.outputPath("bt10-florian-chat.png") });
    const offered = await pc.page.getByRole("button", { name: "Kanal anlegen" }).isVisible().catch(() => false);
    day.soft("Kanal sichtbar", pc.label, "Kanal des Kollegen nach einem Abgleich sichtbar", !offered, "„Kanal anlegen“ angeboten, obwohl Martin ihn angelegt hat");
    if (offered) {
      // Florian klickt, was angeboten wird
      await pc.page.getByRole("button", { name: "Kanal anlegen" }).click();
      await settle(day.devices);
    }
  }, { oneChannel: [P], allowToast: [/existiert bereits|schon/i] });
  await day.step("Nach der Verzögerung: beide im selben Kanal, kein Doppel", async () => {
    t.lag.channel = 0;
    await settle(day.devices, 2);
    const ch = await Promise.all(day.devices.map((d) => state<string[]>(d, `(s) => { const p = s.projects.find((x) => !x.archived && x.name === ${JSON.stringify(P)}); return s.channels.filter((c) => c.kind === "channel" && c.projectId === p?.id).map((c) => c.graph?.id ?? c.id); }`)));
    day.soft("Kanal", "beide", "ein Kanal am Projekt, bei beiden derselbe", ch.every((x) => x.length === 1) && ch[0]![0] === ch[1]![0], JSON.stringify(ch));
  }, { oneChannel: [P] });
  await finish(day, "BT10");
});

test("BT12 Neuer Plan steht in projekt.json – auch wenn ein Kollege mit 0.1.19 die Datei zurückschreibt", async ({ browser }, info) => {
  const { t, day, pc, FLO } = await team(browser, info);
  const P = await folderProject(pc);
  const id = (await projectId(pc, P))!;
  const TITLE = "Plan anlegen lassen";
  await day.step(`Erste Aufgabe legt den Plan an (${P})`, async () => {
    await openProject(pc.page, P);
    await newTask(pc.page, TITLE);
    await settle([pc], 2);
    const plan = await planOf(pc, P);
    const doc = await projectDoc(t, FLO, id);
    day.soft("Plan in projekt.json", "SharePoint", "projekt.json nennt den neuen Plan", !!plan && doc?.doc?.m365?.planId === plan, `Gerät ${plan}, Datei ${doc ? doc.doc?.m365?.planId ?? "ohne planId" : "keine projekt.json"}`);
  }, () => ({ tasksInBoard: [{ project: P, title: TITLE, on: [pc.label] }] }));
  await day.step("Martin (0.1.19) schreibt seine ältere projekt.json zurück (ohne den neuen Plan)", async () => {
    const doc = await projectDoc(t, FLO, id);
    if (!doc?.doc) throw new Error("keine projekt.json zum Zurückschreiben");
    const stale = structuredClone(doc.doc);
    delete stale.m365.planId;
    delete stale.statuses;
    delete stale.tasks;
    stale.lastActivity = new Date().toISOString();
    await putProjectDoc(t, t.users.find((u) => u.startsWith("tobias."))!, doc, JSON.stringify(stale, null, 2));
    await settle([pc], 3);
  }, () => ({ tasksInBoard: [{ project: P, title: TITLE, on: [pc.label] }], activeFor: { [FLO]: [P] } }));
  await day.step("Florians Gerät: derselbe Plan, keine doppelten Buckets, projekt.json nennt den Plan wieder", async () => {
    await openProject(pc.page, P);
    await newTask(pc.page, "Noch eine Aufgabe");
    await settle([pc], 2);
    const plan = await planOf(pc, P);
    const doc = await projectDoc(t, FLO, id);
    day.soft("Plan in projekt.json", "SharePoint", "projekt.json nennt den Plan wieder", !!plan && doc?.doc?.m365?.planId === plan, `Gerät ${plan}, Datei ${doc?.doc?.m365?.planId ?? "ohne planId"}`);
    const plans = (await graph(t, FLO, `/me/planner/plans`).catch(() => ({ value: [] }))).value as { title: string }[];
    const same = plans.filter((x) => x.title === P).length;
    day.soft("Plan", "Planner", "höchstens ein Plan mit dem Projektnamen", same <= 1, `${same} Pläne „${P}“`);
  }, () => ({ tasksInBoard: [{ project: P, title: TITLE, on: [pc.label] }, { project: P, title: "Noch eine Aufgabe", on: [pc.label] }], activeFor: { [FLO]: [P] } }));
  await finish(day, "BT12");
});

test("BT13 Planner listet verzögert, Abgleich auf Abgleich: neue Aufgabe mit Play gilt nie als gelöscht, Projekt nie „Erledigt“", async ({ browser }, info) => {
  const { t, day, pc, mor, FLO } = await team(browser, info);
  // Rückmeldung 23./24.11.: Abgleiche 35–230 s fast lückenlos, Planner liefert Neues verzögert (Play-Fall)
  t.lag.plannerTask = 150_000;
  t.lag.plannerBucket = 150_000;
  await startTakt(pc);
  await startTakt(mor);
  const P = await folderProject(pc);
  const TITLE = "Höhenaufnahme";
  const exp = () => ({ activeFor: { [FLO]: [P] }, tasksInBoard: [{ project: P, title: TITLE, on: [pc.label] }] });
  await day.step(`Aufgabe anlegen und sofort starten (${P})`, async () => {
    await openProject(pc.page, P);
    await newTask(pc.page, TITLE);
    await play(pc.page, TITLE);
  }, exp);
  // während Planner die Aufgabe noch nicht listet, laufen mehrere Abgleiche durch
  const until = Date.now() + t.lag.plannerTask;
  let i = 0;
  while (Date.now() < until) {
    i += 1;
    await day.step(`Abgleich ${i} während Planner verzögert`, () => syncNow(pc), exp);
  }
  await day.step("Pause, dann Planner listet: alles bei beiden", async () => {
    const card = pc.page.locator(".tk-card", { hasText: TITLE }).first();
    await card.hover();
    await card.getByRole("button", { name: "Tätigkeit pausieren" }).click().catch(() => undefined);
    t.lag.plannerTask = 0;
    t.lag.plannerBucket = 0;
    await settle(day.devices, 2);
  }, () => ({ activeFor: { [FLO]: [P] }, tasksInBoard: [{ project: P, title: TITLE }] }));
  await finish(day, "BT13");
});

test("BT14 projekt.json von Hand geändert: Änderung gilt, kaputte Datei wird nie überschrieben", async ({ browser }, info) => {
  const { t, day, pc, FLO } = await team(browser, info);
  const P = await plannedProject(pc);
  const id = (await projectId(pc, P))!;
  // ein Feld, das nur in projekt.json steht (der Name kommt vom Ordner)
  const KST = "KST-4711 von Hand";
  await day.step("Jemand ändert die Kostenstelle in projekt.json (Texteditor) und fügt ein eigenes Feld hinzu", async () => {
    await settle([pc]);
    const doc = await projectDoc(t, FLO, id);
    if (!doc?.doc) throw new Error("keine projekt.json");
    doc.doc.costCenter = KST;
    doc.doc.handEdit = "unbekanntes Feld bleibt";
    await putProjectDoc(t, FLO, doc, JSON.stringify(doc.doc, null, 2));
    await settle([pc], 2);
    const kst = await state<string | null>(pc, `(s) => s.projects.find((p) => p.id === ${JSON.stringify(id)})?.costCenter ?? null`);
    day.soft("Von Hand", pc.label, "Handänderung übernommen", kst === KST, `Kostenstelle „${kst}“`);
  });
  await day.step("Florian arbeitet im Projekt (App schreibt projekt.json): Handänderung bleibt", async () => {
    await openProject(pc.page, P);
    await newTask(pc.page, "Nach Handänderung");
    await play(pc.page, "Nach Handänderung");
    await settle([pc], 2);
    const doc = await projectDoc(t, FLO, id);
    day.soft("Von Hand", "SharePoint", "Kostenstelle aus der Hand-Änderung bleibt in der Datei", doc?.doc?.costCenter === KST, `Datei: „${doc?.doc?.costCenter}“`);
    day.soft("Von Hand", "SharePoint", "unbekanntes Feld bleibt in der Datei", doc?.doc?.handEdit === "unbekanntes Feld bleibt", "Feld weg");
  }, () => ({ tasksInBoard: [{ project: P, title: "Nach Handänderung", on: [pc.label] }], activeFor: { [FLO]: [P] } }));
  await day.step("Tippfehler beim Bearbeiten (kaputtes JSON), danach arbeitet die App weiter", async () => {
    const doc = await projectDoc(t, FLO, id);
    if (!doc) throw new Error("keine projekt.json");
    const broken = doc.text.replace(/\}\s*$/, ",\n}").replace(/"costCenter":/, '"costCenter" ');
    await putProjectDoc(t, FLO, doc, broken);
    await settle([pc]);
    const card = pc.page.locator(".tk-card", { hasText: "Nach Handänderung" }).first();
    await card.hover();
    await card.getByRole("button", { name: "Tätigkeit pausieren" }).click().catch(() => undefined);
    await newTask(pc.page, "Während die Datei kaputt ist");
    await settle([pc], 2);
    const after = await readItem(t, FLO, doc);
    day.soft("Von Hand", "SharePoint", "kaputte projekt.json nicht überschrieben", after === broken, after === null ? "Datei weg" : `vorher ${broken.length} B kaputt, jetzt ${after.length} B: ${after.slice(0, 60).replace(/\s+/g, " ")}`);
  }, () => ({ allowToast: [/nicht lesbar|nichts überschrieben|projekt\.json|Angaben nicht übernommen/i], tasksInBoard: [{ project: P, title: "Während die Datei kaputt ist", on: [pc.label] }] }));
  await finish(day, "BT14");
});

// ================================================================ 0.1.22-Funktionen im Büroalltag

test("BT16 „Alle“ wie „Meine“: Martin wählt Florian und sieht dessen offenes Projekt oben", async ({ browser }, info) => {
  const { day, pc, mor } = await team(browser, info);
  const P = await folderProject(pc);
  await day.step(`Florian legt eine eigene Aufgabe an (${P})`, async () => {
    await openProject(pc.page, P);
    await newTask(pc.page, "Florians Aufgabe");
    await settle(day.devices, 2);
  }, () => ({ tasksInBoard: [{ project: P, title: "Florians Aufgabe" }] }));
  await day.step("Martin: Mitarbeiter › Florian", async () => {
    const page = mor.page;
    await page.locator(".list-filter-row").getByRole("button", { name: "Mitarbeiter" }).click({ timeout: 10_000 });
    await page.getByRole("menuitem", { name: /Alex/ }).click();
    await expect(page.locator(".list-filter [role=radio]").nth(1)).toHaveText(/Alex/);
    const group = await projectRow(page, P).evaluate((r) => r.closest<HTMLElement>(".sidebar-group")?.dataset.group ?? "").catch(() => "fehlt");
    day.soft("Alle wie Meine", mor.label, "Florians offenes Projekt oben", group === "active", `Gruppe „${group}“`);
  });
  await finish(day, "BT16");
});

test("BT17 Aktivitäten im Büro-Takt: der laufende Abgleich klappt auf (Schritt, seit wann)", async ({ browser }, info) => {
  const { day, pc } = await team(browser, info);
  await startTakt(pc);
  await day.step("Aktivitäten öffnen, Abgleich aufklappen", async () => {
    const page = pc.page;
    const button = page.locator(".titlebar-transfers");
    await expect(button).toBeVisible({ timeout: 60_000 });
    if ((await button.getAttribute("aria-expanded")) !== "true") await button.click();
    const sync = page.locator('.tr-row[data-activity="sync"]').first();
    await expect(sync).toBeVisible({ timeout: 60_000 });
    await sync.locator(".tr-disclose, .tr-status").first().click();
    await expect(sync.locator(".ad-facts")).toContainText("Seit", { timeout: 10_000 });
  });
  await finish(day, "BT17");
});

test("BT18 Fenster-Tabs: Projekt im neuen Tab, dort arbeiten – Aufgabe landet im richtigen Projekt", async ({ browser }, info) => {
  const { day, pc, mor, FLO } = await team(browser, info);
  const A = await plannedProject(pc);
  const B = await plannedProject(pc, [A]);
  await day.step(`Hauptansicht ${A}, ${B} in neuem Tab, dort Aufgabe anlegen`, async () => {
    const page = pc.page;
    await openProject(page, A);
    await (await revealProject(page, B)).click({ button: "right" });
    await page.getByRole("menuitem", { name: "In neuem Tab öffnen" }).click();
    const pane = page.locator(".tabs-pane");
    await expect(pane).toBeVisible();
    await pane.locator(".tab[data-tab=tasks]").click();
    await pane.locator(".tk-board section.tk-col").first().locator(".tk-col-add").click();
    const input = pane.getByRole("textbox", { name: "Titel der neuen Aufgabe" });
    await input.fill("Im Tab angelegt");
    await input.press("Enter");
    await page.keyboard.press("Escape");
    await settle(day.devices);
  }, () => ({ tasksInBoard: [{ project: B, title: "Im Tab angelegt" }], activeFor: { [FLO]: [B] } }));
  await day.step("Neustart: Tab bleibt, nichts doppelt", async () => {
    await restart(pc);
    await expect(pc.page.locator(".tabs-rail-tab[data-tab-id]")).toHaveCount(1);
    void mor;
  }, () => ({ tasksInBoard: [{ project: B, title: "Im Tab angelegt" }] }));
  await finish(day, "BT18");
});

void TEMPO;
void sleep;
