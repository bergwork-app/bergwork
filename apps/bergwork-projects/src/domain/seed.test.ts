import { describe, expect, it } from "vitest";
import { seed } from "./seed";
import { openCountOf, personalGroup, progressOf } from "./selectors";
import { assignConversation } from "./mail";
import { clockOut, openActivity, openWork, startActivity } from "./time";
import { instantiate, resolve } from "./templates";

describe("Beispieldaten", () => {
  it("sind zusammenhängend", () => {
    const s = seed();
    expect(s.projects.length).toBe(6);
    expect(progressOf(s, "p-lindenweg").percent).toBe(100);
    expect(personalGroup(s, "p-kirchplatz")).toBe("waiting");
    expect(personalGroup(s, "p-sonnenhain")).toBe("active");
    // Eingangsablage für zugeordnete Mails mit Anhängen
    const inbox = s.files.find((f) => f.rootId === "root:p-sonnenhain" && f.name === "01_Eingang")!;
    expect(s.files.filter((f) => f.parentId === inbox.id).length).toBeGreaterThanOrEqual(3);
    expect(openWork(s)).toBeTruthy();
    expect(openActivity(s)?.projectId).toBe("p-sonnenhain");
  });

  it("ordnet Konversationen zu und legt Anhänge genau einmal ab", () => {
    const s = seed();
    const before = s.files.length;
    assignConversation(s, "conv-maier-anfrage", "p-muehlenhof");
    const added = s.files.length - before;
    expect(added).toBe(3); // Ordner + 2 Anhänge
    assignConversation(s, "conv-maier-anfrage", "p-muehlenhof");
    expect(s.files.length - before).toBe(3);
    expect(openCountOf(s, "p-muehlenhof", "personal").mails).toBe(1);
    expect(s.contacts.filter((c) => c.emails.includes("maier.muehlenhof@landpost.example")).length).toBe(1);
  });

  it("Tätigkeit startet Arbeitszeit, Ausstempeln beendet beides", () => {
    const s = seed();
    clockOut(s);
    expect(openWork(s)).toBeUndefined();
    startActivity(s, "p-uferbogen");
    expect(openWork(s)).toBeTruthy();
    expect(openActivity(s)?.projectId).toBe("p-uferbogen");
    clockOut(s);
    expect(openActivity(s)).toBeUndefined();
  });

  it("legt Projekte aus Vorlage mit aufgelösten Entwürfen an", () => {
    const s = seed();
    const id = instantiate(s, { templateId: "tpl-verm", name: "Test", number: "26-999", ownerId: "u-alex", variables: { gemarkung: "Talheim", flurstueck: "1" }, roleContacts: { auftraggeber: ["c-roth"] } });
    expect(s.tasks.filter((t) => t.projectId === id).length).toBe(7);
    const draft = s.mails.find((m) => m.isDraft && s.conversations[m.conversationId] === id)!;
    expect(draft.subject).toBe("Auftragsbestätigung 26-999 – Test");
    expect(draft.to[0]?.email).toBe("daniel.roth@posteo-mail.example");
    const r = resolve("f{variablen.unbekannt} \\f{literal}", { state: s, project: s.projects.find((p) => p.id === id) });
    expect(r.problems.length).toBe(1);
    expect(r.text).toContain("f{literal}");
  });
});
