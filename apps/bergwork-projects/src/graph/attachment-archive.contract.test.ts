// 0.1.14 (Florian im Bürotest): Die automatische Anhang-Ablage legte im Projektordner nur die Namen an, die Dateien
// hatten 0 KB. Ursache: Die Ablage schrieb den Knoten sofort, der Inhalt kommt aber erst danach aus Outlook
// (`fillAttachments`). Jetzt: erst Inhalt laden, dann schreiben; scheitert das Laden, wird nichts geschrieben; schon
// mit 0 Byte geschriebene Anhänge bekommen beim nächsten Abgleich den echten Inhalt.

import { describe, expect, it } from "vitest";
import type { FileNode, State } from "../domain/types";
import { seed } from "../domain/seed";
import { createFile } from "../domain/files";
import { localKey, planOps, type PlanContext } from "../platform/localfs";
import { harness } from "./testing";

/** Eingang mit Anhang in einer Konversation, die schon einem Projekt zugeordnet ist (Antwort → Projektordner) */
async function incomingWithAttachment(content: string | undefined) {
  const h = await harness();
  const s = h.store.getState();
  const address = h.sync.status().account!.email;
  const own = s.mailboxes.find((b) => b.kind === "personal" && b.ownerId === s.me)!.id;
  const bound = s.mails.find((m) => m.mailboxId === own && m.graph && s.conversations[m.conversationId] && m.direction === "in")!;
  const projectId = s.conversations[bound.conversationId]!;
  const msg = h.mock.receive(address, { subject: `AW: ${bound.subject}`, from: "kunde@extern.example", conversationId: bound.conversationId });
  msg.hasAttachments = true;
  msg._attachments.push({ id: "AAMkAD-att-plan", name: "Lageplan.pdf", contentType: "application/pdf", size: 5, isInline: false, _content: content });
  await h.pull();
  const mail = h.store.getState().mails.find((m) => m.graph?.id === msg.id)!;
  return { h, mail, projectId };
}

const archived = (s: State, mailId: string) => s.files.filter((f) => f.kind === "file" && f.sourceMailId === mailId && !f.trashedAt);

describe("Anhang-Ablage (echter Modus)", () => {
  it("legt den Anhang mit Inhalt ab (nicht leer)", async () => {
    const { h, mail, projectId } = await incomingWithAttachment(btoa("PDF-1"));
    expect(h.store.getState().conversations[mail.conversationId]).toBe(projectId);
    const files = archived(h.store.getState(), mail.id);
    expect(files.map((f) => f.name)).toEqual(["Lageplan.pdf"]);
    // Inhalt aus Outlook nachgeladen (Test-Ablage: Schlüssel trägt die Länge)
    expect(files[0]!.content).toEqual({ type: "blob", key: `blob-${btoa("PDF-1").length}` });
  });

  it("Inhalt nicht ladbar: Knoten bleibt ohne Inhalt, nichts geschrieben", async () => {
    const { h, mail } = await incomingWithAttachment(undefined);
    const files = archived(h.store.getState(), mail.id);
    expect(files.length).toBe(1);
    expect(files[0]!.content).toBeUndefined();
  });

  it("0-Byte-Datei aus 0.1.13 (Name + Quell-Mail passen) bekommt beim nächsten Abgleich den Inhalt", async () => {
    const { h, mail } = await incomingWithAttachment(btoa("PDF-2"));
    const f = archived(h.store.getState(), mail.id)[0]!;
    // Zustand wie nach 0.1.13: lokal mit 0 Byte geschrieben
    h.store.applyExternal((d) => {
      const x = d.files.find((y) => y.id === f.id)!;
      x.content = { type: "blob", key: localKey(x.id, 0, 1) };
      x.size = 0;
    });
    await h.pull();
    expect(archived(h.store.getState(), mail.id)[0]!.content).toEqual({ type: "blob", key: `blob-${btoa("PDF-2").length}` });
  });
});

describe("Lokale Ablage schreibt keine leeren Mailanhänge", () => {
  const ROOT = "root:test";
  const ctx: PlanContext = { roots: new Map([[ROOT, "/r"]]), sep: "/", trashed: new Map(), source: "mutate" };
  const base = (): State => {
    const s = seed();
    s.fileRoots = [{ id: ROOT, kind: "company", label: "Test" }];
    s.files = [];
    return s;
  };
  const step = (s: State, fn: (d: State) => void) => {
    const d = structuredClone(s);
    fn(d);
    return d;
  };

  it("ohne Inhalt: kein Schreiben; mit nachgeladenem Inhalt: Datei wird geschrieben", () => {
    const a = base();
    let node!: FileNode;
    const b = step(a, (d) => {
      node = createFile(d, { rootId: ROOT, parentId: null, name: "Lageplan.pdf", content: { type: "text", text: "" } });
      node.content = undefined;
      node.sourceMailId = "m-1";
    });
    expect(planOps(a, b, ctx).ops).toEqual([]);
    const c = step(b, (d) => void (d.files.find((f) => f.id === node.id)!.content = { type: "blob", key: "blob-7" }));
    expect(planOps(b, c, ctx).ops.map((o) => o.op)).toEqual(["write"]);
  });
});
