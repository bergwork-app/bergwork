// Beispieldaten zu jeder Uhrzeit: Vergangenes (Mails, Chat, Dateien, Notizen, Zeiten) liegt nie in der Zukunft,
// sonst landen neue Nachrichten nachts nicht am Ende (früher: „heute 09:02“ um 00:30).
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { seed } from "./seed";
import { edgeSeed } from "./seed-edge";
import { conversationThread, replyInput, sendMail } from "./mail-actions";
import { projectChannel, rootMessages, sendChat } from "./chat";
import type { State } from "./types";

const TIMES = ["2026-11-12T00:30", "2026-11-12T08:00", "2026-11-12T12:00", "2026-11-12T23:30", "2026-11-16T00:30", "2026-11-15T10:00"];
const ISO = /^\d{4}-\d{2}-\d{2}T/;
/** Darf in der Zukunft liegen: Termine */
const FUTURE_OK = /^\.events\[/;

function futureStamps(s: State, now: number): string[] {
  const out: string[] = [];
  const walk = (v: unknown, path: string) => {
    if (typeof v === "string") {
      if (ISO.test(v) && Date.parse(v) > now && !FUTURE_OK.test(path)) out.push(`${path} = ${v}`);
    } else if (Array.isArray(v)) v.forEach((x, i) => walk(x, `${path}[${i}]`));
    else if (v && typeof v === "object") for (const [k, x] of Object.entries(v)) walk(x, `${path}.${k}`);
  };
  walk(s, "");
  return out;
}

describe.each(TIMES)("Beispieldaten um %s", (time) => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date(time));
  });
  afterEach(() => vi.useRealTimers());

  it("Vergangenes liegt nicht in der Zukunft (normal und Grenzfälle)", () => {
    expect(futureStamps(seed(), Date.now())).toEqual([]);
    expect(futureStamps(edgeSeed(), Date.now())).toEqual([]);
  });

  it("Arbeitszeiten je Person überschneiden sich nicht", () => {
    const s = seed();
    for (const p of s.people) {
      const work = s.work.filter((w) => w.userId === p.id).sort((a, b) => a.start.localeCompare(b.start));
      for (let i = 1; i < work.length; i += 1) expect(work[i]!.start >= (work[i - 1]!.end ?? "~"), `${p.id} ${work[i]!.start}`).toBe(true);
    }
  });

  it("Antwort und neue Chatnachricht stehen am Ende", () => {
    const s = seed();
    const original = s.mails.find((m) => m.conversationId === "conv-lenz-abstand" && m.direction === "in")!;
    const id = sendMail(s, { ...replyInput(s, original, "reply"), body: "Danke!" });
    expect(conversationThread(s, "conv-lenz-abstand", ["mb-alex"]).at(-1)!.id).toBe(id);
    const channel = projectChannel(s, "p-sonnenhain")!.id;
    const msg = sendChat(s, channel, "Neu");
    expect(rootMessages(s, channel).at(-1)!.id).toBe(msg);
  });
});
