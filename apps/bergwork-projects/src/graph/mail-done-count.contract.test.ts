import { describe, expect, it } from "vitest";
import { harness } from "./testing";
import { setConversationDone } from "../domain/mail-actions";
import { personalIntakeCount, unsortedMailCount } from "../domain/intake";

// Rückmeldung 20.11.2026: eine abgehakte Mail ändert die Zahl der offenen im eigenen Postfach nicht. Am eigenen Postfach stehen die unsortierten Konversationen (Posteingang = Zahl am eigenen
// Namen); Abhaken muss sie sofort senken, und Outlook („Erledigt“-Kennzeichnung) muss es über den Abgleich halten.
describe("Abhaken senkt die Offen-Zahl am eigenen Postfach – auch nach dem Abgleich", () => {
  it("echter Modus: Kennzeichnung in Outlook, zwei Abgleiche, Zahl bleibt", async () => {
    const h = await harness();
    let s = h.store.getState();
    const box = s.mailboxes.find((m) => m.kind === "personal" && m.ownerId === s.me)!;
    const conv = s.mails.find((m) => m.mailboxId === box.id && m.folderId === `${box.id}:inbox` && m.direction === "in" && !m.done && !m.isDraft && !s.conversations[m.conversationId])!;
    expect(conv).toBeTruthy();
    const before = unsortedMailCount(s, box.id);
    const intakeBefore = personalIntakeCount(s);
    expect(before).toBeGreaterThan(0);

    h.mock.clearRequests();
    await h.change((d) => setConversationDone(d, conv.conversationId, [box.id], true));
    s = h.store.getState();
    expect(unsortedMailCount(s, box.id)).toBe(before - 1);
    expect(personalIntakeCount(s)).toBe(intakeBefore - 1);
    // in Outlook als „Erledigt“ gekennzeichnet
    expect(h.mock.requests.some((r) => r.method === "PATCH" && /\/messages\//.test(r.path) && JSON.stringify(r.body).includes("complete"))).toBe(true);
    const mb = h.mock.mailbox(s.people.find((p) => p.id === s.me)!.email);
    expect((mb.messages.get(conv.graph!.id)?.flag as { flagStatus?: string } | undefined)?.flagStatus).toBe("complete");

    await h.pull();
    await h.pull();
    s = h.store.getState();
    expect(s.mails.find((m) => m.graph?.id === conv.graph!.id)?.done).toBe(true);
    expect(unsortedMailCount(s, box.id)).toBe(before - 1);

    // Wieder öffnen hebt sie wieder
    await h.change((d) => setConversationDone(d, conv.conversationId, [box.id], false));
    await h.pull();
    expect(unsortedMailCount(h.store.getState(), box.id)).toBe(before);
  });
});
