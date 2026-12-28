import { describe, expect, it } from "vitest";
import { seed } from "./seed";
import { instantiate } from "./templates";
import {
  channelTitle,
  createChat,
  deleteChat,
  editChat,
  mentionedPeople,
  myChannels,
  myChats,
  projectChannel,
  rootMessages,
  sendChat,
  simulatedChatReply,
  splitMentions,
  teamChannels,
  threadReplies,
  toggleReaction,
} from "./chat";

describe("Chat (Teams)", () => {
  it("jedes Projekt hat genau einen Kanal im gemeinsamen Team", () => {
    const s = seed();
    for (const p of s.projects) expect(s.channels.filter((c) => c.kind === "channel" && c.projectId === p.id)).toHaveLength(1);
    const id = instantiate(s, { templateId: null, name: "Neu", number: "26-999", ownerId: s.me });
    expect(projectChannel(s, id)).toBeTruthy();
    expect(teamChannels(s)[0]!.name).toBe("Allgemein");
  });

  it("senden, Thread, Teams-Protokoll", () => {
    const s = seed();
    const ch = projectChannel(s, "p-sonnenhain")!;
    const before = rootMessages(s, ch.id).length;
    const id = sendChat(s, ch.id, "Lageplan ist fertig")!;
    expect(rootMessages(s, ch.id)).toHaveLength(before + 1);
    expect(s.sync.at(-1)!.direction).toBe("to-teams");
    sendChat(s, ch.id, "Danke", { parentId: id, authorId: "u-jana" });
    expect(threadReplies(s, id)).toHaveLength(1);
    expect(rootMessages(s, ch.id)).toHaveLength(before + 1);
    expect(s.sync.at(-1)!.direction).toBe("from-teams");
    expect(sendChat(s, ch.id, "   ")).toBeNull();
  });

  it("nur eigene Nachrichten bearbeiten/löschen; mit Antworten bleibt ein Platzhalter", () => {
    const s = seed();
    const ch = projectChannel(s, "p-sonnenhain")!;
    const foreign = rootMessages(s, ch.id).find((m) => m.authorId !== s.me)!;
    expect(editChat(s, foreign.id, "x")).toBe(false);
    const own = sendChat(s, ch.id, "Tippfehler")!;
    expect(editChat(s, own, "Korrigiert")).toBe(true);
    expect(s.chat.find((m) => m.id === own)!.edited).toBe(true);
    sendChat(s, ch.id, "Antwort", { parentId: own, authorId: "u-lukas" });
    deleteChat(s, own);
    expect(s.chat.find((m) => m.id === own)!.deleted).toBe(true);
    const lone = sendChat(s, ch.id, "weg damit")!;
    deleteChat(s, lone);
    expect(s.chat.some((m) => m.id === lone)).toBe(false);
  });

  it("Reaktionen umschalten", () => {
    const s = seed();
    const ch = projectChannel(s, "p-sonnenhain")!;
    const id = sendChat(s, ch.id, "Hallo")!;
    toggleReaction(s, id, "👍");
    expect(s.chat.find((m) => m.id === id)!.reactions).toEqual([{ emoji: "👍", userIds: [s.me] }]);
    toggleReaction(s, id, "👍");
    expect(s.chat.find((m) => m.id === id)!.reactions).toEqual([]);
  });

  it("Chats anlegen ohne Dubletten, Titel aus Teilnehmern", () => {
    const s = seed();
    expect(createChat(s, ["u-jana"])).toBe("chat-jana");
    const id = createChat(s, ["u-mira", "u-tobias"]);
    expect(myChats(s).some((c) => c.id === id)).toBe(true);
    expect(channelTitle(s, s.channels.find((c) => c.id === id)!)).toBe("Mira Schulte, Tobias Kerbler");
    expect(myChannels(s).every((c) => c.memberIds.includes(s.me))).toBe(true);
  });

  it("Erwähnungen", () => {
    const s = seed();
    expect(mentionedPeople(s, "@Lukas schaffst du das?").map((p) => p.id)).toEqual(["u-lukas"]);
    expect(mentionedPeople(s, "mail@jana.de")).toEqual([]);
    const parts = splitMentions(s, "Hallo @Jana Hoffmann und @Lukas!");
    expect(parts.filter((p) => p.personId).map((p) => p.personId)).toEqual(["u-jana", "u-lukas"]);
    const msg = { id: "x", channelId: "c", authorId: s.me, text: "@Lukas schaffst du das morgen?", at: "", reactions: [] };
    expect(simulatedChatReply(s, msg)).toMatch(/Ja/);
  });
});
