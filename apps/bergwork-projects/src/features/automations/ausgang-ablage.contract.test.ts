// #195 (Rückmeldung 25.11.2026: dasselbe für den Ausgang bei gesendeten Mails) und #194
// (es klappt nur manchmal, und dann wird nur die .eml abgelegt, nicht die Anhänge) gegen den Graph-Mock:
// - jede gesendete Mail einer zugeordneten Konversation kommt über den Nachhol-Cursor „Gesendete Elemente“ an – aus
//   Outlook gesendet wie aus berg:work (dort ohne zweite Mail im Zustand), genau einmal (Marke), Anhänge im Ausgang;
// - Ursache #194: das Nachholen war schneller als der Abgleich und holte die Mail ohne Anhänge in den Zustand – die
//   Ablage legte 0 Anhänge ab und merkte die Mail als abgelegt, nur die .eml folgte. Jetzt kommt sie mit Anhängen.

import { describe, expect, it } from "vitest";
import type { FileNode, ID, State } from "../../domain/types";
import type { AutomationEntry } from "../../domain/automations";
import { assignConversation } from "../../domain/mail";
import { sendMail } from "../../domain/mail-actions";
import { cursorOf, sentLane } from "../../domain/automation-backlog";
import { adoptFetchedMail } from "../../graph/map";
import { ensurePersonalSetup } from "../../domain/personal-setup";
import { ATTACHMENTS_AUTOMATION } from "../../domain/workspace";
import { harness, type Harness } from "../../graph/testing";
import { handleRest } from "../api/rest";
import type { OpContext } from "../api/ops";
import { pumpMail, type CatchUpDeps } from "./catchup";
import { __resetMarks, listSent, mailboxBase, markProp } from "./marks";

function entry(id: string, since = new Date(Date.now() - 60_000).toISOString()): AutomationEntry {
  return { scope: "personal", def: { id, code: "", manifest: { name: "Ablage-Test", trigger: { event: "mail.assigned" } }, enabled: true, createdBy: "u", createdAt: since, updatedAt: since } };
}

function ctxOf(h: Harness): OpContext {
  return { client: { id: "c1", name: "Test", scopes: ["read", "write"], confirm: "none" }, state: () => h.store.getState(), mutate: (label, fn) => h.store.mutate(label, fn), confirm: async () => true, now: () => new Date() };
}

/** wie engine.ts `catchUpDeps`, der Lauf ist die Ablage der mitgelieferten Automation (Anhänge + .eml) */
function deps(h: Harness, runs: ID[]): CatchUpDeps {
  return {
    state: () => h.store.getState(),
    update: (fn) => h.store.applyExternal((d) => void fn(d)),
    transport: () => h.sync.transport,
    deviceId: "dev-a",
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
      const m = h.store.getState().mails.find((x) => x.id === mailId)!;
      if (!h.store.getState().conversations[m.conversationId]) return { id: "skipped", status: "skipped" };
      const ctx = ctxOf(h);
      const a = await handleRest(ctx, { method: "POST", path: `/api/v1/mails/${mailId}/attachments/file`, query: "", headers: {}, body: "{}" });
      const e = await handleRest(ctx, { method: "POST", path: `/api/v1/mails/${mailId}/eml/file`, query: "", headers: {}, body: "{}" });
      return { id: `run-${runs.length}`, status: a.status === 200 && e.status === 200 ? "ok" : "error" };
    },
  };
}

const pathOf = (s: State, f: FileNode): string[] => {
  const out: string[] = [];
  for (let p = f.parentId ? s.files.find((x) => x.id === f.parentId) : undefined; p; p = p.parentId ? s.files.find((x) => x.id === p!.parentId) : undefined) out.unshift(p.name);
  return out;
};
const filed = (h: Harness, mailId: ID) => h.store.getState().files.filter((f) => f.sourceMailId === mailId && f.kind === "file" && !f.trashedAt);
const flushAll = async (h: Harness) => {
  for (let i = 0; i < 8 && h.sync.queue.size; i += 1) await h.sync.flush();
};

/** Projekt mit Ablage und eine zugeordnete Konversation mit einer eingegangenen Mail */
async function setup() {
  __resetMarks();
  const h = await harness({});
  await h.pull();
  // wie im Büro: „Mailanhänge ablegen“ ist eingerichtet, der alte Weg (Ablage beim Abgleich) ruht
  h.store.applyExternal((d) => void (ensurePersonalSetup(d).automations = [{ ...entry("bergwork-auto").def, id: ATTACHMENTS_AUTOMATION, manifest: { id: ATTACHMENTS_AUTOMATION, name: "Mailanhänge ablegen", trigger: { event: "mail.assigned" } } }]));
  const s = h.store.getState();
  const box = s.mailboxes.find((m) => m.kind === "personal" && m.ownerId === s.me)!;
  const project = s.projects.find((p) => !p.archived && p.graph?.extra?.folderId && s.fileRoots.some((r) => r.id === `root:${p.id}`))!;
  const first = s.mails.find((m) => m.mailboxId === box.id && m.direction === "in" && !m.isDraft && !m.shared)!;
  await h.change((d) => assignConversation(d, first.conversationId, project.id));
  await flushAll(h);
  return { h, box, project, conversationId: first.conversationId };
}

describe("Ablage gesendeter Mails über „Gesendete Elemente“ (#195)", () => {
  it("in Outlook gesendete Antwort in einer zugeordneten Konversation → Anhang und .eml im Ausgang, genau einmal", async () => {
    const { h, box, conversationId } = await setup();
    const e = entry("auto-ausgang");
    const msg = h.mock.sent(box.address, { subject: "AW: Plan", to: ["bauherr@extern.example"], conversationId, attachments: [{ name: "Plan-Rev2.pdf", content: "PDF" }] });
    // noch kein Abgleich: das Nachholen kennt die Mail vor dem Delta
    const runs: ID[] = [];
    expect(await pumpMail(deps(h, runs), e, sentLane(box.id))).toBe("idle");
    expect(runs).toHaveLength(1);
    const mail = h.store.getState().mails.find((m) => m.graph?.id === msg.id)!;
    expect(mail.direction).toBe("out");
    const files = filed(h, mail.id);
    expect(files.map((f) => f.name)).toEqual(expect.arrayContaining(["Plan-Rev2.pdf", expect.stringMatching(/\.eml$/)]));
    for (const f of files) expect(pathOf(h.store.getState(), f).some((n) => /Ausgang/i.test(n)), pathOf(h.store.getState(), f).join("/")).toBe(true);
    // Marke in Microsoft 365, zweiter Durchgang und Abgleich ändern nichts
    const prop = markProp(e.def.id).toLowerCase();
    expect((h.mock.mailbox(box.address).messages.get(msg.id)!.singleValueExtendedProperties as { id: string; value: string }[]).some((p) => p.id.toLowerCase() === prop && p.value.startsWith("done:"))).toBe(true);
    await h.pull();
    expect(await pumpMail(deps(h, runs), e, sentLane(box.id))).toBe("idle");
    expect(runs).toHaveLength(1);
    expect(filed(h, mail.id)).toHaveLength(files.length);
    // eigener Cursor je Spur, der Eingang bleibt unberührt
    expect(cursorOf(h.store.getState(), e.def.id, sentLane(box.id))).toBeTruthy();
    expect(cursorOf(h.store.getState(), e.def.id, box.id)).toBeUndefined();
    expect(h.mock.violations).toEqual([]);
  }, 60_000);

  it("in berg:work gesendet: dieselbe Mail im Zustand (über die Bergwork-ID), keine zweite", async () => {
    const { h, box, conversationId } = await setup();
    const s = h.store.getState();
    const prev = s.mails.find((m) => m.conversationId === conversationId)!;
    let id = "";
    await h.change((d) => void (id = sendMail(d, { mailboxId: box.id, to: [prev.from], cc: [], bcc: [], subject: `AW: ${prev.subject}`, body: "Anbei", attachments: [{ id: "att-x", name: "Lageplan.pdf", mime: "application/pdf", size: 3, content: { type: "text", text: "PDF" } }], conversationId, inReplyTo: prev.id })));
    await flushAll(h);
    const runs: ID[] = [];
    expect(await pumpMail(deps(h, runs), entry("auto-bw"), sentLane(box.id))).toBe("idle");
    expect(runs).toEqual([id]);
    expect(h.store.getState().mails.filter((m) => m.subject === `AW: ${prev.subject}` && m.direction === "out" && !m.shared)).toHaveLength(1);
    expect(filed(h, id).map((f) => f.name)).toEqual(expect.arrayContaining(["Lageplan.pdf"]));
    await h.pull();
    expect(h.store.getState().mails.filter((m) => m.subject === `AW: ${prev.subject}` && m.direction === "out" && !m.shared)).toHaveLength(1);
  }, 60_000);

  it("gesendete Mails ohne Projekt: keine Arbeit, kein Lawinenschutz (#241); 51 im Projekt-Gespräch: Lawinenschutz", async () => {
    const { h, box, conversationId } = await setup();
    for (let i = 0; i < 51; i++) h.mock.sent(box.address, { subject: `Rundmail ${i}`, to: ["x@extern.example"] });
    const runs: ID[] = [];
    // bis 0.1.43 „wartet“ – danach lief still gar nichts mehr (Feldfehler #241)
    expect(await pumpMail(deps(h, runs), entry("auto-viele"), sentLane(box.id))).toBe("idle");
    expect(runs).toEqual([]);
    expect(cursorOf(h.store.getState(), "auto-viele", sentLane(box.id))!.preview).toBeUndefined();
    const conv = h.mock.mailbox(box.address).messages.get(h.store.getState().mails.find((m) => m.conversationId === conversationId && m.graph)!.graph!.id)!.conversationId as string;
    for (let i = 0; i < 51; i++) h.mock.sent(box.address, { subject: `AW ${i}`, to: ["x@extern.example"], conversationId: conv });
    expect(await pumpMail(deps(h, runs), entry("auto-viele"), sentLane(box.id))).toBe("waiting");
    expect(runs).toEqual([]);
    expect(cursorOf(h.store.getState(), "auto-viele", sentLane(box.id))!.preview!.count).toBe(51);
  }, 60_000);

  // #348: im freigegebenen Postfach (`/users/<Adresse>/mailFolders/sentitems/messages`) lehnte der Mock die Anfrage mit
  // 400 ab (Pfad fehlte in der Teilmenge) – der Überblick zeigte dauerhaft „Microsoft 365 meldet Fehler · Mail“
  it("„Gesendete Elemente“ des freigegebenen Postfachs: gesendete Mails ab Start, keine Verletzung der Graph-Beschreibung (#348)", async () => {
    const { h } = await setup();
    const info = h.store.getState().mailboxes.find((m) => m.kind === "shared")!;
    const since = new Date(Date.now() - 60_000).toISOString();
    const a = h.mock.sent(info.address, { subject: "Angebot Los 4", to: ["kunde@extern.example"] });
    const b = h.mock.sent(info.address, { subject: "Rückfrage Los 4", to: ["kunde@extern.example"] });
    const page = await listSent(h.sync.transport, mailboxBase(info.address, false), since, "auto-info");
    expect(page.items.map((m) => [m.id, m.subject])).toEqual([
      [a.id, "Angebot Los 4"],
      [b.id, "Rückfrage Los 4"],
    ]);
    const runs: ID[] = [];
    expect(await pumpMail(deps(h, runs), entry("auto-info"), sentLane(info.id))).toBe("idle");
    expect(cursorOf(h.store.getState(), "auto-info", sentLane(info.id))!.error).toBeUndefined();
    expect(h.mock.violations).toEqual([]);
  }, 60_000);
});

describe("Ursache #194: nur die .eml, nicht die Anhänge", () => {
  it("Nachholen schneller als der Abgleich: die Mail kommt mit ihren Anhängen, beide werden abgelegt", async () => {
    const { h, box, conversationId } = await setup();
    const msg = h.mock.receive(box.address, { subject: "Vermessung Los 3", from: "kunde@extern.example", conversationId });
    msg._attachments.push({ id: "AAMkAD-att-los3", name: "Los3.pdf", contentType: "application/pdf", size: 3, isInline: false, _content: btoa("PDF") });
    msg.hasAttachments = true;
    const runs: ID[] = [];
    expect(await pumpMail(deps(h, runs), entry("auto-anh"), box.id)).toBe("idle");
    const mail = h.store.getState().mails.find((m) => m.graph?.id === msg.id)!;
    expect(mail.attachments.map((a) => a.name)).toEqual(["Los3.pdf"]);
    expect(filed(h, mail.id).map((f) => f.name)).toEqual(expect.arrayContaining(["Los3.pdf", expect.stringMatching(/\.eml$/)]));
  }, 60_000);

  it("bekannte Mail ohne Anhangsliste (Abgleich las sie nicht): vor der Ablage nachgelesen", async () => {
    const { h, box, conversationId } = await setup();
    const msg = h.mock.receive(box.address, { subject: "Bestand", from: "kunde@extern.example", conversationId });
    msg._attachments.push({ id: "AAMkAD-att-bestand", name: "Bestand.dwg", contentType: "application/acad", size: 3, isInline: false, _content: btoa("DWG") });
    msg.hasAttachments = true;
    await h.pull();
    h.store.applyExternal((d) => void (d.mails.find((m) => m.graph?.id === msg.id)!.attachments = []));
    const runs: ID[] = [];
    expect(await pumpMail(deps(h, runs), entry("auto-bekannt"), box.id)).toBe("idle");
    const mail = h.store.getState().mails.find((m) => m.graph?.id === msg.id)!;
    expect(filed(h, mail.id).map((f) => f.name)).toContain("Bestand.dwg");
  }, 60_000);
});
