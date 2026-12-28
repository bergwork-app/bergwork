// #394/#411: „Trotzdem zählen“ oben im ⋯ der geöffneten Unterhaltung am Handy – eine Abfrage für die klassische Ansicht
// (Reader) und den Verlauf (Thread): nur am Handy, nur nicht abgehakt und nicht zählend bzw. trotzdem zählend.
import "fake-indexeddb/auto";
import { describe, expect, it } from "vitest";
import type { MailMessage } from "../../domain/types";
import type { MenuEntry } from "../../ui/menu";
import { getState, mutate, startDemo } from "../../store/store";
import { countAnywayTop, toggleDone } from "./actions";

type MenuEntryLike = MenuEntry & ({ label?: string; hint?: string } | "divider" | false | null | undefined);

const labels = (e: MenuEntryLike[]) => e.map((x) => (x === "divider" ? "—" : x && typeof x === "object" ? `${x.label}${x.hint ? ` [${x.hint}]` : ""}` : ""));

describe("countAnywayTop (#411)", () => {
  it("Handy: Grund unter „Trotzdem zählen“, danach „aufheben“; Rechner und abgehakt: nichts", async () => {
    await startDemo();
    mutate("Beginn", (d) => {
      const box = d.mailboxes.find((b) => b.kind === "personal" && b.ownerId === d.me)!.id;
      d.personalSetup![d.me] = { ...d.personalSetup![d.me]!, since: new Date(Date.now() + 3_600_000).toISOString() };
      d.mails.push({ ...structuredClone(d.mails.find((m) => m.direction === "in")!), id: "m-411", mailboxId: box, folderId: `${box}:inbox`, conversationId: "conv-411", subject: "Rückfrage Bauabschnitt", date: new Date(Date.now() - 86_400_000).toISOString(), done: false, isDraft: false, shared: undefined } as MailMessage);
    });
    const ref = { id: "conv-411", boxes: getState().mailboxes.map((b) => b.id) };
    const mails = () => getState().mails.filter((m) => m.conversationId === "conv-411");
    const top = (mobile: boolean) => labels(countAnywayTop(getState(), ref, mails(), mobile) as MenuEntryLike[]);

    expect(top(false)).toEqual([]);
    const handy = top(true);
    expect(handy[0]).toMatch(/^Trotzdem zählen \[Zählt nicht als offen: vor deinem Beginn mit berg:work/);
    expect(handy).toContain("Beginn mit berg:work ändern");
    expect(handy.at(-1)).toBe("—");

    // „Trotzdem zählen“ gewählt: an derselben Stelle „aufheben“, ohne Grund
    const anyway = countAnywayTop(getState(), ref, mails(), true)[0] as { onSelect: () => void };
    anyway.onSelect();
    expect(top(true)).toEqual(["„Trotzdem zählen“ aufheben", "—"]);

    // abgehakt: nichts
    toggleDone(getState(), ref);
    expect(top(true)).toEqual([]);
  });
});
