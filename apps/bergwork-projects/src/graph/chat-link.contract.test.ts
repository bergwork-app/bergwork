// #282 (Rückmeldung 30.11.2026: ein OneNote-Link im Chat erscheint nur als Text, nicht anklickbar): Teams schickt Links als
// `<a href>` im HTML-Körper. Vorher blieb beim Abgleich nur der Linktext. Jetzt: Ziel bleibt (`[Text](Ziel)`), zurück
// nach Teams (Weiterleiten, Bearbeiten) wieder als `<a href>`; nicht erlaubte Ziele bleiben Text.

import { describe, expect, it } from "vitest";
import type { ChatChannel, State } from "../domain/types";
import { forwardChat } from "../domain/chat-tools";
import { sendChat } from "../domain/chat";
import { seed } from "../domain/seed";
import { recentLog } from "../platform/applog";
import { harness, type Harness } from "./testing";
import type { Json } from "./mock/store";

const JANA = seed().people.find((p) => p.id === "u-jana")!.email;
const APP = "onenote:https://contoso.sharepoint.com/sites/A/SiteAssets/Notizen/Termine.one#Montag&section-id={1A}&page-id={2B}&end";
const WEB = "https://contoso.sharepoint.com/sites/A/_layouts/15/Doc.aspx?sourcedoc={9C}&action=edit";
const esc = (u: string) => u.replace(/&/g, "&amp;");

const aadOf = (h: Harness, address: string) => [...h.mock.tenant.users.values()].find((u) => u.mail.toLowerCase() === address.toLowerCase())!.id;
const chatWith = (s: State, address: string): ChatChannel => {
  const id = s.people.find((p) => p.email.toLowerCase() === address.toLowerCase())!.id;
  return s.channels.find((c) => c.kind === "chat" && c.graph && c.memberIds.length === 2 && c.memberIds.includes(id))!;
};
const store = (h: Harness, ch: ChatChannel) => h.mock.tenant.chats.get(ch.graph!.id)!.messages as Map<string, Json>;

describe("Links in Teams-Nachrichten", () => {
  it("OneNote-Link kommt mit Ziel an und geht als <a href> zurück; javascript: bleibt Text", async () => {
    const h = await harness();
    const ch = chatWith(h.store.getState(), JANA);
    store(h, ch).set("7001", {
      id: "7001",
      replyToId: null,
      messageType: "message",
      createdDateTime: new Date().toISOString(),
      lastModifiedDateTime: new Date().toISOString(),
      from: { user: { id: aadOf(h, JANA) } },
      body: { contentType: "html", content: `<p>Notizen: <a href="${esc(WEB)}">Termine</a> bzw. <a href="${esc(APP)}">in OneNote öffnen</a> <a href="javascript:alert(1)">Falle</a></p>` },
      attachments: [],
      reactions: [],
    });
    await h.pull();
    const m = h.store.getState().chat.find((x) => x.graph?.id === "7001")!;
    expect(m.text).toBe(`Notizen: [Termine](${WEB}) bzw. [in OneNote öffnen](${APP}) Falle`);
    expect(recentLog().some((l) => l.includes("[chat] Linkziel javascript: nicht erlaubt"))).toBe(true);

    // Weiterleiten in denselben Chat: Teams bekommt die Links wieder als <a href>
    await h.change((d) => void forwardChat(d, m.id, ch.id));
    for (let i = 0; i < 6 && h.sync.queue.size; i += 1) await h.sync.flush();
    const sent = [...store(h, ch).values()].map((x) => String((x.body as Json).content)).find((c) => c.includes("in OneNote öffnen") && c !== String((store(h, ch).get("7001")!.body as Json).content))!;
    expect(sent).toContain(`<a href="${esc(APP)}">in OneNote öffnen</a>`);
    expect(sent).toContain(`<a href="${esc(WEB)}">Termine</a>`);
    expect(sent).not.toContain("javascript");
  });
});

// Nachauftrag (Regel aus #283): App-Links gehen nicht an Gäste. Chat bekommt ein Mitglied aus einem anderen Mandanten;
// Weiterleiten dorthin schickt Teams nur den Titel, an Kollegen bleibt der Link.
describe("App-Links im Chat mit Gästen", () => {
  it("Weiterleiten in einen Chat mit Gast: kein bergwork:// in Teams, ohne Gast schon", async () => {
    const h = await harness();
    const ch = chatWith(h.store.getState(), JANA);
    const link = "bergwork://o/task?g=abc";
    let src: string | null = null;
    await h.change((d) => void (src = sendChat(d, ch.id, `Bitte ansehen: ${link}`)));
    const flush = async () => {
      for (let i = 0; i < 6 && h.sync.queue.size; i += 1) await h.sync.flush();
    };
    await flush();
    const bodies = () => [...store(h, ch).values()].map((x) => String((x.body as Json).content));

    await h.change((d) => void forwardChat(d, src!, ch.id));
    await flush();
    expect(bodies().filter((b) => b.includes(link))).toHaveLength(2);

    const chat = h.mock.tenant.chats.get(ch.graph!.id)! as unknown as { members: Json[] };
    chat.members.push({ id: "cm-gast", userId: "aad-gast-1", displayName: "Gast", email: "gast@partner.example" });
    await h.pull();
    expect(h.store.getState().channels.find((c) => c.id === ch.id)!.memberIds).toHaveLength(3);
    const before = bodies().length;
    await h.change((d) => void forwardChat(d, src!, ch.id));
    await flush();
    const sent = bodies().slice(before);
    expect(sent).toHaveLength(1);
    expect(sent[0]).toContain("Bitte ansehen");
    expect(sent[0]).not.toContain("bergwork:");
  });
});
