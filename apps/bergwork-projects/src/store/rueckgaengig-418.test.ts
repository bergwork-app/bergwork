// #418: Rückgängig nimmt nur die eigene Änderung zurück – auch bei Personen- und Adresslisten (Zuständige, Termin-
// Teilnehmer, Kategorien). Ich ergänze A, der Abgleich bringt B vom Kollegen, Strg Z: A geht, B bleibt. Bis 0.1.104
// setzte die Umkehr die ganze alte Liste, B fiel heraus (Planner trug B aus, der Termin schickte B eine Absage).
// Nur erfundene Namen.

import { beforeEach, describe, expect, it } from "vitest";
import type { State } from "../domain/types";
import { diffToOps, type GraphOp } from "../graph/ops";
import { applyPatches, diff, produce, type Patch } from "./patches";
import { applyExternal, getState, mutate, mutateTracked, redo, startDemo, undo } from "./store";
import { mergeContacts } from "../domain/contacts";

const personen = () => getState().people.filter((p) => p.email && p.id !== getState().me);
const patchOp = (prev: State, next: State, kind: string, ref: string) => diffToOps(prev, next).find((o): o is GraphOp => "kind" in o && o.kind === kind && o.ref === ref);

beforeEach(async () => {
  await startDemo();
});

describe("Planner-Zuständige", () => {
  it("ich weise A zu, der Abgleich bringt B, Strg Z: A raus, B bleibt – auch beim Schreiben nach Planner", () => {
    const [a, b] = personen();
    const id = getState().tasks[0]!.id;
    applyExternal((d) => {
      const t = d.tasks.find((x) => x.id === id)!;
      t.assigneeIds = [];
      t.graph = { id: "g-aufgabe-418", etag: "e1" };
    });
    mutate("Zuweisen", (d) => void d.tasks.find((x) => x.id === id)!.assigneeIds.push(a!.id));
    applyExternal((d) => void d.tasks.find((x) => x.id === id)!.assigneeIds.push(b!.id));
    const prev = getState();
    undo();
    const next = getState();
    expect(next.tasks.find((x) => x.id === id)!.assigneeIds).toEqual([b!.id]);
    const op = patchOp(prev, next, "task.patch", id)!;
    expect(op.fields!.assigneeIds).toEqual([b!.id]);
    expect(op.base!.assigneeIds).toEqual([a!.id, b!.id]);
    // Wiederholen (nichts dazwischen): genau der Stand vor dem Rückgängig
    redo();
    expect(getState().tasks.find((x) => x.id === id)!.assigneeIds).toEqual([a!.id, b!.id]);
  });

  it("niemand dazwischen: alles wie bisher (genau der alte Wert, auch die Reihenfolge)", () => {
    const [a, b, c] = personen();
    const id = getState().tasks[0]!.id;
    applyExternal((d) => void (d.tasks.find((x) => x.id === id)!.assigneeIds = [c!.id, b!.id]));
    mutate("Zuweisen", (d) => void (d.tasks.find((x) => x.id === id)!.assigneeIds = [a!.id]));
    undo();
    expect(getState().tasks.find((x) => x.id === id)!.assigneeIds).toEqual([c!.id, b!.id]);
  });

  it("ich trage A aus, der Kollege trägt B ein, Strg Z: A kommt zurück, B bleibt", () => {
    const [a, b] = personen();
    const id = getState().tasks[0]!.id;
    applyExternal((d) => void (d.tasks.find((x) => x.id === id)!.assigneeIds = [a!.id]));
    mutate("Austragen", (d) => void (d.tasks.find((x) => x.id === id)!.assigneeIds = []));
    applyExternal((d) => void d.tasks.find((x) => x.id === id)!.assigneeIds.push(b!.id));
    undo();
    expect(getState().tasks.find((x) => x.id === id)!.assigneeIds).toEqual([b!.id, a!.id]);
  });
});

describe("Termin-Teilnehmer", () => {
  it("ich ergänze A, der Abgleich bringt B, Strg Z: nur A bekommt eine Absage, B wird nicht genannt", () => {
    const [a, b] = personen();
    const id = getState().events[0]!.id;
    applyExternal((d) => {
      const e = d.events.find((x) => x.id === id)!;
      e.attendeeIds = [];
      e.external = [];
      e.isOrganizer = true;
      e.ownerId = d.me;
      e.graph = { id: "g-termin-418" };
    });
    mutate("Teilnehmer", (d) => void d.events.find((x) => x.id === id)!.attendeeIds.push(a!.id));
    applyExternal((d) => void d.events.find((x) => x.id === id)!.attendeeIds.push(b!.id));
    const prev = getState();
    undo();
    const next = getState();
    const op = patchOp(prev, next, "event.patch", id)!;
    const an = ((op.data?.aussen as { an?: { email: string; art: string }[] } | undefined)?.an ?? []).map((x) => `${x.art}:${x.email.toLowerCase()}`);
    // Rückfrage (domain/aussen.ts) nennt nur A; B bekäme keine Absage
    expect(an.filter((x) => x.endsWith(b!.email.toLowerCase()))).toEqual([]);
    expect(an).toContain(`cancel:${a!.email.toLowerCase()}`);
    expect(next.events.find((x) => x.id === id)!.attendeeIds).toEqual([b!.id]);
  });

  it("externe Gäste (Adressen): mein Gast geht, der des Kollegen bleibt", () => {
    const id = getState().events[0]!.id;
    applyExternal((d) => void (d.events.find((x) => x.id === id)!.external = []));
    mutate("Gast", (d) => void d.events.find((x) => x.id === id)!.external!.push({ name: "Ilka Sommerfeld", email: "ilka@beispiel.invalid" }));
    applyExternal((d) => void d.events.find((x) => x.id === id)!.external!.push({ name: "Bruno Weidner", email: "Bruno@Beispiel.invalid" }));
    undo();
    expect(getState().events.find((x) => x.id === id)!.external).toEqual([{ name: "Bruno Weidner", email: "Bruno@Beispiel.invalid" }]);
  });
});

describe("Kategorien", () => {
  it("Mail: meine Kategorie geht, die aus Outlook bleibt; vorher ohne Kategorien", () => {
    const id = getState().mails[0]!.id;
    applyExternal((d) => void delete d.mails.find((x) => x.id === id)!.categories);
    mutate("Kategorie", (d) => void (d.mails.find((x) => x.id === id)!.categories = ["Rot"]));
    applyExternal((d) => void d.mails.find((x) => x.id === id)!.categories!.push("Blau"));
    undo();
    expect(getState().mails.find((x) => x.id === id)!.categories).toEqual(["Blau"]);
    redo();
    expect(getState().mails.find((x) => x.id === id)!.categories).toEqual(["Rot", "Blau"]);
    // Wiederholen, nachdem Outlook inzwischen „Gelb“ ergänzt hat: meine kommt dazu, die anderen bleiben
    undo();
    applyExternal((d) => void d.mails.find((x) => x.id === id)!.categories!.push("Gelb"));
    redo();
    expect(getState().mails.find((x) => x.id === id)!.categories).toEqual(["Blau", "Gelb", "Rot"]);
  });

  it("Termin: ebenso; ohne fremde Änderung wird das Feld wieder ganz entfernt", () => {
    const id = getState().events[0]!.id;
    applyExternal((d) => void delete d.events.find((x) => x.id === id)!.categories);
    mutate("Kategorie", (d) => void (d.events.find((x) => x.id === id)!.categories = ["Grün"]));
    undo();
    expect(getState().events.find((x) => x.id === id)!.categories).toBeUndefined();
  });
});

describe("Kontakte (K1)", () => {
  const kontakt = () => getState().contacts[0]!;
  const von = (id: string) => getState().contacts.find((c) => c.id === id)!;
  beforeEach(() => {
    applyExternal((d) => {
      const c = d.contacts[0]!;
      c.phones = ["0761 100"];
      c.emails = ["lena.vogt@beispiel.invalid"];
      c.projectIds = [];
      c.graph = { id: "g-kontakt-418", etag: "ck1" };
    });
  });

  it("Nummer: meine geht, die des Kollegen bleibt – auch im Schreibauftrag; Wiederholen genau zurück", () => {
    const id = kontakt().id;
    mutate("Nummer", (d) => void d.contacts.find((c) => c.id === id)!.phones.push("0171 222"));
    applyExternal((d) => void d.contacts.find((c) => c.id === id)!.phones.push("0761 333"));
    const prev = getState();
    undo();
    const next = getState();
    expect(von(id).phones).toEqual(["0761 100", "0761 333"]);
    const op = patchOp(prev, next, "contact.patch", id)!;
    expect(op.fields!.phones).toEqual(["0761 100", "0761 333"]);
    redo();
    expect(von(id).phones).toEqual(["0761 100", "0171 222", "0761 333"]);
  });

  it("Mailadresse (Groß/Klein egal): meine geht, die des Kollegen bleibt", () => {
    const id = kontakt().id;
    mutate("Mail", (d) => void d.contacts.find((c) => c.id === id)!.emails.push("buero@beispiel.invalid"));
    applyExternal((d) => void d.contacts.find((c) => c.id === id)!.emails.push("Lena.Vogt@Privat.invalid"));
    undo();
    expect(von(id).emails).toEqual(["lena.vogt@beispiel.invalid", "Lena.Vogt@Privat.invalid"]);
    redo();
    expect(von(id).emails).toEqual(["lena.vogt@beispiel.invalid", "buero@beispiel.invalid", "Lena.Vogt@Privat.invalid"]);
  });

  it("Projektzuordnung: meine geht, die des Kollegen bleibt", () => {
    const id = kontakt().id;
    const [p1, p2] = getState().projects;
    mutate("Zuordnen", (d) => void d.contacts.find((c) => c.id === id)!.projectIds.push(p1!.id));
    applyExternal((d) => void d.contacts.find((c) => c.id === id)!.projectIds.push(p2!.id));
    undo();
    expect(von(id).projectIds).toEqual([p2!.id]);
  });

  it("doppelte Kontakte zusammengeführt, Strg Z: beide wieder genau wie vorher", () => {
    const [a, b] = getState().contacts;
    applyExternal((d) => {
      d.contacts[1]!.phones = ["0761 444"];
      d.contacts[1]!.emails = ["zweite@beispiel.invalid"];
    });
    const vorher = { a: structuredClone(von(a!.id)), b: structuredClone(von(b!.id)) };
    mutate("Zusammenführen", (d) => mergeContacts(d, a!.id, b!.id));
    expect(getState().contacts.find((c) => c.id === b!.id)).toBeUndefined();
    undo();
    expect(von(a!.id)).toEqual(vorher.a);
    expect(von(b!.id)).toEqual(vorher.b);
  });

  it("nur bei Kontakten: gleichnamige Felder anderswo bleiben Werte", () => {
    const s = getState();
    const pid = s.projects[0]!.id;
    const { next } = produce(s, (d) => void ((d.projects[0] as unknown as { emails: string[] }).emails = ["x@beispiel.invalid"]));
    const { next: weiter } = produce(next, (d) => void ((d.projects.find((p) => p.id === pid) as unknown as { emails: string[] }).emails = []));
    expect(diff(weiter, next).find((x) => x.path.at(-1) === "emails")).not.toHaveProperty("was");
  });
});

describe("Verträglichkeit", () => {
  it("Patches ohne `was` (Journal, Fenster, gespeicherte Läufe älterer Fassungen): die ganze Liste wie bisher", () => {
    const [a, b] = personen();
    const id = getState().tasks[0]!.id;
    applyExternal((d) => void (d.tasks.find((x) => x.id === id)!.assigneeIds = [a!.id, b!.id]));
    const alt: Patch[] = [{ op: "set", path: ["tasks", { id }, "assigneeIds"], value: [] }];
    const { next } = produce(getState(), (d) => applyPatches(d, alt));
    expect(next.tasks.find((x) => x.id === id)!.assigneeIds).toEqual([]);
  });

  it("`was` nur bei diesen Listen unter einem Eintrag mit ID – andere Listen bleiben Werte", () => {
    const s = getState();
    const { next } = produce(s, (d) => {
      d.tasks[0]!.assigneeIds = ["x"];
      d.tasks[0]!.title = "Neu";
    });
    const p = diff(next, s);
    expect(p.find((x) => x.path.at(-1) === "assigneeIds")).toMatchObject({ op: "set", was: ["x"] });
    expect(p.find((x) => x.path.at(-1) === "title")).not.toHaveProperty("was");
    // gespeichert und wieder gelesen (Journal, Lauf): bleibt anwendbar
    expect(JSON.parse(JSON.stringify(p))).toEqual(p);
  });

  it("„Lauf rückgängig“: gespeicherte Gegenänderung eines Laufs nimmt nur ihre Zuweisung zurück", () => {
    const [a, b] = personen();
    const id = getState().tasks[0]!.id;
    applyExternal((d) => void (d.tasks.find((x) => x.id === id)!.assigneeIds = []));
    const lauf = JSON.parse(JSON.stringify(mutateTracked("Automation", (d) => void d.tasks.find((x) => x.id === id)!.assigneeIds.push(a!.id)))) as Patch[];
    applyExternal((d) => void d.tasks.find((x) => x.id === id)!.assigneeIds.push(b!.id));
    mutate("Lauf rückgängig", (d) => applyPatches(d, lauf));
    expect(getState().tasks.find((x) => x.id === id)!.assigneeIds).toEqual([b!.id]);
  });
});
