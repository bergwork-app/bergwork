import { describe, expect, it } from "vitest";
import { seed } from "./seed";
import { inlineRefs, parseRef, refFor, refHash, splitRefs, withRefs } from "./chat-refs";
import { objectLinkFor, shareLink } from "./object-link";

const BASE = "http://127.0.0.1/projects/";

describe("Verweise im Chat", () => {
  it("baut Links zu Aufgaben, Dateien, Mails, Projekten und liest sie zurück", () => {
    const s = seed();
    const task = s.tasks.find((t) => t.projectId === "p-sonnenhain" && !t.deleted)!;
    const ref = refFor(s, "task", task.id)!;
    expect(ref).toEqual({ kind: "task", id: task.id, projectId: "p-sonnenhain", scope: "personal" });
    expect(parseRef(`${BASE}#${refHash(ref)}`)).toEqual({ ...ref, href: `${BASE}#${refHash(ref)}` });
    const file = s.files.find((f) => f.rootId === "root:p-sonnenhain" && f.kind === "file")!;
    expect(refFor(s, "file", file.id)!.projectId).toBe("p-sonnenhain");
    const conv = s.mails[0]!.conversationId;
    expect(parseRef(`${BASE}#${refHash(refFor(s, "mail", conv)!)}`)!.id).toBe(conv);
    expect(parseRef(`${BASE}#${refHash(refFor(s, "project", "p-uferbogen")!)}`)).toMatchObject({ kind: "project", id: "p-uferbogen" });
    expect(refFor(s, "task", "gibt-es-nicht")).toBeNull();
    expect(parseRef("https://example.com/#/foo")).toBeNull();
  });

  it("macht Link-Zeilen zu Karten und lässt Links im Fließtext stehen", () => {
    const s = seed();
    const task = s.tasks.find((t) => !t.deleted)!;
    const link = `${BASE}#${refHash(refFor(s, "task", task.id)!)}`;
    const text = withRefs("Schau mal", [`${BASE}#${refHash(refFor(s, "task", task.id)!)}`, shareLink(objectLinkFor(s, "project", "p-uferbogen")!)]);
    const split = splitRefs(text);
    expect(split.text).toBe("Schau mal");
    expect(split.cards.map((c) => c.kind)).toEqual(["task", "project"]);
    const inline = splitRefs(`Siehe ${link} bitte`);
    expect(inline.cards).toEqual([]);
    expect(inlineRefs(inline.text).map((p) => !!p.ref)).toEqual([false, true, false]);
  });

  it("neue Links (bergwork://o/…) werden Karten mit dem Link zum Auflösen", () => {
    const s = seed();
    const task = s.tasks.find((t) => !t.deleted && t.projectId)!;
    task.graph = { id: "PLANNER-X" };
    const link = shareLink(objectLinkFor(s, "task", task.id)!);
    const split = splitRefs(withRefs("Bitte prüfen", [link, link]));
    expect(split.text).toBe("Bitte prüfen");
    expect(split.cards).toEqual([{ kind: "task", id: "", projectId: null, scope: "personal", href: link }]);
    expect(inlineRefs(`Siehe ${link} bitte`).map((p) => p.ref?.href ?? null)).toEqual([null, link, null]);
  });
});
