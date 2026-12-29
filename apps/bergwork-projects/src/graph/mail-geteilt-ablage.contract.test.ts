// Rückmeldung 24.11.2026 (0.1.23): eine Mail aus dem freigegebenen Postfach info@ einem Projekt zugeordnet. Outlook zeigte sie
// im eigenen Postfach nirgends (sie lag in info@ › Projekte › <Projekt>), die .eml fehlte im Projektordner, ein Anhang
// war da, und das Protokoll schwieg. Vertragstest mit zwei Konten am selben Mock (Martin ordnet zu, Florian sieht info@):
// Mail aus info@ zuordnen → .eml und alle Anhänge im Projektordner, Mail in Outlook an nachvollziehbarer Stelle.

import { describe, expect, it } from "vitest";
import type { State } from "../domain/types";
import { assignConversation, ensureProjectFolder } from "../domain/mail";
import { backToInbox, mailOrt, retryProjectMove } from "../domain/mail-ort";
import { contextMailboxes, listConversations, sendMail } from "../domain/mail-actions";
import { nameFor } from "../domain/naming";

const mailOrtName = (s: State, projectId: string) => nameFor(s, "outlook", s.projects.find((p) => p.id === projectId)!);
import { handleRest } from "../features/api/rest";
import type { OpContext } from "../features/api/ops";
import { harness, type Harness } from "./testing";

function ctxOf(h: Harness): OpContext {
  return {
    client: { id: "c1", name: "Test", scopes: ["read", "write"], confirm: "none" },
    state: () => h.store.getState(),
    mutate: (label, fn) => h.store.mutate(label, fn),
    confirm: async () => true,
    now: () => new Date(),
  };
}

const flushAll = async (h: Harness) => {
  for (let i = 0; i < 8 && h.sync.queue.size; i += 1) await h.sync.flush();
};
const filesOf = (s: State, mailId: string) => s.files.filter((f) => f.sourceMailId === mailId && f.kind === "file" && !f.trashedAt);

describe("Mail aus dem geteilten Postfach zuordnen (echter Modus)", () => {
  it("Martin ordnet zu → .eml und alle Anhänge im Projektordner, Mail in info@ › Projekte › <Projekt>", async () => {
    const blobs = new Map<string, string>();
    const martin = await harness({ storeBlob: async (data) => (blobs.set(`blob-${blobs.size + 1}`, data), `blob-${blobs.size}`) });
    await martin.pull();
    const s0 = martin.store.getState();
    const info = s0.mailboxes.find((b) => b.id === s0.company.sharedMailboxId)!;
    const msg = martin.mock.receive(info.address, { subject: "BV Testweg, Auffüllung", from: "bauherr@extern.example", to: [info.address] });
    msg.hasAttachments = true;
    msg._attachments = [
      { id: "AAMkAD-att-a", name: "Anzeige.pdf", contentType: "application/pdf", size: 12, isInline: false, _content: btoa("PDF Anzeige") },
      { id: "AAMkAD-att-b", name: "Lageplan.pdf", contentType: "application/pdf", size: 13, isInline: false, _content: btoa("PDF Lageplan") },
    ];
    await martin.pull();
    const mail = martin.store.getState().mails.find((m) => m.graph?.id === msg.id)!;
    expect(mail.mailboxId).toBe(info.id);
    expect(mail.attachments).toHaveLength(2);
    const project = martin.store.getState().projects.find((p) => !p.archived && p.graph?.extra?.folderId)!;

    // zuordnen wie im Mail-Reiter, dann die Automation „Mailanhänge ablegen“ mit „Mail selbst als .eml“
    await martin.change((d) => assignConversation(d, mail.conversationId, project.id));
    await flushAll(martin);
    const ctx = ctxOf(martin);
    const att = await handleRest(ctx, { method: "POST", path: `/api/v1/mails/${mail.id}/attachments/file`, query: "", headers: {}, body: "{}" });
    expect(att.status, att.body).toBe(200);
    const eml = await handleRest(ctx, { method: "POST", path: `/api/v1/mails/${mail.id}/eml/file`, query: "", headers: {}, body: "{}" });
    expect(eml.status, eml.body).toBe(200);
    expect(JSON.parse(eml.body).already, eml.body).toBeFalsy();
    await flushAll(martin);
    await martin.pull();
    await flushAll(martin);
    await martin.pull();

    const s = martin.store.getState();
    const mine = s.mails.find((m) => m.id === mail.id)!;
    const files = filesOf(s, mail.id);
    expect(files.map((f) => f.name).sort()).toEqual(expect.arrayContaining(["Anzeige.pdf", "Lageplan.pdf", expect.stringMatching(/\.eml$/)]));
    for (const f of files) expect(f.content, f.name).toBeTruthy();
    // .eml aus info@ geladen (nicht aus dem eigenen Postfach)
    expect(martin.mock.allRequests().some((r) => r.method === "GET" && decodeURIComponent(r.path).toLowerCase().includes(`/users/${info.address.toLowerCase()}/messages/`) && r.path.endsWith("/$value"))).toBe(true);
    // in Outlook: info@ › Projekte › <Projekt>
    const folder = s.mailFolders.find((f) => f.id === mine.folderId)!;
    const parent = s.mailFolders.find((f) => f.id === folder.parentId)!;
    expect(folder).toMatchObject({ mailboxId: info.id, kind: "project", projectId: project.id });
    expect(folder.graph?.id).toBeTruthy();
    expect(parent.kind).toBe("projects");
    const inOutlook = martin.mock.mailbox(info.address).messages.get(mine.graph!.id)!;
    expect(inOutlook.parentFolderId).toBe(folder.graph!.id);
    // kein Outlook-Ordner für gedachte Postfächer (`share:<Projekt>`)
    expect(s.mailFolders.filter((f) => f.mailboxId.startsWith("share:"))).toEqual([]);
    expect(martin.mock.violations).toEqual([]);
  });

  it("Projektordner in info@ nicht anlegbar → nicht verschoben, Grund an der Mail, „Erneut versuchen“ verschiebt", async () => {
    const h = await harness();
    await h.pull();
    const s0 = h.store.getState();
    const info = s0.mailboxes.find((b) => b.id === s0.company.sharedMailboxId)!;
    // Projekt ohne Outlook-Ordner in info@
    const project = s0.projects.find((p) => !p.archived && !s0.mailFolders.some((f) => f.mailboxId === info.id && f.projectId === p.id))!;
    const msg = h.mock.receive(info.address, { subject: "Anfrage ohne Ordner", from: "kunde@extern.example", to: [info.address] });
    await h.pull();
    const mail = h.store.getState().mails.find((m) => m.graph?.id === msg.id)!;
    h.mock.inject({ method: "POST", path: /\/mailFolders(\/[^/]+\/childFolders)?$/, status: 403, times: 1 });
    await h.change((d) => assignConversation(d, mail.conversationId, project.id));
    await flushAll(h);
    const s = h.store.getState();
    const m = s.mails.find((x) => x.id === mail.id)!;
    // nicht verschoben: in Outlook und in berg:work im Posteingang, Zuordnung bleibt, Grund an der Mail
    expect(h.mock.mailbox(info.address).messages.get(msg.id)!.parentFolderId).toBe([...h.mock.mailbox(info.address).folders.values()].find((f) => f._wellKnown === "inbox")!.id);
    expect(m.folderId).toBe(`${info.id}:inbox`);
    expect(s.conversations[mail.conversationId]).toBe(project.id);
    expect(m.moveBlocked?.folder).toContain(mailOrtName(s, project.id));
    const inboxIds = new Set(["inbox", s.mailFolders.find((f) => f.id === `${info.id}:inbox`)?.graph?.id]);
    expect(h.mock.allRequests().filter((r) => r.method === "POST" && r.path.endsWith("/move") && !inboxIds.has((r.body as { destinationId?: string })?.destinationId))).toEqual([]);
    expect(mailOrt(s, m)!.pfad.at(-1)).toBeTruthy();

    // Ordner wieder anlegbar: „Erneut versuchen“ legt ihn an und verschiebt
    await h.change((d) => void retryProjectMove(d, mail.id));
    await flushAll(h);
    const after = h.store.getState();
    const moved = after.mails.find((x) => x.id === mail.id)!;
    expect(moved.moveBlocked).toBeUndefined();
    const folder = after.mailFolders.find((f) => f.id === moved.folderId)!;
    expect(folder).toMatchObject({ mailboxId: info.id, kind: "project", projectId: project.id });
    expect(h.mock.mailbox(info.address).messages.get(moved.graph!.id)!.parentFolderId).toBe(folder.graph!.id);
    expect(mailOrt(after, moved)!.versteckt).toBe(true);

    // „Zurück in den Posteingang“: Zuordnung bleibt, in Outlook wieder im Posteingang
    await h.change((d) => void backToInbox(d, mail.id));
    await flushAll(h);
    const back = h.store.getState().mails.find((x) => x.id === mail.id)!;
    expect(back.folderId).toBe(`${info.id}:inbox`);
    expect(h.store.getState().conversations[mail.conversationId]).toBe(project.id);
    expect(h.mock.mailbox(info.address).messages.get(back.graph!.id)!.parentFolderId).toBe([...h.mock.mailbox(info.address).folders.values()].find((f) => f._wellKnown === "inbox")!.id);
  });

  it("geteilte Kopien (`share:<Projekt>`) bekommen keinen Outlook-Ordner; alte Aufträge dafür laufen still aus", async () => {
    const h = await harness();
    await h.pull();
    const project = h.store.getState().projects.find((p) => !p.archived)!;
    const box = `share:${project.id}`;
    // Stand wie bei Martin (0.1.23): Ordner im gedachten Postfach, Kopie darin
    await h.change((d) => {
      d.mailFolders.push({ id: `${box}:projects`, mailboxId: box, parentId: null, name: "Projekte", kind: "projects" });
      d.mailFolders.push({ id: `${box}:p:${project.id}`, mailboxId: box, parentId: `${box}:projects`, name: "X", kind: "project", projectId: project.id });
    });
    h.sync.queue.enqueue([{ key: `mailFolder.create:${box}:projects`, kind: "mailFolder.create", ref: `${box}:projects` }], Date.now());
    await flushAll(h);
    expect(h.store.getState().mailFolders.filter((f) => f.mailboxId.startsWith("share:"))).toEqual([]);
    expect(h.sync.queue.size).toBe(0);
    expect(ensureProjectFolder(h.store.getState(), box, project.id)).toBe(`${box}:inbox`);
  });

  for (const which of ["eigenes", "info@"] as const) {
    it(`neue Mail im Projekt aus ${which} gesendet → in Outlook „Gesendete Elemente“, im Projekt unter „Gesendet“, nicht im Postausgang`, async () => {
      const h = await harness();
      await h.pull();
      const s0 = h.store.getState();
      const box = which === "info@" ? s0.mailboxes.find((b) => b.id === s0.company.sharedMailboxId)! : s0.mailboxes.find((b) => b.kind === "personal" && b.ownerId === s0.me)!;
      const project = s0.projects.find((p) => !p.archived)!;
      let id = "";
      await h.change((d) => void (id = sendMail(d, { mailboxId: box.id, to: [{ name: "Bauherr", email: "bauherr@extern.example" }], cc: [], bcc: [], subject: `Angebot ${which}`, body: "Guten Tag,\n\nanbei.", attachments: [], projectId: project.id })));
      for (let i = 0; i < 4; i++) {
        await new Promise((r) => setTimeout(r, 20));
        await flushAll(h);
        await h.pull();
      }
      const s = h.store.getState();
      const sent = s.mails.filter((m) => m.subject === `Angebot ${which}` && !m.shared);
      // genau eine Nachricht (keine Doppel aus Entwurf + gesendeter Kopie), kein Entwurf, im Ordner „Gesendet“
      expect(sent.map((m) => ({ draft: !!m.isDraft, folder: s.mailFolders.find((f) => f.id === m.folderId)?.kind ?? m.folderId.split(":").pop() })), JSON.stringify(sent.map((m) => [m.folderId, m.isDraft, m.sendError, s.mailFolders.find((f) => f.id === m.folderId)?.kind]))).toEqual([{ draft: false, folder: "sent" }]);
      const m = sent[0]!;
      expect(m.mailboxId).toBe(box.id);
      expect(s.conversations[m.conversationId]).toBe(project.id);
      const boxes = contextMailboxes(s, { scope: "personal", projectId: project.id });
      expect(listConversations(s, boxes, "project:sent", project.id).some((c) => c.mails.some((x) => x.id === m.id))).toBe(true);
      // in Outlook: Gesendete Elemente des sendenden Postfachs, nichts im Postausgang/Entwürfe
      const mb = h.mock.mailbox(box.address);
      const folderOf = (wk: string) => [...mb.folders.values()].find((f) => f._wellKnown === wk)?.id;
      const inOutlook = [...mb.messages.values()].filter((x) => x.subject === `Angebot ${which}`);
      expect(inOutlook.map((x) => x.parentFolderId)).toEqual([folderOf("sentitems")]);
      expect(h.mock.violations).toEqual([]);
    });
  }
});
