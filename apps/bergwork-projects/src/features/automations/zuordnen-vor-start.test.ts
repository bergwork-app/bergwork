// #241-Nachfrage (Rückmeldung 27.11.2026, aus Ps Testkommentar): Wer in den ersten Sekunden nach dem Start eine Mail
// zuordnet – bevor die Engine zuhört (platform/session.ts `startDesktop` startet sie zuletzt) –, bekam „Mailanhänge
// ablegen“ nie für diese Mail. Jetzt zeichnet features/automations/early.ts eigene Änderungen ab dem ersten Bild auf, die
// Engine spielt sie beim Start nach: der Anhang wird danach genau einmal abgelegt.
import "fake-indexeddb/auto";
import { describe, expect, it } from "vitest";
import { getState, mutate, startDemo } from "../../store/store";
import { assignConversation } from "../../domain/mail";
import { builtins } from "./builtins";
import { __test, drainQueue, replayEarly, saveFromCode } from "./engine";
import { EARLY_MAX, recordEarly, takeEarly } from "./early";
import { onAppLog } from "../../platform/applog";

async function settle() {
  for (let i = 0; i < 60; i++) await new Promise((r) => setTimeout(r, 10));
}

async function setup() {
  startDemo();
  __test.reset();
  const b = builtins().find((x) => x.key === "mail-attachments")!;
  const saved = await saveFromCode({ code: b.code(), scope: "personal", enabled: true, builtin: b.key });
  if ("problems" in saved) throw new Error(saved.problems.join("; "));
  const s = getState();
  const mail = s.mails.find((m) => m.direction === "in" && !m.isDraft && !m.shared && m.attachments.length > 0 && !s.conversations[m.conversationId])!;
  const project = s.projects.find((p) => !p.archived && s.fileRoots.some((r) => r.id === `root:${p.id}`))!;
  return { id: saved.def.id, mail, project };
}

const filed = (mailId: string) => getState().files.filter((f) => f.sourceMailId === mailId && f.kind === "file" && !f.trashedAt && !f.mailCopy);
const runsFor = (automationId: string) => (getState().automationRuns ?? []).filter((r) => r.automationId === automationId && r.trigger === "mail.assigned");

describe("Zuordnen vor dem Start der Automationen", () => {
  it("bis 0.1.47: kein Ereignis, kein Lauf, kein Anhang – die Lücke", async () => {
    const { id, mail, project } = await setup();
    mutate("Zuordnen", (d) => assignConversation(d, mail.conversationId, project.id));
    await drainQueue();
    await settle();
    expect(runsFor(id)).toEqual([]);
    expect(filed(mail.id)).toEqual([]);
  });

  it("aufgezeichnet und beim Start nachgespielt: genau ein Lauf, Anhang genau einmal; zweites Nachspielen ändert nichts", async () => {
    const { id, mail, project } = await setup();
    recordEarly();
    mutate("Zuordnen", (d) => assignConversation(d, mail.conversationId, project.id));
    const early = takeEarly();
    expect(early.changes.length).toBeGreaterThan(0);
    // die Engine startet: einmal nachspielen
    replayEarly(early);
    await settle();
    await drainQueue();
    await settle();
    expect(runsFor(id)).toHaveLength(1);
    expect(runsFor(id)[0]!.status).toBe("ok");
    const names = filed(mail.id).map((f) => f.name).sort();
    expect(names).toEqual(mail.attachments.map((a) => a.name).filter(Boolean).sort());
    // dasselbe noch einmal (z. B. Neustart mit derselben Aufzeichnung): kein zweiter Lauf, keine „(2)“-Dateien
    replayEarly(early);
    await settle();
    await drainQueue();
    await settle();
    expect(runsFor(id)).toHaveLength(1);
    expect(filed(mail.id).map((f) => f.name).sort()).toEqual(names);
    // nach dem Abholen zeichnet nichts mehr auf
    mutate("noch etwas", (d) => void (d.mails.find((m) => m.id === mail.id)!.read = true));
    expect(takeEarly().changes).toEqual([]);
  });

  it("Protokoll: Dauer erstes Bild → Engine hört zu; über dem Deckel eine Warnzeile mit der Zahl der verworfenen", async () => {
    await setup();
    recordEarly();
    const mail = getState().mails[0]!;
    for (let i = 0; i < EARLY_MAX + 3; i++) mutate("Lesen", (d) => { const m = d.mails.find((x) => x.id === mail.id)!; m.read = !m.read; });
    const take = takeEarly();
    expect(take.changes).toHaveLength(EARLY_MAX);
    expect(take.dropped).toBe(3);
    expect(take.sinceMs).toBeGreaterThanOrEqual(0);
    const lines: string[] = [];
    const off = onAppLog((level, text) => lines.push(`${level} ${text}`));
    replayEarly(take);
    off();
    expect(lines.some((l) => /^info \[automation\] Start: Engine hört zu \d+ ms nach dem ersten Bild, 50 eigene Änderungen davor nachgespielt$/.test(l)), lines.join("\n")).toBe(true);
    expect(lines.some((l) => /^warn \[automation\] Start: 3 eigene Änderungen vor dem Start verworfen \(Deckel 50\)/.test(l)), lines.join("\n")).toBe(true);
    await settle();
  });
});
