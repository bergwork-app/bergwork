// Bestand Martin/Florian ERZEUGEN – läuft mit dem Code von 0.1.19 (main d360f072d), nicht mit dem aktuellen Stand.
// Ablauf und Gründe: interne Notiz bestand-martin. Ausführen (eigener Worktree auf d360f072d, testing.ts dort
// um `initial`/`kv` ergänzt wie hier):
//   cp src/graph/bestand-fixture.ts tests/bestand/erzeugen-0119.ts <wt>/apps/bergwork-projects/src/graph/ (als
//   bestand-erzeugen.test.ts), dann im Worktree: BESTAND_PHASE=erzeugen BESTAND_OUT=<datei> npx vitest run src/graph/bestand-erzeugen.test.ts
// Phasen: `erzeugen` (zwei Personen, drei Geräte bis zum Stand von heute) und `martin-0119` (Gemischtbetrieb: Martin
// bleibt auf 0.1.19 und arbeitet auf einem Mandanten weiter, den Florian schon mit 0.1.20 bearbeitet hat; BESTAND_IN).
// Das Ergebnis ist eine JSON-Fixture (tests/bestand/*.json), die src/graph/bestand-team.contract.test.ts liest.

import { describe, expect, it } from "vitest";
import { readFileSync, writeFileSync } from "node:fs";
import { execSync } from "node:child_process";
import { seed } from "../domain/seed";
import type { State } from "../domain/types";
import { chooseAnchor, setTeam, stopWaiting } from "../domain/einrichtung";
import { updatePersonalSetup } from "../domain/onboarding";
import { companySetup } from "../domain/workspace";
import { addTask } from "../domain/tasks";
import { startActivity, stopActivity } from "../domain/time";
import { MAILS_COUNT_AS_OPEN, setCompanyBehavior } from "../domain/behavior";
import { assignConversation } from "../domain/mail";
import { personalGroup } from "../domain/selectors";
import { setupToDoc } from "./docs";
import { folderFromLink, forgetDrives, setupAt, type FolderView } from "./ablage";
import { harness } from "./testing";
import { createMockGraph } from "./mock/server";
import { createValidator } from "./mock/openapi";
import { b64, drivePath, mockId, newDrive, putFile } from "./mock/store";
import { advanceIds, asNonMember, currentIdCounter, decode, dumpableKv, encode, jsonFiles, planCounts, type BestandFixture } from "./bestand-fixture";

const people = seed().people;
const mail = (id: string) => people.find((p) => p.id === id)!.email;
/** Florian = Konto Alex (richtet seit frühen Fassungen ein), Martin = Konto Jana (kommt dazu, nicht im Firmenteam) */
const FLORIAN = mail("u-alex");
const MARTIN = mail("u-jana");
const env = (globalThis as { process?: { env?: Record<string, string | undefined> } }).process?.env ?? {};
const PHASE = env.BESTAND_PHASE ?? "";

type H = Awaited<ReturnType<typeof harness>>;
const flushAll = async (h: H) => {
  for (let i = 0; i < 8 && h.sync.queue.size; i += 1) await h.sync.flush();
};
const ablauf: string[] = [];
const step = (text: string) => ablauf.push(text);
const daysAgo = (n: number) => new Date(Date.now() - n * 86400_000).toISOString();

function commit() {
  try {
    return execSync("git rev-parse --short HEAD", { encoding: "utf8" }).trim();
  } catch {
    return undefined;
  }
}

/** Was auf den Geräten tatsächlich falsch angelegt ist (für die Notiz und die Erwartungen der Prüfung) */
function befund(devs: Record<string, H>) {
  const out: Record<string, unknown> = {};
  for (const [name, h] of Object.entries(devs)) {
    const s = h.store.getState();
    const own = s.personalSetup?.[s.me];
    out[name] = {
      me: s.me,
      setupOrigin: s.setup?.origin?.email,
      projectsStorage: s.setup?.projectsStorage?.path,
      projects: s.projects.filter((p) => !p.archived).map((p) => ({ name: p.name, ownerId: p.ownerId, memberIds: p.memberIds, folderOnly: !!p.folderOnly, group: personalGroup(s, p.id) })),
      people: s.people.map((p) => ({ id: p.id, email: p.email, graph: p.graph?.id })),
      personal: own ? { timeTracking: own.timeTracking, mailboxIds: own.mailboxIds, calendarIds: own.calendarIds, since: own.since, completedAt: own.completedAt } : null,
      buckets: s.buckets.map((b) => ({ project: s.projects.find((p) => p.id === b.projectId)?.name, name: b.name, graph: b.graph?.id })),
      tasks: s.tasks.filter((t) => !t.deleted).map((t) => ({ project: s.projects.find((p) => p.id === t.projectId)?.name, title: t.title, graph: t.graph?.id })),
      queue: h.sync.queue.size,
    };
  }
  return out;
}

async function save(file: string, mock: ReturnType<typeof createMockGraph>, devs: Record<string, { h: H; kv: ReturnType<typeof dumpableKv>; user: string }>, untouched: BestandFixture["devices"] = {}, schluessel?: BestandFixture["schluessel"]) {
  for (const d of Object.values(devs)) await flushAll(d.h);
  const fixture: BestandFixture & { befund: unknown } = {
    meta: { erzeugtMit: "0.1.19", commit: commit(), at: new Date().toISOString(), ablauf },
    idCounter: currentIdCounter(mockId),
    tenant: encode(mock.tenant),
    devices: { ...untouched, ...Object.fromEntries(Object.entries(devs).map(([k, d]) => [k, { user: d.user, state: encode(d.h.store.getState()), kv: d.kv.dump() }])) },
    befund: befund(Object.fromEntries(Object.entries(devs).map(([k, d]) => [k, d.h]))),
    ...(schluessel ? { schluessel } : {}),
  };
  writeFileSync(file, JSON.stringify(fixture));
}

describe.runIf(PHASE === "erzeugen")("Bestand erzeugen (0.1.19)", () => {
  it("Florian (PC, Laptop) und Martin durch die Abläufe bis 23.11.", { timeout: 240_000 }, async () => {
    forgetDrives();
    // ---- Florians Büro vor 0.1.12: Einrichtung nur im App-Ordner, Projekte in Extern/Projekte
    const kvPc = dumpableKv();
    const florian = await harness({ fresh: true, user: FLORIAN, kv: kvPc });
    const mock = florian.mock;
    const t = mock.tenant;
    const url = mock.seed.state.setup!.projectsStorage.url;
    const drive = [...t.drives.values()].find((d) => d.webUrl === url)!;
    const extern = drivePath(drive, drive.rootId, "Extern", true)!;
    const projects = drivePath(drive, extern.id, "Projekte", true)!;
    drivePath(drive, projects.id, "26-001 Neubau Meier", true);
    drivePath(drive, projects.id, "26-002 Sanierung Rathaus", true);
    // Nachbarn der späteren Hauptablage: die übernimmt Martin fälschlich als Projekte
    drivePath(drive, extern.id, "Allgemein", true);
    drivePath(drive, extern.id, "Vorlagen", true);
    const doc = setupToDoc({ ...seed() } as State)! as unknown as { setup: Record<string, unknown> };
    const { origin: _o, steward: _s, history: _h, teamId: _t, teamSource: _ts, ...legacy } = doc.setup;
    void [_o, _s, _h, _t, _ts];
    doc.setup = { ...legacy, projectsStorage: { kind: "sharepoint", site: "Projekte", library: "Dokumente", url, path: "Extern/Projekte" } };
    const userId = (m: string) => [...t.users.values()].find((u) => String(u.mail).toLowerCase() === m.toLowerCase())!.id as string;
    const own = t.drives.get(t.userDrives.get(userId(FLORIAN))!)!;
    putFile(own, drivePath(own, own.rootId, "Apps/Bergwork Projects", true)!.id, "einrichtung.json", b64(JSON.stringify(doc)), "application/json");
    step("Florians Einrichtung liegt nur in seinem App-Ordner (≤ 0.1.18), Hauptablage Extern/Projekte ohne IDs");
    // Martin hat wie jeder im Büro einen OneDrive (der Mock legt nur dem ersten Konto einen an)
    const mdrive = newDrive(t, "OneDrive", `${new URL(url).protocol}//${new URL(url).host.replace(".sharepoint.com", "-my.sharepoint.com")}/personal/${MARTIN.replace(/[@.]/g, "_")}/Documents`, userId(MARTIN));
    t.userDrives.set(userId(MARTIN), mdrive.id);
    drivePath(mdrive, mdrive.rootId, "Apps/Bergwork Projects", true);
    // Martin ist nicht im Firmenteam (Teams-Mitgliedschaft fehlt)
    t.team!.members = t.team!.members.filter((m) => m.userId !== userId(MARTIN));
    step("Martin ist nicht Mitglied des Firmenteams");
    // neu im Büro: noch keine Teams-Chats mit Florian (sonst kennt seine App Florians Entra-ID daher)
    for (const [id, ch] of t.chats) if ((ch.members as { userId?: string }[]).some((m) => m.userId === userId(MARTIN))) t.chats.delete(id);
    step("Martin hat noch keine Teams-Chats mit Florian (neu im Büro)");

    // ---- Martin startet zuerst: findet nichts, richtet selbst ein – eine Ebene zu hoch (Extern)
    // Mails vorher: eine von Florian (Florian nur als Mail-Adresse bekannt), eine alte offene Anfrage von außen
    const fromFlorian = mock.receive(MARTIN, { subject: "Unterlagen Neubau Meier", from: FLORIAN });
    const anfrage = mock.receive(MARTIN, { subject: "Anfrage Grenzstein Flurstück 412", from: "erika.sommer@example.org" });
    for (const m of [fromFlorian, anfrage]) Object.assign(m, { receivedDateTime: daysAgo(3), sentDateTime: daysAgo(3) });
    forgetDrives();
    const kvMartin = dumpableKv();
    const martin = await harness({ mock: asNonMember(mock, userId(MARTIN)), user: MARTIN, kv: kvMartin });
    expect(martin.store.getState().setup?.origin).toBeFalsy();
    const wrong = ((await folderFromLink(martin.sync.transport, `${drive.webUrl}/Extern`)) as { view: FolderView }).view;
    expect(await setupAt(martin.sync.transport, wrong.location.driveId!, wrong.location.itemId!)).toBeNull();
    await martin.change((d) => chooseAnchor(d, wrong.location, null));
    await flushAll(martin);
    await martin.pull();
    step("Martin richtet selbst ein: Hauptablage Extern → Allgemein, Projekte, Vorlagen werden Projekte");
    // persönliche Einrichtung still angelegt (Kalenderfarbe) → timeTracking false, Beginn = jetzt beim nächsten Abgleich
    await martin.change((d) => updatePersonalSetup(d, { personColors: { [d.me]: "blue" } }));
    await martin.pull();
    step("Martin: Kalenderfarbe gesetzt → persönliche Einrichtung still angelegt (timeTracking false), Abgleich setzt since = jetzt");
    const allgemein = martin.store.getState().projects.find((p) => p.name === "Allgemein");
    if (allgemein) {
      await martin.change((d) => void addTask(d, { projectId: allgemein.id, title: "Rechnung Vermessungsamt prüfen" }));
      await flushAll(martin);
      step("Martin legt im falschen Projekt „Allgemein“ eine Aufgabe an");
    }

    // ---- Florian startet 0.1.19: Einrichtung zieht in die Hauptablage
    forgetDrives();
    await florian.pull();
    await florian.pull();
    await flushAll(florian);
    step("Florian startet 0.1.19: Einrichtung zieht nach Extern/Projekte/.bergwork");
    const team = florian.store.getState().graph!.joinedTeams![0]!;
    await florian.change((d) => setTeam(d, { id: team.id, name: team.name }));
    await flushAll(florian);
    await florian.pull();
    step(`Florian wählt das Firmenteam „${team.name}“ (Unternehmenseinstellungen)`);
    await florian.change((d) => updatePersonalSetup(d, { areaCount: "intake" }));
    await florian.pull();
    step("Florian: Zahl am Namen umgestellt → persönliche Einrichtung still angelegt (timeTracking false)");
    // zweites Gerät
    const kvLaptop = dumpableKv();
    const laptop = await harness({ mock, user: FLORIAN, kv: kvLaptop });
    await laptop.pull();
    step("Florian meldet sich am Laptop an (zweites Gerät)");
    const id = (h: H, name: string) => h.store.getState().projects.find((p) => p.name === name)!.id;
    // beide Geräte legen im Ordner-Projekt ohne Buckets eine Aufgabe an, bevor sie einander sehen → Buckets doppelt
    await florian.change((d) => void addTask(d, { projectId: id(florian, "26-002 Sanierung Rathaus"), title: "Grenzniederschrift vorbereiten" }));
    await laptop.change((d) => void addTask(d, { projectId: id(laptop, "26-002 Sanierung Rathaus"), title: "Fortführungsriss zeichnen" }));
    await flushAll(florian);
    await flushAll(laptop);
    await florian.pull();
    await laptop.pull();
    step("PC und Laptop legen in 26-002 je eine Aufgabe an, bevor sie einander sehen (Buckets doppelt)");
    // Projektleitung 26-001 setzen (Einstellungsdialog), Aufgabe ohne Zuständige, Play
    const p1 = id(florian, "26-001 Neubau Meier");
    await florian.change((d) => {
      const p = d.projects.find((x) => x.id === p1)!;
      p.ownerId = d.me;
      if (!p.memberIds.includes(d.me)) p.memberIds.push(d.me);
    });
    await florian.change((d) => void addTask(d, { projectId: p1, title: "Absteckung Baugrube" }));
    await florian.change((d) => startActivity(d, p1));
    await flushAll(florian);
    step("Florian setzt sich als Projektleitung von 26-001, legt eine Aufgabe ohne Zuständige an und drückt Play");

    // ---- Martin tritt mit 0.1.19 bei (Unternehmenseinstellungen › Hauptablage › Florians Ordner › Beitreten)
    forgetDrives();
    const right = ((await folderFromLink(martin.sync.transport, `${drive.webUrl}/Extern/Projekte`)) as { view: FolderView }).view;
    const header = await setupAt(martin.sync.transport, right.location.driveId!, right.location.itemId!);
    expect(header).toBeTruthy();
    martin.store.applyExternal((d) => {
      d.setup = { ...companySetup(d), projectsStorage: right.location };
      stopWaiting(d);
    });
    await martin.pull();
    await martin.pull();
    step("Martin tritt mit 0.1.19 Florians Einrichtung bei (nur der Ort, Abgleich liest sie)");
    // Martin setzt sich selbst als Projektleitung (Florians Wahl hat er nicht gesehen) und nimmt Florian dazu
    const m1 = martin.store.getState().projects.find((p) => p.name === "26-001 Neubau Meier");
    const m2 = martin.store.getState().projects.find((p) => p.name === "26-002 Sanierung Rathaus");
    const florianThere = martin.store.getState().people.find((p) => p.email?.toLowerCase() === FLORIAN.toLowerCase());
    if (m1)
      await martin.change((d) => {
        const p = d.projects.find((x) => x.id === m1.id)!;
        p.ownerId = d.me;
        if (!p.memberIds.includes(d.me)) p.memberIds.push(d.me);
      });
    if (m2 && florianThere)
      await martin.change((d) => {
        const p = d.projects.find((x) => x.id === m2.id)!;
        if (!p.memberIds.includes(florianThere.id)) p.memberIds.push(florianThere.id);
      });
    await flushAll(martin);
    step(`Martin setzt sich als Projektleitung von 26-001 und nimmt Florian (${florianThere?.id ?? "unbekannt"}) in 26-002 auf`);
    // alte Anfrage erst 26-001 zuordnen, dann richtig 26-002
    const conv = martin.store.getState().mails.find((m) => m.subject?.startsWith("Anfrage Grenzstein"))?.conversationId;
    if (conv && m1 && m2) {
      await martin.change((d) => assignConversation(d, conv, m1.id));
      await martin.change((d) => assignConversation(d, conv, m2.id));
      await flushAll(martin);
      step("Martin ordnet die alte Anfrage 26-001 zu und dann richtig 26-002");
    }
    // Aufgabe in 26-002 (ohne gelesene Buckets, weil kein Planner-Abruf ohne Team)
    if (m2) {
      await martin.change((d) => void addTask(d, { projectId: m2.id, title: "Eigentümer anschreiben" }));
      await flushAll(martin);
      step("Martin legt in 26-002 eine Aufgabe an (ohne Firmenteam, Buckets nie gelesen)");
    }
    for (const h of [florian, laptop, martin]) await h.pull();
    await save(env.BESTAND_OUT ?? "bestand-team-0119.json", mock, { "pc": { h: florian, kv: kvPc, user: FLORIAN }, "laptop": { h: laptop, kv: kvLaptop, user: FLORIAN }, kollege: { h: martin, kv: kvMartin, user: MARTIN } });
  });
});

/** Mandant und Geräte aus einer Fixture (wie in bestand-team.contract.test.ts) */
export async function restore(file: string, only?: string[]) {
  const fx = JSON.parse(readFileSync(file, "utf8")) as BestandFixture;
  forgetDrives();
  const mock = createMockGraph({ fresh: true, validate: createValidator() });
  Object.assign(mock.tenant, decode(fx.tenant));
  advanceIds(mockId, fx.idCounter);
  const devs: Record<string, { h: H; kv: ReturnType<typeof dumpableKv>; user: string }> = {};
  for (const [name, d] of Object.entries(fx.devices)) {
    if (only && !only.includes(name)) continue;
    const kv = dumpableKv(d.kv);
    const uid = [...mock.tenant.users.values()].find((u) => String(u.mail).toLowerCase() === d.user.toLowerCase())!.id as string;
    devs[name] = { h: await harness({ mock: asNonMember(mock, uid), user: d.user, kv, initial: decode(d.state) as State }), kv, user: d.user };
  }
  return { fx, mock, devs };
}

describe.runIf(PHASE === "martin-0119")("Gemischtbetrieb: Martin und Florians Laptop bleiben auf 0.1.19", () => {
  it("Martin und Florians Laptop arbeiten mit 0.1.19 auf dem von Rückmeldung 0.1.20 (PC) bearbeiteten Mandanten weiter", { timeout: 240_000 }, async () => {
    // Martin' Gerät und Florians Laptop laufen mit 0.1.19; Florians PC bleibt, wie 0.1.20 ihn gespeichert hat.
    // Vorher alle JSON-Dateien festhalten: die Prüfung (0.1.20) vergleicht, was 0.1.19 beim Zurückschreiben verliert.
    const input = JSON.parse(readFileSync(env.BESTAND_IN!, "utf8")) as BestandFixture;
    const vorher = jsonFiles(decode(input.tenant));
    const plaene = planCounts(decode(input.tenant));
    const { fx, mock, devs } = await restore(env.BESTAND_IN!, ["kollege", "laptop"]);
    const from = mock.allRequests().length;
    ablauf.push(...fx.meta.ablauf);
    const martin = devs.kollege!.h;
    const laptop = devs.laptop!.h;
    for (const h of [martin, laptop]) {
      await h.pull();
      await h.pull();
    }
    const s = martin.store.getState();
    const p1 = s.projects.find((p) => p.name === "26-001 Neubau Meier");
    const p2 = s.projects.find((p) => p.name === "26-002 Sanierung Rathaus");
    // 0.1.19 schreibt projekt.json aus seinem Stand und legt eine Aufgabe an
    if (p1) await martin.change((d) => void (d.projects.find((p) => p.id === p1.id)!.ownerId = d.me));
    if (p2) await martin.change((d) => void addTask(d, { projectId: p2.id, title: "Messung Rathaus Nordseite (0.1.19)" }));
    await flushAll(martin);
    await martin.pull();
    step("Gemischtbetrieb: Martin (0.1.19) setzt sich erneut als Projektleitung von 26-001, legt in 26-002 eine Aufgabe an");
    // Florians Laptop (0.1.19, gleiches Konto wie der PC mit 0.1.20): zeiten.json, einstellungen.json, projekt.json
    const l = laptop.store.getState();
    const l2 = l.projects.find((p) => p.name === "26-002 Sanierung Rathaus");
    if (l2) {
      await laptop.change((d) => startActivity(d, l2.id, undefined, new Date(Date.now() - 3600_000)));
      await laptop.change((d) => stopActivity(d, new Date(Date.now() - 1800_000)));
      await laptop.change((d) => void (d.projects.find((p) => p.id === l2.id)!.costCenter = "K-26-002"));
    }
    // einrichtung.json schreibt in 0.1.19 nur, wer sie verwaltet (Florian), also der Laptop
    await laptop.change((d) => setCompanyBehavior(d, MAILS_COUNT_AS_OPEN, false));
    await laptop.change((d) => updatePersonalSetup(d, { personColors: { ...(d.personalSetup?.[d.me]?.personColors ?? {}), [d.me]: "green" } }));
    await flushAll(laptop);
    await laptop.pull();
    step("Gemischtbetrieb: Florians Laptop (0.1.19) bucht Zeit auf 26-002, setzt dort eine Kostenstelle, ändert einen Unternehmensstandard und seine Kalenderfarbe");
    for (const h of [martin, laptop]) await flushAll(h);
    const nachher = jsonFiles(mock.tenant);
    const written = new Set(mock.allRequests().slice(from).filter((r) => r.method === "PUT" && /\.json/.test(decodeURIComponent(r.path))).map((r) => decodeURIComponent(r.path).replace(/:\/content.*$/, "").split("/").at(-1)!));
    const geschrieben = Object.keys(nachher).filter((k) => written.has(k.split("/").at(-1)!) && nachher[k]!.text !== vorher[k]?.text);
    // Geräte, die in dieser Phase nicht laufen, werden unverändert weitergegeben
    await save(env.BESTAND_OUT!, mock, devs, Object.fromEntries(Object.entries(fx.devices).filter(([k]) => k !== "kollege" && k !== "laptop")), { vorher, geschrieben, plaene });
  });
});
