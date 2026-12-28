// #319 (Windows-Abnahme U, 0.1.72): „Per Mail senden“ mit einer Projektdatei, die nur in OneDrive/SharePoint liegt
// (Ablage auf diesem Gerät nicht synchronisiert): Der Anhang trägt keinen Inhalt, nur die Datei in Microsoft 365. Vorher
// endete das Senden mit „Anhang … ist nicht mehr verfügbar“; jetzt holt `mail.send` die Bytes aus OneDrive und hängt
// sie an (über 3 MB per Upload-Sitzung).

import { describe, expect, it } from "vitest";
import type { FileNode } from "../domain/types";
import { sendMail } from "../domain/mail-actions";
import { nodeToAttachment } from "../features/mail/attachments";
import { harness } from "./testing";
import { onAppLog } from "../platform/applog";

const JANA = "jana.hoffmann@kerbler-vermessung.example";
type H = Awaited<ReturnType<typeof harness>>;

/** Projektdatei in Microsoft 365 (ohne Inhalt auf dem Gerät), in OneDrive durch `bytes` ersetzt */
async function onlineFile(h: H, bytes: number): Promise<FileNode> {
  const s = h.store.getState();
  const f = s.files.find((x) => x.kind === "file" && x.graph?.id && x.graph.extra?.driveId && !x.content && x.rootId.startsWith("root:"));
  if (!f) throw new Error(`keine Projektdatei in Microsoft 365 (${s.files.filter((x) => x.graph).length} mit graph)`);
  const d = h.mock.tenant.drives.get(f.graph!.extra!.driveId!)!;
  const item = d.items.get(f.graph!.id)!;
  let bin = "";
  for (let i = 0; i < bytes; i += 1) bin += String.fromCharCode((i * 7) & 0xff);
  item.content = btoa(bin);
  return { ...f, size: bytes };
}

describe("#319 Per Mail senden: Datei nur in OneDrive", () => {
  it("über 3 MB: Inhalt aus OneDrive geholt, per Upload-Sitzung angehängt, Mail geht raus", async () => {
    // Ablage auf diesem Gerät nicht synchronisiert: Projektdateien kommen direkt aus Microsoft 365 (wie `selfNotSynced`)
    const h = await harness({ validate: undefined, onlineRoots: (st) => new Set(st.fileRoots.filter((r) => r.kind === "project" && r.storage).map((r) => r.id)) });
    await h.pull();
    const f = await onlineFile(h, 10 * 1024 * 1024);
    const att = nodeToAttachment(f);
    const s = h.store.getState();
    const box = s.mailboxes.find((m) => m.kind === "personal" && m.ownerId === s.me)!;
    let id = "";
    await h.change((d) => void (id = sendMail(d, { mailboxId: box.id, to: [{ name: "Jana", email: JANA }], cc: [], bcc: [], subject: "Große Projektdatei", body: "anbei", attachments: [att] })));
    const m = h.store.getState().mails.find((x) => x.id === id)!;
    expect(m.sendError?.text).toBeUndefined();
    expect(h.mock.requests.filter((r) => r.method === "POST" && /\/send$/.test(r.path))).toHaveLength(1);
    const got = [...h.mock.mailbox(JANA).messages.values()].filter((x) => x.subject === "Große Projektdatei");
    expect(got).toHaveLength(1);
    expect(got[0]!._attachments).toHaveLength(1);
    expect(atob(got[0]!._attachments[0]._content).length).toBe(10 * 1024 * 1024);
  });

  it("Datei in OneDrive nicht lesbar: Mail mit Grund zurück in Entwürfe, im Protokoll „gescheitert“ statt „done“", async () => {
    const lines: string[] = [];
    const off = onAppLog((_l, text) => void (text.startsWith("[schreiben]") && lines.push(text)));
    const h = await harness({ validate: undefined, onlineRoots: (st) => new Set(st.fileRoots.filter((r) => r.kind === "project" && r.storage).map((r) => r.id)) });
    await h.pull();
    const f = await onlineFile(h, 4 * 1024 * 1024);
    // inzwischen in OneDrive gelöscht
    h.mock.tenant.drives.get(f.graph!.extra!.driveId!)!.items.delete(f.graph!.id);
    const s = h.store.getState();
    const box = s.mailboxes.find((m) => m.kind === "personal" && m.ownerId === s.me)!;
    let id = "";
    await h.change((d) => void (id = sendMail(d, { mailboxId: box.id, to: [{ name: "Jana", email: JANA }], cc: [], bcc: [], subject: "Weg", body: "anbei", attachments: [nodeToAttachment(f)] })));
    off();
    const m = h.store.getState().mails.find((x) => x.id === id)!;
    expect(m.isDraft).toBe(true);
    expect(m.sendError?.text).toMatch(/nicht mehr verfügbar/);
    expect(h.mock.requests.filter((r) => r.method === "POST" && /\/send$/.test(r.path))).toHaveLength(0);
    const send = lines.filter((l) => l.includes("mail.send"));
    expect(send.some((l) => / → gescheitert nach \d+ ms/.test(l)), lines.join("\n")).toBe(true);
    expect(send.some((l) => / → done/.test(l)), lines.join("\n")).toBe(false);
    expect(send.join("\n")).not.toContain(f.name);
  });
});
