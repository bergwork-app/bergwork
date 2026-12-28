import { describe, expect, it } from "vitest";
import { seed } from "./seed";
import { sendChat } from "./chat";
import { createTaskFromChat, forwardChat, pinnedOf, saveChatAttachmentTo, setPinned } from "./chat-tools";
import { projectChannel } from "./chat";
import { projectRootId } from "./files";

describe("Teams-Funktionen", () => {
  it("heftet an und löst, neueste zuerst", () => {
    const s = seed();
    const ch = projectChannel(s, "p-sonnenhain")!;
    const a = sendChat(s, ch.id, "Erste")!;
    const b = sendChat(s, ch.id, "Zweite")!;
    setPinned(s, a, true, new Date(2026, 10, 1));
    setPinned(s, b, true, new Date(2026, 10, 2));
    expect(pinnedOf(s, ch.id).map((m) => m.id)).toEqual([b, a]);
    setPinned(s, a, false);
    expect(pinnedOf(s, ch.id).map((m) => m.id)).toEqual([b]);
  });

  it("zitiert beim Antworten", () => {
    const s = seed();
    const ch = projectChannel(s, "p-sonnenhain")!;
    const a = sendChat(s, ch.id, "Frage")!;
    const r = sendChat(s, ch.id, "Antwort", { replyTo: a })!;
    expect(s.chat.find((m) => m.id === r)!.replyTo).toBe(a);
  });

  it("speichert Dateien aus dem Chat und legt Aufgaben an", () => {
    const s = seed();
    const ch = projectChannel(s, "p-sonnenhain")!;
    const id = sendChat(s, ch.id, "Foto vom Grenzstein\nbitte prüfen", { attachments: [{ id: "a1", name: "Grenzstein.jpg", mime: "image/jpeg", size: 10, content: { type: "text", text: "x" } }] })!;
    const f = saveChatAttachmentTo(s, id, "a1", { rootId: projectRootId("p-sonnenhain"), parentId: null })!;
    expect(f.name).toBe("Grenzstein.jpg");
    expect(saveChatAttachmentTo(s, id, "a1", { rootId: projectRootId("p-sonnenhain"), parentId: null })!.name).not.toBe("Grenzstein.jpg");
    const t = createTaskFromChat(s, id, "p-sonnenhain")!;
    const task = s.tasks.find((x) => x.id === t)!;
    expect(task.title).toBe("Foto vom Grenzstein");
    expect(task.notes).toContain("bitte prüfen");
  });
});

describe("Weiterleiten", () => {
  it("übernimmt Text und Anhänge, merkt den Absender und schickt den Kommentar davor", () => {
    const s = seed();
    const ch = projectChannel(s, "p-sonnenhain")!;
    const orig = sendChat(s, ch.id, "Plan liegt bereit", { authorId: "u-jana", attachments: [{ id: "a1", name: "Plan.pdf", mime: "application/pdf", size: 1 }] })!;
    const id = forwardChat(s, orig, "chat-lukas", "Für dich", new Date(2026, 10, 11, 9))!;
    const fwd = s.chat.find((m) => m.id === id)!;
    expect(fwd).toMatchObject({ channelId: "chat-lukas", text: "Plan liegt bereit", authorId: s.me, forwardedFrom: { authorId: "u-jana", channelId: ch.id } });
    expect(fwd.attachments![0]!.id).not.toBe("a1");
    const inChat = s.chat.filter((m) => m.channelId === "chat-lukas").map((m) => m.text);
    expect(inChat.slice(-2)).toEqual(["Für dich", "Plan liegt bereit"]);
    // Weiterleiten einer Weiterleitung behält den ursprünglichen Absender
    const again = forwardChat(s, id, "chat-jana")!;
    expect(s.chat.find((m) => m.id === again)!.forwardedFrom!.authorId).toBe("u-jana");
    expect(forwardChat(s, "fehlt", "chat-jana")).toBeNull();
  });
});
