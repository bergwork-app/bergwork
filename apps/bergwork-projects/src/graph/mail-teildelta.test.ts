// Rückmeldung 20.–23.11.2026: die jeweils neueste Mail stand in der Liste als „(ohne Betreff)“, ohne Absender und
// Erledigt-Kreis, in Outlook vollständig. Das Delta lieferte eine Teilantwort; graph/map.ts setzte fehlende Felder auf
// leer. Jetzt: fehlende Felder nachladen (pull.ts `fillPartialMessages`), Teilantworten nur zusammenführen, nie leeren.
import { describe, expect, it } from "vitest";
import { applySnapshot, emptyState } from "./map";
import { fillPartialMessages, type GMessage, type GraphSnapshot } from "./pull";
import type { GraphTransport } from "./types";

const ME = "florian@firma.example";
const addr = (address: string, name: string) => ({ emailAddress: { address, name } });

function snapshot(items: GMessage[]): GraphSnapshot {
  return {
    at: "2026-11-23T07:10:00Z",
    me: { id: "aad-flo", displayName: "Florian", mail: ME },
    organization: { displayName: "Firma", verifiedDomains: [{ name: "firma.example", isDefault: true }] },
    mailboxes: [
      {
        kind: "personal",
        address: ME,
        displayName: "Florian",
        folders: [{ id: "inbox", displayName: "Posteingang", wellKnownName: "inbox", wellKnown: "inbox" }],
        windowStart: "2026-11-01T00:00:00Z",
        messages: { inbox: { items, removed: [], deltaLink: "", full: false } },
      },
    ],
    calendars: [],
    contacts: [],
    docs: {},
  } as unknown as GraphSnapshot;
}

const FULL: GMessage = {
  id: "g-neu",
  conversationId: "c-neu",
  parentFolderId: "inbox",
  subject: "Große Anzahl Dateien gelöscht",
  body: { contentType: "text", content: "Auf der Website wurden viele Dateien gelöscht." },
  from: addr("no-reply@sharepointonline.example", "SharePoint Online"),
  toRecipients: [addr(ME, "Florian")],
  receivedDateTime: "2026-11-23T07:09:00Z",
  isRead: false,
  isDraft: false,
  flag: { flagStatus: "complete" },
  changeKey: "ck1",
};

const mailOf = (s: ReturnType<typeof emptyState>) => s.mails.find((m) => m.graph?.id === "g-neu")!;

describe("Teilantwort im Mail-Delta", () => {
  it("bekannte Felder bleiben, nur Geliefertes ändert sich", () => {
    const s = emptyState();
    applySnapshot(s, snapshot([FULL]));
    expect(mailOf(s)).toMatchObject({ subject: FULL.subject, from: { email: "no-reply@sharepointonline.example" }, direction: "in", done: true, read: false });
    // Delta mit nur geänderten Feldern (gelesen)
    applySnapshot(s, snapshot([{ id: "g-neu", parentFolderId: "inbox", isRead: true, changeKey: "ck2" } as GMessage]));
    const m = mailOf(s);
    expect(m.subject).toBe(FULL.subject);
    expect(m.from.name).toBe("SharePoint Online");
    expect(m.body).toBe("Auf der Website wurden viele Dateien gelöscht.");
    expect(m.conversationId).toBe("c-neu");
    expect(m.to.map((x) => x.email)).toEqual([ME]);
    expect(m).toMatchObject({ read: true, done: true, direction: "in", date: "2026-11-23T07:09:00Z", graph: { etag: "ck2" } });
  });

  it("neue Mail als Teilantwort: fehlende Felder werden einzeln nachgeladen", async () => {
    const requests: string[] = [];
    const t = {
      request: async (req: { method: string; path: string; body?: { requests: { id: string; url: string }[] } }) => {
        requests.push(`${req.method} ${req.path}`);
        const responses = (req.body?.requests ?? []).map((r) => ({ id: r.id, status: 200, body: r.url.includes("g-neu") ? FULL : null }));
        return { status: 200, headers: {}, body: { responses } };
      },
    } as unknown as GraphTransport;
    const items: GMessage[] = [
      { id: "g-neu", conversationId: "c-neu", parentFolderId: "inbox", body: FULL.body, isRead: false } as GMessage,
      { ...FULL, id: "g-ganz", subject: "Schon vollständig" },
    ];
    expect(await fillPartialMessages(t, "/me", items)).toBe(1);
    expect(requests).toHaveLength(1);
    expect(items[0]).toMatchObject({ subject: FULL.subject, from: FULL.from, receivedDateTime: FULL.receivedDateTime, isRead: false });
    const s = emptyState();
    applySnapshot(s, snapshot(items));
    expect(mailOf(s)).toMatchObject({ subject: FULL.subject, from: { name: "SharePoint Online" }, done: true });
  });

  it("Nachladen scheitert: neue Mail bleibt ohne Betreff, eine bekannte wird nicht geleert", async () => {
    const t = { request: async () => ({ status: 503, headers: {}, body: {} }) } as unknown as GraphTransport;
    const partial = [{ id: "g-neu", parentFolderId: "inbox", isRead: true } as GMessage];
    await fillPartialMessages(t, "/me", partial);
    const s = emptyState();
    applySnapshot(s, snapshot([FULL]));
    applySnapshot(s, snapshot(partial));
    expect(mailOf(s)).toMatchObject({ subject: FULL.subject, from: { name: "SharePoint Online" }, read: true });
  });
});
