// Filter „Ohne Antwort“ (Nice-to-have M6): eigene Mails an Externe ohne Antwort seit N Tagen; Antwort über die
// Konversation erkannt; „Erledigt“ nimmt sie heraus.
import { describe, expect, it } from "vitest";
import { seed } from "./seed";
import { awaitingReplies, markNoReplyDone, noReplyDays, setNoReplyDays } from "./no-reply";
import type { Address, MailMessage, State } from "./types";

const days = (n: number) => new Date(Date.now() - n * 86_400_000).toISOString();

function mail(s: State, id: string, conv: string, dir: "in" | "out", date: string, to: Address[] = [{ name: "Kunde", email: "kunde@example.org" }]): MailMessage {
  const box = "mb-alex";
  return {
    id,
    mailboxId: box,
    folderId: dir === "out" ? `${box}:sent` : `${box}:inbox`,
    conversationId: conv,
    direction: dir,
    from: dir === "out" ? { name: "Alex", email: `alex@${s.company.domain}` } : to[0]!,
    to: dir === "out" ? to : [{ name: "Alex", email: `alex@${s.company.domain}` }],
    cc: [],
    subject: `Betreff ${conv}`,
    body: "",
    date,
    read: true,
    done: dir === "out",
    flagged: false,
    attachments: [],
    internetMessageId: `<${id}@test>`,
  };
}

function state() {
  const s = seed();
  const own = `team@${s.company.domain}`;
  s.mails = [
    ...s.mails,
    // wartet: an Externe, 4 Tage her
    mail(s, "w1", "c-wartet", "out", days(4)),
    // zu jung
    mail(s, "j1", "c-jung", "out", days(1)),
    // beantwortet: Antwort danach (auch wenn die Antwort in einem anderen Ordner liegt)
    mail(s, "b1", "c-beantwortet", "out", days(6)),
    { ...mail(s, "b2", "c-beantwortet", "in", days(5)), folderId: "mb-alex:archive" },
    // Antwort kam, dann wieder eigene Nachfrage vor 4 Tagen: wartet wieder
    mail(s, "n1", "c-nachfrage", "out", days(10)),
    mail(s, "n2", "c-nachfrage", "in", days(8)),
    mail(s, "n3", "c-nachfrage", "out", days(4)),
    // nur intern
    mail(s, "i1", "c-intern", "out", days(5), [{ name: "Kollege", email: own }]),
    // Entwurf zählt nicht
    { ...mail(s, "d1", "c-entwurf", "out", days(5)), isDraft: true, folderId: "mb-alex:drafts" },
  ];
  return s;
}
const ids = (s: State) => [...awaitingReplies(s, ["c-wartet", "c-jung", "c-beantwortet", "c-nachfrage", "c-intern", "c-entwurf"], ["mb-alex"]).keys()].sort();

describe("Ohne Antwort", () => {
  it("eigene Mails an Externe ohne Antwort seit 3 Tagen (Standard)", () => {
    const s = state();
    expect(noReplyDays(s)).toBe(3);
    expect(ids(s)).toEqual(["c-nachfrage", "c-wartet"]);
    expect(awaitingReplies(s, ["c-nachfrage"], ["mb-alex"]).get("c-nachfrage")?.id).toBe("n3");
  });

  it("andere Postfächer zählen nicht als eigene", () => {
    expect([...awaitingReplies(state(), ["c-wartet"], ["mb-info"]).keys()]).toEqual([]);
  });

  it("einstellbar: nach 1 Tag zählt auch die junge Mail, nach 5 Tagen nur die ältere", () => {
    const s = state();
    setNoReplyDays(s, 1);
    expect(ids(s)).toEqual(["c-jung", "c-nachfrage", "c-wartet"]);
    setNoReplyDays(s, 5);
    expect(ids(s)).toEqual([]);
    setNoReplyDays(s, 3);
    expect(s.personalSetup?.[s.me]?.noReply?.days).toBeUndefined();
  });

  it("„Erledigt“ nimmt sie heraus; eine neue eigene Nachfrage zählt wieder", () => {
    const s = state();
    markNoReplyDone(s, [s.mails.find((m) => m.id === "w1")!]);
    expect(ids(s)).toEqual(["c-nachfrage"]);
    s.mails = [...s.mails, mail(s, "w2", "c-wartet", "out", days(3.5))];
    expect(ids(s)).toEqual(["c-nachfrage", "c-wartet"]);
  });

  it("alte Erledigt-Merker fallen beim nächsten Merken weg", () => {
    const s = state();
    markNoReplyDone(s, [{ id: "alt", internetMessageId: "<alt@test>" }], new Date(Date.now() - 400 * 86_400_000));
    markNoReplyDone(s, [{ id: "neu", internetMessageId: "<neu@test>" }]);
    expect(Object.keys(s.personalSetup![s.me]!.noReply!.done!)).toEqual(["<neu@test>"]);
  });
});
