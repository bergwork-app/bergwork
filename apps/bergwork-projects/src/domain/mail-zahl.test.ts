// Rückmeldung 24.11.2026: eine nicht erledigte Mail war vorhanden, die Zahl am Reiter Mail fehlte; ist das richtig? – Ja, wenn die Mail vor dem Beginn mit berg:work
// bzw. vor der Frist eingegangen ist (oder nicht im Posteingang liegt). Geprüft wird: dieselbe Mail zählt am Reiter Mail,
// in der Projektleiste (`openCountOf`), unter „Meine“ (`personalGroup`) und am Projekt (Bereich Unternehmen) gleich; der
// Grund steht als Text bereit; „Trotzdem zählen“ wirkt überall zugleich.

import { afterEach, describe, expect, it } from "vitest";
import { seed } from "./seed";
import type { MailMessage, State } from "./types";
import { markStateCommitted } from "./indexes";
import { produce } from "../store/patches";
import { bergworkStartOf, conversationSettledWhy, mailNotOpenWhy, openCountOf, personalGroupBase, personalMailboxId, isOpenMail, settledByAge } from "./selectors";
import { MAILS_COUNT_AS_OPEN, OLD_MAILS_SETTLED, PRE_START_MAILS_SETTLED, setPersonalBehavior } from "./behavior";
import { folderId, setBergworkStart, setCountAnyway } from "./mail";
import { mailTabCount, setConversationDone } from "./mail-actions";
import { personalIntakeCount } from "./intake";
import { setBootDigest } from "./digest";
import { shareBoxId } from "./mail-share";
import { mailExceptionsTip, settledText, settledTip, startOrigin } from "./mail-why";

const P = "p-sonnenhain";
const DAY = 86_400_000;
const ago = (days: number) => new Date(Date.now() - days * DAY).toISOString();

const commit = (s: State): State => (markStateCommitted(s), s);
const change = (s: State, fn: (d: State) => unknown) => commit(produce(s, fn).next);

afterEach(() => setBootDigest({}, null, () => false));

/**
 * Projekt P ohne eigene Aufgaben, Termine und Mails – Mails zählen als offene Arbeit, Beginn mit berg:work vor 30 Tagen.
 * `add` legt Mails an (Konversation an P gebunden, wenn `project`).
 */
function base(add?: (d: State) => void): State {
  return change(seed(), (d) => {
    d.tasks = d.tasks.filter((t) => t.projectId !== P);
    d.events = (d.events ?? []).filter((e) => e.projectId !== P);
    d.activities = d.activities.filter((a) => !(a.userId === d.me && !a.end));
    for (const m of d.mails) if (m.direction === "in") m.done = true;
    setPersonalBehavior(d, MAILS_COUNT_AS_OPEN, true);
    d.personalSetup![d.me] = { ...d.personalSetup![d.me]!, since: ago(30) };
    add?.(d);
  });
}

function mail(d: State, id: string, o: Partial<MailMessage> & { project?: boolean } = {}): MailMessage {
  const box = o.mailboxId ?? personalMailboxId(d);
  const conv = o.conversationId ?? `conv-${id}`;
  if (o.project !== false) d.conversations[conv] = P;
  const { project: _p, ...rest } = o;
  void _p;
  const m: MailMessage = { id, mailboxId: box, folderId: folderId(box, "inbox"), conversationId: conv, direction: "in", from: { name: "Kunde", email: "kunde@kunde.example" }, to: [], cc: [], subject: "Frage", body: "", date: ago(1), read: false, done: false, flagged: false, attachments: [], ...rest };
  d.mails.push(m);
  return m;
}

/** Alle Zahlen, die eine Projektmail zählen – dieselbe Mail muss überall gleich zählen */
function counts(s: State) {
  return {
    tabPersonal: mailTabCount(s, { scope: "personal", projectId: P }),
    barPersonal: openCountOf(s, P, "personal").mails,
    tabCompany: mailTabCount(s, { scope: "company", projectId: P }),
    barCompany: openCountOf(s, P, "company").mails,
    mine: personalGroupBase(s, P) === "active" ? 1 : 0,
  };
}
const all = (n: number) => ({ tabPersonal: n, barPersonal: n, tabCompany: n, barCompany: n, mine: n ? 1 : 0 });

describe("Mail-Zahl: nicht abgehakt, aber keine Zahl – Grund und Ausweg", () => {
  it("neue offene Projektmail zählt überall 1", () => {
    expect(counts(base((d) => void mail(d, "m-neu")))).toEqual(all(1));
  });

  it("vor dem Beginn mit berg:work eingegangen: zählt nirgends, Grund „beforeStart“, Text nennt das Datum", () => {
    const s = base((d) => void mail(d, "m-alt", { date: ago(40) }));
    const m = s.mails.find((x) => x.id === "m-alt")!;
    expect(m.done).toBe(false);
    expect(mailNotOpenWhy(m, s)).toBe("beforeStart");
    expect(counts(s)).toEqual(all(0));
    expect(conversationSettledWhy(s, [m])).toMatchObject({ why: "beforeStart" });
    expect(settledText(s, [m])).toMatch(/vor deinem Beginn mit berg:work/);
    expect(mailExceptionsTip(s)).toMatch(/Nicht gezählt: Mails vor deinem Beginn mit berg:work .* und Mails älter als 12 Monate\./);
  });

  it("„Trotzdem zählen“ wirkt an Reiter, Projektleiste, „Meine“ und Unternehmen zugleich – und lässt sich aufheben", () => {
    const s = base((d) => void mail(d, "m-alt", { date: ago(40) }));
    const on = change(s, (d) => setCountAnyway(d, "conv-m-alt", true));
    expect(counts(on)).toEqual(all(1));
    expect(conversationSettledWhy(on, on.mails.filter((m) => m.id === "m-alt"))).toBeNull();
    const off = change(on, (d) => setCountAnyway(d, "conv-m-alt", false));
    expect(counts(off)).toEqual(all(0));
    expect(off.personalSetup![off.me]!.countMails).toBeUndefined();
  });

  it("Abhaken schlägt „Trotzdem zählen“", () => {
    const s = change(base((d) => void mail(d, "m-alt", { date: ago(40) })), (d) => setCountAnyway(d, "conv-m-alt", true));
    const done = change(s, (d) => setConversationDone(d, "conv-m-alt", [personalMailboxId(d)], true));
    expect(counts(done)).toEqual(all(0));
    expect(mailNotOpenWhy(done.mails.find((m) => m.id === "m-alt")!, done)).toBe("done");
  });

  it("älter als die Frist: Grund „old“ (auch wenn „vor dem Beginn“ ausgeschaltet ist)", () => {
    const s = base((d) => {
      mail(d, "m-uralt", { date: ago(400) });
      setPersonalBehavior(d, PRE_START_MAILS_SETTLED, false);
    });
    const m = s.mails.find((x) => x.id === "m-uralt")!;
    expect(mailNotOpenWhy(m, s)).toBe("old");
    expect(settledText(s, [m])).toMatch(/älter als 12 Monate/);
    expect(counts(s)).toEqual(all(0));
  });

  it("beide Ableitungen aus: die Mail zählt wieder überall, kein Grund", () => {
    const s = base((d) => {
      mail(d, "m-alt", { date: ago(40) });
      setPersonalBehavior(d, PRE_START_MAILS_SETTLED, false);
      setPersonalBehavior(d, OLD_MAILS_SETTLED, false);
    });
    expect(counts(s)).toEqual(all(1));
    expect(settledText(s, s.mails.filter((m) => m.id === "m-alt"))).toBeNull();
    expect(mailExceptionsTip(s)).toBe("");
  });

  it("isOpenMail und settledByAge folgen derselben Regel wie der Grund", () => {
    const s = base((d) => {
      mail(d, "a", { date: ago(40) });
      mail(d, "b");
      mail(d, "c", { done: true });
      mail(d, "e", { direction: "out" });
      mail(d, "f", { isDraft: true });
      mail(d, "g", { folderId: folderId(personalMailboxId(d), "trash") });
      mail(d, "h", { from: { name: "Ich", email: d.people.find((p) => p.id === d.me)!.email! } });
    });
    const why = Object.fromEntries(["a", "b", "c", "e", "f", "g", "h"].map((id) => [id, mailNotOpenWhy(s.mails.find((m) => m.id === id)!, s)]));
    expect(why).toEqual({ a: "beforeStart", b: null, c: "done", e: "out", f: "draft", g: "trash", h: "own" });
    for (const m of s.mails) expect(isOpenMail(m, s)).toBe(mailNotOpenWhy(m, s) === null);
    expect(settledByAge(s, s.mails.find((m) => m.id === "a")!)).toBe(true);
  });

  it("Mischungen: Reiter und Projektleiste zählen in beiden Bereichen dieselbe Zahl", () => {
    const company = seed().mailboxes.find((b) => b.kind !== "personal")?.id;
    const s = base((d) => {
      mail(d, "n1");
      mail(d, "n2", { conversationId: "conv-n1" }); // gleiche Konversation = 1
      mail(d, "n3", { date: ago(40) });
      mail(d, "n4", { done: true });
      mail(d, "n5", { folderId: `${personalMailboxId(d)}:custom-unterordner` }); // Unterordner: im Projekt zählt sie
      if (company) mail(d, "n6", { mailboxId: company }); // Firmenpostfach: unter Unternehmen, nicht unter „Meine“
      mail(d, "n7", { mailboxId: shareBoxId(P), shared: { projectId: P, by: "u-alex", at: ago(1) } }); // geteilte Kopie eines Kollegen
    });
    const c = counts(s);
    expect(c.tabPersonal).toBe(c.barPersonal);
    expect(c.tabCompany).toBe(c.barCompany);
    expect(c.mine).toBe(c.barPersonal ? 1 : 0);
    // n1 (mit n2), n5, n7 – n3 vor dem Beginn, n4 abgehakt
    expect(c.barPersonal).toBe(3);
    expect(c.barCompany).toBeGreaterThanOrEqual(c.barPersonal);
  });

  it("Firmenpostfach-Mail im Projekt: Reiter unter „Meine“ zählt sie nicht – wie die Projektleiste (bis 0.1.21 abweichend)", () => {
    const company = seed().mailboxes.find((b) => b.kind !== "personal")?.id;
    if (!company) return;
    const s = base((d) => void mail(d, "f1", { mailboxId: company }));
    expect(counts(s).tabPersonal).toBe(0);
    expect(counts(s).barPersonal).toBe(0);
    expect(counts(s).tabCompany).toBe(counts(s).barCompany);
  });

  it("Posteingang (Reiter Mail ohne Projekt, Zahl am Namen): vor dem Beginn zählt nicht, „Trotzdem zählen“ schon", () => {
    const s0 = base();
    const before = { tab: mailTabCount(s0, { scope: "personal", projectId: null }), name: personalIntakeCount(s0) };
    const s = base((d) => void mail(d, "u-alt", { date: ago(40), project: false }));
    expect(mailTabCount(s, { scope: "personal", projectId: null })).toBe(before.tab);
    expect(personalIntakeCount(s)).toBe(before.name);
    const on = change(s, (d) => setCountAnyway(d, "conv-u-alt", true));
    expect(mailTabCount(on, { scope: "personal", projectId: null })).toBe(before.tab + 1);
    expect(personalIntakeCount(on)).toBe(before.name + 1);
  });

  it("Beginn von Hand: Herkunft sichtbar, verschiebt die Zählung überall, „Automatisch“ stellt zurück", () => {
    const s = base((d) => void mail(d, "m-alt", { date: ago(40) }));
    expect(bergworkStartOf(s)).toMatchObject({ from: "sync" });
    expect(startOrigin(s)).toBe("automatisch: erster Abgleich");
    expect(settledText(s, s.mails.filter((m) => m.id === "m-alt"))).toMatch(/automatisch: erster Abgleich/);
    expect(settledTip(s, s.mails.filter((m) => m.id === "m-alt"))).toMatch(/„Beginn mit berg:work ändern“/);
    // Beginn von Hand vor die Mail: sie zählt überall
    const early = change(s, (d) => setBergworkStart(d, ago(60)));
    expect(bergworkStartOf(early)).toMatchObject({ from: "manual" });
    expect(bergworkStartOf(early).auto).toBe(s.personalSetup![s.me]!.since);
    expect(startOrigin(early)).toBe("von dir gesetzt");
    expect(counts(early)).toEqual(all(1));
    // zurück auf automatisch
    const auto = change(early, (d) => setBergworkStart(d, null));
    expect(auto.personalSetup![auto.me]!.startOverride).toBeUndefined();
    expect(counts(auto)).toEqual(all(0));
    // ungültiges Datum = automatisch
    expect(change(s, (d) => setBergworkStart(d, "kein Datum")).personalSetup![s.me]!.startOverride).toBeUndefined();
  });

  it("ohne since: Herkunft Einrichtung bzw. unbekannt", () => {
    const s = change(base(), (d) => {
      delete d.personalSetup![d.me]!.since;
      d.personalSetup![d.me]!.completedAt = ago(10);
    });
    expect(bergworkStartOf(s)).toMatchObject({ from: "setup" });
    const none = change(s, (d) => void delete d.personalSetup![d.me]!.completedAt);
    expect(bergworkStartOf(none)).toEqual({ from: "none" });
    expect(mailExceptionsTip(none)).not.toMatch(/Beginn/);
  });

  it("Posteingang: dieselbe Mail im Unterordner zählt am Reiter Mail nicht (nur der Posteingang zählt)", () => {
    const s0 = base();
    const before = mailTabCount(s0, { scope: "personal", projectId: null });
    const s = base((d) => void mail(d, "u-ordner", { project: false, folderId: `${personalMailboxId(d)}:custom-unterordner` }));
    expect(mailTabCount(s, { scope: "personal", projectId: null })).toBe(before);
  });
});
