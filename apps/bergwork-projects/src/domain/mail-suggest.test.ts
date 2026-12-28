import { describe, expect, it } from "vitest";
import { seed } from "./seed";
import { projectSuggestion, recentMailProjects } from "./mail-suggest";
import { assignConversation } from "./mail";

describe("Projekt-Vorschlag beim Zuordnen (nur feste Daten)", () => {
  it("schlägt das Projekt vor, in dem der Absender eine Rolle hat – mit Rolle als Grund", () => {
    const s = seed();
    const sug = projectSuggestion(s, "conv-maier-anfrage");
    expect(sug?.projectId).toBe("p-muehlenhof");
    expect(sug?.reasons[0]).toMatchObject({ kind: "role", name: "Georg Maier", role: "Auftraggeber" });
  });

  it("rät nicht aus dem Text: unbekannter Absender ohne Projektbezug → kein Vorschlag", () => {
    const s = seed();
    // Bodengutachten „Sonnenhalde“ im Betreff – Nina Sauter ist aber in keinem Projekt Kontakt
    const sauter = s.contacts.find((c) => c.id === "c-sauter")!;
    sauter.projectIds = [];
    for (const p of s.projects) for (const r of p.roles) r.contactIds = r.contactIds.filter((id) => id !== "c-sauter");
    for (const id of Object.keys(s.conversations)) if (s.mails.some((m) => m.conversationId === id && m.from.email === sauter.emails[0])) delete s.conversations[id];
    expect(projectSuggestion(s, "conv-sauter")).toBeNull();
  });

  it("frühere Mails des Absenders zählen als Grund", () => {
    const s = seed();
    const sauter = s.contacts.find((c) => c.id === "c-sauter")!;
    sauter.projectIds = [];
    for (const p of s.projects) for (const r of p.roles) r.contactIds = r.contactIds.filter((id) => id !== "c-sauter");
    const mail = s.mails.find((m) => m.conversationId === "conv-sauter")!;
    s.mails.push({ ...mail, id: "m-alt", conversationId: "conv-sauter-alt", date: "2026-10-01T09:00:00.000Z" });
    assignConversation(s, "conv-sauter-alt", "p-sonnenhain");
    const sug = projectSuggestion(s, "conv-sauter");
    expect(sug?.projectId).toBe("p-sonnenhain");
    // Zuordnen legt den Absender als Kontakt im Projekt an (domain/mail.ts suggestContact) – beide Gründe zählen
    expect(sug?.reasons).toContainEqual({ kind: "history", name: "Nina Sauter", count: 1 });
  });

  it("bei Gleichstand kein Vorschlag (lieber nichts als geraten)", () => {
    const s = seed();
    const maier = s.contacts.find((c) => c.id === "c-maier")!;
    const other = s.projects.find((p) => p.id !== "p-muehlenhof" && !p.archived)!;
    other.roles.find((r) => r.kind !== "person")!.contactIds.push(maier.id);
    expect(projectSuggestion(s, "conv-maier-anfrage")).toBeNull();
  });

  it("schlägt das schon zugeordnete Projekt nicht noch einmal vor", () => {
    const s = seed();
    assignConversation(s, "conv-maier-anfrage", "p-muehlenhof");
    expect(projectSuggestion(s, "conv-maier-anfrage")?.projectId).not.toBe("p-muehlenhof");
  });

  it("zuletzt verwendet: Projekte mit den neuesten zugeordneten Mails, ohne archivierte", () => {
    const s = seed();
    const recent = recentMailProjects(s);
    expect(recent.length).toBeGreaterThan(0);
    expect(recent.length).toBeLessThanOrEqual(4);
    for (const id of recent) expect(s.projects.find((p) => p.id === id)?.archived).toBeFalsy();
  });
});
