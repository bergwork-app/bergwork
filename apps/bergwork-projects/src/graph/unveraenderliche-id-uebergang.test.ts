// Übergang auf unveränderliche IDs (30.11.2026): dieselbe Mail im Bestand mit alter ID wird beim vollen Lesen des
// Ordners unter der neuen ID wiedererkannt – aber nie eine echte zweite Kopie (Wache 17:09), und nie im Puls.
import { describe, expect, it } from "vitest";
import { seed } from "../domain/seed";
import { applyMailChanges, sameItemOtherId } from "./map";
import type { GMessage } from "./pull";
import type { MailMessage, State } from "../domain/types";

function setup() {
  const s = seed();
  const box = s.mailboxes.find((m) => m.kind === "personal" && m.ownerId === s.me)!;
  const inbox = s.mailFolders.find((f) => f.id === `${box.id}:inbox`)!;
  inbox.graph = { id: "fld-inbox" };
  const m = s.mails.find((x) => x.mailboxId === box.id && x.folderId === inbox.id && x.direction === "in")!;
  m.graph = { id: "alte-id" };
  m.internetMessageId = "<uebergang-1@example.org>";
  const g = { id: "neue-id", parentFolderId: "fld-inbox", internetMessageId: "<uebergang-1@example.org>", subject: m.subject, receivedDateTime: m.date, from: { emailAddress: { address: "kunde@extern.example", name: "Kunde" } }, toRecipients: [], isDraft: false, isRead: false, conversationId: "conv-x", body: { contentType: "text", content: "x" } } as unknown as GMessage;
  const byGraph = (st: State) => new Map(st.mails.filter((x) => x.mailboxId === box.id && x.graph).map((x) => [x.graph!.id, x] as [string, MailMessage]));
  return { s, box, inbox, m, g, byGraph };
}

describe("Mail unter neuer ID wiedererkannt (nur volles Lesen)", () => {
  it("alte ID im vollen Lesen nicht mehr dabei → derselbe Eintrag", () => {
    const { s, box, inbox, m, g, byGraph } = setup();
    expect(sameItemOtherId(s, box.id, inbox.id, g, byGraph(s), new Set(["neue-id"]))).toBe(m);
  });
  it("alte ID im selben Lesen noch dabei → echte zweite Kopie, nicht zusammengelegt", () => {
    const { s, box, inbox, g, byGraph } = setup();
    expect(sameItemOtherId(s, box.id, inbox.id, g, byGraph(s), new Set(["neue-id", "alte-id"]))).toBeUndefined();
  });
  it("andere Richtung (eigene Mail an sich selbst) → nicht zusammengelegt", () => {
    const { s, box, inbox, g, byGraph } = setup();
    const own = { ...g, from: { emailAddress: { address: box.address, name: "Ich" } } } as GMessage;
    expect(sameItemOtherId(s, box.id, inbox.id, own, byGraph(s), new Set(["neue-id"]))).toBeUndefined();
  });
  it("Puls (Delta) legt nie zusammen", () => {
    const { s, box, g } = setup();
    const before = s.mails.length;
    applyMailChanges(s, { address: box.address, folderGraphId: "fld-inbox", items: [g], removed: [] });
    expect(s.mails.length).toBe(before + 1);
  });
});
