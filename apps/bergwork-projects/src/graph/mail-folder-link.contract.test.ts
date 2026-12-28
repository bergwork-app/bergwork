import { describe, expect, it } from "vitest";
import { harness } from "./testing";
import { linkOutlookFolder } from "../domain/mail";

// Audit Mail #10 (20.11.2026): vorhandene Outlook-Ordner unter „Projekte“ ohne erkanntes Projekt blieben ohne Projekt
describe("Outlook-Projektordner selbst zuordnen", () => {
  it("Zuordnung bindet die Mails, landet in der Projektdatei und hält über weitere Abgleiche", async () => {
    const h = await harness();
    const s0 = h.store.getState();
    const me = s0.people.find((p) => p.id === s0.me)!.email;
    const mb = h.mock.mailbox(me);
    const parent = [...mb.folders.values()].find((f) => /^projekte$/i.test(String(f.displayName)))!;
    const sample = [...mb.folders.values()].find((f) => f.parentFolderId === parent.id)!;
    mb.folders.set("fld-alt", { ...structuredClone(sample), id: "fld-alt", displayName: "Altakte Hofmann", parentFolderId: parent.id });
    const msg = [...mb.messages.values()][0]!;
    // eigene Nachricht (eigene Message-ID): sonst ist sie dieselbe Mail wie das Original und folgt dessen Zuordnung in den
// Projektdaten – seit #276 schreibt jeder sie dort hin, nicht nur Mitglieder
const copy = { ...structuredClone(msg), id: "msg-alt-1", parentFolderId: "fld-alt", conversationId: "conv-alt-1", subject: "Altakte Hofmann – Vermessung", internetMessageId: "<altakte-1@example.org>" };
    mb.messages.set(copy.id, copy);
    mb.log.push({ seq: h.mock.tenant.seq++, folder: "fld-alt", id: copy.id, type: "upsert" });
    await h.pull();
    let s = h.store.getState();
    const folder = s.mailFolders.find((f) => f.graph?.id === "fld-alt")!;
    expect(folder.kind).toBe("project");
    expect(folder.projectId).toBeUndefined();
    const mail = s.mails.find((m) => m.graph?.id === "msg-alt-1")!;
    expect(s.conversations[mail.conversationId]).toBeUndefined();

    h.mock.clearRequests();
    await h.change((d) => void linkOutlookFolder(d, folder.id, "p-sonnenhain"));
    s = h.store.getState();
    expect(s.conversations[mail.conversationId]).toBe("p-sonnenhain");
    expect(h.mock.requests.some((r) => r.method === "PUT" && /projekt\.json/.test(r.path))).toBe(true);
    await h.pull();
    await h.pull();
    s = h.store.getState();
    const after = s.mailFolders.find((f) => f.graph?.id === "fld-alt")!;
    expect(after.projectId).toBe("p-sonnenhain");
    expect(s.projects.find((p) => p.id === "p-sonnenhain")!.outlookFolderIds).toContain(after.id);
    expect(s.conversations[mail.conversationId]).toBe("p-sonnenhain");
  });
});
