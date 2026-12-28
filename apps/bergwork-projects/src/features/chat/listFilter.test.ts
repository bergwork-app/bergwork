// Chat-Kanalliste (Nice-to-have M5): Ungelesene oben, „Ungelesen“, „Meine Projekte“, geöffneter Kanal bleibt.
import { describe, expect, it } from "vitest";
import type { ChatChannel } from "../../domain/types";
import { seed } from "../../domain/seed";
import { arrangeChannels, myProjectIds } from "./listFilter";

const ch = (id: string, projectId?: string): ChatChannel => ({ id, kind: "channel", name: id, memberIds: [], projectId }) as ChatChannel;
const list = [ch("a", "p1"), ch("b", "p2"), ch("c"), ch("d", "p3")];
const unread = new Set(["b", "d"]);
const base = { isNew: (id: string) => unread.has(id), onlyUnread: false, mine: null, keep: null, stuck: null };
const ids = (l: ChatChannel[]) => l.map((c) => c.id);

describe("Chat-Kanalliste", () => {
  it("Ungelesene oben, sonst Reihenfolge wie vorher", () => {
    expect(ids(arrangeChannels(list, base))).toEqual(["b", "d", "a", "c"]);
  });
  it("„Ungelesen“: nur ungelesene, der geöffnete bleibt sichtbar", () => {
    expect(ids(arrangeChannels(list, { ...base, onlyUnread: true }))).toEqual(["b", "d"]);
    expect(ids(arrangeChannels(list, { ...base, onlyUnread: true, keep: "a" }))).toEqual(["b", "d", "a"]);
  });
  it("beim Öffnen ungelesen: bleibt oben an seinem Platz, auch wenn er jetzt gelesen ist", () => {
    const read = { ...base, isNew: (id: string) => id === "d", keep: "b", stuck: "b" };
    expect(ids(arrangeChannels(list, read))).toEqual(["b", "d", "a", "c"]);
    expect(ids(arrangeChannels(list, { ...read, onlyUnread: true }))).toEqual(["b", "d"]);
  });
  it("„Meine Projekte“: Kanäle anderer Projekte weg, Kanäle ohne Projekt bleiben", () => {
    expect(ids(arrangeChannels(list, { ...base, mine: new Set(["p1"]) }))).toEqual(["a", "c"]);
  });
  it("„Meine Projekte“ wie die Projektleiste: Projekt ohne eigene Arbeit gehört nicht dazu", () => {
    const s = seed();
    const all = myProjectIds(s);
    const p = s.projects.find((x) => all.has(x.id))!;
    s.projects = [...s.projects, { ...p, id: "p-fremd", ownerId: "u-jana", memberIds: ["u-jana"] }];
    expect(myProjectIds(s).has("p-fremd")).toBe(false);
    expect(myProjectIds(s).has(p.id)).toBe(true);
  });
});
