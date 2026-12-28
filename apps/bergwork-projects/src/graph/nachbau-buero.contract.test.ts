// Büro-Tag gegen den Mock im Profil „buero“ (Antworten wie der echte Büro-Mandant laut Protokollen 11/2026,
// interne Notiz mock-buero-profil): zwei Konten auf zwei Geräten, Abgleich, Aufgabe mit Anhang gleich wieder
// löschen (Planner 409 bei veraltetem ETag), Mail ablegen, Termin, Kalender eines Kollegen ohne Freigabe, geteiltes
// Postfach ohne Zugriff, App-Ordner abgelehnt, Planner gedrosselt. Erwartung: nur fachlich richtige Hinweise, nichts
// doppelt, nichts verloren, Warteschlange leer, Anfragen je Abgleich begrenzt.

import { afterAll, afterEach, describe, expect, it } from "vitest";
import { seed } from "../domain/seed";
import { addTask, deleteTask } from "../domain/tasks";
import { addEvent } from "../domain/calendar";
import { assignConversation } from "../domain/mail";
import { attachFilesToTask } from "../domain/dnd";
import { toggleCalendar } from "../domain/onboarding-setup";
import { getHinweise, resetHinweise } from "../platform/hinweise";
import type { FileNode } from "../domain/types";
import { dumpRequests, harness } from "./testing";
import { createMockGraph } from "./mock/server";
import { b64, putFile } from "./mock/store";
import { resetThrottle, setThrottleClock, throttleState } from "./throttle";

const s0 = seed();
const mail = (id: string) => s0.people.find((p) => p.id === id)!.email;
const FLORIAN = mail("u-tobias");
const MARTIN = mail("u-alex");
const P = "p-uferbogen";
const GETEILT = s0.mailboxes.find((m) => m.id === s0.company.sharedMailboxId)!.address;
/** obere Grenze der Anfragen je Abgleich (Endlosschleifen fallen auf) */
const MAX_ANFRAGEN = 800;

type H = Awaited<ReturnType<typeof harness>>;

afterAll(() => dumpRequests());
afterEach(() => {
  setThrottleClock(() => Date.now());
  resetThrottle();
});

describe("Nachbau Büro: ein Büro-Tag mit zwei Konten", () => {
  it("Abgleich, Aufgabe mit Anhang anlegen und gleich löschen, Mail ablegen, Termin, Kollegen-Kalender ohne Freigabe", async () => {
    let jetzt = Date.now();
    const now = () => jetzt;
    setThrottleClock(now);
    resetHinweise();
    const mock = createMockGraph({ profil: "buero" });
    mock.ohnePostfachZugriff(GETEILT, MARTIN);
    const florian = await harness({ mock, user: FLORIAN, now });
    const martin = await harness({ mock, user: MARTIN, now });
    const alle = [florian, martin];
    // Kollege mit Konto im Mandanten, Kalender nicht freigegeben
    const konten = new Set([...mock.tenant.users.values()].map((u) => u.mail.toLowerCase()));
    const kollege = florian.store.getState().people.find((p) => p.email && konten.has(p.email.toLowerCase()) && p.email !== FLORIAN && p.email !== MARTIN)!;
    expect(kollege, "Kollege im Mandanten").toBeTruthy();
    mock.mailbox(kollege.email).calendarAccess = "denied";

    /**
     * ein Abgleich mit Warteschlange; Uhr danach über jede Drosselung hinaus. Seit #332 wartet eine Änderung höchstens
     * 20 s auf Retry-After (der Mock antwortet bis 120 s), Längeres holt die Warteschlange nach Ablauf nach
     */
    const runde = async (h: H) => {
      const n = mock.requests.length;
      await h.pull();
      for (let i = 0; i < 10 && h.sync.queue.size; i += 1) await h.sync.flush();
      jetzt += Math.max(130_000, ...Object.values(throttleState()).map((ms) => ms + 1000));
      for (let i = 0; i < 10 && h.sync.queue.size; i += 1) {
        for (const o of h.sync.queue.ops) o.nextAt = 0;
        await h.sync.flush();
      }
      const anzahl = mock.requests.length - n;
      expect(anzahl, `Anfragen eines Abgleichs (${h === florian ? "Florian" : "Martin"})`).toBeLessThan(MAX_ANFRAGEN);
      jetzt += 130_000;
      return anzahl;
    };
    const tag = async () => {
      for (const h of alle) await runde(h);
    };
    // beide im Projektteam (projekt.json des Mocks kennt nur die Beispiel-IDs; wie team-geltung.contract.test.ts)
    const meM = martin.store.getState().me;
    await florian.change((d) => {
      const p = d.projects.find((x) => x.id === P)!;
      for (const who of [d.me, meM]) if (!p.memberIds.includes(who)) p.memberIds.push(who);
    });
    await tag();

    // Aufgabe anlegen, Datei anhängen, gleich wieder löschen (Details-PATCH ändert den Aufgaben-ETag → 409)
    await florian.change((d) => void addTask(d, { projectId: P, title: "Bürotag Aufgabe", assigneeIds: [d.me] }));
    await runde(florian);
    const t = florian.store.getState().tasks.find((x) => x.title === "Bürotag Aufgabe")!;
    expect(t.graph?.id, "in Planner angelegt").toBeTruthy();
    const root = florian.store.getState().fileRoots.find((r) => r.projectId === P && r.kind === "project")!;
    const ordner = root.storage!.path.split("/").filter(Boolean).pop()!;
    const drive = [...mock.tenant.drives.values()].find((d) => [...d.items.values()].some((i) => i.folder && i.name === ordner))!;
    const folder = [...drive.items.values()].find((i) => i.folder && i.name === ordner)!;
    putFile(drive, folder.id, "Bürotag.pdf", b64("%PDF bürotag"), "application/pdf");
    const datei: FileNode = { id: "f-buerotag", rootId: root.id, parentId: null, name: "Bürotag.pdf", kind: "file", mime: "application/pdf", size: 12, createdAt: "", modifiedAt: "", modifiedBy: florian.store.getState().me };
    florian.store.applyExternal((s) => void s.files.push(datei));
    await florian.change((d) => void attachFilesToTask(d, t.id, [datei.id]));
    await florian.change((d) => void deleteTask(d, t.id));
    await runde(florian);
    expect(mock.tenant.tasks.has(t.graph!.id!), "in Planner gelöscht").toBe(false);

    // Martin legt eine Aufgabe an: Florian sieht sie genau einmal
    await martin.change((d) => void addTask(d, { projectId: P, title: "Bürotag Martin", assigneeIds: [d.me] }));
    await runde(martin);

    // Mail ablegen
    const msg = mock.receive(FLORIAN, { subject: "Bürotag Mail", from: "aussen@example.org" });
    await runde(florian);
    const m = florian.store.getState().mails.find((x) => x.graph?.id === msg.id)!;
    expect(m, "Mail abgerufen").toBeTruthy();
    await florian.change((d) => assignConversation(d, m.conversationId, P));

    // Termin
    const morgen = new Date(jetzt + 86_400_000);
    morgen.setUTCHours(9, 0, 0, 0);
    await florian.change((d) => void addEvent(d, { title: "Bürotag Termin", start: morgen.toISOString(), end: new Date(morgen.getTime() + 3_600_000).toISOString(), projectId: P }));

    // Kalender eines Kollegen ohne Freigabe
    await florian.change((d) => toggleCalendar(d, kollege.id, true));

    for (let i = 0; i < 3; i += 1) await tag();

    // nichts verloren, nichts doppelt
    for (const h of alle) {
      const s = h.store.getState();
      const wer = h === florian ? "Florian" : "Martin";
      expect(s.tasks.filter((x) => x.title === "Bürotag Aufgabe" && !x.deleted), `${wer}: gelöschte Aufgabe bleibt weg`).toEqual([]);
      expect(s.tasks.filter((x) => x.title === "Bürotag Martin" && !x.deleted).length, `${wer}: Martin' Aufgabe genau einmal`).toBe(1);
      expect(h.sync.queue.size, `${wer}: Warteschlange leer`).toBe(0);
    }
    const sf = florian.store.getState();
    const mails = sf.mails.filter((x) => x.subject === "Bürotag Mail");
    const wo = JSON.stringify(mails.map((x) => ({ box: x.mailboxId, folder: x.folderId })));
    // eigenes Postfach einmal, dazu höchstens die Kopie im Projekt (geteilte Ablage)
    expect(mails.filter((x) => !x.mailboxId.startsWith("share:")).length, `Mail genau einmal im Postfach: ${wo}`).toBe(1);
    expect(mails.filter((x) => x.mailboxId.startsWith("share:")).length, `höchstens eine Projektkopie: ${wo}`).toBeLessThanOrEqual(1);
    expect(sf.conversations[m.conversationId], "Mail im Projekt").toBe(P);
    expect(sf.events.filter((e) => e.title === "Bürotag Termin").length, "Termin genau einmal").toBe(1);
    expect([...mock.mailbox(FLORIAN).events.values()].filter((e) => e.subject === "Bürotag Termin").length, "Termin genau einmal in Outlook").toBe(1);
    expect(sf.graph?.calendarAccess?.[kollege.id], "Kollegen-Kalender: nicht freigegeben").toBe("denied");

    // Hinweise: nur fachlich richtige (Kalender nicht freigegeben)
    const hinweise = getHinweise().filter((x) => !/kalender|calendar|freigabe/i.test(x.key));
    const fehler = mock.allRequests().filter((r) => r.status >= 400 && r.status !== 429).map((r) => `${r.method} ${r.path.split("?")[0]} ${r.status}`);
    expect(hinweise.map((x) => JSON.stringify(x).slice(0, 400)), `Fehlerantworten:\n${[...new Set(fehler)].join("\n")}`).toEqual([]);
    expect(mock.violations).toEqual([]);

    // ruhiger Abgleich danach: nicht mehr Anfragen als ein normaler
    const ruhig = await runde(florian);
    expect(ruhig).toBeLessThan(MAX_ANFRAGEN / 2);
  });
});
