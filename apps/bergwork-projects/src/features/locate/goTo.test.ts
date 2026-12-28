// Ort → Navigation (Rückmeldung 20.11.2026: Einfügen in die Adresszeile soll links das Projekt mitnehmen): goToLocation
// navigiert (Projekt + Reiter Dateien + Ordner), markiert in der Projektleiste (store/reveal.ts) und meldet ehrlich,
// wenn kein Projekt gemeint ist; looksLikeLocation lässt normalen Text in Ruhe.

import { beforeEach, describe, expect, it } from "vitest";
import { getState, startDemo } from "../../store/store";
import { getNav, navigate } from "../../store/nav";
import { revealState } from "../../store/reveal";
import { childrenOf } from "../../domain/files";
import { storageUrl } from "../../domain/workspace";
import { COMPANY_BASE } from "../../domain/project-bases";
import { goToLocation } from "./goTo";
import { looksLikeLocation } from "./looks";

// Browser-Verlauf für navigate() ohne DOM-Umgebung
const g = globalThis as unknown as { location?: { hash: string }; history?: { pushState: (a: unknown, b: string, h: string) => void; replaceState: (a: unknown, b: string, h: string) => void } };
g.location ??= { hash: "" };
g.history ??= { pushState: (_a, _b, h) => void (g.location!.hash = h), replaceState: (_a, _b, h) => void (g.location!.hash = h) };

describe("Ort → Navigation", () => {
  beforeEach(() => {
    startDemo();
    navigate({ scope: "company", projectId: null, tab: "files" });
  });

  it("Adresse eines Projektordners: Projekt wird gewählt, Ordner geöffnet, Leiste markiert es", async () => {
    const s = getState();
    const p = s.projects.find((x) => x.id === "p-sonnenhain")!;
    const root = s.fileRoots.find((r) => r.id === `root:${p.id}`)!;
    const planung = childrenOf(s, root.id, null).find((f) => f.name === "04_Planung")!;
    expect(await goToLocation(`${storageUrl(root.storage!)}/04_Planung`)).toBe("project");
    expect(getNav()).toMatchObject({ projectId: p.id, tab: "files", item: planung.id });
    expect(revealState()).toMatchObject({ projectId: p.id, baseId: COMPANY_BASE });
  });

  it("Überordner selbst bzw. Unbekanntes: keine Projektauswahl, ehrliche Meldung", async () => {
    const s = getState();
    const before = getNav();
    expect(await goToLocation(storageUrl(s.setup!.projectsStorage))).toBe("container");
    expect(getNav().projectId).toBe(before.projectId);
    expect(revealState()).toMatchObject({ projectId: null, baseId: COMPANY_BASE });
    expect(await goToLocation("D:\\Irgendwo\\Anders", { outside: "quiet" })).toBe("outside");
    expect(await goToLocation("Gibt es nicht\\Ordner")).toBe("outside");
  });

  it("nur Orte gelten als Ort (Einfügen/Ziehen lässt normalen Text in Ruhe)", () => {
    expect(["https://firma.sharepoint.com/sites/X/Docs", "C:\\Users\\a\\Projekte", "\\\\nas\\daten\\x", '"D:\\Mit Leerzeichen\\Ordner"'].every(looksLikeLocation)).toBe(true);
    expect(["Hallo Welt", "Neubau Meier", "https://a.example\nzweite Zeile", "", "04_Planung"].some(looksLikeLocation)).toBe(false);
  });
});

describe("Teams-Links (Strg K, Einfügen)", () => {
  beforeEach(() => {
    startDemo();
    navigate({ scope: "company", projectId: null, tab: "files" });
  });

  it("Kanal-Link öffnet den Projekt-Chat, Nachrichten-Link die Nachricht, persönlicher Chat den Chat", async () => {
    const s = getState();
    const channel = s.channels.find((c) => c.kind === "channel" && c.projectId)!;
    const thread = encodeURIComponent(`19:${channel.id}@thread.tacv2`);
    expect(await goToLocation(`https://teams.microsoft.com/l/channel/${thread}/${encodeURIComponent(channel.name)}?groupId=x&tenantId=y`)).toBe("project");
    expect(getNav()).toMatchObject({ projectId: channel.projectId, tab: "chat" });
    const msg = s.chat.find((m) => m.channelId === channel.id)!;
    expect(await goToLocation(`https://teams.microsoft.com/l/message/${thread}/${msg.id}?tenantId=y`)).toBe("project");
    expect(getNav()).toMatchObject({ projectId: channel.projectId, tab: "chat", item: msg.id });
    const chat = s.channels.find((c) => c.kind === "chat")!;
    expect(await goToLocation(`https://teams.microsoft.com/l/chat/${encodeURIComponent(`19:${chat.id}@thread.v2`)}/conversations`)).toBe("root");
    expect(getNav()).toMatchObject({ scope: "personal", projectId: null, tab: "chat", item: chat.id });
  });

  it("Datei-Link aus Teams öffnet die Datei in der Projektablage; unbekannter Kanal bleibt, wo man ist", async () => {
    const s = getState();
    const p = s.projects.find((x) => x.id === "p-sonnenhain")!;
    const root = s.fileRoots.find((r) => r.id === `root:${p.id}`)!;
    const planung = childrenOf(s, root.id, null).find((f) => f.name === "04_Planung")!;
    const objectUrl = encodeURIComponent(`${storageUrl(root.storage!)}/04_Planung`);
    expect(await goToLocation(`https://teams.microsoft.com/l/file/ABC?tenantId=y&fileType=folder&objectUrl=${objectUrl}&baseUrl=z`)).toBe("project");
    expect(getNav()).toMatchObject({ projectId: p.id, tab: "files", item: planung.id });
    const before = getNav();
    expect(await goToLocation("https://teams.microsoft.com/l/channel/19%3Aunbekannt%40thread.tacv2/X", { outside: "quiet" })).toBe("outside");
    expect(getNav()).toEqual(before);
  });
});
