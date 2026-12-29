// Rückmeldung 22.11.2026: die Automation „Mailanhänge ablegen“ legt auf Wunsch die Mail selbst mit ab. Echter Modus: die
// Operation mail_file_eml legt den Knoten ohne Inhalt an, der Abgleich holt das Original aus Outlook
// (`GET /me/messages/{id}/$value`, Pfad laut Graph-API-Beschreibung) und legt die Bytes unverändert als Blob ab –
// auch 8bit-Teile in windows-1252 (domain/stored-content.ts, Windows-Nachweis 21.11.). Bis dahin wird nichts geschrieben.

import { describe, expect, it } from "vitest";
import type { State } from "../domain/types";
import { handleRest } from "../features/api/rest";
import type { OpContext } from "../features/api/ops";
import { harness, type Harness } from "./testing";

/** Original wie aus Exchange: Header, Leerzeile, Körper in windows-1252 („Grüße“ mit 0xFC/0xDF), CRLF */
const ORIGINAL = Uint8Array.from([
  ...new TextEncoder().encode("From: kunde@extern.example\r\nSubject: Lageplan\r\nMIME-Version: 1.0\r\nContent-Type: text/plain; charset=windows-1252\r\nContent-Transfer-Encoding: 8bit\r\n\r\nGr"),
  0xfc,
  0xdf,
  0x65,
  0x0d,
  0x0a,
]);
const b64 = (bytes: Uint8Array) => btoa(String.fromCharCode(...bytes));
const bytesOf = (s: string) => Uint8Array.from(atob(s), (c) => c.charCodeAt(0));

async function incoming() {
  const blobs = new Map<string, { b64: string; mime: string }>();
  const h = await harness({ storeBlob: async (data, mime) => (blobs.set(`blob-${blobs.size + 1}`, { b64: data, mime }), `blob-${blobs.size}`) });
  const s = h.store.getState();
  const address = h.sync.status().account!.email;
  const own = s.mailboxes.find((b) => b.kind === "personal" && b.ownerId === s.me)!.id;
  const bound = s.mails.find((m) => m.mailboxId === own && m.graph && s.conversations[m.conversationId] && m.direction === "in")!;
  const projectId = s.conversations[bound.conversationId]!;
  const msg = h.mock.receive(address, { subject: `AW: ${bound.subject}`, from: "kunde@extern.example", conversationId: bound.conversationId });
  msg._mime = b64(ORIGINAL);
  await h.pull();
  const mail = h.store.getState().mails.find((m) => m.graph?.id === msg.id)!;
  return { h, mail, projectId, blobs, msgId: msg.id as string };
}

function ctxOf(h: Harness): OpContext {
  return {
    client: { id: "c1", name: "Test", scopes: ["read", "write"], confirm: "none" },
    state: () => h.store.getState(),
    mutate: (label, fn) => h.store.mutate(label, fn),
    confirm: async () => true,
    now: () => new Date(),
  };
}

const copyOf = (s: State, mailId: string) => s.files.filter((f) => f.mailCopy && f.sourceMailId === mailId);

describe("Mail als .eml ablegen (echter Modus)", () => {
  it("Original-MIME aus Outlook, Bytes unverändert als Blob, im Ordner der Anhänge", async () => {
    const { h, mail, projectId, blobs, msgId } = await incoming();
    expect(h.store.getState().conversations[mail.conversationId]).toBe(projectId);
    const r = await handleRest(ctxOf(h), { method: "POST", path: `/api/v1/mails/${mail.id}/eml/file`, query: "", headers: {}, body: "{}" });
    expect(r.status, r.body).toBe(200);
    const [node] = copyOf(h.store.getState(), mail.id);
    expect(node).toMatchObject({ mime: "message/rfc822", rootId: `root:${projectId}`, name: expect.stringMatching(/\.eml$/) });
    // noch ohne Inhalt: die Ablage schreibt nichts, bis das Original da ist
    expect(node!.content).toBeUndefined();

    await h.pull();
    const filled = copyOf(h.store.getState(), mail.id)[0]!;
    expect(filled.content?.type).toBe("blob");
    const stored = blobs.get((filled.content as { key: string }).key)!;
    expect(stored.mime).toBe("message/rfc822");
    expect([...bytesOf(stored.b64)]).toEqual([...ORIGINAL]);
    expect(filled.size).toBe(ORIGINAL.length);
    // Pfad wie in der Graph-API-Beschreibung (der Mock prüft jede Anfrage dagegen)
    expect(h.mock.allRequests().some((q) => q.method === "GET" && q.path.split("?")[0]!.endsWith(`/me/messages/${msgId}/$value`))).toBe(true);
    expect(h.mock.violations.filter((v) => v.includes("$value"))).toEqual([]);
  });

  it("Original nicht ladbar: Knoten bleibt ohne Inhalt, nächster Abgleich holt es", async () => {
    const { h, mail, msgId, blobs } = await incoming();
    await handleRest(ctxOf(h), { method: "POST", path: `/api/v1/mails/${mail.id}/eml/file`, query: "", headers: {}, body: "{}" });
    h.mock.inject({ method: "GET", path: new RegExp(`/messages/${msgId}/\\$value$`), status: 404, times: 1 });
    await h.pull();
    expect(copyOf(h.store.getState(), mail.id)[0]!.content).toBeUndefined();
    await h.pull();
    const node = copyOf(h.store.getState(), mail.id)[0]!;
    expect(node.content?.type).toBe("blob");
    expect([...bytesOf(blobs.get((node.content as { key: string }).key)!.b64)]).toEqual([...ORIGINAL]);
  });
});
