// Vertragstest „Bestand Martin/Florian“ (Rückmeldung 23.11.2026: auch prüfen, wie sich die Korrekturen bei Konten
// verhalten, die schon falsch angelegte Daten haben). Die Daten sind nicht ausgedacht:
// tests/bestand/team-0119.json.gz hat der Code von 0.1.19 erzeugt (tests/bestand/erzeugen-0119.ts, Ablauf in
// interne Notiz bestand-martin): Florians Einrichtung im App-Ordner, Martin richtet eine Ebene zu hoch selbst
// ein, ist nicht im Firmenteam, Stempeluhr still aus, Beginn = jetzt, zwei Pläne für ein Projekt, Projektleitung
// überschrieben, Aufgaben in der Warteschlange. Hier starten dieselben Geräte mit dem aktuellen Code (Update, die
// Daten bleiben) und es gilt: nichts geht verloren, Reparaturen sind sichtbar, keine neuen Doppel, beide sehen dasselbe.

import { afterAll, describe, expect, it } from "vitest";
import type { State } from "../domain/types";
import { isOpenMail, personalGroup } from "../domain/selectors";
import { timeTrackingEnabled } from "../domain/onboarding";
import { forgetDrives } from "./ablage";
import { dumpRequests, harness } from "./testing";
import { createMockGraph } from "./mock/server";
import { createValidator } from "./mock/openapi";
import { mockId } from "./mock/store";
import { advanceIds, asNonMember, currentIdCounter, decode, dumpableKv, encode, jsonFiles, planCounts, type BestandFixture } from "./bestand-fixture";

const env = (globalThis as { process?: { env?: Record<string, string | undefined> } }).process?.env ?? {};
// Node-Module ohne @types/node im App-tsconfig (wie graph/test-dump.ts)
type Fs = { readFileSync(f: string): Uint8Array; writeFileSync(f: string, d: string): void; existsSync(f: string): boolean };
const fs = (await import(/* @vite-ignore */ ["node", "fs"].join(":"))) as Fs;
const { fileURLToPath } = (await import(/* @vite-ignore */ ["node", "url"].join(":"))) as { fileURLToPath(u: URL): string };
const { gunzipSync } = (await import(/* @vite-ignore */ ["node", "zlib"].join(":"))) as { gunzipSync(b: Uint8Array): Uint8Array };
const here = (p: string) => fileURLToPath(new URL(p, import.meta.url));
const F0 = here("../../tests/bestand/team-0119.json.gz");
const MIXED = here("../../tests/bestand/team-gemischt.json.gz");

type H = Awaited<ReturnType<typeof harness>>;
type Mock = ReturnType<typeof createMockGraph>;
/** Warteschlange abarbeiten, als vergingen dazwischen ein paar Sekunden (Rückstellungen sind fällig) */
const flushAll = async (h: H) => {
  for (let i = 0; i < 12 && h.sync.queue.size; i += 1) {
    for (const o of h.sync.queue.ops) o.nextAt = 0;
    await h.sync.flush();
  }
};

afterAll(() => dumpRequests());

function load(file: string): BestandFixture {
  const raw = fs.readFileSync(file);
  return JSON.parse(new TextDecoder().decode(file.endsWith(".gz") ? gunzipSync(raw) : raw)) as BestandFixture;
}

/** Mandant wie gespeichert; je Gerät der gespeicherte Zustand mit dem Code dieses Stands (= Update) */
async function restore(fx: BestandFixture, only?: string[]) {
  forgetDrives();
  const mock = createMockGraph({ fresh: true, validate: createValidator() });
  Object.assign(mock.tenant, decode(fx.tenant));
  advanceIds(mockId, fx.idCounter);
  // Stand vor dem ersten Start (harness gleicht beim Anlegen schon ab)
  const at0 = { items: items(mock), planner: planner(mock), json: jsonFiles(mock.tenant) };
  const before: Record<string, State> = {};
  const devs: Record<string, { h: H; kv: ReturnType<typeof dumpableKv>; user: string }> = {};
  for (const [name, d] of Object.entries(fx.devices)) {
    if (only && !only.includes(name)) continue;
    before[name] = decode(d.state) as State;
    const kv = dumpableKv(d.kv);
    devs[name] = { h: await harness({ mock: asNonMember(mock, userId(mock, d.user)), user: d.user, kv, now: () => Date.now(), initial: decode(d.state) as State }), kv, user: d.user };
  }
  return { mock, devs, before, at0 };
}

const userId = (mock: Mock, mail: string) => [...mock.tenant.users.values()].find((u) => String(u.mail).toLowerCase() === mail.toLowerCase())!.id as string;

/** Ein paar Takte wie im Büro: jedes Gerät gleicht ab und überträgt, reihum */
async function rounds(devs: H[], n = 3) {
  for (let i = 0; i < n; i += 1)
    for (const h of devs) {
      await h.pull();
      await flushAll(h);
    }
}

/** Florian nimmt Martin in Teams ins Firmenteam auf (der übliche Weg, Notiz aufgaben-team.md) */
function addToTeam(mock: Mock, mail: string) {
  const id = userId(mock, mail);
  const u = mock.tenant.users.get(id)!;
  if (!mock.tenant.team!.members.some((m) => m.userId === id)) mock.tenant.team!.members.push({ id: `member-${id}`, userId: id, displayName: u.displayName, email: u.mail ?? undefined, roles: [] });
}

/** Planner im Mandanten: Pläne je Titel, Buckets je Plan und Name, Aufgaben */
function planner(mock: Mock) {
  const t = mock.tenant;
  const plans = [...t.plans.values()].map((p) => ({ id: p.id as string, title: p.title as string }));
  const buckets = [...t.buckets.values()].map((b) => ({ id: b.id as string, planId: b.planId as string, name: String(b.name) }));
  const tasks = [...t.tasks.values()].map((x) => ({ id: x.id as string, planId: x.planId as string, title: String(x.title) }));
  return { plans, buckets, tasks };
}

function items(mock: Mock) {
  const out = new Map<string, { name: string; parentId?: string; content?: string }>();
  for (const d of mock.tenant.drives.values()) for (const [id, it] of d.items) out.set(`${d.id}/${id}`, { name: it.name, parentId: it.parentId ?? undefined, content: it.content ?? undefined });
  return out;
}

const count = <T,>(xs: T[], key: (x: T) => string) => xs.reduce((m, x) => m.set(key(x), (m.get(key(x)) ?? 0) + 1), new Map<string, number>());
const ours = (name?: string) => !!name && /^(26-00\d|Allgemein|Vorlagen|Projekte$)/.test(name);
const liveTasks = (s: State) => s.tasks.filter((t) => !t.deleted).map((t) => `${s.projects.find((p) => p.id === t.projectId)?.name} › ${t.title}`);
const project = (s: State, name: string) => s.projects.find((p) => p.name === name && !p.archived);
/**
 * Ablage-Löschungen, die erlaubt sind: Sperrdateien beim Anlegen von Plan und Ablauf – im Projektordner (buckets-doppelt)
 * und in der Ablage des Firmenteams (`.bergwork/sperren/`, #356)
 */
const allowedDelete = (path: string) => /ablauf-anlegen\.json|\/\.bergwork\/sperren\/(plan|ablauf)-[^/]+\.json$/.test(decodeURIComponent(path));

describe("Bestand aus 0.1.19 (Martin, Florian PC und Laptop) – Update", () => {
  it("nichts geht verloren: Ablage, Einrichtungen, Planner, Aufgaben, Zuordnungen, eigene Werte", { timeout: 120_000 }, async () => {
    const fx = load(F0);
    const { mock, devs, before, at0 } = await restore(fx);
    const items0 = at0.items;
    const plan0 = at0.planner;
    const hs = Object.values(devs).map((d) => d.h);
    await rounds(hs);
    addToTeam(mock, devs.kollege!.user);
    await rounds(hs);

    // Ablage: kein Löschen, jede Datei noch da, Martin' alte Einrichtung unverändert
    const deletes = mock.allRequests().filter((r) => r.method === "DELETE" && !allowedDelete(r.path));
    expect(deletes.map((r) => r.path), "Löschungen in Microsoft 365").toEqual([]);
    const items1 = items(mock);
    const gone = [...items0.keys()].filter((k) => !items1.has(k) && !allowedDelete(items0.get(k)!.name));
    expect(gone.map((k) => items0.get(k)!.name), "verschwundene Dateien/Ordner").toEqual([]);
    for (const [k, it] of items0) if (it.name === "einrichtung.json") expect(JSON.parse(atob(items1.get(k)!.content!)).setup, `einrichtung.json ${k}`).toBeTruthy();
    // Planner: jede Aufgabe, jeder Plan noch da
    const plan1 = planner(mock);
    expect(plan0.tasks.filter((x) => !plan1.tasks.some((y) => y.id === x.id)).map((x) => x.title), "Planner-Aufgaben weg").toEqual([]);
    expect(plan0.plans.filter((x) => !plan1.plans.some((y) => y.id === x.id)).map((x) => x.title), "Pläne weg").toEqual([]);
    // je Gerät: jede Aufgabe, die es kannte, kennt es noch
    for (const [name, d] of Object.entries(devs)) {
      const now = liveTasks(d.h.store.getState());
      expect(liveTasks(before[name]!).filter((x) => !now.includes(x)), `${name}: Aufgaben weg`).toEqual([]);
    }
    // Martin' eigene Werte (Kalenderfarbe) bleiben
    const m = devs.kollege!.h.store.getState();
    expect(m.personalSetup?.[m.me]?.personColors, "Martin' Kalenderfarbe").toEqual(before.kollege!.personalSetup?.[before.kollege!.me]?.personColors);
    // die zugeordnete Anfrage bleibt in 26-002
    const conv = m.mails.find((x) => x.subject?.startsWith("Anfrage Grenzstein"));
    expect(conv && m.conversations[conv.conversationId], "Martin' Zuordnung der Anfrage").toBe(project(m, "26-002 Sanierung Rathaus")?.id);
    // Fund 4: nichts verworfen – nach der Aufnahme ins Team ist jede Änderung übertragen, jede Aufgabe in Planner
    for (const [name, d] of Object.entries(devs)) {
      const s = d.h.store.getState();
      expect(d.h.sync.queue.ops.map((o) => `${o.kind} ${o.paused ?? ""} ${o.error ?? ""}`.trim()), `${name}: Warteschlange nach der Aufnahme`).toEqual([]);
      expect(s.tasks.filter((t) => !t.deleted && ours(s.projects.find((p) => p.id === t.projectId)?.name) && !t.graph).map((t) => t.title), `${name}: Aufgaben ohne Planner`).toEqual([]);
    }
    expect(mock.violations ?? []).toEqual([]);
  });

  it("keine neuen Doppel: Pläne, Buckets, Projekte, Personen, Ordner, Einrichtungen", { timeout: 120_000 }, async () => {
    const fx = load(F0);
    const { mock, devs, at0 } = await restore(fx);
    const plan0 = at0.planner;
    const items0 = at0.items;
    const setups0 = [...items0.values()].filter((x) => x.name === "einrichtung.json").length;
    const hs = Object.values(devs).map((d) => d.h);
    await rounds(hs);
    addToTeam(mock, devs.kollege!.user);
    await rounds(hs);
    const plan1 = planner(mock);
    // Pläne je Projekt: nicht mehr als vorher (0.1.19 hat für 26-002 schon zwei)
    const plansBefore = count(plan0.plans, (p) => p.title);
    for (const [title, n] of count(plan1.plans, (p) => p.title)) if (ours(title)) expect(n, `Pläne „${title}“`).toBeLessThanOrEqual(Math.max(1, plansBefore.get(title) ?? 0));
    // Buckets je Plan: jeder Name höchstens einmal
    for (const [k, n] of count(plan1.buckets, (b) => `${plan1.plans.find((p) => p.id === b.planId)?.title} | ${b.planId} | ${b.name}`)) if (ours(k)) expect(n, `Bucket ${k}`).toBe(1);
    // je Gerät: Projekte, Personen, Buckets einmal
    for (const [name, d] of Object.entries(devs)) {
      const s = d.h.store.getState();
      const live = s.projects.filter((p) => !p.archived);
      expect([...count(live, (p) => p.name)].filter(([, n]) => n > 1), `${name}: Projekte doppelt`).toEqual([]);
      expect([...count(s.people.filter((p) => p.email), (p) => p.email.toLowerCase())].filter(([, n]) => n > 1), `${name}: Personen doppelt`).toEqual([]);
      const buckets = s.buckets.filter((b) => ours(s.projects.find((p) => p.id === b.projectId)?.name));
      expect([...count(buckets, (b) => `${s.projects.find((p) => p.id === b.projectId)?.name} | ${b.name.trim().toLowerCase()}`)].filter(([, n]) => n > 1), `${name}: Buckets doppelt`).toEqual([]);
    }
    // Ablage: keine Kopien „(1)“, keine weitere Einrichtung
    const after = items(mock);
    const names = [...after.values()].map((x) => x.name);
    const added = [...after.entries()].filter(([k]) => !items0.has(k)).map(([, x]) => x);
    expect(added.filter((x) => / \(\d+\)(\.\w+)?$/.test(x.name)).map((x) => x.name), "neue Kopien in der Ablage").toEqual([]);
    // kein zweiter Ordner/keine zweite Datei gleichen Namens im selben Ordner
    expect([...count(added, (x) => `${x.parentId}/${x.name.toLowerCase()}`)].filter(([k, n]) => n > 1 || [...items0.values()].some((y) => `${y.parentId}/${y.name.toLowerCase()}` === k)).map(([k]) => k), "neu angelegt, obwohl schon da").toEqual([]);
    expect(names.filter((n) => n === "einrichtung.json").length, "Zahl der einrichtung.json").toBeLessThanOrEqual(setups0);
  });

  it("bei beiden gleich nach dem Beitreten: Projektleitung, Mitarbeiterliste, Aufgaben", { timeout: 120_000 }, async () => {
    const fx = load(F0);
    const { mock, devs } = await restore(fx);
    const hs = Object.values(devs).map((d) => d.h);
    await rounds(hs);
    addToTeam(mock, devs.kollege!.user);
    await rounds(hs);
    const states = Object.fromEntries(Object.entries(devs).map(([k, d]) => [k, d.h.store.getState()]));
    for (const name of ["26-001 Neubau Meier", "26-002 Sanierung Rathaus"]) {
      const view = Object.fromEntries(
        Object.entries(states).map(([dev, s]) => {
          const p = project(s, name);
          const who = (id?: string) => s.people.find((x) => x.id === id)?.email?.toLowerCase() ?? `?${id}`;
          return [dev, { lead: who(p?.ownerId || undefined), members: [...new Set((p?.memberIds ?? []).map(who))].sort(), tasks: s.tasks.filter((t) => t.projectId === p?.id && !t.deleted).map((t) => t.title).sort() }];
        }),
      );
      expect(view["laptop"], `${name}: Laptop wie PC`).toEqual(view["pc"]);
      expect(view.kollege, `${name}: Martin wie Florian`).toEqual(view["pc"]);
      // jede Mitarbeiter-ID ist eine bekannte Person (keine Mail-ID, die nur ein Gerät kennt)
      for (const [dev, v] of Object.entries(view)) expect(v.members.filter((m) => m.startsWith("?")), `${name}: unbekannte Mitarbeiter bei ${dev}`).toEqual([]);
      // projekt.json nennt den Plan und die Bedeutung der Buckets (Graph-IDs): sonst legt ein Kollege mit 0.1.19 einen
      // eigenen Plan an, und niemand außer dem anlegenden Gerät kennt die Bucket-Bedeutung
      const pc = states["pc"]!;
      const p = project(pc, name)!;
      const file = Object.entries(jsonFiles(mock.tenant)).find(([k]) => k.endsWith(`/${name}/.bergwork/projekt.json`));
      const doc = file ? (JSON.parse(file[1].text) as { m365?: { planId?: string }; statuses?: { graphId?: string; name: string }[] }) : undefined;
      expect(doc?.m365?.planId, `${name}: planId in projekt.json`).toBe(p.graph?.extra?.planId);
      expect((doc?.statuses ?? []).filter((x) => !x.graphId).map((x) => x.name), `${name}: Status ohne Planner-Bucket in projekt.json`).toEqual([]);
      for (const [dev, s] of Object.entries(states)) expect(s.buckets.filter((b) => b.projectId === project(s, name)?.id && b.unconfirmed).map((b) => b.name), `${name}: Bucket-Bedeutung geraten bei ${dev}`).toEqual([]);
    }
  });

  it("Reparaturen sind sichtbar oder angeboten, nie still", { timeout: 120_000 }, async () => {
    const fx = load(F0);
    const { mock, devs, before } = await restore(fx);
    const hs = Object.values(devs).map((d) => d.h);
    await rounds(hs, 2);
    const m = devs.kollege!.h.store.getState();
    // Martin nicht im Firmenteam: Lücke statt still weniger Aufgaben (aufgaben-team)
    // @ts-ignore – Modul kommt mit fix/projects-aufgaben-team (vorher: rot, nicht unübersetzbar)
    const access = await import("../domain/tasks-access").catch(() => null);
    expect(access, "domain/tasks-access (fix/projects-aufgaben-team)").not.toBeNull();
    expect((access as { tasksGap(s: State): { kind: string } | null } | null)?.tasksGap(m)?.kind, "Martin: Chip „Nicht im Firmenteam“").toBe("notMember");
    // falsche Ordner-Projekte außerhalb der Hauptablage: Hinweis, Projekt bleibt bis zur Entscheidung (ablagewechsel)
    // @ts-ignore – Modul kommt mit fix/projects-projekte-nach-ablagewechsel
    const rel = await import("../domain/release-project").catch(() => null);
    expect(rel, "domain/release-project (fix/projects-projekte-nach-ablagewechsel)").not.toBeNull();
    expect(project(m, "Allgemein"), "„Allgemein“ wird nicht still entfernt").toBeTruthy();
    expect((rel as { outsideMain(s: State): { name: string }[] } | null)?.outsideMain(m).map((p) => p.name), "Hinweis „außerhalb der Hauptablage“").toContain("Allgemein");
    // Stempeluhr still aus (0.1.19): wieder da, mit Hinweis (stempeluhr-default)
    const ob = (await import("../domain/onboarding")) as Record<string, unknown>;
    for (const [name, d] of Object.entries(devs)) {
      const s = d.h.store.getState();
      expect(before[name]!.personalSetup?.[before[name]!.me]?.timeTracking, `${name}: Ausgangslage timeTracking false`).toBe(false);
      expect(timeTrackingEnabled(s), `${name}: Stempeluhr-Leiste`).toBe(true);
      expect(typeof ob.needsTimeClockRestore === "function" && (ob.needsTimeClockRestore as (s: State) => boolean)(s), `${name}: Hinweis „Stempeluhr wieder eingeblendet“`).toBe(true);
    }
    // nichts ist still anders: Projektleitung und Mitarbeiter wie vorher, sofern niemand etwas gewählt hat
    for (const [name, d] of Object.entries(devs)) {
      const s = d.h.store.getState();
      for (const p of before[name]!.projects.filter((x) => ours(x.name) && !x.archived)) {
        const q = s.projects.find((x) => x.id === p.id);
        expect(q?.ownerId ?? "", `${name}: Leitung ${p.name}`).toBe(p.ownerId ?? "");
      }
    }
    expect(mock.violations ?? []).toEqual([]);
  });

  it("Gruppen und Mails: offene Projekte nicht unter „Erledigt“, alte Mails nicht plötzlich erledigt", { timeout: 120_000 }, async () => {
    const fx = load(F0);
    const { mock, devs, before } = await restore(fx);
    const hs = Object.values(devs).map((d) => d.h);
    const from = 0;
    await rounds(hs);
    for (const [name, d] of Object.entries(devs)) {
      const s = d.h.store.getState();
      // offene Mails: mit dem neuen Code auf dem alten Stand gezählt, danach nicht weniger
      const open = (x: State) => x.mails.filter((mm) => isOpenMail(mm, x)).length;
      expect(open(s), `${name}: offene Mails`).toBeGreaterThanOrEqual(open(before[name]!));
      // Projekte mit offener Aufgabe bzw. laufender Zeit stehen nicht unter „Erledigt“/„Nichts offen“
      for (const p of s.projects.filter((x) => ours(x.name) && !x.archived)) {
        const openTask = s.tasks.some((t) => t.projectId === p.id && !t.deleted && !t.completedAt);
        const running = s.activities.some((a) => a.projectId === p.id && !a.end && a.userId === s.me);
        if (openTask || running) expect(personalGroup(s, p.id), `${name}: ${p.name} (${running ? "läuft" : "offene Aufgabe"})`).not.toBe("done");
      }
    }
    // das Update hakt in Outlook nichts ab
    const flagged = mock.allRequests().slice(from).filter((r) => r.method === "PATCH" && /\/messages\//.test(r.path) && /"complete"|"isRead":true/.test(JSON.stringify(r.body ?? "")));
    expect(flagged.map((r) => r.path), "Mails beim Update abgehakt/gelesen").toEqual([]);
  });

  it("Martin' alte Einrichtung (Extern): Florian sieht sie als zweite, ein neuer Kollege findet Florians", { timeout: 120_000 }, async () => {
    const fx = load(F0);
    const { mock, devs } = await restore(fx);
    const hs = Object.values(devs).map((d) => d.h);
    await rounds(hs, 2);
    const { rivalOffer } = (await import("../domain/einrichtung")) as { rivalOffer?: (s: State) => { by?: string } | null };
    const m = devs.kollege!.h.store.getState();
    const martinName = m.people.find((p) => p.id === m.me)!.name;
    for (const dev of ["pc", "laptop"]) expect(rivalOffer?.(devs[dev]!.h.store.getState())?.by, `${dev}: Banner „zweite Einrichtung“`).toBe(martinName);
    expect(rivalOffer?.(m) ?? null, "Martin ist beigetreten: kein Banner für seine alte").toBeNull();
    // ein dritter Kollege (OneDrive synchronisiert die Bibliothek) landet bei Florians Einrichtung, nicht bei Martin' alter
    const lib = [...mock.tenant.drives.values()].find((d) => [...d.items.values()].some((i) => i.name === "Extern"))!;
    const third = [...mock.tenant.users.values()].find((u) => ![devs.kollege!.user, devs["pc"]!.user].includes(String(u.mail)) && mock.tenant.team!.members.some((x) => x.userId === u.id))!;
    forgetDrives();
    const h = await harness({ mock: asNonMember(mock, third.id as string), user: String(third.mail), syncedLibraries: [lib.webUrl] });
    await h.pull();
    const s = h.store.getState();
    expect(s.setup?.origin?.email?.toLowerCase(), "Einrichtung des neuen Kollegen").toBe(devs["pc"]!.user.toLowerCase());
    expect(s.projects.filter((p) => !p.archived && ours(p.name)).map((p) => p.name).sort()).toEqual(["26-001 Neubau Meier", "26-002 Sanierung Rathaus"]);
  });

  it("zwei Pläne für 26-002 (PC und Laptop mit 0.1.19): die Aufgabe im zweiten Plan bleibt sichtbar", { timeout: 120_000 }, async () => {
    const fx = load(F0);
    const { mock, devs } = await restore(fx);
    const hs = Object.values(devs).map((d) => d.h);
    await rounds(hs);
    const p = planner(mock);
    const twoPlans = p.plans.filter((x) => x.title === "26-002 Sanierung Rathaus");
    expect(twoPlans.length, "Ausgangslage: zwei Pläne").toBe(2);
    const inPlanner = p.tasks.filter((x) => twoPlans.some((y) => y.id === x.planId)).map((x) => x.title);
    for (const dev of ["pc", "laptop"]) {
      const s = devs[dev]!.h.store.getState();
      const local = s.tasks.filter((t) => t.projectId === project(s, "26-002 Sanierung Rathaus")?.id && !t.deleted).map((t) => t.title);
      expect(inPlanner.filter((x) => !local.includes(x)), `${dev}: Planner-Aufgaben von 26-002, die das Gerät nicht zeigt`).toEqual([]);
    }
  });
});

describe("Bestand aus 0.1.19 – zwei Pläne zusammenführen (Fund 3)", () => {
  it("Florian sieht den zweiten Plan und führt zusammen: eine Planung, keine Aufgabe weg, alle drei Geräte gleich", { timeout: 120_000 }, async () => {
    const fx = load(F0);
    const { mock, devs } = await restore(fx);
    const hs = Object.values(devs).map((d) => d.h);
    await rounds(hs);
    addToTeam(mock, devs.kollege!.user);
    await rounds(hs);
    const name = "26-002 Sanierung Rathaus";
    const pc = devs["pc"]!.h;
    const pid = project(pc.store.getState(), name)!.id;
    const dups = (await import("../domain/plan-dups")) as { duplicatePlans(s: State, id: string): { live: number }[]; mergeDuplicatePlans(s: State, id: string): { moved: number; plans: number } };
    const offer = dups.duplicatePlans(pc.store.getState(), pid);
    expect(offer.length, "Hinweis „zweiter Plan“ bei Florian").toBe(1);
    expect(offer[0]!.live, "Aufgaben im zweiten Plan").toBeGreaterThan(0);
    const titles = (s: State) => s.tasks.filter((t) => t.projectId === project(s, name)?.id && !t.deleted).map((t) => t.title).sort();
    const before = titles(pc.store.getState());
    await pc.change((d) => void dups.mergeDuplicatePlans(d, pid));
    // Zweimal leer im Abstand von fünf Minuten: Uhr vorstellen wie im Büro
    const realNow = Date.now;
    try {
      Date.now = () => realNow() + 5 * 60_000;
      await rounds(hs);
      Date.now = () => realNow() + 10 * 60_000;
      await rounds(hs);
    } finally {
      Date.now = realNow;
    }
    const p = planner(mock);
    const plans = p.plans.filter((x) => x.title === name);
    expect(plans.length, "Pläne für 26-002 nach dem Zusammenführen").toBe(1);
    expect(p.tasks.filter((x) => x.planId === plans[0]!.id).map((x) => x.title).sort(), "Planner-Aufgaben von 26-002").toEqual(before);
    for (const [dev, d] of Object.entries(devs)) expect(titles(d.h.store.getState()), `${dev}: Aufgaben von 26-002`).toEqual(before);
    // gelöscht wurden nur der leere zweite Plan und die verschobenen Originale
    const deletes = mock.allRequests().filter((r) => r.method === "DELETE" && !allowedDelete(r.path)).map((r) => r.path.replace(/[A-Za-z0-9_-]{6,}$/, "…"));
    expect(deletes.filter((x) => !/^\/?planner\/(plans|tasks)\//.test(x)), "andere Löschungen").toEqual([]);
  });
});

// ---------------------------------------------------------------- Gemischtbetrieb (Martin bleibt auf 0.1.19)

describe.runIf(env.BESTAND_PHASE === "florian-0120")("Gemischtbetrieb, Teil 1: Florian aktualisiert, Martin noch nicht", () => {
  it("Florian (PC) mit diesem Stand: Abgleich, Projektleitung ausdrücklich gesetzt, Aufgabe angelegt", { timeout: 120_000 }, async () => {
    const fx = load(F0);
    const { mock, devs } = await restore(fx, ["pc"]);
    const f = devs["pc"]!.h;
    await rounds([f]);
    addToTeam(mock, fx.devices.kollege!.user);
    const s = f.store.getState();
    const p1 = project(s, "26-001 Neubau Meier")!;
    // Florian setzt sich wieder als Projektleitung (Einstellungsdialog) und legt eine Aufgabe an
    await f.change((d) => {
      const p = d.projects.find((x) => x.id === p1.id)!;
      p.ownerId = d.me;
      if (!p.memberIds.includes(d.me)) p.memberIds.push(d.me);
    });
    const { addTask } = await import("../domain/tasks");
    await f.change((d) => void addTask(d, { projectId: p1.id, title: "Absteckung prüfen (0.1.20)" }));
    // zeiten.json, einstellungen.json, einrichtung.json mit 0.1.20 schreiben (der Laptop mit 0.1.19 schreibt sie danach zurück)
    const { startActivity, stopActivity } = await import("../domain/time");
    const { updatePersonalSetup } = await import("../domain/personal-setup");
    const { HIDE_ASSIGNED_IN_INBOX, setCompanyBehavior } = await import("../domain/behavior");
    await f.change((d) => startActivity(d, p1.id, undefined, new Date(Date.now() - 7200_000)));
    await f.change((d) => stopActivity(d, new Date(Date.now() - 5400_000)));
    await f.change((d) => updatePersonalSetup(d, { personColors: { ...(d.personalSetup?.[d.me]?.personColors ?? {}), [d.me]: "orange" } }));
    await f.change((d) => setCompanyBehavior(d, HIDE_ASSIGNED_IN_INBOX, false));
    await rounds([f]);
    const out: BestandFixture = { meta: { ...fx.meta, ablauf: [...fx.meta.ablauf, "Florian (PC) aktualisiert, nimmt Martin ins Firmenteam auf, setzt sich als Projektleitung von 26-001, legt eine Aufgabe an, bucht Zeit, ändert Kalenderfarbe und einen Unternehmensstandard"] }, idCounter: currentIdCounter(mockId), tenant: encode(mock.tenant), devices: { ...fx.devices, "pc": { user: devs["pc"]!.user, state: encode(f.store.getState()), kv: devs["pc"]!.kv.dump() } } };
    fs.writeFileSync(env.BESTAND_OUT!, JSON.stringify(out));
  });
});

describe.runIf(fs.existsSync(MIXED))("Gemischtbetrieb, Teil 3: Martin hat mit 0.1.19 weitergearbeitet", () => {
  it("Florian (0.1.20) verliert nichts, sieht das Überschreiben der Projektleitung, keine Doppel", { timeout: 120_000 }, async () => {
    const fx = load(MIXED);
    const { mock, devs, before, at0 } = await restore(fx, ["pc"]);
    const f = devs["pc"]!.h;
    const plan0 = at0.planner;
    // ---- 0.1.19 (Martin, Florians Laptop) hat zurückgeschrieben: verliert es etwas, das 0.1.20 geschrieben hat?
    const sk = fx.schluessel;
    expect(sk, "Fixture mit Schlüsseln vor 0.1.19 (erzeugen-0119.ts, Phase martin-0119)").toBeTruthy();
    const base = (k: string) => k.split("/").at(-1)!;
    // die Prüfung ist nicht leer: 0.1.19 hat jede dieser Dateien wirklich geschrieben
    for (const file of ["projekt.json", "einrichtung.json", "zeiten.json", "einstellungen.json"]) expect(sk!.geschrieben.map(base), `0.1.19 hat ${file} geschrieben`).toContain(file);
    for (const file of ["personen.json", "projekt-team.json"]) expect(Object.keys(sk!.vorher).map(base), `0.1.20 hat ${file} angelegt`).toContain(file);
    const lost: Record<string, string[]> = {};
    for (const [k, v] of Object.entries(sk!.vorher)) {
      const now = at0.json[k];
      if (!now) lost[k] = ["(Datei fehlt)"];
      else {
        const gone = v.keys.filter((x) => !now.keys.includes(x));
        if (gone.length) lost[k] = gone;
      }
    }
    expect(lost, "Schlüssel, die nach dem Zurückschreiben durch 0.1.19 fehlen").toEqual({});
    // 0.1.19 legt beim Neustart für jedes Projekt, dessen Plan es noch nicht kennt, blind einen an (exec.ts 0.1.19,
    // kein Blick auf gleichnamige Pläne) – das kann 0.1.20 nicht verhindern. Es muss sie aber zeigen und ohne Verlust
    // zusammenführen lassen (Fund 3)
    expect(sk!.plaene, "Fixture mit Plänen vor 0.1.19").toBeTruthy();
    const plans19 = planCounts(mock.tenant);
    const extra = Object.fromEntries(Object.keys(plans19).filter((t) => ours(t) && plans19[t]! > Math.max(1, sk!.plaene![t] ?? 0)).map((t) => [t, plans19[t]! - Math.max(1, sk!.plaene![t] ?? 0)]));
    // personen.json und projekt-team.json kennt 0.1.19 nicht: unverändert
    for (const [k, v] of Object.entries(sk!.vorher)) if (["personen.json", "projekt-team.json"].includes(base(k))) expect(at0.json[k]?.text, `${k} nach 0.1.19`).toBe(v.text);
    await rounds([f]);
    const s = f.store.getState();
    // nichts verloren: Florians Aufgaben, Martin' 0.1.19-Aufgabe sichtbar
    const now = liveTasks(s);
    expect(liveTasks(before["pc"]!).filter((x) => !now.includes(x)), "Florians Aufgaben weg").toEqual([]);
    expect(now, "Martin' Aufgabe aus 0.1.19").toContain("26-002 Sanierung Rathaus › Messung Rathaus Nordseite (0.1.19)");
    expect(mock.allRequests().filter((r) => r.method === "DELETE" && !allowedDelete(r.path)).map((r) => r.path)).toEqual([]);
    // Mitarbeiter: jede ID ist eine bekannte Person, Florian bleibt in seinen Projekten (0.1.19 schreibt Mail-IDs)
    for (const name of ["26-001 Neubau Meier", "26-002 Sanierung Rathaus"]) {
      const p = project(s, name)!;
      expect(p.memberIds.filter((id) => !s.people.some((x) => x.id === id)), `${name}: unbekannte Mitarbeiter-IDs`).toEqual([]);
      expect(p.memberIds, `${name}: Florian ist Mitarbeiter`).toContain(s.me);
    }
    // Projektleitung: 0.1.19 hat Florians ausdrückliche Wahl überschrieben → sichtbar (team-geltung-2)
    const p1 = project(s, "26-001 Neubau Meier")!;
    // sichtbar: als Widerspruch am Projekt (Form je nach Fassung: Liste oder je Person) oder als Hinweis im Protokoll
    const marks = (p1 as { conflicts?: Record<string, unknown> }).conflicts?.ownerId;
    const shown = JSON.stringify(marks ?? "").includes('"overwritten"') || s.sync.some((e) => e.text.includes(p1.name) && /Projektleitung/i.test(e.text));
    expect(shown, "Hinweis: älterer App-Stand hat die Projektleitung überschrieben").toBe(true);
    // Florians Stempel bleibt in projekt-team.json, auch nachdem 0.1.20 wieder geschrieben hat
    const team1 = Object.entries(jsonFiles(mock.tenant)).filter(([k]) => base(k) === "projekt-team.json").map(([, v]) => JSON.parse(v.text) as { stamps?: Record<string, unknown> });
    expect(team1.some((d) => d.stamps && Object.keys(d.stamps).some((x) => /owner/i.test(x))), "Stempel der Projektleitung in projekt-team.json").toBe(true);
    // zweite Pläne aus 0.1.19: Hinweis bei Florian, zusammenführen, danach je Projekt ein Plan, keine Aufgabe weg
    const planDups = (await import("../domain/plan-dups")) as { duplicatePlans(s: State, id: string): unknown[]; mergeDuplicatePlans(s: State, id: string): unknown };
    for (const [title, n] of Object.entries(extra)) {
      const p = project(f.store.getState(), title)!;
      expect(planDups.duplicatePlans(f.store.getState(), p.id).length, `${title}: Hinweis „zweiter Plan“ (0.1.19 hat ${n} angelegt)`).toBe(n);
      const tasksBefore = liveTasks(f.store.getState()).filter((x) => x.startsWith(`${title} ›`)).sort();
      await f.change((d) => void planDups.mergeDuplicatePlans(d, p.id));
      const realNow = Date.now;
      try {
        Date.now = () => realNow() + 5 * 60_000;
        await rounds([f]);
        Date.now = () => realNow() + 10 * 60_000;
        await rounds([f]);
      } finally {
        Date.now = realNow;
      }
      expect(planner(mock).plans.filter((x) => x.title === title).length, `${title}: Pläne nach dem Zusammenführen`).toBe(1);
      expect(liveTasks(f.store.getState()).filter((x) => x.startsWith(`${title} ›`)).sort(), `${title}: Aufgaben nach dem Zusammenführen`).toEqual(tasksBefore);
    }
    // keine neuen Pläne; Buckets, die 0.1.19 blind doppelt anlegt (das kann nur das Update verhindern), stehen bei
    // Florian als „Doppelte Buckets“ und lassen sich zusammenführen, ohne dass eine Aufgabe verloren geht
    const plan1 = planner(mock);
    expect(plan1.plans.filter((p) => ours(p.title)).length, "Pläne").toBeLessThanOrEqual(plan0.plans.filter((p) => ours(p.title)).length);
    const doubled = [...count(plan1.buckets, (b) => `${b.planId}|${b.name.toLowerCase()}`)].filter(([, n]) => n > 1).map(([k]) => k.split("|")[0]!);
    const dups = (await import("../domain/bucket-dups").catch(() => null)) as { duplicateBuckets(s: State, id: string): unknown[]; mergeDuplicateBuckets(s: State, id: string): unknown } | null;
    for (const planId of new Set(doubled)) {
      const p = s.projects.find((x) => x.graph?.extra?.planId === planId);
      expect(p, `Projekt zum Plan mit doppelten Buckets (${planId})`).toBeTruthy();
      expect(dups?.duplicateBuckets(f.store.getState(), p!.id).length ?? 0, `${p!.name}: Hinweis „Doppelte Buckets“`).toBeGreaterThan(0);
      const tasksBefore = liveTasks(f.store.getState()).filter((x) => x.startsWith(`${p!.name} ›`)).sort();
      await f.change((d) => void dups!.mergeDuplicateBuckets(d, p!.id));
      await rounds([f]);
      const after = planner(mock);
      expect([...count(after.buckets.filter((b) => b.planId === planId), (b) => b.name.toLowerCase())].filter(([, n]) => n > 1), `${p!.name}: nach dem Zusammenführen`).toEqual([]);
      expect(liveTasks(f.store.getState()).filter((x) => x.startsWith(`${p!.name} ›`)).sort(), `${p!.name}: Aufgaben nach dem Zusammenführen`).toEqual(tasksBefore);
      expect(plan1.tasks.filter((x) => x.planId === planId).filter((x) => !after.tasks.some((y) => y.id === x.id)).map((x) => x.title), "Planner-Aufgaben weg").toEqual([]);
    }
  });
});
