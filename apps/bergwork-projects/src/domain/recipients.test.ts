import { describe, expect, it } from "vitest";
import { seed } from "./seed";
import { emptyFieldSuggestions, recentRecipients, recipientStats, rememberRecipients, searchAddresses } from "./recipients";
import { accountPrefs } from "./account-prefs";
import type { MailMessage, State } from "./types";

const out = (s: State, id: string, to: { name: string; email: string }[], date: string): MailMessage => ({
  ...s.mails.find((m) => m.direction === "out" && m.mailboxId === "mb-alex" && !m.isDraft)!,
  id,
  conversationId: `conv-${id}`,
  to,
  cc: [],
  bcc: [],
  date,
});
const days = (n: number) => new Date(Date.now() - n * 86_400_000).toISOString();

describe("häufige und zuletzt angeschriebene Empfänger", () => {
  it("zählt gesendete Mails aus eigenen Postfächern, Entwürfe nicht", () => {
    const s = seed();
    const before = recipientStats(s).get("neu@example.com");
    expect(before).toBeUndefined();
    // newest sent mail: after every seed mail (the seed dates mails by time of day, some later than "a day ago")
    const newest = new Date(Math.max(Date.now(), ...s.mails.map((m) => Date.parse(m.date)).filter(Number.isFinite)) + 60_000).toISOString();
    s.mails = [...s.mails, out(s, "x1", [{ name: "Neu", email: "Neu@example.com" }], newest), out(s, "x2", [{ name: "Neu", email: "neu@example.com" }], days(2)), { ...out(s, "x3", [{ name: "Neu", email: "neu@example.com" }], days(0)), isDraft: true }];
    expect(recipientStats(s).get("neu@example.com")).toMatchObject({ count: 2, name: "Neu" });
    expect(recentRecipients(s, 1)[0]!.email.toLowerCase()).toBe("neu@example.com");
  });

  it("häufig Angeschriebene stehen beim Tippen oben, auch ohne Kontakt", () => {
    const s = seed();
    const name = "Lenz";
    const first = searchAddresses(s, null, name)[0]!;
    expect(first.email).toBe("c.lenz@studio-lenz.example");
    // ein externer, oft angeschriebener „Lenz“ ohne Kontakt rutscht nach oben
    s.mails = [...s.mails, ...[1, 2, 3, 4].map((n) => out(s, `l${n}`, [{ name: "Ralf Lenz", email: "ralf.lenz@example.com" }], days(n)))];
    const list = searchAddresses(s, null, name);
    expect(list[0]).toMatchObject({ email: "ralf.lenz@example.com", kind: "recent" });
    expect(list.map((a) => a.email)).toContain("c.lenz@studio-lenz.example");
  });

  it("Wortanfang vor Treffer mitten im Wort, auch wenn der andere häufiger angeschrieben wurde; Suchform „muller“", () => {
    const s = seed();
    s.mails = [
      ...s.mails,
      ...[1, 2, 3, 4, 5].map((n) => out(s, `g${n}`, [{ name: "Karl Huber", email: "k.huber@gmail.example" }], days(n))),
      out(s, "m1", [{ name: "Eva Müller", email: "eva@buero.example" }], days(9)),
    ];
    const list = searchAddresses(s, null, "mu");
    expect(list[0]).toMatchObject({ email: "eva@buero.example" });
    expect(searchAddresses(s, null, "muller")[0]).toMatchObject({ email: "eva@buero.example" });
    // „ma“ trifft „gmail“ nur mitten im Wort: Huber steht hinter allen, deren Wort mit „ma“ beginnt
    const ma = searchAddresses(s, null, "ma");
    const huber = ma.findIndex((a) => a.email === "k.huber@gmail.example");
    expect(ma.slice(0, huber < 0 ? ma.length : huber).every((a) => /(^|[\s.@_-])ma/i.test(`${a.name} ${a.email} ${a.hint ?? ""}`))).toBe(true);
    // Wortanfang im Namen vor Wortanfang in der Domain („…@posteo-mail…“)
    expect(ma[0]!.name).toMatch(/(^|\s)Ma/);
  });

  it("Merker beim Senden zählt mit und folgt dem Konto (accountPrefs), ohne doppelt zu zählen", () => {
    const s = seed();
    rememberRecipients([{ name: "Pia Kern", email: "pia.kern@example.com" }, { name: "kaputt", email: "kaputt" }], days(0));
    rememberRecipients([{ name: "pia.kern@example.com", email: "PIA.KERN@example.com" }], days(0));
    expect(accountPrefs().get("mail.recipients")).toMatchObject({ "pia.kern@example.com": [2, expect.any(String), "Pia Kern"] });
    expect(recipientStats(s).get("pia.kern@example.com")).toMatchObject({ count: 2, name: "Pia Kern" });
    expect(searchAddresses(s, null, "pia")[0]).toMatchObject({ email: "pia.kern@example.com", kind: "recent" });
    accountPrefs().remove("mail.recipients");
  });

  it("leeres An-Feld im Projekt: Rollen, dann Team, dann zuletzt Angeschriebene; ohne Projekt zuletzt Angeschriebene", () => {
    const s = seed();
    s.mails = [...s.mails, out(s, "r1", [{ name: "Ralf Lenz", email: "ralf.lenz@example.com" }], days(0))];
    const project = s.projects.find((p) => p.id === "p-sonnenhain")!;
    const roleContacts = new Set(project.roles.flatMap((r) => r.contactIds));
    const list = emptyFieldSuggestions(s, "p-sonnenhain");
    expect(list.length).toBeLessThanOrEqual(8);
    expect(roleContacts.has(list[0]!.id)).toBe(true);
    const team = list.findIndex((a) => a.kind === "person");
    expect(team).toBeGreaterThan(0);
    expect(list.slice(team).some((a) => a.kind === "person" && project.memberIds.includes(a.id))).toBe(true);
    expect(list.map((a) => a.email)).toContain("ralf.lenz@example.com");

    const plain = emptyFieldSuggestions(s, null);
    expect(plain[0]!.email).toBe("ralf.lenz@example.com");
    // schon eingetragene fallen weg, keine Adresse doppelt
    const without = emptyFieldSuggestions(s, null, ["RALF.LENZ@example.com"]);
    expect(without.map((a) => a.email)).not.toContain("ralf.lenz@example.com");
    expect(new Set(list.map((a) => a.email.toLowerCase())).size).toBe(list.length);
  });
});

describe("Vorschläge je Adresse einmal", () => {
  it("Kollege als Person und in zwei Kontaktlisten: einmal, als Person (Rückmeldung 26.11.2026)", () => {
    const s = seed();
    const mira = s.people.find((p) => p.id === "u-mira")!;
    const base = s.contacts[0]!;
    s.contacts = [...s.contacts, { ...base, id: "c-dup1", name: mira.name, emails: [mira.email.toUpperCase()] }, { ...base, id: "c-dup2", name: mira.name, emails: [mira.email] }];
    const first = mira.name.split(" ")[0]!.slice(0, 3);
    const hits = searchAddresses(s, null, first).filter((a) => a.email.toLowerCase() === mira.email.toLowerCase());
    expect(hits).toHaveLength(1);
    expect(hits[0]!.kind).toBe("person");
  });
});


it("ordnet die genaue Adresse vor dem häufigeren ähnlichen Treffer ein", () => {
  const s = seed();
  const email = "lea.moos@wald.example";
  s.contacts.push({ ...s.contacts[0]!, id: "exakt", name: "Lea Moos", emails: [email] });
  s.mails = [...s.mails, out(s, "oft", [{ name: "Leo Moos", email: "leamoos@wald.example" }], days(0))];
  expect(searchAddresses(s, null, email.toUpperCase())[0]?.email).toBe(email);
});
