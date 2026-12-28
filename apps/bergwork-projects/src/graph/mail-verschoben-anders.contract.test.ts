// Protokoll 30.11.2026 (#288): „mail.move conflict: Mail gibt es in Outlook nicht mehr“ → Hinweis „gleichzeitig anders
// geändert“. Graph vergibt beim Verschieben eine neue ID; antwortet `move` mit der alten ID 404, sucht die App die Mail neu:
// zuerst über die berg:work-ID, sonst über die Message-ID – die tragen auch andere Exemplare im selben Postfach (Kopie in
// „Gesendete Elemente“, Mail an sich selbst, zweite Zustellung über eine Liste). Nur ein eindeutiges Exemplar im
// Posteingang bzw. bisherigen Ordner wird still verschoben; von jemandem woanders hingelegt → Hinweis mit „Trotzdem ins
// Projekt“; mehrere Exemplare → Hinweis, nichts verschoben; gelöscht (auch Unterordner des Papierkorbs) → „nicht mehr da“,
// Auftrag fällt aus der Schlange und kommt nicht wieder.

import { describe, expect, it } from "vitest";
import { getHinweise, type Hinweis } from "../platform/hinweise";
import { PROP_LOCAL_ID } from "./util";
import { harness } from "./testing";

type H = Awaited<ReturnType<typeof harness>>;
type Mb = ReturnType<H["mock"]["mailbox"]>;
const MID = "<verschoben-1@extern.example>";

/** Mail im Posteingang, gelesen; liefert lokale Mail, Postfach im Mock und Zielordner (Archiv) */
async function setup() {
  const h = await harness();
  const address = h.sync.status().account!.email;
  const msg = h.mock.receive(address, { subject: "Verschoben woanders", from: "kunde@extern.example", internetMessageId: MID });
  await h.pull();
  const s = h.store.getState();
  const mail = s.mails.find((m) => m.graph?.id === msg.id)!;
  const archive = s.mailFolders.find((f) => f.mailboxId === mail.mailboxId && f.kind === "archive")!;
  expect(mail).toBeDefined();
  expect(archive).toBeDefined();
  return { h, address, msg, mail, archive, mb: h.mock.mailbox(address) };
}

const wk = (mb: Mb, name: string) => [...mb.folders.values()].find((f) => f._wellKnown === name)!;
/** eigener Ordner im Mock (wie in Outlook angelegt) */
function ordner(mb: Mb, name: string, parent: string): string {
  const id = `AAMkAD-f-${name.replace(/\W/g, "")}`;
  mb.folders.set(id, { id, displayName: name, parentFolderId: parent, childFolderCount: 0 });
  return id;
}
/** Exemplar woanders hingelegt wie Exchange: neue ID, Message-ID bleibt */
function verlege(mb: Mb, oldId: string, folderId: string): string {
  const m = mb.messages.get(oldId)!;
  mb.messages.delete(oldId);
  const id = `${oldId}-neu`;
  mb.messages.set(id, { ...m, id, parentFolderId: folderId });
  return id;
}
/** weiteres Exemplar derselben Nachricht (gleiche Message-ID) */
function exemplar(mb: Mb, from: string, folderId: string, extra: Record<string, unknown> = {}): string {
  const m = mb.messages.get(from)!;
  const id = `${from}-kopie-${mb.messages.size}`;
  mb.messages.set(id, { ...structuredClone(m), id, parentFolderId: folderId, ...extra });
  return id;
}
const moves = (h: H) => h.mock.requests.filter((r) => r.method === "POST" && /\/messages\/[^/]+\/move$/.test(r.path));
const mailHints = () => getHinweise().filter((x) => x.key.startsWith("auftrag:mail:"));
const ordnerVon = (mb: Mb) => [...mb.messages.values()].filter((m) => m.internetMessageId === MID).map((m) => m.parentFolderId).sort();
async function verschiebe(h: H, mailId: string, folderId: string) {
  h.mock.clearRequests();
  await h.change((d) => void (d.mails.find((m) => m.id === mailId)!.folderId = folderId));
  await h.sync.flush();
}

describe("Mail verschieben, die inzwischen eine andere ID hat (#288)", () => {
  it("liegt schon im Zielordner → erledigt, neue ID übernommen, kein Hinweis", async () => {
    const { h, msg, mail, archive, mb } = await setup();
    const neu = verlege(mb, msg.id, wk(mb, "archive").id);
    await verschiebe(h, mail.id, archive.id);
    expect(h.sync.queue.size).toBe(0);
    expect(moves(h)).toHaveLength(1);
    expect(h.store.getState().mails.find((m) => m.id === mail.id)!.graph!.id).toBe(neu);
    expect(mailHints()).toEqual([]);
  });

  it("noch im Posteingang, neue ID → still mit der neuen ID verschoben", async () => {
    const { h, msg, mail, archive, mb } = await setup();
    const neu = verlege(mb, msg.id, wk(mb, "inbox").id);
    await verschiebe(h, mail.id, archive.id);
    expect(h.sync.queue.size).toBe(0);
    expect(moves(h).map((r) => r.status)).toEqual([404, 201]);
    expect(moves(h)[1]!.path).toContain(neu);
    expect(ordnerVon(mb)).toEqual([wk(mb, "archive").id]);
    expect(mailHints()).toEqual([]);
  });

  it("Exemplar im Posteingang und Kopie in „Gesendete Elemente“ (Mail an sich selbst) → nur das im Posteingang verschoben", async () => {
    const { h, msg, mail, archive, mb } = await setup();
    // Kopie zuerst angelegt: Graph liefert sie dann zuerst (der erste Treffer war bis f4e07c7da der verschobene)
    exemplar(mb, msg.id, wk(mb, "sentitems").id);
    const neu = verlege(mb, msg.id, wk(mb, "inbox").id);
    await verschiebe(h, mail.id, archive.id);
    expect(h.sync.queue.size).toBe(0);
    expect(moves(h)[1]!.path).toContain(neu);
    expect(ordnerVon(mb)).toEqual([wk(mb, "archive").id, wk(mb, "sentitems").id].sort());
    expect(mailHints()).toEqual([]);
  });

  it("Posteingangs-Exemplar gelöscht (Unterordner im Papierkorb), Kopie in „Gesendete Elemente“ bleibt → „nicht mehr da“, nichts verschoben", async () => {
    const { h, msg, mail, archive, mb } = await setup();
    const tief = ordner(mb, "Alt 2025", ordner(mb, "Aufgeräumt", wk(mb, "deleteditems").id));
    const neu = verlege(mb, msg.id, tief);
    exemplar(mb, neu, wk(mb, "sentitems").id);
    await verschiebe(h, mail.id, archive.id);
    expect(moves(h)).toHaveLength(1);
    expect(ordnerVon(mb)).toEqual([tief, wk(mb, "sentitems").id].sort());
    expect(mailHints().map((x) => x.key)).toContain("auftrag:mail:gone");
  });

  it("anderes Exemplar liegt schon im Zielordner, eins noch im Posteingang → nichts verschoben, Hinweis mit „Dieses Exemplar ins Projekt“ und Outlook-Link, ohne „Erneut versuchen“", async () => {
    const { h, msg, mail, archive, mb } = await setup();
    const neu = verlege(mb, msg.id, wk(mb, "inbox").id);
    mb.messages.get(neu)!.webLink = "https://outlook.office365.com/owa/?ItemID=posteingang";
    exemplar(mb, neu, wk(mb, "archive").id, { webLink: "https://outlook.office365.com/owa/?ItemID=archiv" });
    await verschiebe(h, mail.id, archive.id);
    expect(moves(h)).toHaveLength(1);
    expect(h.sync.queue.size).toBe(0);
    expect(ordnerVon(mb)).toEqual([wk(mb, "archive").id, wk(mb, "inbox").id].sort());
    const hw = mailHints().find((x) => x.key === "auftrag:mail:mehrdeutig")!;
    expect(hw).toBeDefined();
    expect(hw.warum).toBe("in Outlook mehrfach vorhanden");
    expect(hw.wer).toBe("du");
    expect(hw.erneut).toBeUndefined();
    expect(hw.ziel).toMatchObject({ art: "mail", webUrl: "https://outlook.office365.com/owa/?ItemID=posteingang" });
    const labels = (hw.aktionen ?? []).map((a) => ("label" in a ? a.label : a.id));
    expect(labels).toContain("Dieses Exemplar ins Projekt");
    expect(labels).not.toContain("Erneut versuchen");
    // bewusst gewählt: das Exemplar im Posteingang ins Projekt; danach ist der Hinweis von selbst weg
    h.mock.clearRequests();
    await (hw.aktionen!.find((a) => "label" in a && a.label === "Dieses Exemplar ins Projekt") as { run: () => Promise<void> }).run();
    await h.sync.flush();
    expect(moves(h).map((r) => r.status)).toEqual([201]);
    expect(moves(h)[0]!.path).toContain(neu);
    expect(ordnerVon(mb)).toEqual([wk(mb, "archive").id, wk(mb, "archive").id]);
    expect(mailHints().some((x) => x.key.startsWith("auftrag:mail:mehrdeutig"))).toBe(false);
  });

  it("in Outlook aufgeräumt (Posteingangs-Exemplar gelöscht, eins am Ziel) → beim nächsten Abgleich erledigt, Hinweis weg, nichts verschoben", async () => {
    const { h, msg, mail, archive, mb } = await setup();
    const neu = verlege(mb, msg.id, wk(mb, "inbox").id);
    exemplar(mb, neu, wk(mb, "archive").id);
    await verschiebe(h, mail.id, archive.id);
    expect(mailHints().map((x) => x.key)).toContain("auftrag:mail:mehrdeutig");
    mb.messages.delete(neu);
    h.mock.clearRequests();
    await h.sync.syncNow();
    await h.sync.flush();
    expect(moves(h)).toHaveLength(0);
    expect(h.sync.queue.size).toBe(0);
    expect(mailHints()).toEqual([]);
  });

  it("in Outlook aufgeräumt (Exemplar am Ziel gelöscht, eins im Posteingang) → beim nächsten Abgleich still verschoben, Hinweis weg", async () => {
    const { h, msg, mail, archive, mb } = await setup();
    const neu = verlege(mb, msg.id, wk(mb, "inbox").id);
    const kopie = exemplar(mb, neu, wk(mb, "archive").id);
    await verschiebe(h, mail.id, archive.id);
    expect(mailHints().map((x) => x.key)).toContain("auftrag:mail:mehrdeutig");
    mb.messages.delete(kopie);
    h.mock.clearRequests();
    await h.sync.syncNow();
    await h.sync.flush();
    expect(moves(h).map((r) => r.status)).toEqual([201]);
    expect(ordnerVon(mb)).toEqual([wk(mb, "archive").id]);
    expect(h.sync.queue.size).toBe(0);
    expect(mailHints()).toEqual([]);
  });

  it("nicht aufgeräumt → Hinweis bleibt (kein neuer Zähler), Nachprüfung verschiebt nichts und fragt nicht jede Minute", async () => {
    // Uhr des Abgleichs etwas vor der echten (eingereihte Aufträge tragen die echte Zeit)
    let clock = Date.now() + 60_000;
    const h = await harness({ now: () => clock });
    const address = h.sync.status().account!.email;
    const msg = h.mock.receive(address, { subject: "Doppelt", from: "kunde@extern.example", internetMessageId: MID });
    await h.pull();
    const mail = h.store.getState().mails.find((m) => m.graph?.id === msg.id)!;
    const archive = h.store.getState().mailFolders.find((f) => f.mailboxId === mail.mailboxId && f.kind === "archive")!;
    const mb = h.mock.mailbox(address);
    const neu = verlege(mb, msg.id, wk(mb, "inbox").id);
    exemplar(mb, neu, wk(mb, "archive").id);
    await verschiebe(h, mail.id, archive.id);
    const hw = () => mailHints().find((x) => x.key === "auftrag:mail:mehrdeutig");
    expect(hw()?.anzahl).toBe(1);
    const suchen = () => h.mock.requests.filter((r) => r.method === "GET" && /\/messages\?\$filter=/.test(r.path)).length;
    h.mock.clearRequests();
    await h.sync.syncNow();
    await h.sync.flush();
    expect(moves(h)).toHaveLength(0);
    expect(hw()?.anzahl).toBe(1);
    const n = suchen();
    expect(n).toBeGreaterThan(0);
    clock += 60_000;
    await h.sync.syncNow();
    await h.sync.flush();
    expect(suchen()).toBe(n);
    // „Dieses Exemplar ins Projekt“ verschiebt danach weiterhin direkt (Nachprüfung nicht mitgespeichert)
    h.mock.clearRequests();
    await (hw()!.aktionen!.find((a) => "label" in a && a.label === "Dieses Exemplar ins Projekt") as { run: () => Promise<void> }).run();
    await h.sync.flush();
    expect(moves(h).map((r) => r.status)).toEqual([201]);
    expect(moves(h)[0]!.path).toContain(neu);
  });

  it("mehrere Exemplare, keins im Posteingang bzw. bisherigen Ordner → Hinweis nur mit „In Outlook öffnen“", async () => {
    const { h, msg, mail, archive, mb } = await setup();
    const root = wk(mb, "inbox").parentFolderId;
    const neu = verlege(mb, msg.id, ordner(mb, "Kunde A", root));
    mb.messages.get(neu)!.webLink = "https://outlook.office365.com/owa/?ItemID=a";
    exemplar(mb, neu, ordner(mb, "Kunde B", root));
    await verschiebe(h, mail.id, archive.id);
    expect(moves(h)).toHaveLength(1);
    const hw = mailHints().find((x) => x.key === "auftrag:mail:mehrdeutigOhneWahl")!;
    expect(hw).toBeDefined();
    expect(hw.wer).toBe("du");
    expect(hw.erneut).toBeUndefined();
    expect(hw.ziel?.webUrl).toBe("https://outlook.office365.com/owa/?ItemID=a");
    expect((hw.aktionen ?? []).some((a) => "label" in a)).toBe(false);
  });

  it("berg:work-ID hat Vorrang vor der Message-ID", async () => {
    const { h, msg, mail, archive, mb } = await setup();
    const neu = verlege(mb, msg.id, wk(mb, "inbox").id);
    mb.messages.get(neu)!.singleValueExtendedProperties = [{ id: PROP_LOCAL_ID, value: mail.id }];
    // zweites Exemplar ohne berg:work-ID schon im Ziel: über die Message-ID allein wäre es mehrdeutig
    exemplar(mb, neu, wk(mb, "archive").id, { singleValueExtendedProperties: [] });
    await verschiebe(h, mail.id, archive.id);
    expect(moves(h)[1]!.path).toContain(neu);
    expect(mailHints()).toEqual([]);
  });

  it("von jemandem in einen anderen Ordner gelegt → nicht zurückgeholt, Hinweis „in Outlook nach … verschoben“; „Trotzdem ins Projekt“ verschiebt", async () => {
    const { h, msg, mail, archive, mb } = await setup();
    const neu = verlege(mb, msg.id, ordner(mb, "Erledigt Kunde", wk(mb, "inbox").parentFolderId));
    await verschiebe(h, mail.id, archive.id);
    expect(moves(h)).toHaveLength(1);
    expect(h.sync.queue.size).toBe(0);
    const hw: Hinweis = mailHints().find((x) => x.key === "auftrag:mail:verschoben")!;
    expect(hw).toBeDefined();
    expect(hw.warum).toBe("in Outlook nach „Erledigt Kunde“ verschoben");
    const trotzdem = hw.aktionen?.find((a) => "label" in a && a.label === "Trotzdem ins Projekt") as { run: () => Promise<void> } | undefined;
    expect(trotzdem).toBeDefined();
    expect(hw.aktionen?.some((a) => "label" in a && a.label === "Erneut versuchen")).toBe(false);
    h.mock.clearRequests();
    await trotzdem!.run();
    await h.sync.flush();
    expect(moves(h).map((r) => r.status)).toEqual([201]);
    expect(moves(h)[0]!.path).toContain(neu);
    expect(ordnerVon(mb)).toEqual([wk(mb, "archive").id]);
    expect(mailHints().some((x) => x.key === "auftrag:mail:verschoben")).toBe(false);
  });

  it("Papierkorb nicht bestimmbar (404): Exemplar außerhalb von Posteingang/Ziel wird nicht zurückgeholt", async () => {
    const { h, msg, mail, archive, mb } = await setup();
    verlege(mb, msg.id, ordner(mb, "Irgendwo", wk(mb, "deleteditems").id));
    h.mock.inject({ method: "GET", path: /\/mailFolders\/deleteditems\b/, status: 404, times: 10, body: { error: { code: "ErrorItemNotFound", message: "not found" } } });
    await verschiebe(h, mail.id, archive.id);
    expect(moves(h)).toHaveLength(1);
    expect(mailHints().map((x) => x.key)).toContain("auftrag:mail:verschoben");
  });

  it("wirklich gelöscht → Hinweis „nicht mehr da“; Auftrag fällt aus der Schlange und läuft beim nächsten Abgleich nicht neu", async () => {
    const { h, msg, mail, archive, mb } = await setup();
    mb.messages.delete(msg.id);
    await verschiebe(h, mail.id, archive.id);
    expect(h.sync.queue.size).toBe(0);
    const keys = mailHints().map((x) => x.key);
    expect(keys).toContain("auftrag:mail:gone");
    expect(keys).not.toContain("auftrag:mail:clash");
    const gone = () => getHinweise().find((x) => x.key === "auftrag:mail:gone")!;
    const anzahl = gone().anzahl;
    h.mock.clearRequests();
    for (let i = 0; i < 2; i += 1) {
      await h.pull();
      await h.sync.flush();
    }
    expect(moves(h)).toHaveLength(0);
    expect(h.sync.queue.size).toBe(0);
    expect(gone().anzahl).toBe(anzahl);
  });

  it("Ändern (mail.patch) nach 404, zwei lebende Exemplare → „mehrfach vorhanden“, nicht „gibt es nicht mehr“, nichts geändert", async () => {
    const { h, msg, mail, mb } = await setup();
    const neu = verlege(mb, msg.id, wk(mb, "inbox").id);
    const zweites = exemplar(mb, neu, wk(mb, "archive").id);
    h.mock.clearRequests();
    await h.change((d) => void (d.mails.find((m) => m.id === mail.id)!.flagged = true));
    await h.sync.flush();
    const patches = h.mock.requests.filter((r) => r.method === "PATCH" && /\/messages\//.test(r.path));
    expect(patches.map((r) => r.status)).toEqual([404]);
    expect(mb.messages.get(neu)!.flag?.flagStatus ?? "notFlagged").toBe("notFlagged");
    expect(mb.messages.get(zweites)!.flag?.flagStatus ?? "notFlagged").toBe("notFlagged");
    const keys = mailHints().map((x) => x.key);
    expect(keys.some((k) => k.endsWith(":mehrdeutigOhneWahl"))).toBe(true);
    expect(keys).not.toContain("auftrag:mail:gone");
    expect(mailHints().find((x) => x.key.endsWith(":mehrdeutigOhneWahl"))!.warum).toBe("in Outlook mehrfach vorhanden");
  });
});
