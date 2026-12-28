// Mailentwürfe aus Vorlagen: Neu-Einsetzen ohne Handarbeit zu überschreiben, mehrere Empfänger.

import { describe, expect, it } from "vitest";
import { seed } from "./seed";
import type { MailMessage, State } from "./types";
import { instantiate, resolveRecipients, saveAsTemplate } from "./templates";
import { refillDraft, refillText } from "./refill";

const NOW = new Date("2026-11-12T10:00:00Z");
const ctl = (s: State, id: string) => ({ project: s.projects.find((p) => p.id === id)!, state: s });

/** Projekt aus der Vermessungsvorlage mit einem Entwurf an f{roles.auftraggeber.email} */
function setup(contacts = ["c-roth"]) {
  const s = seed();
  const t = s.templates.find((x) => x.id === "tpl-verm")!;
  t.mailDrafts = [{ to: "f{rollen.auftraggeber.email}; kanzlei@notar-wolf.example", subject: "Flst. f{variablen.flurstueck} – f{projekt.name}", body: "Hallo f{rollen.auftraggeber.name},\nGemarkung f{variablen.gemarkung}, Flst. f{variablen.flurstueck}.\nGruß" }];
  const id = instantiate(s, { templateId: "tpl-verm", name: "Testprojekt", number: "26-099", ownerId: "u-alex", roleContacts: { auftraggeber: contacts }, variables: { flurstueck: "3", gemarkung: "Talheim" }, now: NOW });
  const draft = s.mails.find((m) => m.isDraft && s.conversations[m.conversationId] === id)!;
  const setVar = (key: string, value: string) => (s.projects.find((p) => p.id === id)!.variables.find((v) => v.key === key)!.value = value);
  return { s, id, draft, setVar };
}

describe("Neu-Einsetzen: nur Platzhalterstellen", () => {
  it("unveränderter Entwurf = frisch gefüllte Vorlage", () => {
    const { s, id, draft, setVar } = setup();
    setVar("flurstueck", "17/2");
    const r = refillDraft(draft, ctl(s, id));
    expect(r.subject).toBe("Flst. 17/2 – Testprojekt");
    expect(r.body).toBe("Hallo Daniel Roth,\nGemarkung Talheim, Flst. 17/2.\nGruß");
    expect(r.skipped).toBe(0);
  });

  it("Handarbeit bleibt, unberührte Werte werden aktualisiert, kurze Werte nicht global ersetzt", () => {
    const { s, id, draft, setVar } = setup();
    // Nutzer: eigener Satz mit einer „3“, Gruß geändert, Gemarkung von Hand überschrieben
    const mine = "Hallo Daniel Roth,\nGemarkung Talheim-Nord, Flst. 3.\nBitte 3 Exemplare.\nViele Grüße";
    setVar("flurstueck", "17/2");
    setVar("gemarkung", "Seefelden");
    const r = refillDraft({ ...draft, body: mine }, ctl(s, id));
    expect(r.body).toBe("Hallo Daniel Roth,\nGemarkung Talheim-Nord, Flst. 17/2.\nBitte 3 Exemplare.\nViele Grüße");
    expect(r.skipped).toBe(1);
    // gelöschter Wert kommt nicht wieder
    const gone = refillDraft({ ...draft, body: "Hallo,\nGemarkung Talheim, Flst. 3.\nGruß" }, ctl(s, id));
    expect(gone.body).toBe("Hallo,\nGemarkung Seefelden, Flst. 17/2.\nGruß");
  });

  it("sichtbare f{…} werden nachgetragen, fehlende ehrlich gemeldet; alte Entwürfe: nur f{…} ersetzen", () => {
    const { s, id, draft, setVar } = setup();
    setVar("gemarkung", "");
    const empty = refillDraft(draft, ctl(s, id));
    expect(empty.body).toContain("Gemarkung f{variablen.gemarkung},");
    expect(empty.missing).toEqual(["f{variablen.gemarkung}"]);
    setVar("gemarkung", "Seefelden");
    const typed = refillDraft({ ...draft, ...empty, body: `${empty.body}\nPS f{projekt.nummer}` }, ctl(s, id));
    expect(typed.body).toBe("Hallo Daniel Roth,\nGemarkung Seefelden, Flst. 3.\nGruß\nPS 26-099");
    expect(typed.missing).toEqual([]);
    // alter Entwurf ohne Aufzeichnung: Handtext und alte Werte bleiben, nur f{…} wird ersetzt
    const old = { ...draft, body: "Flst. 3, f{variablen.gemarkung}", templateSource: { ...draft.templateSource!, filled: undefined } };
    expect(refillDraft(old, ctl(s, id)).body).toBe("Flst. 3, Seefelden");
  });

  it("an einen Wert angeklebte Eingabe gilt als Handänderung", () => {
    const r = refillText("Hallo f{a}!", "Hallo Müllerin!", ["Müller"], ["Maier"], (x) => x);
    expect(r).toMatchObject({ text: "Hallo Müllerin!", skipped: 1 });
    expect(refillText("Hallo f{a}!", "Hallo Herr Müller!", ["Müller"], ["Maier"], (x) => x).text).toBe("Hallo Herr Maier!");
  });
});

describe("Mehrere Empfänger", () => {
  it("An-Feld mit Komma/Semikolon, Rolle mit mehreren Kontakten → alle", () => {
    const { s, id, draft } = setup(["c-roth", "c-sommer"]);
    expect(draft.to.map((a) => a.email)).toEqual(["daniel.roth@posteo-mail.example", "erika.sommer@mailbox.example", "kanzlei@notar-wolf.example"]);
    expect(draft.to[0]!.name).toBe("Daniel Roth");
    expect(resolveRecipients("a@x.de, f{rollen.unbekannt.email}", ctl(s, id))).toMatchObject({ to: [{ email: "a@x.de" }], problems: [{ token: "f{rollen.unbekannt.email}" }] });
    // alter Einzelwert bleibt gültig
    expect(resolveRecipients("f{roles.auftraggeber.email}", ctl(s, id)).to).toHaveLength(2);
  });

  it("Neu-Einsetzen: Handempfänger bleiben, Rollenempfänger folgen dem Projekt, entfernte kommen nicht wieder", () => {
    const { s, id, draft } = setup();
    const role = s.projects.find((p) => p.id === id)!.roles.find((r) => r.key === "auftraggeber")!;
    role.contactIds = ["c-sommer"];
    const to = [...draft.to.filter((a) => !a.email.startsWith("kanzlei")), { name: "Clara Lenz", email: "c.lenz@studio-lenz.example" }];
    expect(refillDraft({ ...draft, to }, ctl(s, id)).to.map((a) => a.email)).toEqual(["c.lenz@studio-lenz.example", "erika.sommer@mailbox.example"]);
  });

  it("Vorlage aus Projekt übernimmt alle Empfänger, Rollenadressen als Platzhalter", () => {
    const { s, id, draft } = setup();
    draft.to.push({ name: "Clara Lenz", email: "c.lenz@studio-lenz.example" });
    const plain: MailMessage = { ...draft, id: "m-plain", templateSource: undefined, to: [draft.to[0]!, { name: "x", email: "x@y.de" }] };
    s.mails.push(plain);
    const tpl = saveAsTemplate(s, { projectId: id, name: "Neu", description: "", include: { folders: false, buckets: false, tasks: false, variables: false, roles: true }, draftMailIds: [draft.id, plain.id] });
    const drafts = s.templates.find((t) => t.id === tpl)!.mailDrafts;
    expect(drafts[0]!.to).toBe("f{roles.auftraggeber.email}, kanzlei@notar-wolf.example, c.lenz@studio-lenz.example");
    expect(drafts[1]!.to).toBe("f{roles.auftraggeber.email}, x@y.de");
  });
});
