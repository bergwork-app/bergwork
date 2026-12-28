// Automationen, die Mails senden (`bw.mail_send`), gegen den Graph-Mock: echter Lauf der Automation im Store der App, seine
// Änderung geht wie im Betrieb in den Abgleich. Der Schutz der Entwürfe darf sie nicht anhalten, wenn niemand sonst etwas
// geändert hat; sie senden genau einmal.
import "fake-indexeddb/auto";
import { afterEach, describe, expect, it } from "vitest";
import type { ID, State } from "../../domain/types";
import { type DraftInput, saveDraft } from "../../domain/mail-actions";
import { harness, type Harness } from "../../graph/testing";
import { applyPatches, diff } from "../../store/patches";
import { getState, onStateChange, startReal } from "../../store/store";
import { __test, runManually, saveFromCode } from "./engine";

type Json = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any
const KUNDE = "kunde@extern.example";
const datei = (id: string, name: string, text: string) => ({ id, name, mime: "text/plain", size: text.length, content: { type: "text" as const, text } });
const postfach = (s: State) => s.mailboxes.find((m) => m.kind === "personal" && m.ownerId === s.me)!;
const sendungen = (h: Harness) => h.mock.requests.filter((r) => r.method === "POST" && /\/(send|sendMail)$/.test(r.path)).length;
const dort = (h: Harness, betreff: string) => ([...h.mock.mailbox(postfach(h.store.getState()).address).messages.values()] as Json[]).filter((m) => m.subject === betreff);
const inhalte = (g: Json) => ((g._attachments ?? []) as Json[]).map((a) => `${a.name}:${atob(a._content)}`).sort();

const aus: (() => void)[] = [];
afterEach(() => {
  for (const off of aus.splice(0)) off();
});

async function abarbeiten(h: Harness) {
  for (let i = 0; i < 12 && h.sync.queue.size; i += 1) {
    for (const o of h.sync.queue.ops) o.nextAt = 0;
    await h.sync.flush();
  }
}

/** Automation einmal laufen lassen; danach abgleichen, bis nichts mehr offen ist, und noch einmal ganz lesen */
async function lauf(h: Harness, body: string) {
  __test.reset();
  startReal(h.store.getState());
  aus.push(onStateChange((prev, next, source) => {
    if (source !== "reset") h.store.mutate("Automation", (d) => applyPatches(d, diff(prev, next)));
  }));
  const r = await saveFromCode({
    code: `export const manifest = { id: "auto.senden", name: "Senden", trigger: { manual: "none" }, permissions: ["*"] };\nexport default async function (event, bw) { ${body} }`,
    scope: "personal",
    enabled: true,
  });
  if ("problems" in r) throw new Error(r.problems.join("; "));
  h.mock.clearRequests();
  const run = await runManually(r.def.id);
  expect(run).toMatchObject({ status: "ok" });
  expect(run!.calls.filter((c) => c.op === "mail_send")).toEqual([expect.objectContaining({ ok: true })]);
  await abarbeiten(h);
  await h.pull();
  await abarbeiten(h);
}

const nichtAngehalten = (h: Harness) => {
  expect(h.store.getState().mails.filter((m) => m.sendError).map((m) => m.sendError)).toEqual([]);
  expect(h.sync.queue.size).toBe(0);
  expect(h.mock.violations).toEqual([]);
};

async function gespeichert(h: Harness, extra: Partial<DraftInput> = {}): Promise<ID> {
  let id = "";
  const box = postfach(h.store.getState());
  await h.change((d) => void (id = saveDraft(d, { mailboxId: box.id, to: [{ name: "Kunde", email: KUNDE }], cc: [], bcc: [], subject: "Freigabe", body: "Guten Tag", html: "<p>Guten <b>Tag</b></p>", attachments: [datei("a1", "Plan.txt", "Eigen")], ...extra })));
  await abarbeiten(h);
  expect(dort(h, "Freigabe").map((m) => m.isDraft)).toEqual([true]);
  return id;
}

describe("Automation sendet Mail", () => {
  it("neue Mail, im selben Lauf angelegt und gesendet: genau einmal", async () => {
    const h = await harness();
    await lauf(h, `const m = await bw.mail_draft_create({ to: ["${KUNDE}"], subject: "Freigabe", body: "Guten Tag\\n\\nmit Umbruch" }); await bw.mail_send({ draftId: m.id });`);
    nichtAngehalten(h);
    expect(sendungen(h)).toBe(1);
    expect(dort(h, "Freigabe").map((m) => [m.isDraft, m.toRecipients.map((r: Json) => r.emailAddress.address)])).toEqual([[false, [KUNDE]]]);
  });

  it("Antwort auf eine eingegangene Mail: genau einmal", async () => {
    const h = await harness();
    await h.pull();
    const s = h.store.getState();
    const mail = s.mails.find((m) => m.mailboxId === postfach(s).id && m.direction === "in" && !m.isDraft && !m.shared)!;
    await lauf(h, `const m = await bw.mail_draft_create({ replyToMailId: "${mail.id}", subject: "Freigabe", body: "Danke" }); await bw.mail_send({ draftId: m.id });`);
    nichtAngehalten(h);
    expect(sendungen(h)).toBe(1);
    expect(dort(h, "Freigabe").map((m) => m.isDraft)).toEqual([false]);
  });

  it("gespeicherter Entwurf mit Anhang, Exchange hat den Text umgeschrieben: genau einmal, mit dem Anhang", async () => {
    const h = await harness();
    h.mock.exchangeSchreibtUm();
    const id = await gespeichert(h);
    await lauf(h, `await bw.mail_send({ draftId: "${id}" });`);
    nichtAngehalten(h);
    expect(sendungen(h)).toBe(1);
    expect(dort(h, "Freigabe").map((m) => [m.isDraft, inhalte(m)])).toEqual([[false, ["Plan.txt:Eigen"]]]);
  });

  it("fremder Anhang im Entwurf: auch die Automation sendet ihn nicht mit", async () => {
    const h = await harness();
    const id = await gespeichert(h);
    const g = dort(h, "Freigabe")[0]!;
    g._attachments.push({ id: "att-fremd", name: "Fremd.txt", contentType: "text/plain", size: 5, isInline: false, _content: btoa("Fremd") });
    g.changeKey = "fremd-1";
    await lauf(h, `await bw.mail_send({ draftId: "${id}" });`);
    expect(sendungen(h)).toBe(0);
    expect(h.store.getState().mails.find((m) => m.id === id)).toMatchObject({ isDraft: true, sendError: { pruefen: true } });
    expect(inhalte(dort(h, "Freigabe")[0]!)).toEqual(["Fremd.txt:Fremd", "Plan.txt:Eigen"]);
  });
});
