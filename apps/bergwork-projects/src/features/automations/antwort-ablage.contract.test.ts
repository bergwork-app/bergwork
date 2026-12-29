// #241 Feldfehler (Rückmeldung 27.11.2026: eine Antwort kam ohne Ziehen ins Projekt, ihr Anhang wurde aber nicht
// abgelegt) gegen den Graph-Mock: „Mail einem Projekt zugeordnet“
// muss auch für eine Antwort laufen, die in ein schon zugeordnetes Gespräch eingeht – genau einmal je Mail im Team
// (zwei Geräte desselben Nutzers, ein Kollege in CC), ohne Rückwirkung auf alte Mails, mit Spur im Protokoll.

import { afterEach, describe, expect, it } from "vitest";
import type { ID } from "../../domain/types";
import type { AutomationEntry } from "../../domain/automations";
import { assignConversation } from "../../domain/mail";
import { cursorKey, cursorOf, sentLane } from "../../domain/automation-backlog";
import { adoptFetchedMail } from "../../graph/map";
import { ensurePersonalSetup } from "../../domain/personal-setup";
import { ATTACHMENTS_AUTOMATION } from "../../domain/workspace";
import { seed } from "../../domain/seed";
import { onAppLog } from "../../platform/applog";
import { harness, type Harness } from "../../graph/testing";
import { handleRest } from "../api/rest";
import type { OpContext } from "../api/ops";
import { pumpMail, runQueuedMail, type CatchUpDeps } from "./catchup";
import { __resetMarks } from "./marks";

const DAY = 86_400_000;
const JANA = seed().people.find((p) => p.id === "u-jana")!.email;

/** „Mailanhänge ablegen“, freigegeben vor drei Tagen (wie im Büro seit dem 24./25.11.) */
function entry(id = "auto-antwort", at = new Date(Date.now() - 3 * DAY).toISOString()): AutomationEntry {
  return { scope: "personal", def: { id, code: "", manifest: { name: "Anhänge ablegen", trigger: { event: "mail.assigned" } }, enabled: true, createdBy: "u", createdAt: at, updatedAt: at } };
}

const ctxOf = (h: Harness): OpContext => ({ client: { id: "c1", name: "Test", scopes: ["read", "write"], confirm: "none" }, state: () => h.store.getState(), mutate: (label, fn) => h.store.mutate(label, fn), confirm: async () => true, now: () => new Date() });

/** wie engine.ts `catchUpDeps`; der Lauf ist die Ablage der mitgelieferten Automation (Anhänge + .eml) */
function deps(h: Harness, device: string, runs: ID[]): CatchUpDeps {
  return {
    state: () => h.store.getState(),
    update: (fn) => h.store.applyExternal((d) => void fn(d)),
    transport: () => h.sync.transport,
    deviceId: device,
    now: () => new Date(),
    ensureMail(mailboxId, g, kind = "inbox") {
      let id: ID | null = null;
      h.store.applyExternal((d) => {
        const folder = d.mailFolders.find((f) => f.mailboxId === mailboxId && f.graph?.id === g.parentFolderId) ?? d.mailFolders.find((f) => f.id === `${mailboxId}:${kind}`);
        id = adoptFetchedMail(d, mailboxId, folder?.id, g);
      });
      return id;
    },
    async run(_e, mailId) {
      runs.push(mailId);
      const ctx = ctxOf(h);
      const a = await handleRest(ctx, { method: "POST", path: `/api/v1/mails/${mailId}/attachments/file`, query: "", headers: {}, body: "{}" });
      const e = await handleRest(ctx, { method: "POST", path: `/api/v1/mails/${mailId}/eml/file`, query: "", headers: {}, body: "{}" });
      return { id: `run-${runs.length}`, status: a.status === 200 && e.status === 200 ? "ok" : "error" };
    },
    pauseMs: 0,
  };
}

/** auch ohne Wartendes einmal: Änderungen der Ablage stehen erst nach dem Vergleich in der Warteschlange */
/** Inhalte nachgeladener Anhänge wie im Gerät (IndexedDB) – ein Speicher je Gerät */
function blobs() {
  const m = new Map<string, string>();
  let n = 0;
  return { storeBlob: async (b64: string) => (m.set(`b${++n}`, b64), `b${n}`), blob: async (k: string) => m.get(k) ?? null };
}
const flushAll = async (h: Harness) => {
  await h.sync.flush();
  for (let i = 0; i < 8 && h.sync.queue.size; i += 1) await h.sync.flush();
};
const tick = () => new Promise((r) => setTimeout(r, 5));
const graphIdOf = (h: Harness, id: ID) => h.store.getState().mails.find((m) => m.id === id)?.graph?.id;
/** Dateien dieses Namens (auch „Name (2).pdf“) in der Ablage des Mocks */
const copiesIn = (h: Harness, base: string) => [...h.mock.tenant.drives.values()].flatMap((d) => [...d.items.values()].filter((x) => !x.folder && new RegExp(`^${base}( \\(\\d+\\))?\\.pdf$`).test(x.name))).map((x) => x.name);

async function setup(h: Harness) {
  await h.pull();
  h.store.applyExternal((d) => void (ensurePersonalSetup(d).automations = [{ ...entry().def, id: ATTACHMENTS_AUTOMATION, manifest: { id: ATTACHMENTS_AUTOMATION, name: "Mailanhänge ablegen", trigger: { event: "mail.assigned" } } }]));
  const s = h.store.getState();
  const box = s.mailboxes.find((m) => m.kind === "personal" && m.ownerId === s.me)!;
  const project = s.projects.find((p) => !p.archived && p.graph?.extra?.folderId && s.fileRoots.some((r) => r.id === `root:${p.id}`))!;
  const first = s.mails.find((m) => m.mailboxId === box.id && m.direction === "in" && !m.isDraft && !m.shared && m.internetMessageId)!;
  return { box, project, first };
}

afterEach(() => __resetMarks());

describe("#241 Antwort in ein zugeordnetes Gespräch", () => {
  it("Antwort mit Anhang → genau ein Lauf für die neue Mail, Anhang abgelegt; 60 Mails ohne Projekt blockieren nicht", async () => {
    __resetMarks();
    const h = await harness({});
    const { box, project, first } = await setup(h);
    await h.change((d) => assignConversation(d, first.conversationId, project.id));
    await flushAll(h);
    const e = entry();
    const runs: ID[] = [];
    // erster Durchgang legt den Cursor an (ab jetzt)
    expect(await pumpMail(deps(h, "pc", runs), e, box.id)).toBe("idle");
    await tick();
    // ein voller Vormittag ohne Projekt – zählt nicht als Arbeit für „zugeordnet“, hält nichts auf
    for (let i = 0; i < 60; i++) h.mock.receive(box.address, { subject: `Rundmail ${i}`, from: `news${i % 5}@extern.example` });
    const conv = h.mock.mailbox(box.address).messages.get(first.graph!.id)!.conversationId as string;
    const reply = h.mock.receive(box.address, { subject: `AW: ${first.subject}`, from: first.from.email, conversationId: conv, inReplyTo: first.internetMessageId, attachments: [{ name: "Plan-Rev3.pdf", content: "PDF-REV3" }] });
    await h.pull();
    const lines: string[] = [];
    const off = onAppLog((_l, text) => lines.push(text));
    expect(await pumpMail(deps(h, "pc", runs), e, box.id)).toBe("idle");
    off();
    expect(runs.map((id) => graphIdOf(h, id))).toEqual([reply.id]);
    const mail = h.store.getState().mails.find((m) => m.graph?.id === reply.id)!;
    expect(h.store.getState().files.filter((f) => f.sourceMailId === mail.id && !f.trashedAt).map((f) => f.name)).toEqual(expect.arrayContaining(["Plan-Rev3.pdf", expect.stringMatching(/\.eml$/)]));
    // Spur im Protokoll: wie viele neu, wie viele im Projekt, ohne Namen/Betreffe
    expect(lines.some((l) => /Nachholen .*: 61 neu, 1 im Projekt/.test(l)), lines.join("\n")).toBe(true);
    expect(lines.join("\n")).not.toContain(first.subject);
    // nie doppelt: zweiter Durchgang und Abgleich laufen nicht noch einmal
    await h.pull();
    expect(await pumpMail(deps(h, "pc", runs), e, box.id)).toBe("idle");
    expect(runs).toHaveLength(1);
    // Mails ohne Projekt: keine Marke in Microsoft 365 (nichts geschrieben)
    const marked = [...h.mock.mailbox(box.address).messages.values()].filter((m) => (m.singleValueExtendedProperties ?? []).length && String(m.subject).startsWith("Rundmail"));
    expect(marked).toEqual([]);
    expect(h.mock.violations).toEqual([]);
  }, 90_000);

  it("eigene gesendete Antwort ins zugeordnete Gespräch: genau einmal über „Gesendete Elemente“, 60 gesendete ohne Projekt blockieren nicht", async () => {
    __resetMarks();
    const h = await harness({});
    const { box, project, first } = await setup(h);
    await h.change((d) => assignConversation(d, first.conversationId, project.id));
    await flushAll(h);
    const e = entry("auto-ausgang");
    const runs: ID[] = [];
    expect(await pumpMail(deps(h, "pc", runs), e, sentLane(box.id))).toBe("idle");
    await tick();
    for (let i = 0; i < 60; i++) h.mock.sent(box.address, { subject: `Angebot ${i}`, to: ["x@extern.example"] });
    const conv = h.mock.mailbox(box.address).messages.get(first.graph!.id)!.conversationId as string;
    const sent = h.mock.sent(box.address, { subject: `AW: ${first.subject}`, to: [first.from.email], conversationId: conv, attachments: [{ name: "Antwort.pdf", content: "PDF-A" }] });
    expect(await pumpMail(deps(h, "pc", runs), e, sentLane(box.id))).toBe("idle");
    expect(runs.map((id) => graphIdOf(h, id))).toEqual([sent.id]);
  }, 90_000);

  it("keine Rückwirkung: ein vorhandener Cursor von vor dem Update holt alte Antworten nicht nach (Protokollzeile)", async () => {
    __resetMarks();
    const h = await harness({});
    const { box, project, first } = await setup(h);
    await h.change((d) => assignConversation(d, first.conversationId, project.id));
    await flushAll(h);
    const e = entry("auto-alt");
    const conv = h.mock.mailbox(box.address).messages.get(first.graph!.id)!.conversationId as string;
    // alte Antwort von vorgestern, nie abgelegt (Cursor wartete); Cursor wie in 0.1.42 seit der Freigabe
    const old = h.mock.receive(box.address, { subject: `AW: ${first.subject}`, from: first.from.email, conversationId: conv, attachments: [{ name: "Alt.pdf", content: "ALT" }] });
    old.receivedDateTime = old.sentDateTime = new Date(Date.now() - 2 * DAY).toISOString();
    h.store.applyExternal((d) => void ((d.automationCursors ??= {})[cursorKey(e.def.id, box.id)] = { automationId: e.def.id, mailboxId: box.id, since: e.def.updatedAt, boundary: [], status: "waiting", preview: { count: 120, more: false, oldest: e.def.updatedAt, newest: e.def.updatedAt, subjects: [] }, updatedAt: e.def.updatedAt }));
    const lines: string[] = [];
    const off = onAppLog((_l, text) => lines.push(text));
    const runs: ID[] = [];
    expect(await pumpMail(deps(h, "pc", runs), e, box.id)).toBe("idle");
    off();
    expect(runs).toEqual([]);
    expect(lines.some((l) => /Nachholen .*begrenzt/.test(l)), lines.join("\n")).toBe(true);
    expect(cursorOf(h.store.getState(), e.def.id, box.id)!.preview).toBeUndefined();
    // was danach kommt, läuft
    await tick();
    const fresh = h.mock.receive(box.address, { subject: `AW: ${first.subject}`, from: first.from.email, conversationId: conv, attachments: [{ name: "Neu.pdf", content: "NEU" }] });
    expect(await pumpMail(deps(h, "pc", runs), e, box.id)).toBe("idle");
    expect(runs.map((id) => graphIdOf(h, id))).toEqual([fresh.id]);
  }, 90_000);

  it("genau einmal im Team: PC und Laptop desselben Nutzers und ein Kollege in CC – eine Kopie, keine „(2)“", async () => {
    __resetMarks();
    // Projektablage online (Graph), damit die Dateien aller Geräte im selben Ordner des Mocks landen
    const online = (s: { fileRoots: { id: string }[] }) => new Set(s.fileRoots.map((r) => r.id));
    const pc = await harness({ onlineRoots: online, ...blobs() });
    const { box, project, first } = await setup(pc);
    const laptop = await harness({ mock: pc.mock, onlineRoots: online, ...blobs() });
    const jana = await harness({ mock: pc.mock, user: JANA, onlineRoots: online, ...blobs() });
    await jana.change((d) => void d.projects.find((p) => p.id === project.id)!.memberIds.push(d.me));
    await flushAll(jana);
    // PC ordnet zu (Projektdaten: mails.json), der Lauf beim Zuordnen geht über die Warteschlange – mit Marke
    await pc.change((d) => assignConversation(d, first.conversationId, project.id));
    await flushAll(pc);
    const e = entry("auto-team");
    const runsPc: ID[] = [];
    const runsLap: ID[] = [];
    const runsJana: ID[] = [];
    for (const [h, dev, r] of [[pc, "pc", runsPc], [laptop, "laptop", runsLap], [jana, "jana", runsJana]] as const) {
      await h.pull();
      const b = h.store.getState().mailboxes.find((m) => m.kind === "personal" && m.ownerId === h.store.getState().me)!;
      expect(await pumpMail(deps(h, dev, r), e, b.id)).toBe("idle");
    }
    await tick();
    const conv = pc.mock.mailbox(box.address).messages.get(first.graph!.id)!.conversationId as string;
    const att = [{ name: "Plan-Team.pdf", content: "PDF-TEAM" }];
    const imid = "<antwort-team@extern.example>";
    const mine = pc.mock.receive(box.address, { subject: `AW: ${first.subject}`, from: first.from.email, to: [box.address], cc: [JANA], conversationId: conv, internetMessageId: imid, inReplyTo: first.internetMessageId, attachments: att });
    pc.mock.receive(JANA, { subject: `AW: ${first.subject}`, from: first.from.email, to: [box.address], cc: [JANA], internetMessageId: imid, inReplyTo: first.internetMessageId, attachments: att });
    for (const h of [pc, laptop, jana]) await h.pull();
    // alle drei gleichzeitig
    await Promise.all([pumpMail(deps(pc, "pc", runsPc), e, box.id), pumpMail(deps(laptop, "laptop", runsLap), e, box.id), pumpMail(deps(jana, "jana", runsJana), e, jana.store.getState().mailboxes.find((m) => m.kind === "personal" && m.ownerId === jana.store.getState().me)!.id)]);
    // Anhänge füllt der Abgleich nach (graph/anhaenge-fuellen.ts), dann gehen die Dateien in die Ablage
    for (const h of [pc, laptop, jana]) {
      await h.pull();
      await flushAll(h);
    }
    // genau ein Lauf auf den Geräten des Postfach-Inhabers (Marke), der Kollege legt nicht ab (mail-filer)
    expect([...runsPc, ...runsLap].map((id) => graphIdOf(runsPc.includes(id) ? pc : laptop, id))).toEqual([mine.id]);
    expect(copiesIn(pc, "Plan-Team")).toEqual(["Plan-Team.pdf"]);
    expect(pc.mock.violations).toEqual([]);
  }, 120_000);

  it("Zuordnen von Hand auf dem PC: Lauf mit Marke – der Laptop holt dieselbe Mail nicht noch einmal nach", async () => {
    __resetMarks();
    const online = (s: { fileRoots: { id: string }[] }) => new Set(s.fileRoots.map((r) => r.id));
    const pc = await harness({ onlineRoots: online, ...blobs() });
    const { box, project } = await setup(pc);
    const laptop = await harness({ mock: pc.mock, onlineRoots: online, ...blobs() });
    const e = entry("auto-hand");
    const runsLap: ID[] = [];
    await laptop.pull();
    expect(await pumpMail(deps(laptop, "laptop", runsLap), e, box.id)).toBe("idle");
    await tick();
    // neue Mail ohne Projekt; auf dem PC von Hand zugeordnet → Warteschlange (engine.ts) mit Marke
    const msg = pc.mock.receive(box.address, { subject: "Anfrage Teilung", from: "kunde@extern.example", attachments: [{ name: "Skizze.pdf", content: "SKIZZE" }] });
    await pc.pull();
    const local = pc.store.getState().mails.find((m) => m.graph?.id === msg.id)!;
    await pc.change((d) => assignConversation(d, local.conversationId, project.id));
    await flushAll(pc);
    const runsPc: ID[] = [];
    expect(await runQueuedMail(deps(pc, "pc", runsPc), e, local.id)).toBe("ran");
    expect(runsPc).toEqual([local.id]);
    await pc.pull();
    await flushAll(pc);
    await laptop.pull();
    expect(await pumpMail(deps(laptop, "laptop", runsLap), e, box.id)).toBe("idle");
    expect(runsLap).toEqual([]);
    await laptop.pull();
    await flushAll(laptop);
    expect(copiesIn(pc, "Skizze")).toEqual(["Skizze.pdf"]);
    // zweimal in der Warteschlange (z. B. Rückgängig und neu zugeordnet): kein zweiter Lauf
    expect(await runQueuedMail(deps(pc, "pc", runsPc), e, local.id)).toBe("finished");
    expect(runsPc).toHaveLength(1);
  }, 120_000);

  it("Zuordnung kommt erst mit dem nächsten Abgleich (Projektdaten, neue Outlook-Konversation): läuft dann genau einmal", async () => {
    __resetMarks();
    const h = await harness({});
    const { box, project } = await setup(h);
    const e = entry("auto-spaet");
    const runs: ID[] = [];
    expect(await pumpMail(deps(h, "pc", runs), e, box.id)).toBe("idle");
    await tick();
    const msg = h.mock.receive(box.address, { subject: "AW: Grenzpunkte", from: "kunde@extern.example", attachments: [{ name: "Grenze.pdf", content: "GRENZE" }] });
    // Nachholen sieht die Mail, bevor ihr Gespräch zugeordnet ist: kein Lauf, keine Marke
    expect(await pumpMail(deps(h, "pc", runs), e, box.id)).toBe("idle");
    expect(runs).toEqual([]);
    expect(cursorOf(h.store.getState(), e.def.id, box.id)!.late?.map((x) => x.id)).toEqual([msg.id]);
    // der Abgleich bringt die Zuordnung (z. B. aus mails.json eines Kollegen)
    await h.pull();
    h.store.applyExternal((d) => void (d.conversations[msg.conversationId as string] = project.id));
    expect(await pumpMail(deps(h, "pc", runs), e, box.id)).toBe("idle");
    expect(runs.map((id) => graphIdOf(h, id))).toEqual([msg.id]);
    expect(cursorOf(h.store.getState(), e.def.id, box.id)!.late ?? []).toEqual([]);
    expect(await pumpMail(deps(h, "pc", runs), e, box.id)).toBe("idle");
    expect(runs).toHaveLength(1);
  }, 90_000);
});
