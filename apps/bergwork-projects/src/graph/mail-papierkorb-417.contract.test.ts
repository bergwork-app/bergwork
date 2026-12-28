import { describe, expect, it } from "vitest";
import { purgeMails, trashMails } from "../domain/mail-actions";
import { harness } from "./testing";

async function papierkorb(geteilt = false, anzahl = 1) {
  const h = await harness();
  const s = h.store.getState();
  const adresse = geteilt ? s.mailboxes.find((b) => b.id === s.company.sharedMailboxId)!.address : h.sync.status().account!.email;
  const box = h.mock.mailbox(adresse);
  const ids = Array.from({ length: anzahl }, (_, i) => h.mock.receive(adresse, { subject: `Wolkenpost ${i}`, from: "post@wolke.example" }).id as string);
  await h.pull();
  const lokal = h.store.getState().mails.filter((m) => ids.includes(m.graph?.id ?? "")).map((m) => m.id);
  expect(lokal).toHaveLength(anzahl);
  await h.change((d) => trashMails(d, lokal));
  const trash = h.mock.folder(adresse, "deleteditems").id;
  expect(ids.every((id) => box.messages.get(id)?.parentFolderId === trash)).toBe(true);
  h.mock.clearRequests();
  const leeren = () => h.change((d) => purgeMails(d, lokal));
  const geloescht = () => h.mock.requests.filter((r) => r.path.endsWith("/permanentDelete"));
  const id = ids[0]!;
  const verschieben = (ordner: string) => {
    box.messages.get(id)!.parentFolderId = ordner;
    box.log.push({ seq: h.mock.tenant.seq++, folder: trash, id, type: "remove" });
    box.log.push({ seq: h.mock.tenant.seq++, folder: ordner, id, type: "upsert" });
  };
  return { h, id, box, leeren, geloescht, trash, verschieben, inbox: h.mock.folder(adresse, "inbox").id };
}

describe("Papierkorb leeren mit unveränderlichen Kennungen (#417)", () => {
  it.each([false, true])("auf einem anderen Gerät wiederhergestellt – bleibt und erscheint beim Abgleich (geteilt %s)", async (geteilt) => {
    const { h, id, box, leeren, geloescht, verschieben, inbox } = await papierkorb(geteilt);
    verschieben(inbox);
    await leeren();
    expect(geloescht()).toHaveLength(0);
    expect(box.messages.get(id)?.parentFolderId).toBe(inbox);
    expect(h.sync.queue.size).toBe(0);
    await h.pull();
    expect(h.store.getState().mails.find((m) => m.graph?.id === id)?.folderId).toMatch(/:inbox$/);
  });

  it("auch bei einer Wiederherstellung zwischen Prüfung und Löschen bleibt die Mail", async () => {
    const { h, id, box, leeren, verschieben, inbox } = await papierkorb();
    h.mock.inject({ method: "POST", path: /permanentDelete$/, status: 500, when: () => (verschieben(inbox), false) });
    await leeren();
    expect(box.messages.get(id)?.parentFolderId).toBe(inbox);
  });

  it("unlesbare Elternkette bleibt offen, verschobener Unterordner schützt die Mail beim nächsten Versuch", async () => {
    const { h, id, box, leeren, geloescht, verschieben, trash, inbox } = await papierkorb();
    verschieben("wolkenfach");
    await leeren();
    expect(geloescht()).toHaveLength(0);
    expect(h.sync.queue.ops.some((o) => o.kind === "mail.delete")).toBe(true);
    box.folders.set("wolkenfach", { id: "wolkenfach", parentFolderId: inbox, displayName: "Wolken" });
    for (const o of h.sync.queue.ops) o.nextAt = 0;
    await h.sync.flush();
    expect(h.sync.queue.size).toBe(0);
    expect(box.messages.get(id)?.parentFolderId).not.toBe(trash);
    expect(geloescht()).toHaveLength(0);
  });

  it("im gemeinsamen Postfach auch tief im Papierkorb, mit dem geprüften Ordner im Aufruf", async () => {
    const { box, id, leeren, geloescht, verschieben, trash } = await papierkorb(true);
    box.folders.set("wolkenfach", { id: "wolkenfach", parentFolderId: trash, displayName: "Wolken" });
    box.folders.set("regen", { id: "regen", parentFolderId: "wolkenfach", displayName: "Regen" });
    verschieben("regen");
    await leeren();
    expect(geloescht()[0]?.path).toMatch(/^\/users\/[^/]+\/mailFolders\/regen\/messages\//);
    expect(box.messages.has(id)).toBe(false);
  });

  it("bündelt die Prüfung vieler Mails und überspringt nur die gerettete", async () => {
    const { h, box, id, leeren, geloescht, verschieben, inbox } = await papierkorb(false, 26);
    verschieben(inbox);
    await leeren();
    expect(h.mock.requests.filter((r) => r.path === "/$batch")).toHaveLength(2);
    expect(geloescht()).toHaveLength(25);
    expect(box.messages.has(id)).toBe(true);
    expect(h.sync.queue.size).toBe(0);
  });
});
