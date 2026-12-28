// Rückmeldung 22.11.2026: die Mail selbst als .msg oder .eml mit in den Ordner legen – Operation
// mail_file_eml: die Mail selbst als .eml in den Ordner, in den ihre Anhänge kommen (gleicher Pfad, gleiche Platzhalter),
// Name „{Datum} {Betreff}.eml“, unzulässige Zeichen ersetzt, Kollision „(2)“, genau einmal je Mail, rückgängig wie jede
// Ablage. Hier ohne Outlook (Demo): Inhalt aus der Mail gebaut, als Blob. Mit Outlook: graph/mail-eml.contract.test.ts.
import "fake-indexeddb/auto";
import { describe, expect, it } from "vitest";
import type { MailMessage } from "../../domain/types";
import { attachmentFolder, mailCopyName } from "../../domain/mail";
import { ruleOf } from "../../domain/workspace";
import { myMailboxIds } from "../../domain/selectors";
import { dayKey } from "../../domain/dates";
import { getBlob } from "../../domain/blobs";
import { buildMime } from "../../graph/mime";
import { getState, mutate, startDemo, undo } from "../../store/store";
import { handleRest } from "./rest";
import type { OpContext } from "./ops";

const ctx: OpContext = {
  client: { id: "c1", name: "Test", scopes: ["read", "write"], confirm: "none" },
  state: getState,
  mutate: (label, fn) => mutate(label, fn),
  confirm: async () => true,
  now: () => new Date("2026-11-22T10:00:00"),
};

const rest = (method: string, url: string, body?: unknown) => handleRest(ctx, { method, path: `/api/v1${url}`, query: "", headers: {}, body: body === undefined ? "" : JSON.stringify(body) });
const data = (r: { body: string }) => JSON.parse(r.body);

/** Eingegangene, zugeordnete Mail mit Anhängen (Seed: Anhänge schon abgelegt) */
function projectMail(): MailMessage {
  const s = getState();
  return s.mails.find((m) => m.direction === "in" && !m.isDraft && !m.shared && !m.graph && m.attachments.length > 0 && m.archivedFolderId && s.conversations[m.conversationId])!;
}

describe("mail_file_eml (Mail als .eml ablegen)", () => {
  it("Dateiname: Datum und Betreff ohne AW:, unzulässige Zeichen ersetzt, Platzhalter auch im eigenen Namen", () => {
    const mail = { date: "2026-11-20T09:30:00.000Z", from: { name: "Kim Kunde", email: "kim@extern.example" }, subject: 'AW: Plan 3/4 "final" <neu>?' };
    expect(mailCopyName(mail)).toBe(`${dayKey(mail.date)} Plan 3 4 final neu.eml`);
    expect(mailCopyName(mail, "{Absender} – {Betreff}.eml")).toBe("Kim Kunde – Plan 3 4 final neu.eml");
    expect(mailCopyName({ ...mail, subject: "" }).endsWith(".eml")).toBe(true);
    expect(mailCopyName({ ...mail, subject: "x".repeat(300) }).length).toBeLessThanOrEqual(124);
  });

  it("legt die Mail im Ordner ihrer Anhänge ab, Bytes als Blob, genau einmal, rückgängig", async () => {
    startDemo();
    const mail = projectMail();
    const projectId = getState().conversations[mail.conversationId]!;
    const before = getState().files.length;
    const r = await rest("POST", `/mails/${mail.id}/eml/file`, {});
    expect(r.status, r.body).toBe(200);
    const out = data(r);
    expect(out).toMatchObject({ name: mailCopyName(mail), already: false });
    const node = getState().files.find((f) => f.id === out.id)!;
    // derselbe Ordner wie die Anhänge (Regel des Projekts, Ordner je Mail über die Quell-Mail)
    expect(node.parentId).toBe(mail.archivedFolderId);
    expect(node.parentId).toBe(attachmentFolder(structuredClone(getState()), projectId, mail, ruleOf(getState(), projectId)));
    expect(node).toMatchObject({ kind: "file", rootId: `root:${projectId}`, mime: "message/rfc822", mailCopy: true, sourceMailId: mail.id });
    expect(node.content?.type).toBe("blob");
    const stored = new Uint8Array(await (await getBlob((node.content as { key: string }).key))!.arrayBuffer());
    const expected = new TextEncoder().encode(buildMime({ ...mail, messageId: mail.internetMessageId }));
    expect([...stored]).toEqual([...expected]);
    expect(node.size).toBe(expected.length);

    // zweiter Aufruf: nichts Neues
    const again = data(await rest("POST", `/mails/${mail.id}/eml/file`, {}));
    expect(again).toMatchObject({ id: out.id, already: true });
    expect(getState().files.length).toBe(before + 1);

    // rückgängig wie jede andere Ablage
    undo();
    expect(getState().files.some((f) => f.id === out.id)).toBe(false);
  });

  it("gleicher Ordner für mehrere Mails: Kollision wird „(2)“; eigener Name; Entwurf und Mail ohne Projekt: 409", async () => {
    startDemo();
    const mail = projectMail();
    // zweite Mail mit gleichem Tag und Betreff in derselben Konversation
    mutate("Kopie", (d) => void d.mails.push({ ...structuredClone(d.mails.find((m) => m.id === mail.id)!), id: "m-zwilling", archivedFolderId: undefined, graph: undefined }));
    const a = data(await rest("POST", `/mails/${mail.id}/eml/file`, { path: "Mails" }));
    const b = data(await rest("POST", `/mails/m-zwilling/eml/file`, { path: "Mails" }));
    const stem = mailCopyName(mail).slice(0, -4);
    expect([a.name, b.name]).toEqual([`${stem}.eml`, `${stem} (2).eml`]);
    const s = getState();
    const folder = s.files.find((f) => f.id === s.files.find((x) => x.id === a.id)!.parentId)!;
    expect(folder).toMatchObject({ name: "Mails", kind: "folder", parentId: null });
    expect(s.files.find((x) => x.id === b.id)!.parentId).toBe(folder.id);

    const named = await rest("POST", `/mails/${mail.id}/eml/file`, { path: "Andere", fileName: "Original.eml" });
    // genau einmal je Mail – auch in einem anderen Ordner nicht noch einmal
    expect(data(named)).toMatchObject({ id: a.id, already: true });

    const mine = new Set(myMailboxIds(getState()));
    mutate("Entwurf", (d) => void d.mails.push({ ...structuredClone(d.mails.find((m) => m.id === mail.id)!), id: "m-entwurf", isDraft: true, direction: "out" }));
    expect((await rest("POST", `/mails/m-entwurf/eml/file`, {})).status).toBe(409);
    const loose = getState().mails.find((m) => mine.has(m.mailboxId) && !m.isDraft && !getState().conversations[m.conversationId])!;
    expect((await rest("POST", `/mails/${loose.id}/eml/file`, {})).status).toBe(409);
    expect((await rest("POST", `/mails/gibt-es-nicht/eml/file`, {})).status).toBe(404);
  });
});
