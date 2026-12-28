// Mail-Punkte Rückmeldung 20.11.2026 (echter Modus, Mock-Graph):
// 1) schon vorhandene Outlook-Ordner anzeigen und ganz einem Projekt zuordnen können – jeder eigene Outlook-Ordner zuordenbar, bleibt wo er ist, lösbar; Namensgleichheit
//    nur Vorschlag
// 2) Mails, die älter als ein Jahr sind und vor der Installation kamen, auf Wunsch als erledigt behandeln; beides getrennt wählbar
// 3) der Posteingang gehört nach ganz oben, nicht die RSS-Feeds – Reihenfolge wie Outlook, Systemordner weg

import { describe, expect, it } from "vitest";
import { harness } from "./testing";
import { compareMailFolders, folderSuggestion, linkOutlookFolder, setMailFolderHidden, hiddenMailFolders, unlinkOutlookFolder } from "../domain/mail";
import { unsortedMailCount } from "../domain/intake";
import { bergworkStart, settledByAge } from "../domain/selectors";
import { OLD_MAILS_SETTLED, PRE_START_MAILS_SETTLED, setPersonalBehavior } from "../domain/behavior";
import { completePersonalSetup } from "../domain/onboarding-setup";
import { setDownloadsCountMode } from "../domain/downloads-edit";
import type { State } from "../domain/types";

const ownBox = (s: State) => s.mailboxes.find((b) => b.kind === "personal" && b.ownerId === s.me)!.id;
const daysAgo = (d: number) => new Date(Date.now() - d * 86_400_000).toISOString();

describe("Outlook-Ordner einem Projekt zuordnen (echter Modus)", () => {
  it("beliebiger eigener Ordner: Mails jetzt und künftig im Projekt, Ordner bleibt wo er ist, hält über Abgleiche, lösbar", async () => {
    const h = await harness();
    const me = h.sync.status().account!.email;
    const mb = h.mock.mailbox(me);
    const inbox = [...mb.folders.values()].find((f) => f._wellKnown === "inbox")!;
    mb.folders.set("fld-kunde", { id: "fld-kunde", displayName: "Kunde Meier", parentFolderId: inbox.parentFolderId });
    const m1 = h.mock.receive(me, { subject: "Plan Meier", from: "meier@extern.example", conversationId: "conv-meier-1" });
    m1.parentFolderId = "fld-kunde";
    mb.log.push({ seq: h.mock.tenant.seq++, folder: "fld-kunde", id: m1.id, type: "upsert" });
    await h.pull();
    let s = h.store.getState();
    const folder = s.mailFolders.find((f) => f.graph?.id === "fld-kunde")!;
    expect(folder.kind).toBe("custom");
    expect(folder.parentId).toBeNull();
    const pid = s.projects.find((p) => !p.archived)!.id;

    await h.change((d) => void linkOutlookFolder(d, folder.id, pid));
    s = h.store.getState();
    expect(s.conversations["conv-meier-1"]).toBe(pid);
    await h.pull();
    await h.pull();
    s = h.store.getState();
    let after = s.mailFolders.find((f) => f.graph?.id === "fld-kunde")!;
    expect(after.kind).toBe("project");
    expect(after.projectId).toBe(pid);
    expect(after.parentId).toBeNull();
    expect(after.name).toBe("Kunde Meier");
    // in Outlook weder verschoben noch umbenannt
    expect(mb.folders.get("fld-kunde")!.displayName).toBe("Kunde Meier");
    expect(mb.folders.get("fld-kunde")!.parentFolderId).toBe(inbox.parentFolderId);
    // künftige Mails im Ordner gehören auch zum Projekt
    const m2 = h.mock.receive(me, { subject: "Nachtrag Meier", from: "meier@extern.example", conversationId: "conv-meier-2" });
    m2.parentFolderId = "fld-kunde";
    mb.log.push({ seq: h.mock.tenant.seq++, folder: "fld-kunde", id: m2.id, type: "upsert" });
    await h.pull();
    expect(h.store.getState().conversations["conv-meier-2"]).toBe(pid);

    // Zuordnung lösen: Mails ohne Projekt, Ordner wieder eigener Ordner (auch nach dem Abgleich)
    await h.change((d) => void unlinkOutlookFolder(d, after.id));
    s = h.store.getState();
    expect(s.conversations["conv-meier-1"]).toBeUndefined();
    expect(s.conversations["conv-meier-2"]).toBeUndefined();
    await h.pull();
    await h.pull();
    s = h.store.getState();
    after = s.mailFolders.find((f) => f.graph?.id === "fld-kunde")!;
    expect(after.kind).toBe("custom");
    expect(after.projectId).toBeUndefined();
    expect(after.id).not.toContain(":p:");
    expect(s.conversations["conv-meier-1"]).toBeUndefined();
    // der Ordner in Outlook existiert weiter
    expect(mb.folders.has("fld-kunde")).toBe(true);
    expect(h.mock.violations).toEqual([]);
  });

  it("Namensgleichheit bindet nicht still – nur Vorschlag zum Bestätigen", async () => {
    const h = await harness();
    const me = h.sync.status().account!.email;
    const mb = h.mock.mailbox(me);
    const s0 = h.store.getState();
    const p = s0.projects.find((x) => !x.archived && !s0.mailFolders.some((f) => f.projectId === x.id))!;
    const inbox = [...mb.folders.values()].find((f) => f._wellKnown === "inbox")!;
    mb.folders.set("fld-gleich", { id: "fld-gleich", displayName: p.name, parentFolderId: inbox.parentFolderId });
    const m = h.mock.receive(me, { subject: "Gleich benannt", from: "x@extern.example", conversationId: "conv-gleich" });
    m.parentFolderId = "fld-gleich";
    mb.log.push({ seq: h.mock.tenant.seq++, folder: "fld-gleich", id: m.id, type: "upsert" });
    await h.pull();
    await h.pull();
    const s = h.store.getState();
    const folder = s.mailFolders.find((f) => f.graph?.id === "fld-gleich")!;
    expect(folder.projectId).toBeUndefined();
    expect(s.conversations["conv-gleich"]).toBeUndefined();
    expect(folderSuggestion(s, folder)?.id).toBe(p.id);
  });
});

describe("Ordnerreihenfolge wie Outlook, Systemordner weg", () => {
  it("Posteingang zuerst, eigene alphabetisch (RSS-Feeds nicht oben); Unterordner von Synchronisierungsproblemen fehlen", async () => {
    const h = await harness();
    const me = h.sync.status().account!.email;
    const mb = h.mock.mailbox(me);
    const inbox = [...mb.folders.values()].find((f) => f._wellKnown === "inbox")!;
    const root = inbox.parentFolderId;
    mb.folders.set("fld-rss", { id: "fld-rss", displayName: "RSS-Feeds", parentFolderId: root });
    mb.folders.set("fld-a", { id: "fld-a", displayName: "Angebote", parentFolderId: root });
    mb.folders.set("fld-sync", { id: "fld-sync", displayName: "Synchronisierungsprobleme", parentFolderId: root, _wellKnown: "syncissues" });
    mb.folders.set("fld-konf", { id: "fld-konf", displayName: "Konflikte", parentFolderId: "fld-sync", _wellKnown: "conflicts" });
    mb.folders.set("fld-lok", { id: "fld-lok", displayName: "Lokale Fehler", parentFolderId: "fld-sync" });
    await h.pull();
    const s = h.store.getState();
    const box = ownBox(s);
    const names = s.mailFolders.filter((f) => f.mailboxId === box && f.parentId === null).sort(compareMailFolders).map((f) => f.kind === "custom" || f.kind === "projects" ? f.name : f.kind);
    expect(names.slice(0, 3)).toEqual(["inbox", "drafts", "sent"]);
    expect(names.indexOf("Angebote")).toBeLessThan(names.indexOf("RSS-Feeds"));
    expect(names.indexOf("RSS-Feeds")).toBeGreaterThan(names.indexOf("trash"));
    expect(s.mailFolders.some((f) => ["Synchronisierungsprobleme", "Konflikte", "Lokale Fehler"].includes(f.name))).toBe(false);
    expect(h.mock.violations).toEqual([]);
  });

  it("Ordner persönlich ausblenden und wieder einblenden", async () => {
    const h = await harness();
    await h.change((d) => completePersonalSetup(d));
    const s = h.store.getState();
    const f = s.mailFolders.find((x) => x.kind === "custom" || x.kind === "project")!;
    await h.change((d) => setMailFolderHidden(d, f.id, true));
    expect(hiddenMailFolders(h.store.getState())).toEqual([f.id]);
    await h.change((d) => setMailFolderHidden(d, f.id, false));
    expect(hiddenMailFolders(h.store.getState())).toEqual([]);
  });
});

describe("Alte Mails als erledigt betrachten (nur Zählung, nichts in Outlook)", () => {
  it("älter als 1 Jahr und vor dem Start mit berg:work – je ein Schalter, Voreinstellung an", async () => {
    const h = await harness();
    const me = h.sync.status().account!.email;
    await h.change((d) => completePersonalSetup(d, d.me, new Date(Date.now() - 30 * 86_400_000)));
    const start = bergworkStart(h.store.getState())!;
    expect(start).toBeTruthy();
    // Einrichtung erneut abschließen verschiebt den Beginn nicht
    await h.change((d) => completePersonalSetup(d));
    expect(bergworkStart(h.store.getState())).toBe(start);

    const old = h.mock.receive(me, { subject: "Uralt", from: "a@extern.example", conversationId: "conv-uralt" });
    old.receivedDateTime = daysAgo(400);
    const before = h.mock.receive(me, { subject: "Vor dem Start", from: "b@extern.example", conversationId: "conv-vorher" });
    before.receivedDateTime = daysAgo(60);
    const fresh = h.mock.receive(me, { subject: "Neu", from: "c@extern.example", conversationId: "conv-neu" });
    fresh.receivedDateTime = daysAgo(1);
    await h.pull();
    const s = h.store.getState();
    const mail = (id: string) => s.mails.find((m) => m.graph?.id === id)!;
    // das Abgleichsfenster reicht nicht 400 Tage zurück: dann direkt prüfen
    const uralt = s.mails.find((m) => m.graph?.id === old.id) ?? { ...mail(fresh.id), date: daysAgo(400) };
    expect(settledByAge(s, uralt)).toBe(true);
    expect(settledByAge(s, mail(before.id))).toBe(true);
    expect(settledByAge(s, mail(fresh.id))).toBe(false);
    const box = ownBox(s);
    const all = unsortedMailCount(s, box);

    await h.change((d) => setPersonalBehavior(d, PRE_START_MAILS_SETTLED, false));
    const s2 = h.store.getState();
    expect(settledByAge(s2, mail(before.id))).toBe(false);
    expect(unsortedMailCount(s2, box)).toBe(all + 1);
    expect(settledByAge(s2, uralt)).toBe(true);
    await h.change((d) => setPersonalBehavior(d, OLD_MAILS_SETTLED, false));
    expect(settledByAge(h.store.getState(), uralt)).toBe(false);
    // nichts in Outlook geändert
    expect(h.mock.mailbox(me).messages.get(before.id)!.flag.flagStatus).toBe("notFlagged");
  });

  it("Beginn wird beim ersten Abgleich gemerkt, wenn die Einrichtung schon vorher abgeschlossen war (Bestand)", async () => {
    const h = await harness();
    const done = new Date(Date.now() - 10 * 86_400_000).toISOString();
    await h.change((d) => {
      completePersonalSetup(d);
      d.personalSetup![d.me]!.completedAt = done;
      delete d.personalSetup![d.me]!.since;
    });
    await h.pull();
    expect(h.store.getState().personalSetup![h.store.getState().me]!.since).toBe(done);
  });

  it("still angelegte Einrichtung (Downloads vor dem ersten Start) ist kein Beginn – ältere Mails bleiben offen", async () => {
    const h = await harness();
    await h.change((d) => {
      if (d.personalSetup) delete d.personalSetup[d.me];
      setDownloadsCountMode(d, "all");
    });
    await h.pull();
    const s = h.store.getState();
    expect(s.personalSetup![s.me]).toBeDefined();
    expect(s.personalSetup![s.me]!.since).toBeUndefined();
    expect(bergworkStart(s)).toBeUndefined();
  });
});
