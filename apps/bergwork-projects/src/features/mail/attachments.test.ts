// Mail #2 (Audit 0.1.8): Anhänge echter Mails kommen ohne Inhalt – beim Öffnen/Herunterladen aus Microsoft 365 nachladen,
// nie eine leere Datei speichern.

import { beforeAll, describe, expect, it, vi } from "vitest";
import "fake-indexeddb/auto";
import { harness, type Harness } from "../../graph/testing";

let h: Harness;
vi.mock("../../graph/boot", () => ({ graphSync: () => h.sync }));
vi.mock("../../store/store", async (orig) => {
  const real = await orig<typeof import("../../store/store")>();
  return { ...real, getState: () => h.store.getState(), applyExternal: (fn: Parameters<typeof real.applyExternal>[0]) => h.store.applyExternal(fn as never) };
});

const { loadAttachmentContent } = await import("./attachments");
const { getBlob } = await import("../../domain/blobs");
const { getTransfers, opensList, resetTransfers } = await import("../../platform/transfers");

beforeAll(async () => {
  // `…/attachments/{id}/$value` ist dokumentiert (Graph „Get attachment“, Rohinhalt), fehlt aber in den OpenAPI-Metadaten,
  // aus denen die Prüf-Teilmenge stammt – daher hier ohne Schemaprüfung (der Abgleich nutzt denselben Pfad, sync.ts)
  h = await harness({ validate: undefined });
});

describe("Anhang echter Mail nachladen", () => {
  it("lädt den Inhalt einmal aus Outlook und merkt ihn am Anhang", async () => {
    const address = h.sync.status().account!.email;
    const msg = h.mock.receive(address, { subject: "Pläne", from: "kunde@extern.example" });
    msg.hasAttachments = true;
    msg._attachments.push({ id: "AAMkAD-att-1", name: "plan.txt", contentType: "text/plain", size: 5, isInline: false, _content: btoa("hallo") });
    await h.pull();
    const mail = h.store.getState().mails.find((m) => m.graph?.id === msg.id)!;
    const att = mail.attachments[0]!;
    expect(att.content).toBeUndefined();
    const content = await loadAttachmentContent(att);
    expect(content?.type).toBe("blob");
    const blob = await getBlob((content as { key: string }).key);
    expect(await blob!.text()).toBe("hallo");
    expect(h.store.getState().mails.find((m) => m.id === mail.id)!.attachments[0]!.content).toEqual(content);
  });

  it("Laden für die Vorschau zählt still im Symbol, Herunterladen klappt die Übertragungsliste auf (Abnahme 0.1.15)", async () => {
    const address = h.sync.status().account!.email;
    const msg = h.mock.receive(address, { subject: "Vorschau", from: "kunde@extern.example" });
    msg.hasAttachments = true;
    msg._attachments.push({ id: "AAMkAD-att-2", name: "foto.txt", contentType: "text/plain", size: 3, isInline: false, _content: btoa("abc") });
    msg._attachments.push({ id: "AAMkAD-att-3", name: "plan.txt", contentType: "text/plain", size: 3, isInline: false, _content: btoa("xyz") });
    await h.pull();
    const [preview, download] = h.store.getState().mails.find((m) => m.graph?.id === msg.id)!.attachments;
    resetTransfers();
    expect(await loadAttachmentContent(preview!, { quiet: true })).toBeDefined();
    expect(getTransfers()[0]).toMatchObject({ name: "foto.txt", kind: "attachment", state: "done", quiet: true });
    expect(opensList(getTransfers()[0]!)).toBe(false);
    expect(await loadAttachmentContent(download!)).toBeDefined();
    expect(getTransfers()[0]).toMatchObject({ name: "plan.txt", state: "done" });
    expect(opensList(getTransfers()[0]!)).toBe(true);
  });

  it("ohne Outlook-ID kein Inhalt (statt leerer Datei)", async () => {
    expect(await loadAttachmentContent({ id: "att-x", mime: "text/plain" })).toBeUndefined();
  });
});

it("Projektteam ohne Originalpostfach lädt geteilten Anhang direkt als unveränderte Bytes", async () => {
 const { assignConversation }=await import("../../domain/mail");
 const { seed }=await import("../../domain/seed");
 const pub=await harness({validate:undefined});
 const other=seed().people.find(p=>p.email!==pub.sync.status().account!.email && p.id==="u-tobias")!.email;
 h=await harness({mock:pub.mock,user:other,validate:undefined});
 await pub.change(d=>{const p=d.projects.find(p=>p.id==="p-uferbogen")!;p.memberIds=[...new Set([...p.memberIds,d.me,h.store.getState().me])];});
 const address=pub.sync.status().account!.email;
 const msg=pub.mock.receive(address,{subject:"Anhang geteilt",from:"sender@example.org",internetMessageId:"<anhang-shared@example.org>"});
 const raw=["From: sender@example.org",`To: ${address}`,"Subject: Anhang geteilt","Message-ID: <anhang-shared@example.org>",'Content-Type: multipart/mixed; boundary="z"',"","--z","Content-Type: text/plain","","Original","--z",'Content-Type: application/octet-stream; name="plan.bin"','Content-Disposition: attachment; filename="plan.bin"',"Content-Transfer-Encoding: base64","","AP+A5A==","--z--", ""].join("\r\n");
 msg._mime=btoa(raw);msg.hasAttachments=true;msg._attachments.push({id:"att-shared",name:"plan.bin",contentType:"application/octet-stream",size:4,isInline:false,_content:"AP+A5A=="});
 await pub.pull();const original=pub.store.getState().mails.find(m=>m.graph?.id===msg.id)!;
 await pub.change(d=>assignConversation(d,original.conversationId,"p-uferbogen"));
 for(let i=0;i<8 && pub.sync.queue.size;i++) await pub.sync.flush();
 await h.pull();const copy=h.store.getState().mails.find(m=>m.shared && m.internetMessageId===original.internetMessageId)!;
 expect(copy).toBeTruthy(); const content=await loadAttachmentContent(copy.attachments[0]!);
 expect(content?.type).toBe("blob");
 const blob=await getBlob((content as {key:string}).key);
 expect([...new Uint8Array(await blob!.arrayBuffer())]).toEqual([0,255,128,228]);
});
