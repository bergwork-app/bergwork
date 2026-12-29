// #258 (Rückmeldung 27.11.2026): der echte Startweg – ab dem ersten Bild werden eigene Änderungen aufgezeichnet
// (features/automations/early.ts), die Engine spielt sie nach, sobald sie zuhört. Seit #264 starten Abgleich und
// `startDesktop` erst nach dem gemalten Bild (`startAfterFirstFrame`, main.tsx). Fehlt dort `recordEarly()`, läuft
// „Mailanhänge ablegen“ für eine in diesen Sekunden zugeordnete Mail nie – dieser Test wird dann rot.
import "fake-indexeddb/auto";
import { describe, expect, it, vi } from "vitest";

// Einlesen der großen Bereiche hält den Start auf, bis der Test es freigibt (wie ein langsamer Büro-PC)
let hydrated: () => void = () => undefined;
const hydration = new Promise<void>((r) => (hydrated = r));
vi.mock("../store/store", async (orig) => ({ ...(await orig<typeof import("../store/store")>()), whenHydrated: () => hydration }));
// was der Start sonst noch tut, spielt hier keine Rolle
vi.mock("./filesync", () => ({ settled: async () => undefined, startFileSync: async () => undefined, startFileViewer: async () => undefined }));
vi.mock("../features/mail/draftJournal", () => ({ recoverDrafts: async () => undefined, flushOpenDrafts: async () => undefined }));

const { getState, mutate, startDemo } = await import("../store/store");
const { assignConversation } = await import("../domain/mail");
const { builtins } = await import("../features/automations/builtins");
const { drainQueue, saveFromCode } = await import("../features/automations/engine");
const { startAfterFirstFrame } = await import("./session");
const { onAppLog } = await import("./applog");

async function settle() {
  for (let i = 0; i < 80; i++) await new Promise((r) => setTimeout(r, 10));
}

describe("Startweg: Zuordnen, bevor die Automationen zuhören", () => {
  it("ab dem ersten Bild aufgezeichnet (auch während der Abgleich startet), die Engine spielt nach: Anhang genau einmal, Protokoll mit Dauer", async () => {
    startDemo();
    const b = builtins().find((x) => x.key === "mail-attachments")!;
    const saved = await saveFromCode({ code: b.code(), scope: "personal", enabled: true, builtin: b.key });
    if ("problems" in saved) throw new Error(saved.problems.join("; "));
    const s = getState();
    const mail = s.mails.find((m) => m.direction === "in" && !m.isDraft && !m.shared && m.attachments.length > 0 && !s.conversations[m.conversationId])!;
    const project = s.projects.find((p) => !p.archived && s.fileRoots.some((r) => r.id === `root:${p.id}`))!;
    const lines: string[] = [];
    const off = onAppLog((_level, text) => lines.push(text));

    // erstes Bild (main.tsx): ab hier wird aufgezeichnet; Abgleich und übriger Start erst nach dem gemalten Bild (#264).
    // Die Person ordnet zu, während der Abgleich noch startet – vor `startDesktop`, also nur von dieser Aufzeichnung erfasst
    let graphStarting = false;
    const started = startAfterFirstFrame(async () => {
      graphStarting = true;
      mutate("Zuordnen", (d) => assignConversation(d, mail.conversationId, project.id));
    });
    for (let i = 0; i < 100 && !graphStarting; i++) await new Promise((r) => setTimeout(r, 10));
    expect(graphStarting).toBe(true);
    // Einlesen fertig: der Start läuft bis zu den Automationen weiter
    hydrated();
    await started;
    await settle();
    await drainQueue();
    await settle();
    off();

    const runs = (getState().automationRuns ?? []).filter((r) => r.automationId === saved.def.id && r.trigger === "mail.assigned");
    expect(runs, lines.filter((l) => l.includes("[automation]")).join("\n")).toHaveLength(1);
    const filed = getState().files.filter((f) => f.sourceMailId === mail.id && f.kind === "file" && !f.trashedAt && !f.mailCopy);
    expect(filed.map((f) => f.name).sort()).toEqual(mail.attachments.map((a) => a.name).sort());
    expect(lines.some((l) => /Start: Engine hört zu \d+ ms nach dem ersten Bild, [1-9]\d* eigene Änderungen davor nachgespielt/.test(l))).toBe(true);
  }, 30_000);
});
