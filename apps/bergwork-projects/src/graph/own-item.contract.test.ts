// Zählregel Mail-Konversationen, Schritte 4–5 (~/Workspace/projects-audit-befunde/zaehlregel-konversationen.md):
// Weiterleitung mit neuem Auftrag einer Kollegin/eines Kollegen = eigener offener Punkt; Leser-Wahl „Mit Konversation
// zusammenführen“/„Als eigenen Punkt behandeln“ je Nachricht, in Outlook gespeichert, gilt auf allen Geräten.

import { describe, expect, it } from "vitest";
import { harness } from "./testing";
import { unsortedMailCount } from "../domain/intake";
import { derivedOwnItem, isOwnItem, openMailCount } from "../domain/selectors";
import { listConversations } from "../domain/mail-actions";
import { MAIL_PROPS_VERSION, PROP_ITEM, propOf } from "./util";
import type { State } from "../domain/types";

const ownBox = (s: State) => s.mailboxes.find((b) => b.kind === "personal" && b.ownerId === s.me)!.id;
const ago = (min: number) => new Date(Date.now() - min * 60_000).toISOString();

describe("Zählregel: eigener Punkt (echter Modus)", () => {
  it("Weiterleitung eines Kollegen an mich ohne frühere Beteiligung = eigener Punkt; sonst zählt die Konversation einmal", async () => {
    const h = await harness();
    const address = h.sync.status().account!.email;
    await h.pull();
    const s0 = h.store.getState();
    const colleague = s0.people.find((p) => p.id !== s0.me && p.email)!;
    expect(colleague).toBeTruthy();

    // Neuer Auftrag: Kollege leitet eine Kundenmail an mich weiter, ich war nicht beteiligt
    const fw = h.mock.receive(address, { subject: "WG: Anfrage Grenzvermessung", from: colleague.email, conversationId: "AAQkAD-conv-auftrag" });
    // Gleiche Konversation, an der ich schon beteiligt war: Original vom Kunden an mich, dann Weiterleitung
    const orig = h.mock.receive(address, { subject: "Rückfrage Lageplan", from: "kunde@extern.example", conversationId: "AAQkAD-conv-lageplan" });
    orig.receivedDateTime = ago(60);
    const fw2 = h.mock.receive(address, { subject: "WG: Rückfrage Lageplan", from: colleague.email, conversationId: "AAQkAD-conv-lageplan" });
    // Antwort (AW:) eines Kollegen ist nie ein eigener Punkt
    const re = h.mock.receive(address, { subject: "AW: Termin", from: colleague.email, conversationId: "AAQkAD-conv-termin" });
    await h.pull();

    const s = h.store.getState();
    const mail = (id: string) => s.mails.find((m) => m.graph?.id === id)!;
    expect(derivedOwnItem(s, mail(fw.id))).toBe(true);
    expect(derivedOwnItem(s, mail(fw2.id))).toBe(false);
    expect(derivedOwnItem(s, mail(re.id))).toBe(false);
    // Weiterleitung, auf der ich nur in Cc stehe: kein neuer Auftrag an mich
    expect(derivedOwnItem(s, { ...mail(fw.id), to: [], cc: [{ name: "", email: address }] })).toBe(false);

    const lageplan = s.mails.filter((m) => m.conversationId === "AAQkAD-conv-lageplan");
    expect(openMailCount(s, lageplan)).toBe(1);
    const box = ownBox(s);
    const row = listConversations(s, [box], `${box}:inbox`, null).find((c) => c.id === "AAQkAD-conv-lageplan")!;
    expect(row.open).toBe(1);
    expect(h.mock.violations).toEqual([]);
  });

  it("Leser-Wahl je Nachricht schlägt die Ableitung, wird in Outlook gespeichert und gilt auf dem zweiten Gerät", async () => {
    const a = await harness();
    const address = a.sync.status().account!.email;
    await a.pull();
    const colleague = a.store.getState().people.find((p) => p.id !== a.store.getState().me && p.email)!;
    const orig = a.mock.receive(address, { subject: "Angebot Absteckung", from: "kunde@extern.example", conversationId: "AAQkAD-conv-angebot" });
    orig.receivedDateTime = ago(120);
    const fw = a.mock.receive(address, { subject: "WG: Angebot Absteckung", from: colleague.email, conversationId: "AAQkAD-conv-angebot" });
    await a.pull();
    const box = ownBox(a.store.getState());
    const before = unsortedMailCount(a.store.getState(), box);

    // „Als eigenen Punkt behandeln“: Zahl steigt sofort um 1
    const id = a.store.getState().mails.find((m) => m.graph?.id === fw.id)!.id;
    a.store.mutate("Eigener Punkt", (d) => void (d.mails.find((m) => m.id === id)!.item = "own"));
    expect(isOwnItem(a.store.getState(), a.store.getState().mails.find((m) => m.id === id)!)).toBe(true);
    expect(unsortedMailCount(a.store.getState(), box)).toBe(before + 1);
    await a.sync.flush();
    expect(propOf(a.mock.mailbox(address).messages.get(fw.id)!, PROP_ITEM)).toBe("own");
    await a.pull();
    expect(unsortedMailCount(a.store.getState(), box)).toBe(before + 1);

    // Zweites Gerät (gleiches Konto, eigener Zustand): liest die Wahl aus Outlook
    const b = await harness({ mock: a.mock });
    const sb = b.store.getState();
    expect(sb.mails.find((m) => m.graph?.id === fw.id)!.item).toBe("own");
    expect(unsortedMailCount(sb, ownBox(sb))).toBe(before + 1);

    // „Mit Konversation zusammenführen“ auf Gerät B → zählt wieder einmal, auch auf Gerät A nach dem Abgleich
    const idB = sb.mails.find((m) => m.graph?.id === fw.id)!.id;
    await b.change((d) => void (d.mails.find((m) => m.id === idB)!.item = "merged"));
    expect(propOf(a.mock.mailbox(address).messages.get(fw.id)!, PROP_ITEM)).toBe("merged");
    expect(unsortedMailCount(b.store.getState(), ownBox(b.store.getState()))).toBe(before);
    await a.pull();
    expect(a.store.getState().mails.find((m) => m.graph?.id === fw.id)!.item).toBe("merged");
    expect(unsortedMailCount(a.store.getState(), box)).toBe(before);
    expect(a.mock.violations).toEqual([]);
  });

  it("Stand vor dem Update (ohne Eigenschaften-Version): Fenster einmal neu gelesen, Wahl wird gelesen, Version gemerkt", async () => {
    const h = await harness();
    const address = h.sync.status().account!.email;
    await h.pull();
    // Stand vor diesem Update: Delta-Links da, Eigenschaften-Version fehlt
    await h.kv.set(`mailProps:${address.toLowerCase()}`, null);
    const msg = h.mock.receive(address, { subject: "WG: Altfall", from: "kollegin@extern.example" });
    msg.singleValueExtendedProperties = [{ id: PROP_ITEM, value: "own" }];
    await h.pull();
    expect(h.store.getState().mails.find((m) => m.graph?.id === msg.id)!.item).toBe("own");
    expect(await h.kv.get(`mailProps:${address.toLowerCase()}`)).toBe(MAIL_PROPS_VERSION);
  });
});
