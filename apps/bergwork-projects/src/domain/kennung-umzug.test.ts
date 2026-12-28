// „Nur für mich“ überlebt den Wechsel der Kennung; was ein Gerät nicht sicher weiß, teilt es nicht.
import { describe, expect, it } from "vitest";
import { jetzigeKennung, vielleichtPrivat, ziehUm, zurueckgehalten } from "./kennung-umzug";
import { discardDraft, saveDraft } from "./mail-actions";
import { isPrivateConversation, setPrivate } from "./mail-share";
import { seed } from "./seed";
import { seedGross } from "./seed-gross";
import type { MailMessage, State } from "./types";
import { uid } from "./id";

const eigene = (s: State, id: string, conversationId: string, extra: Partial<MailMessage> = {}): MailMessage => {
  const v = s.mails.find((m) => m.direction === "in" && !m.shared)!;
  return { ...structuredClone(v), id, conversationId, direction: "out", isDraft: undefined, date: new Date().toISOString(), ...extra };
};

describe("Kennung einer Unterhaltung", () => {
  it("Umzug: Projekt und „nur für mich“ gelten für die neue, die alte führt hin", () => {
    const s = structuredClone(seed());
    const alt = uid("conv");
    s.mails.push(eigene(s, "m-x", alt));
    s.conversations[alt] = s.projects[0]!.id;
    setPrivate(s, alt, true, s.me);
    const m = s.mails.at(-1)!;
    ziehUm(s, m, "AAQ-1");
    m.conversationId = "AAQ-1";
    expect([s.conversations["AAQ-1"], s.conversations[alt], isPrivateConversation(s, "AAQ-1"), jetzigeKennung(s, alt)]).toEqual([s.projects[0]!.id, undefined, true, "AAQ-1"]);
    ziehUm(s, m, "AAQ-2");
    expect([isPrivateConversation(s, "AAQ-2"), jetzigeKennung(s, alt)]).toEqual([true, "AAQ-2"]);
  });

  it("offene Wahl eines anderen Geräts: seither selbst Begonnenes zurückhalten, sonst nichts", () => {
    const s = structuredClone(seed());
    setPrivate(s, uid("conv"), true, s.me);
    const alt = new Date(Date.now() - 86_400_000).toISOString();
    s.mails.push(eigene(s, "m-neu", "AAQ-neu"), eigene(s, "m-alt", "AAQ-alt", { date: alt }), eigene(s, "m-ein", "AAQ-ein", { direction: "in" }), eigene(s, "m-hier", "AAQ-hier"));
    s.graph = { pending: 0, ...s.graph, umgezogen: { [uid("conv")]: "AAQ-hier" } };
    const unklar = vielleichtPrivat(s);
    expect(["AAQ-neu", "AAQ-alt", "AAQ-ein", "AAQ-hier"].map(unklar)).toEqual([true, false, false, false]);
    s.conversations["AAQ-neu"] = s.projects[0]!.id;
    expect(zurueckgehalten(s)).toBe(1);
    expect(vielleichtPrivat(s, Date.now() + 31 * 86_400_000)("AAQ-neu")).toBe(false);
  });

  it("Entwurf „nur für mich“ verworfen: Wahl weg, nichts wird mehr zurückgehalten", () => {
    const s = structuredClone(seed());
    const box = s.mailboxes.find((m) => m.kind === "personal" && m.ownerId === s.me)!;
    const id = saveDraft(s, { mailboxId: box.id, to: [], cc: [], bcc: [], subject: "x", body: "x", attachments: [] });
    const c = s.mails.find((m) => m.id === id)!.conversationId;
    setPrivate(s, c, true, s.me);
    discardDraft(s, id);
    expect(isPrivateConversation(s, c)).toBe(false);
  });

  it("großer Mandant mit offener Wahl: Dauer (Kontrolle, keine Grenze)", () => {
    const s = seedGross();
    const messe = () => {
      const t: number[] = [];
      for (let i = 0; i < 20; i += 1) {
        const a = performance.now();
        zurueckgehalten(s);
        t.push(performance.now() - a);
      }
      return t.sort((a, b) => a - b)[10]!.toFixed(2);
    };
    const ohne = messe();
    setPrivate(s, uid("conv"), true, s.me);
    console.info(`vielleichtPrivat, ${s.mails.length} Mails: ohne offene Wahl ${ohne} ms, mit ${messe()} ms (Median aus 20)`);
    expect(s.mails.length).toBeGreaterThan(1000);
  });
});
