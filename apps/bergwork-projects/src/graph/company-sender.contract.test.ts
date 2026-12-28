// Zählfehler aus 0.1.13 (Regel 3 „eigener Absender“), Rückmeldung 20.11. abends am Beispiel IB Lindner (Namen geändert): info@ ist ein
// Postfach, nur Jonas hat Zugriff. Jonas leitet eine Kundenmail aus info@ an Florian weiter und hakt sie in info@ ab →
// bei Florian muss sie OFFEN sein. Im persönlichen Postfach zählt nur die eigene Adresse als eigener Absender; das
// Firmenpostfach als Absender ist ein Kollege (WG: = eigener Punkt nach Regel 4). Ausnahme nur in der
// Firmenpostfach-Sicht selbst (die dort gesendeten Kopien). Abhaken gilt je Postfach.

import { describe, expect, it } from "vitest";
import { harness } from "./testing";
import { unsortedMailCount } from "../domain/intake";
import { derivedOwnItem, fromOwnAddress, isOpenMail, openMailCount } from "../domain/selectors";
import { setConversationDone } from "../domain/mail-actions";
import type { State } from "../domain/types";

const ownBox = (s: State) => s.mailboxes.find((b) => b.kind === "personal" && b.ownerId === s.me)!.id;

describe("Absender = Firmenpostfach (echter Modus)", () => {
  it("Jonas leitet aus info@ an mich weiter und hakt in info@ ab → bei mir offen, eigener Punkt", async () => {
    const h = await harness();
    await h.pull();
    const me = h.sync.status().account!.email;
    const s0 = h.store.getState();
    const shared = s0.mailboxes.find((b) => b.id === s0.company.sharedMailboxId)!;
    expect(shared?.address).toBeTruthy();
    const info = shared.address;
    const before = unsortedMailCount(s0, ownBox(s0));

    // 1. Kunde schreibt an info@ (nur Jonas liest das Postfach)
    const original = h.mock.receive(info, { subject: "Anfrage Grenzvermessung Flurstück 12", from: "kunde@extern.example", conversationId: "AAQkAD-conv-info-kunde" });
    // 2. Jonas leitet aus info@ an mich weiter (Absender info@), neue Konversation in meinem Postfach
    const fw = h.mock.receive(me, { subject: "WG: Anfrage Grenzvermessung Flurstück 12", from: info, conversationId: "AAQkAD-conv-info-weiter" });
    await h.pull();
    // 3. Jonas hakt in info@ ab (Outlook „Erledigt“ im Firmenpostfach)
    h.mock.mailbox(info).messages.get(original.id)!.flag = { flagStatus: "complete" };
    await h.pull();

    const s = h.store.getState();
    const mail = (id: string) => s.mails.find((m) => m.graph?.id === id)!;
    const mine = mail(fw.id);
    expect(mine.mailboxId).toBe(ownBox(s));
    // im persönlichen Postfach ist info@ KEIN eigener Absender
    expect(fromOwnAddress(s, mine)).toBe(false);
    expect(isOpenMail(mine, s)).toBe(true);
    // Weiterleitung aus dem Firmenpostfach an mich, ich war nicht beteiligt = eigener Punkt (Regel 4)
    expect(derivedOwnItem(s, mine)).toBe(true);
    expect(unsortedMailCount(s, ownBox(s))).toBe(before + 1);
    // Jonas' Häkchen in info@ ändert bei mir nichts (Abhaken je Postfach)
    expect(h.mock.mailbox(info).messages.get(original.id)!.flag.flagStatus).toBe("complete");
    expect(mine.done).toBe(false);

    // Ich hake bei mir ab → bei mir erledigt, info@ bleibt wie es ist
    await h.change((d) => setConversationDone(d, mine.conversationId, [ownBox(d)], true));
    expect(unsortedMailCount(h.store.getState(), ownBox(h.store.getState()))).toBe(before);
    expect(h.mock.mailbox(me).messages.get(fw.id)!.flag.flagStatus).toBe("complete");
    expect(h.mock.violations).toEqual([]);
  });

  it("Firmenpostfach-Sicht: die dort von info@ gesendeten Kopien zählen nie offen; eigene Adresse bleibt eigener Absender", async () => {
    const h = await harness();
    await h.pull();
    const me = h.sync.status().account!.email;
    const s0 = h.store.getState();
    const info = s0.mailboxes.find((b) => b.id === s0.company.sharedMailboxId)!.address;
    const copy = h.mock.receive(info, { subject: "AW: Angebot", from: info, conversationId: "AAQkAD-conv-info-kopie" });
    const self = h.mock.receive(me, { subject: "Notiz an mich", from: me, conversationId: "AAQkAD-conv-selbst" });
    await h.pull();
    const s = h.store.getState();
    const mail = (id: string) => s.mails.find((m) => m.graph?.id === id)!;
    expect(fromOwnAddress(s, mail(copy.id))).toBe(true);
    expect(openMailCount(s, [mail(copy.id)])).toBe(0);
    expect(fromOwnAddress(s, mail(self.id))).toBe(true);
    expect(openMailCount(s, [mail(self.id)])).toBe(0);
  });
});
