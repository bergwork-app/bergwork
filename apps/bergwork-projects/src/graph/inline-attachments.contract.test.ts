// Mail #13 (Audit 0.1.8): Signatur-Logos (Outlook `isInline`) zählten als Anhänge – Büroklammer überall, Logos in der
// Eingangsablage. Jetzt: Merkmal übernommen, keine Büroklammer, nicht abgelegt (auch über 30 KB).

import { describe, expect, it } from "vitest";
import { shownAttachments } from "../domain/mail";
import { isInlineImage } from "../domain/workspace";
import { harness } from "./testing";

describe("eingebettete Anhänge", () => {
  it("übernimmt isInline, zeigt nur echte Anhänge", async () => {
    const h = await harness();
    const address = h.sync.status().account!.email;
    const msg = h.mock.receive(address, { subject: "Mit Signatur", from: "kunde@extern.example" });
    msg.hasAttachments = true;
    msg._attachments.push(
      { id: "AAMkAD-att-logo", name: "image001.png", contentType: "image/png", size: 120_000, isInline: true, _content: btoa("x") },
      { id: "AAMkAD-att-plan", name: "Plan.pdf", contentType: "application/pdf", size: 50_000, isInline: false, _content: btoa("y") },
    );
    await h.pull();
    const mail = h.store.getState().mails.find((m) => m.graph?.id === msg.id)!;
    const logo = mail.attachments.find((a) => a.name === "image001.png")!;
    expect(logo.inline).toBe(true);
    expect(mail.attachments.find((a) => a.name === "Plan.pdf")!.inline).toBeUndefined();
    expect(shownAttachments(mail).map((a) => a.name)).toEqual(["Plan.pdf"]);
    // Ablage-Regel „kleine Bilder nicht speichern“ greift für eingebettete auch über 30 KB
    expect(isInlineImage(logo)).toBe(true);
    expect(isInlineImage({ mime: "image/png", size: 120_000 })).toBe(false);
  });
});
