// Rückmeldung 27.11.2026: Die Signatur gleicht sich über einstellungen.json auf alle Geräte des Kontos ab – auch auf solche,
// die noch 0.1.41 haben. Dort ist `personalSetup[me].signatures[postfach]` ein String; ein Objekt hätte 0.1.41 als
// „[object Object]“ in jede neue Mail gesetzt und im Verfasser bei `.trim()` einen Fehler geworfen. Darum bleibt der Text
// unter `signatures`, HTML und Bilder liegen unter `signaturesRich`. Hier läuft der Signatur-Code von 0.1.41 (origin/main
// vom 27.11., domain/signature.ts, wörtlich) auf dem abgeglichenen Stand eines zweiten Geräts.

import { describe, expect, it } from "vitest";
import type { ID, State } from "../domain/types";
import { personalSetupOf, updatePersonalSetup } from "../domain/onboarding";
import { defaultSignature, type RichSignature } from "../domain/signature";
import { ownSignature, setSignature } from "../domain/signature-draft";
import { unb64 } from "./mock/store";
import type { MockGraph } from "./mock/server";
import { harness } from "./testing";

// ---- 0.1.41 (origin/main 27.11.2026, apps/bergwork-projects/src/domain/signature.ts), wörtlich
const ownSignature041 = (s: State, mailboxId: ID): string | undefined => personalSetupOf(s).signatures?.[mailboxId];
const mailSignature041 = (s: State, mailboxId: ID): string => ownSignature041(s, mailboxId) ?? defaultSignature(s, mailboxId);
function setSignature041(s: State, mailboxId: ID, text: string | null) {
  const next = { ...(personalSetupOf(s).signatures ?? {}) };
  if (text === null) delete next[mailboxId];
  else next[mailboxId] = text.replace(/\s+$/, "");
  updatePersonalSetup(s, { signatures: next });
}
function swapSignature041(body: string, before: string, after: string): string {
  const old = before.trim();
  if (!old) return body;
  const at = body.lastIndexOf(old);
  return at >= 0 ? `${body.slice(0, at)}${after.trim()}${body.slice(at + old.length)}` : body;
}
// ----

const PNG_B64 = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==";
const SIG: RichSignature = {
  html: '<div><b>Max Beispiel</b></div><div><a href="https://beispiel.example/">beispiel.example</a></div><div><img src="cid:image001.png@01DB"></div>',
  images: [{ contentId: "image001.png@01DB", name: "image001.png", mime: "image/png", data: PNG_B64 }],
};
const ownBox = (s: State) => s.mailboxes.find((m) => m.kind === "personal" && m.ownerId === s.me)!.id;
const appFile = (mock: MockGraph, name: string) => {
  for (const d of mock.tenant.drives.values()) for (const x of d.items.values()) if (x.name === name && x.content) return JSON.parse(unb64(x.content)) as Record<string, unknown>;
  return null;
};

describe("Signatur mit Bildern, zweites Gerät noch auf 0.1.41", () => {
  it("0.1.41 liest den neuen Stand als Text, ändert ihn, und der neue Stand übernimmt die Änderung", async () => {
    const pc = await harness();
    const laptop = await harness({ mock: pc.mock });
    const box = ownBox(pc.store.getState());
    await pc.change((d) => setSignature(d, box, SIG));
    const file = appFile(pc.mock, "einstellungen.json")!;
    // in der Datei: Text unter dem alten Schlüssel (auch im Spiegel für ältere Stände), HTML daneben
    expect(file["setup.signatures"]).toEqual({ [box]: "Max Beispiel\nbeispiel.example" });
    expect((file.personalSetup as { signatures?: unknown }).signatures).toEqual({ [box]: "Max Beispiel\nbeispiel.example" });
    expect((file["setup.signaturesRich"] as Record<string, RichSignature>)[box]!.images).toHaveLength(1);

    await laptop.pull();
    const old = laptop.store.getState();
    // 0.1.41: Text wie bisher, kein „[object Object]“, kein Fehler bei .trim()
    const text = mailSignature041(old, box);
    expect(typeof text).toBe("string");
    expect(text).toBe("Max Beispiel\nbeispiel.example");
    const draft = `\n\n${text}`;
    expect(draft).not.toContain("[object");
    expect(draft.trim()).toBe(text);
    expect(swapSignature041(draft, text, "Gruß")).toBe("\n\nGruß");

    // 0.1.41 speichert eine geänderte Signatur (Textfeld)
    await laptop.change((d) => setSignature041(d, box, "Viele Grüße vom Laptop"));
    await pc.pull();
    // neuer Stand: der Text vom Laptop gilt, das alte Logo nicht mehr
    expect(ownSignature(pc.store.getState(), box)).toEqual({ html: "<div>Viele Grüße vom Laptop</div>", images: [], text: "Viele Grüße vom Laptop" });
    // und der neue Stand kann wieder mit Bild speichern – 0.1.41 liest erneut Text
    await pc.change((d) => setSignature(d, box, SIG));
    await laptop.pull();
    expect(mailSignature041(laptop.store.getState(), box)).toBe("Max Beispiel\nbeispiel.example");
    expect(ownSignature(laptop.store.getState(), box)!.images).toHaveLength(1);
  });
});
