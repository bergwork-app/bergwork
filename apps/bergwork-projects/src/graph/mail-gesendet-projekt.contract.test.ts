// Rückmeldung 24.11.2026: eine gesendete Mail, ins Projekt gezogen, legt ihren Anhang im Eingang statt im Ausgang ab
// und fehlt unter „Gesendet“. Martin schreibt in Outlook
// „als info@“ aus dem eigenen Postfach: die Mail liegt in SEINEN „Gesendeten Elementen“ mit Absender info@ und galt als
// eingehend. Vertragstest: gesendete Mail aus eigenem und aus geteiltem Postfach zuordnen → Anhänge und .eml im
// Ausgang, im Projekt unter „Gesendet“, in Outlook bleibt sie in „Gesendete Elemente“.

import { describe, expect, it } from "vitest";
import type { FileNode, State } from "../domain/types";
import { assignConversation } from "../domain/mail";
import { contextMailboxes, listConversations } from "../domain/mail-actions";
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
/** Ordnerpfad einer Datei im Projekt (Namen von oben nach unten) */
const pathOf = (s: State, f: FileNode): string[] => {
  const out: string[] = [];
  for (let p = f.parentId ? s.files.find((x) => x.id === f.parentId) : undefined; p; p = p.parentId ? s.files.find((x) => x.id === p!.parentId) : undefined) out.unshift(p.name);
  return out;
};

type Fall = { name: string; box: "eigenes" | "info@"; from: "eigenes" | "info@"; folder?: string };
const FAELLE: Fall[] = [
  { name: "eigenes Postfach, „Senden als info@“ (Martin)", box: "eigenes", from: "info@" },
  { name: "eigenes Postfach, eigene Adresse", box: "eigenes", from: "eigenes" },
  { name: "geteiltes Postfach info@", box: "info@", from: "info@" },
  // Stand 0.1.23: schon aus „Gesendete Elemente“ in einen Ordner verschoben (hier: Archiv)
  { name: "eigenes Postfach, „Senden als info@“, schon verschoben", box: "eigenes", from: "info@", folder: "archive" },
];

describe("Gesendete Mail einem Projekt zuordnen (echter Modus)", () => {
  for (const fall of FAELLE) {
    it(`${fall.name} → Anhang und .eml im Ausgang, im Projekt unter „Gesendet“`, async () => {
      const blobs = new Map<string, string>();
      const h = await harness({ storeBlob: async (data) => (blobs.set(`blob-${blobs.size + 1}`, data), `blob-${blobs.size}`) });
      await h.pull();
      const s0 = h.store.getState();
      const me = h.sync.status().account!.email;
      const info = s0.mailboxes.find((b) => b.id === s0.company.sharedMailboxId)!.address;
      const boxAddress = fall.box === "info@" ? info : me;
      const subject = `Angebot ${fall.name}`;
      const msg = h.mock.sent(boxAddress, { subject, from: fall.from === "info@" ? info : me, to: ["bauherr@extern.example"], folder: fall.folder, attachments: [{ name: "Angebot.pdf", content: "PDF Angebot" }] });
      await h.pull();
      const mail = h.store.getState().mails.find((m) => m.graph?.id === msg.id)!;
      expect(mail.direction).toBe("out");
      const project = h.store.getState().projects.find((p) => !p.archived && p.graph?.extra?.folderId)!;

      // ins Projekt gezogen (Zuordnen), dann die Automation „Mailanhänge ablegen“ mit .eml
      await h.change((d) => assignConversation(d, mail.conversationId, project.id));
      await flushAll(h);
      const ctx = ctxOf(h);
      const att = await handleRest(ctx, { method: "POST", path: `/api/v1/mails/${mail.id}/attachments/file`, query: "", headers: {}, body: "{}" });
      expect(att.status, att.body).toBe(200);
      const eml = await handleRest(ctx, { method: "POST", path: `/api/v1/mails/${mail.id}/eml/file`, query: "", headers: {}, body: "{}" });
      expect(eml.status, eml.body).toBe(200);
      await flushAll(h);
      await h.pull();
      await flushAll(h);

      const s = h.store.getState();
      const files = s.files.filter((f) => f.sourceMailId === mail.id && f.kind === "file" && !f.trashedAt);
      expect(files.map((f) => f.name)).toHaveLength(2);
      expect(files.map((f) => f.name)).toEqual(expect.arrayContaining(["Angebot.pdf", expect.stringMatching(/\.eml$/)]));
      for (const f of files) {
        const path = pathOf(s, f);
        expect(path.some((n) => /Ausgang/i.test(n)), `${f.name}: ${path.join(" / ")}`).toBe(true);
        expect(path.some((n) => /Eingang/i.test(n)), `${f.name}: ${path.join(" / ")}`).toBe(false);
        expect(f.content, f.name).toBeTruthy();
      }
      // im Projekt unter „Gesendet“, nicht unter „Eingang“
      const boxes = contextMailboxes(s, { scope: "personal", projectId: project.id });
      const has = (folder: string) => listConversations(s, boxes, folder, project.id).some((c) => c.mails.some((m) => m.id === mail.id));
      expect(has("project:sent")).toBe(true);
      expect(has("project:inbox")).toBe(false);
      // in Outlook nicht verschoben (gesendete Mails bleiben, wo sie sind)
      const mb = h.mock.mailbox(boxAddress);
      const folderId = [...mb.folders.values()].find((f) => f._wellKnown === (fall.folder ?? "sentitems"))!.id;
      expect([...mb.messages.values()].find((x) => x.subject === subject)!.parentFolderId).toBe(folderId);
      expect(h.mock.violations).toEqual([]);
    });
  }

  it("Weiterleitung eines Kollegen aus info@ an mich (Posteingang) bleibt eingehend", async () => {
    const h = await harness();
    await h.pull();
    const s0 = h.store.getState();
    const me = h.sync.status().account!.email;
    const info = s0.mailboxes.find((b) => b.id === s0.company.sharedMailboxId)!.address;
    const fw = h.mock.receive(me, { subject: "WG: Anfrage", from: info });
    const rund = h.mock.receive(me, { subject: "Rundmail an alle", from: info, to: ["alle@firma.example"] });
    await h.pull();
    const s = h.store.getState();
    expect(s.mails.find((m) => m.graph?.id === fw.id)!.direction).toBe("in");
    expect(s.mails.find((m) => m.graph?.id === rund.id)!.direction).toBe("in");
  });
});
