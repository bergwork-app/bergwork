// Vertragstest Teams (Rückmeldung 20.11.2026 mit 0.1.11: Teams-Kanäle werden nicht erkannt). Echter Modus gegen den
// Mock-Graphen: Probe ohne OData-Parameter, Firmenteam nur über ID/Einrichtung/Hauptablage (nie über den Firmennamen),
// alle Teams mit allen Kanälen wie in Teams, Chats inkl. Besprechungschats nach Teams-Logik, Kanal ↔ Projekt wählbar.

import { describe, expect, it } from "vitest";
import type { State } from "../domain/types";
import { channelTitle, chooseCompanyTeam, myChats, projectChannel, projectChannelSource, setProjectChannel, teamGroups } from "../domain/chat";
import { probeCapabilities, ALL_WORK } from "./capabilities";
import type { ProjectDoc } from "./docs";
import { harness } from "./testing";
import { networkStorage, setProjectsStorage } from "../domain/onboarding-setup";
import { b64 } from "./mock/store";
import { teamOfStorage } from "./teams";
import { chatContentPath } from "../features/chat/content";
import type { GraphRequest, GraphResponse, GraphTransport } from "./types";

const REAL_TEAM = "Ingenieurbüro Lindner Inh. Jonas Lindner (B.Eng.)";

/** Florians Lage: Team heißt anders als die Firma, keine Einrichtung in der Team-Ablage */
async function florian() {
  const a = await harness({ fresh: true });
  a.mock.tenant.team!.displayName = REAL_TEAM;
  // 0.1.11: die Einrichtung bot ohne gelesene Teams den Firmennamen als „Team“ an
  a.store.mutate("Test", (d) => void (d.company.teamName = d.company.name || "Ingenieurbüro Lindner"));
  await a.pull();
  return a;
}

const me = (a: Awaited<ReturnType<typeof harness>>) => a.sync.status().account!.userId;

describe("Teams: Probe", () => {
  const transport = (status: number): GraphTransport => ({
    async request<T>(req: GraphRequest): Promise<GraphResponse<T>> {
      if (req.path.startsWith("/me/joinedTeams")) return { status, headers: {}, body: (status === 200 ? { value: [] } : { error: { code: "X" } }) as T };
      return { status: 200, headers: {}, body: {} as T };
    },
  });

  it("fragt /me/joinedTeams ohne OData-Parameter (der Mandant lehnte $top mit 400 ab)", async () => {
    const a = await harness();
    expect(a.sync.status().capabilities?.teams).toBe(true);
    const probes = a.mock.requests.filter((r) => r.path.startsWith("/me/joinedTeams"));
    expect(probes.length).toBeGreaterThan(0);
    expect(probes.every((r) => !r.path.includes("?"))).toBe(true);
  });

  it("nur eine echte Absage schaltet Teams ab (403/404), eine abgelehnte Anfrage (400) nicht", async () => {
    expect((await probeCapabilities(transport(200), ALL_WORK)).teams).toBe(true);
    expect((await probeCapabilities(transport(400), ALL_WORK)).teams).toBe(true);
    expect((await probeCapabilities(transport(503), ALL_WORK)).teams).toBe(true);
    const off = await probeCapabilities(transport(403), ALL_WORK);
    expect(off).toMatchObject({ teams: false, channelMessages: false, teamMembers: false, tasks: "todo" });
    expect((await probeCapabilities(transport(404), ALL_WORK)).teams).toBe(false);
  });
});

describe("Teams: Firmenteam ohne Raten", () => {
  it("Teamname ≠ Firmenname: Kanäle und Chats trotzdem sichtbar, Firmenteam offen zur Wahl", async () => {
    const a = await florian();
    const s = a.store.getState();
    // nicht über den (falschen) Namen zugeordnet
    expect(s.graph?.docs?.team).toBeUndefined();
    expect(s.graph?.joinedTeams?.map((x) => x.name)).toEqual([REAL_TEAM]);
    expect(s.graph?.chatAccess).toMatchObject({ teams: true, chats: true });
    // wie Teams: das Team mit „General“ zuerst und allen weiteren Kanälen
    const groups = teamGroups(s);
    expect(groups).toHaveLength(1);
    expect(groups[0]!.name).toBe(REAL_TEAM);
    expect(groups[0]!.channels[0]!.name).toBe("General");
    expect(channelTitle(s, groups[0]!.channels[0]!)).toBe("Allgemein");
    expect(groups[0]!.channels.length).toBe(a.mock.tenant.team!.channels.size);
    // Chats (1:1, Gruppe) mit Namen
    expect(myChats(s).length).toBeGreaterThan(0);
    expect(myChats(s).every((c) => channelTitle(s, c).length > 0)).toBe(true);
  });

  it("Wahl über die ID: Herkunft „gewählt“, echter Teamname, bleibt beim nächsten Abgleich", async () => {
    const a = await florian();
    const id = a.store.getState().graph!.joinedTeams![0]!.id;
    // Seit 0.1.15 (A) liegt die Einrichtung an der Hauptablage; ohne gewählte Hauptablage schreibt ein Arbeitskonto
    // nichts. Netzlaufwerk als Hauptablage: die Einrichtung kommt in die Ablage des gewählten Teams.
    await a.change((d) => {
      setProjectsStorage(d, networkStorage("\\\\nas\\projekte"));
      chooseCompanyTeam(d, id);
    });
    await a.pull();
    const s = a.store.getState();
    expect(s.graph?.docs?.team).toMatchObject({ id, extra: { source: "chosen" } });
    expect(s.company.teamName).toBe(REAL_TEAM);
    expect(teamGroups(s)[0]).toMatchObject({ id, company: true });
    // Gesamtliste 8 („Martin fehlt bei Mitarbeiter“): alle Teammitglieder kommen mit Rolle an (Besitzer = Chef-Rolle)
    for (const m of a.mock.tenant.team!.members) {
      const p = s.people.find((x) => x.email.toLowerCase() === String(m.email).toLowerCase());
      expect(p?.msRoles).toContain(m.roles?.includes("owner") ? "team-owner" : "team-member");
    }
    // Einrichtung liegt jetzt in der Ablage des gewählten Teams (Netzlaufwerk-Hauptablage) → zweites Gerät findet das Team darüber
    const b = await harness({ mock: a.mock });
    expect(b.store.getState().graph?.docs?.team).toMatchObject({ id, extra: { source: "setup" } });
  });

  it("Einrichtung in der Team-Ablage: Herkunft „Einrichtung“", async () => {
    const a = await harness();
    expect(a.store.getState().graph?.docs?.team?.extra?.source).toBe("setup");
  });

  it("Hauptablage in der Bibliothek eines Teams → dieses Team (eindeutig), sonst keins", () => {
    const teams = [
      { id: "t1", displayName: "A", driveUrl: "https://x.sharepoint.com/sites/A/Freigegebene%20Dokumente" },
      { id: "t2", displayName: "B", driveUrl: "https://x.sharepoint.com/sites/B/Freigegebene%20Dokumente" },
    ];
    const at = (url: string) => ({ kind: "sharepoint" as const, site: "", library: "", path: "", url });
    expect(teamOfStorage(at("https://x.sharepoint.com/sites/B/Freigegebene Dokumente/Projekte"), teams)?.id).toBe("t2");
    expect(teamOfStorage(at("https://x.sharepoint.com/sites/A/Freigegebene%20Dokumente"), teams)?.id).toBe("t1");
    // Florians Ablage: eigene Site „Projekte“ – keine Ableitung
    expect(teamOfStorage(at("https://x.sharepoint.com/sites/Projekte/Freigegebene%20Dokumente"), teams)).toBeUndefined();
    // „/sites/A“ ist nicht „/sites/AB“
    expect(teamOfStorage(at("https://x.sharepoint.com/sites/A/Freigegebene%20DokumenteX"), teams)).toBeUndefined();
  });
});

describe("Teams: alle Teams, Kanäle und Chats wie in Teams", () => {
  it("weiteres Team mit eigenen Kanälen; Senden geht in dessen Kanal", async () => {
    const a = await harness();
    const uid = me(a);
    const other = { id: "group-other", displayName: "Aaa Messtrupp", webUrl: "https://teams.microsoft.com/l/team/other", members: [{ id: "m1", userId: uid, roles: [] }], channels: new Map() };
    other.channels.set("19:gen@thread.tacv2", { id: "19:gen@thread.tacv2", displayName: "General", membershipType: "standard", messages: new Map() });
    other.channels.set("19:aus@thread.tacv2", { id: "19:aus@thread.tacv2", displayName: "Ausrüstung", membershipType: "private", messages: new Map() });
    a.mock.tenant.otherTeams.push(other);
    await a.pull();
    const s = a.store.getState();
    const groups = teamGroups(s);
    // Firmenteam zuerst, obwohl „Aaa …“ alphabetisch davor stünde
    expect(groups.map((g) => g.company)).toEqual([true, false]);
    expect(groups[1]!.name).toBe("Aaa Messtrupp");
    expect(groups[1]!.channels.map((c) => c.name)).toEqual(["General", "Ausrüstung"]);
    expect(groups[1]!.channels[1]!.graph?.extra?.membership).toBe("private");
    // Kanäle des Firmenteams bleiben, Mitglieder nur dort
    expect(groups[0]!.channels.length).toBe(a.mock.tenant.team!.channels.size);
    const aus = groups[1]!.channels[1]!;
    await a.change((d) => void d.chat.push({ id: "msg-neu", channelId: aus.id, authorId: d.me, text: "Tachymeter ist zurück", at: new Date().toISOString(), reactions: [] }));
    const post = a.mock.requests.find((r) => r.method === "POST" && r.path.includes("/teams/group-other/channels/"));
    expect(post?.path).toContain("19:aus@thread.tacv2");
    // #191 Code: geht als <pre>/<code> nach Teams (dort als Code lesbar) und kommt beim Lesen als Zäune zurück
    const code = "Pfad `C:\\Daten` prüfen:\n```\nif (a < b) {\n  x();\n}\n```";
    await a.change((d) => void d.chat.push({ id: "msg-code", channelId: aus.id, authorId: d.me, text: code, at: new Date().toISOString(), reactions: [] }));
    const sent = a.mock.requests.filter((r) => r.method === "POST" && r.path.includes("19:aus@thread.tacv2")).pop();
    expect((sent?.body as { body: { content: string } }).body.content).toBe("<p>Pfad <code>C:\\Daten</code> prüfen:</p><pre>if (a &lt; b) {\n  x();\n}</pre>");
    await a.pull();
    expect(a.store.getState().chat.filter((m) => m.channelId === aus.id).map((m) => m.text)).toContain("Pfad `C:\\Daten` prüfen:\n```\nif (a < b) {\n  x();\n}\n```");
    // Team nicht mehr lesbar (z. B. verlassen): seine Kanäle verschwinden, die anderen nicht
    a.mock.tenant.otherTeams.length = 0;
    await a.pull();
    expect(teamGroups(a.store.getState()).map((g) => g.company)).toEqual([true]);
  });

  it("Besprechungschats erst mit Nachrichten (wie Teams), Gäste mit Namen aus Teams", async () => {
    const a = await harness();
    const uid = me(a);
    const msg = (id: string, text: string, messageType = "message") => ({ id, replyToId: null, messageType, createdDateTime: new Date().toISOString(), from: { user: { id: "guest-1", displayName: "Gast Extern" } }, body: { contentType: "text", content: text }, reactions: [], attachments: [] });
    a.mock.tenant.chats.set("19:meet-empty@thread.v2", { id: "19:meet-empty@thread.v2", topic: "Baubesprechung leer", chatType: "meeting", members: [{ id: "x1", userId: uid }], messages: new Map([["1", msg("1", "", "systemEventMessage")]]), pinned: new Map() });
    a.mock.tenant.chats.set("19:meet@thread.v2", { id: "19:meet@thread.v2", topic: "Baubesprechung Süd", chatType: "meeting", members: [{ id: "x2", userId: uid }], messages: new Map([["2", msg("2", "Protokoll folgt")]]), pinned: new Map() });
    a.mock.tenant.chats.set("19:guest@thread.v2", { id: "19:guest@thread.v2", topic: null, chatType: "oneOnOne", members: [{ id: "x3", userId: uid }, { id: "x4", userId: "guest-1", displayName: "Gast Extern", email: "gast@extern.de" }], messages: new Map([["3", msg("3", "Hallo")]]), pinned: new Map() });
    await a.pull();
    const s: State = a.store.getState();
    const titles = myChats(s).map((c) => channelTitle(s, c));
    expect(titles).toContain("Baubesprechung Süd");
    expect(titles).not.toContain("Baubesprechung leer");
    expect(titles).toContain("Gast Extern");
  });
});

describe("Teams: Kanal ↔ Projekt sichtbar und änderbar", () => {
  const P = "p-sonnenhain";
  const withoutChannelId = async () => {
    const a = await harness();
    // projekt.json ohne gespeicherten Kanal: nur noch der gleiche Name verbindet
    for (const drive of a.mock.tenant.drives.values())
      for (const item of drive.items.values())
        if (item.name === "projekt.json" && item.content) {
          const doc = JSON.parse(new TextDecoder().decode(Uint8Array.from(atob(item.content), (ch) => ch.charCodeAt(0)))) as ProjectDoc;
          if (doc.id !== P) continue;
          delete doc.m365.channelId;
          item.content = b64(JSON.stringify(doc));
        }
    return harness({ mock: a.mock });
  };

  it("gespeicherte Zuordnung heißt „gespeichert“, Namensgleichheit „erkannt am Namen“", async () => {
    const a = await harness();
    expect(projectChannelSource(a.store.getState(), P)).toBe("stored");
    const b = await withoutChannelId();
    expect(projectChannel(b.store.getState(), P)).toBeTruthy();
    expect(projectChannelSource(b.store.getState(), P)).toBe("name");
  });

  it("„Kein Kanal“ bleibt (kein Wiederfinden über den Namen), auch auf dem nächsten Gerät; Wahl wird gespeichert", async () => {
    const b = await withoutChannelId();
    await b.change((d) => setProjectChannel(d, P, null));
    for (let i = 0; i < 3 && b.sync.queue.size; i += 1) await b.sync.flush();
    await b.pull();
    expect(projectChannel(b.store.getState(), P)).toBeUndefined();
    const c = await harness({ mock: b.mock });
    expect(projectChannel(c.store.getState(), P)).toBeUndefined();
    // wieder zuordnen: gespeichert, auf dem nächsten Gerät über die ID
    const general = c.store.getState().channels.find((x) => x.kind === "channel" && x.graph?.extra?.primary)!;
    await c.change((d) => setProjectChannel(d, P, general.id));
    for (let i = 0; i < 3 && c.sync.queue.size; i += 1) await c.sync.flush();
    const e = await harness({ mock: c.mock });
    expect(projectChannel(e.store.getState(), P)?.graph?.id).toBe(general.graph!.id);
    expect(projectChannelSource(e.store.getState(), P)).toBe("stored");
  });
});

describe("Teams: Inhalte wie in Teams (Bilder, Dateien, Karten, Besprechung)", () => {
  it("Bild im Text und Datei-Verweis kommen als Anlagen und sind über Graph ladbar; Besprechungschat mit Teilnehmen", async () => {
    const a = await harness();
    const uid = me(a);
    // Datei in der Team-Ablage, auf die die Nachricht verweist
    const drive = [...a.mock.tenant.drives.values()].find((d) => d.owner === a.mock.tenant.team!.id)!;
    const item = { id: "itm-plan", name: "Plan.pdf", parentId: drive.rootId, mimeType: "application/pdf", content: b64("%PDF-1.4 plan"), version: 1, createdDateTime: "2026-11-20T09:00:00Z", lastModifiedDateTime: "2026-11-20T09:00:00Z" };
    drive.items.set(item.id, item);
    const fileUrl = `${drive.webUrl}/Plan.pdf`;
    const chatId = "19:media@thread.v2";
    const src = `https://graph.microsoft.com/v1.0/chats/${chatId}/messages/5001/hostedContents/aW1n/$value`;
    const join = "https://teams.microsoft.com/l/meetup-join/19%3ameeting_x%40thread.v2/0";
    const base = { replyToId: null, createdDateTime: new Date().toISOString(), from: { user: { id: uid, displayName: "Ich" } }, reactions: [] };
    a.mock.tenant.chats.set(chatId, {
      id: chatId,
      topic: "Abstimmung",
      chatType: "meeting",
      onlineMeetingInfo: { joinWebUrl: join },
      members: [{ id: "m", userId: uid }],
      messages: new Map<string, unknown>([
        ["5001", { ...base, id: "5001", messageType: "message", body: { contentType: "html", content: `<p>Punkt 7</p><img src="${src}" alt="image">` }, attachments: [{ id: "ref1", contentType: "reference", contentUrl: fileUrl, name: "Plan.pdf" }], _hosted: { aW1n: b64("PNGDATA") } }],
        ["5002", { ...base, id: "5002", messageType: "systemEventMessage", body: { contentType: "html", content: "<systemEventMessage/>" }, eventDetail: { "@odata.type": "#microsoft.graph.callStartedEventMessageDetail" } }],
      ]),
      pinned: new Map(),
    } as never);
    await a.pull();
    const s = a.store.getState();
    const ch = s.channels.find((c) => c.graph?.id === chatId)!;
    expect(ch.graph?.extra?.joinUrl).toBe(join);
    const msgs = s.chat.filter((m) => m.channelId === ch.id);
    const text = msgs.find((m) => m.text === "Punkt 7")!;
    expect(text.attachments?.map((x) => [x.name, x.inline ?? false, x.mime])).toEqual([["Bild 1.png", true, "image/png"], ["Plan.pdf", false, "application/pdf"]]);
    expect(msgs.find((m) => m.system === "callStarted")).toBeTruthy();
    // Inhalte über denselben Weg, den die Oberfläche nimmt (gegen die API-Beschreibung geprüft)
    const [img, file] = text.attachments!;
    const r1 = await a.sync.transport.request<string>({ method: "GET", path: chatContentPath(img!)!, responseType: "base64" });
    expect(r1.status).toBe(200);
    expect(atob(r1.body)).toBe("PNGDATA");
    const r2 = await a.sync.transport.request<string>({ method: "GET", path: chatContentPath(file!)!, responseType: "base64" });
    expect(r2.status).toBe(200);
    expect(atob(r2.body)).toBe("%PDF-1.4 plan");
    // nachgeladener Inhalt bleibt beim nächsten Abgleich erhalten
    a.store.applyExternal((d) => void (d.chat.find((m) => m.id === text.id)!.attachments![0]!.content = { type: "blob", key: "k1" }));
    await a.pull();
    expect(a.store.getState().chat.find((m) => m.id === text.id)!.attachments![0]!.content).toEqual({ type: "blob", key: "k1" });
    expect(a.mock.violations).toEqual([]);
  });
});
