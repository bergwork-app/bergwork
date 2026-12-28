// Großer Prüfmandant (`?seed=gross`): Umfang wie im Messrahmen verlangt, Verweise stimmen.

import { afterEach, describe, expect, it, vi } from "vitest";
import { GROSS, seedGross } from "./seed-gross";

describe("seed-gross", () => {
  const started = performance.now();
  const s = seedGross();
  const ms = performance.now() - started;

  it("hat den verlangten Umfang", () => {
    expect(s.projects.length).toBe(GROSS.projects);
    expect(s.people.length).toBe(GROSS.people);
    expect(s.mails.filter((m) => !m.id.startsWith("m-gs")).length).toBe(GROSS.mails);
    // geteilte Projektmails der Kollegen (Kopien im Projektordner)
    expect(s.mails.filter((m) => m.shared).length).toBeGreaterThan(1000);
    expect(s.tasks.length).toBeGreaterThanOrEqual(GROSS.tasks);
    expect(s.events.length).toBe(GROSS.events);
    expect(s.events.filter((e) => e.recurrence).length).toBeGreaterThan(100);
    expect(s.contacts.length).toBe(GROSS.contacts);
    expect(s.pages.length).toBe(GROSS.pages);
    expect(s.chat.length).toBe(GROSS.chat);
    const first = Math.min(...s.work.map((w) => Date.parse(w.start)));
    expect((Date.now() - first) / 86_400_000).toBeGreaterThan(700);
    console.info(`seedGross: ${Math.round(ms)} ms, ${(JSON.stringify(s).length / 1e6).toFixed(1)} MB, ${s.work.length} Arbeits-, ${s.activities.length} Tätigkeitssegmente, ${s.mails.filter((m) => m.shared).length} geteilte Mails, ${s.files.length} Dateiknoten`);
  });

  it("verweist nur auf vorhandene Objekte", () => {
    const projects = new Set(s.projects.map((p) => p.id));
    const buckets = new Set(s.buckets.map((b) => b.id));
    const folders = new Set(s.mailFolders.map((f) => f.id));
    const channels = new Set(s.channels.map((c) => c.id));
    const sections = new Set(s.sections.map((x) => x.id));
    const work = new Set(s.work.map((w) => w.id));
    expect(s.tasks.every((t) => projects.has(t.projectId) && buckets.has(t.bucketId))).toBe(true);
    // geteilte Projektmails liegen im Projektordner, nicht in einem Outlook-Ordner (domain/mail-share.ts)
    expect(s.mails.every((m) => !!m.shared || folders.has(m.folderId))).toBe(true);
    expect(s.chat.every((m) => channels.has(m.channelId))).toBe(true);
    expect(s.pages.every((p) => sections.has(p.sectionId))).toBe(true);
    expect(s.activities.filter((a) => a.id.startsWith("act-g")).every((a) => work.has(a.workIntervalId) && projects.has(a.projectId))).toBe(true);
    expect(Object.values(s.conversations).every((p) => projects.has(p))).toBe(true);
    // nichts Vergangenes in der Zukunft
    const now = Date.now();
    expect(s.mails.every((m) => Date.parse(m.date) <= now)).toBe(true);
    expect(s.chat.every((m) => Date.parse(m.at) <= now)).toBe(true);
  });
});

describe("seed-gross zu jeder Uhrzeit", () => {
  afterEach(() => void vi.useRealTimers());
  for (const [h, m] of [[0, 30], [8, 0], [12, 0], [23, 30]] as const) {
    it(`nichts Vergangenes in der Zukunft um ${h}:${String(m).padStart(2, "0")}`, () => {
      const now = new Date(2026, 10, 16, h, m); // Montag
      // Die Standarddaten darunter (seed()) rechnen mit der Systemuhr – sonst hängt der Test vom echten Datum ab
      vi.useFakeTimers({ now, toFake: ["Date"] });
      const s = seedGross(now);
      expect(s.mails.every((x) => Date.parse(x.date) <= now.getTime())).toBe(true);
      expect(s.chat.every((x) => Date.parse(x.at) <= now.getTime())).toBe(true);
    });
  }
});
