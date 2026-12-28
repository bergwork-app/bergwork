// Personen-ID: übrige Verweise (Wahrheitsquellen-Plan Schritt 5, Karte #14, #23, #46). Ein Gerät, das einen Kollegen
// zuerst nur aus Mails kannte, schrieb dessen Adress-ID in geteilte Freigaben und Konto-Einstellungen; jedes andere
// Gerät löst sie beim Lesen auf die gemeinsame ID auf.

import { describe, expect, it } from "vitest";
import { seed } from "./seed";
import { findPerson, isMe, mailPersonId, resolvePersonIds } from "./person-ref";
import { approvalOf, approvedBySelf, approveAutomation, waitingReason, type AutomationDef } from "./automations";
import { calendarColors } from "./calendar-colors";
import { mailPersonId as graphMailPersonId } from "../graph/person-ids";
import { localId } from "../graph/util";
import type { State } from "./types";

/** Florian mit Entra-ID (gemeinsame ID wie auf seinem Gerät), Martin' Gerät kannte ihn vorher nur über die Adresse */
function withEntra(): { s: State; florian: string; alias: string; aad: string } {
  const s = seed();
  const p = s.people.find((x) => x.id !== s.me && x.email)!;
  const aad = "aad-florian";
  p.graph = { id: aad };
  return { s, florian: p.id, alias: mailPersonId(p.email), aad };
}

describe("Personen-Verweise anderer Geräte", () => {
  it("Adress-ID ist dieselbe wie beim Abgleich (eine Stelle)", () => {
    expect(mailPersonId(" Florian@Example.org ")).toBe(graphMailPersonId("florian@example.org"));
    expect(mailPersonId("florian@example.org")).toBe(localId("u", "mail:florian@example.org"));
  });

  it("findet die Person über Adress-ID, Entra-ID oder Adresse; Unbekanntes bleibt unverändert", () => {
    const { s, florian, alias, aad } = withEntra();
    expect(findPerson(s, alias)?.id).toBe(florian);
    expect(findPerson(s, { id: "u-weg", aad })?.id).toBe(florian);
    expect(resolvePersonIds(s, [alias, florian, "u-unbekannt"])).toEqual([florian, "u-unbekannt"]);
    const same = [florian];
    expect(resolvePersonIds(s, same)).toBe(same);
  });

  it("Freigabe unter der Adress-ID: Name und „läuft“ statt „Person nicht mehr da“; mit Entra-ID erkenne ich mich", () => {
    const { s, florian, alias, aad } = withEntra();
    const def = { id: "a1", code: "", manifest: { name: "x" }, enabled: true, updatedAt: "2026-11-23T00:00:00Z", approved: { by: alias, at: "2026-11-23T00:00:00Z", hash: "h" } } as unknown as AutomationDef;
    expect(approvalOf(s, def)?.name).toBe(s.people.find((p) => p.id === florian)!.name);
    expect(approvedBySelf(s, def)).toBe(false);
    expect(approvedBySelf({ ...s, me: florian }, def)).toBe(true);
    expect(approvedBySelf({ ...s, me: florian }, { approved: { ...def.approved!, by: "u-anderes-geraet", aad } })).toBe(true);
    void waitingReason;
  });

  it("neue Freigaben tragen die Entra-ID", () => {
    const s = seed();
    const me = s.people.find((p) => p.id === s.me)!;
    me.graph = { id: "aad-me" };
    s.setup ??= {} as never;
    s.setup!.automations = [{ id: "a2", code: "export default () => {}", manifest: { name: "y" }, enabled: true, createdAt: "2026-11-23T00:00:00Z", updatedAt: "2026-11-23T00:00:00Z" } as unknown as AutomationDef];
    approveAutomation(s, "a2");
    expect(s.setup!.automations![0]!.approved).toMatchObject({ by: s.me, aad: "aad-me" });
  });

  it("Kalenderfarbe unter der Adress-ID gilt für die gemeinsame ID", () => {
    const { s, florian, alias } = withEntra();
    s.personalSetup = { ...s.personalSetup, [s.me]: { ...(s.personalSetup?.[s.me] ?? ({ calendarIds: [] } as never)), personColors: { [alias]: "purple" } } };
    expect(calendarColors(s).get(florian)).toMatchObject({ color: "purple", source: "chosen" });
    expect(isMe(s, s.me)).toBe(true);
  });
});
