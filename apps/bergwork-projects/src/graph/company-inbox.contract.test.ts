// Firmen-Eingang (Firmenpostfach-Variante „Weiterleitung/Verteiler“ aus der Einrichtung, Teilauftrag A): Mails an die
// Firmenadresse aus dem eigenen Postfach, gleiche Zählung und gleiches Abhaken wie sonst, keine neuen Rechte.

import { describe, expect, it } from "vitest";
import { harness } from "./testing";
import { companyInboxAddress, companyInboxFolder } from "../domain/company-inbox";
import { companyInboxCount, companyIntakeCount, personalIntakeCount, unsortedMailCount } from "../domain/intake";
import { contextMailboxes, listConversations, mailTabCount, setConversationDone } from "../domain/mail-actions";
import { assignConversation } from "../domain/mail";
import { ensureSetup } from "../domain/onboarding";
import type { State } from "../domain/types";

const ownBox = (s: State) => s.mailboxes.find((b) => b.kind === "personal" && b.ownerId === s.me)!.id;

describe("Firmen-Eingang (echter Modus)", () => {
  it("zeigt nur Mails an info@ aus dem eigenen Posteingang, zählt und hakt ab wie sonst, ohne fremde Postfächer", async () => {
    const h = await harness();
    const me = h.sync.status().account!.email;
    const domain = me.split("@")[1]!;
    const info = `info@${domain}`;
    const a = h.mock.receive(me, { subject: "Anfrage über info@", from: "kunde1@extern.example", conversationId: "conv-info-1" });
    a.toRecipients = [{ emailAddress: { address: info, name: "Info" } }];
    const b = h.mock.receive(me, { subject: "Rückfrage (Cc info@)", from: "kunde2@extern.example", conversationId: "conv-info-2" });
    b.ccRecipients = [{ emailAddress: { address: info.toUpperCase() } }];
    h.mock.receive(me, { subject: "Persönlich an mich", from: "kunde3@extern.example", conversationId: "conv-privat" });
    await h.pull();

    // ohne Variante: kein Firmen-Eingang, Unternehmen ohne Postfach
    expect(companyInboxAddress(h.store.getState())).toBeUndefined();
    expect(companyInboxCount(h.store.getState())).toBe(0);

    // Einrichtung (A): Variante Weiterleitung/Verteiler
    await h.change((d) => {
      const setup = ensureSetup(d) as { companyMailbox?: unknown };
      setup.companyMailbox = { kind: "list", address: info };
      d.company.sharedMailboxId = "";
    });
    h.mock.clearRequests();
    let s = h.store.getState();
    const box = ownBox(s);
    expect(companyInboxAddress(s)).toBe(info);
    expect(contextMailboxes(s, { scope: "company", projectId: null })).toEqual([box]);
    const rows = listConversations(s, [box], companyInboxFolder(box), null).map((c) => c.id).sort();
    expect(rows).toEqual(["conv-info-1", "conv-info-2"]);
    expect(companyInboxCount(s)).toBe(2);
    expect(companyIntakeCount(s)).toBe(2);
    expect(mailTabCount(s, { scope: "company", projectId: null })).toBe(2);
    const personalBefore = personalIntakeCount(s);
    // info@ zählt nur EINMAL: beim Unternehmen (Firmen-Eingang), nicht zusätzlich am eigenen Namen
    expect(personalBefore).toBe(unsortedMailCount(s, box) - 2);

    // Abhaken (wie überall) senkt die Zahl, bleibt nach dem Abgleich
    const conv1 = s.mails.find((m) => m.graph?.id === a.id)!.conversationId;
    await h.change((d) => setConversationDone(d, conv1, [box], true));
    expect(companyInboxCount(h.store.getState())).toBe(1);
    await h.pull();
    expect(companyInboxCount(h.store.getState())).toBe(1);
    expect(h.mock.mailbox(me).messages.get(a.id)!.flag.flagStatus).toBe("complete");

    // Zuordnen nimmt die Konversation aus dem Firmen-Eingang
    s = h.store.getState();
    const conv2 = s.mails.find((m) => m.graph?.id === b.id)!.conversationId;
    await h.change((d) => assignConversation(d, conv2, d.projects.find((p) => !p.archived)!.id));
    expect(companyInboxCount(h.store.getState())).toBe(0);
    // wie im Posteingang: die abgehakte bleibt als Zeile stehen (zählt nicht), die zugeordnete lebt im Projekt
    expect(listConversations(h.store.getState(), [box], companyInboxFolder(box), null).map((c) => c.id)).toEqual(["conv-info-1"]);

    // keine fremden Postfächer gelesen (keine neuen Rechte)
    await h.pull();
    expect(h.mock.requests.some((r) => r.path.toLowerCase().includes(`/users/${encodeURIComponent(info)}`) || r.path.toLowerCase().includes(`/users/${info}`))).toBe(false);
    expect(personalIntakeCount(h.store.getState())).toBeLessThanOrEqual(personalBefore);
    expect(h.mock.violations).toEqual([]);
  });

  it("Variante „freigegebenes Postfach“ oder „keines“: kein Firmen-Eingang", async () => {
    const h = await harness();
    await h.change((d) => void ((ensureSetup(d) as { companyMailbox?: unknown }).companyMailbox = { kind: "mailbox", address: "info@example.org" }));
    expect(companyInboxAddress(h.store.getState())).toBeUndefined();
    await h.change((d) => void ((ensureSetup(d) as { companyMailbox?: unknown }).companyMailbox = { kind: "none" }));
    expect(companyInboxAddress(h.store.getState())).toBeUndefined();
    expect(companyInboxCount(h.store.getState())).toBe(0);
  });
});
