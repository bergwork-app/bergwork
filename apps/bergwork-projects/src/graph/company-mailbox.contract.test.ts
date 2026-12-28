// Mail #6 (Audit 0.1.8): Firmenpostfach (info@) war nur wählbar, wenn der Abgleich es schon kannte – und er las nur,
// was im Zustand/der Einrichtung stand. Jetzt: Adresse eintragen → nächster Abgleich liest es.

import { describe, expect, it } from "vitest";
import { emptyState } from "./map";
import { setCompanyMailboxAddress } from "../domain/mailbox-access";
import { harness } from "./testing";

describe("Firmenpostfach per Adresse", () => {
  it("prüft die Adresse und lehnt das eigene Postfach ab", () => {
    const s = emptyState();
    s.mailboxes = [{ id: "mb-me", kind: "personal", ownerId: "u1", name: "Ich", address: "ich@firma.example" }];
    expect(setCompanyMailboxAddress(s, "kein-mail")).toBe(false);
    expect(setCompanyMailboxAddress(s, "Ich@Firma.example")).toBe(false);
    expect(setCompanyMailboxAddress(s, " Info@Firma.example ")).toBe(true);
    const box = s.mailboxes.find((b) => b.id === s.company.sharedMailboxId)!;
    expect(box).toMatchObject({ kind: "shared", address: "info@firma.example" });
    // zweimal = dasselbe Postfach
    expect(setCompanyMailboxAddress(s, "info@firma.example")).toBe(true);
    expect(s.mailboxes.filter((b) => b.kind === "shared")).toHaveLength(1);
  });

  it("noch nie gelesenes Postfach wird nach dem Eintragen abgeglichen", async () => {
    const h = await harness();
    const before = h.store.getState();
    const info = before.mailboxes.find((b) => b.id === before.company.sharedMailboxId)!.address;
    // Stand wie beim Kunden: Firmenpostfach unbekannt
    h.store.applyExternal((d) => {
      const id = d.company.sharedMailboxId;
      d.mails = d.mails.filter((m) => m.mailboxId !== id);
      d.mailFolders = d.mailFolders.filter((f) => f.mailboxId !== id);
      d.mailboxes = d.mailboxes.filter((b) => b.id !== id);
      d.company.sharedMailboxId = "";
    });
    // beim Kunden nie gelesen: kein Delta-Stand
    await h.kv.set(`delta:${info.toLowerCase()}`, null);
    await h.kv.set(`mailWindow:${info.toLowerCase()}`, null);
    h.store.mutate("Test", (d) => void setCompanyMailboxAddress(d, info));
    await h.pull();
    const s = h.store.getState();
    const box = s.mailboxes.find((b) => b.id === s.company.sharedMailboxId)!;
    expect(box.address.toLowerCase()).toBe(info.toLowerCase());
    expect(box.graph).toBeTruthy();
    expect(s.mails.some((m) => m.mailboxId === box.id)).toBe(true);
  });
});
