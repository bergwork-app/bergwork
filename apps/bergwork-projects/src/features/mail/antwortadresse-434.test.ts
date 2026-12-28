// @vitest-environment happy-dom
// Gegenproben der Durchsicht vom 27.12.2026: Antwortadresse, während sie noch geladen wird, und Einfügen über Markiertes (#434)
import { createElement } from "react";
import { act, cleanup, fireEvent, render, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { seed } from "../../domain/seed";
import { replyInput, validateDraft } from "../../domain/mail-actions";
import type { MailMessage } from "../../domain/types";
import type { DragPayload } from "../../ui/dnd";
import { adoptLeaderState, getState } from "../../store/store";
import * as boot from "../../graph/boot";
import { parseMime } from "../../graph/mime";
import { composerDrop } from "../dnd/targets";
import { Composer } from "./Composer";
import { Antwortfeld } from "./verlauf/Antwortfeld";

const adresse = (email: string) => ({ name: email, email });
const ziel = "ida@tal.example";
beforeEach(() => adoptLeaderState(seed()));
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

function lage() {
  const s = getState();
  const box = s.mailboxes.find((b) => b.kind === "personal" && b.ownerId === s.me)!;
  const m: MailMessage = { ...s.mails.find((x) => x.mailboxId === box.id && x.direction === "in")!, from: adresse("post@tal.example"), to: [adresse(box.address)], cc: [], graph: { id: "alt" }, replyTo: undefined };
  const props = { s, own: new Set([box.address]), boxes: [box.id], convId: null, thread: [m], contextProjectId: null, mobile: false, anfrage: null, homeBox: box.id, onSent: vi.fn(), onBig: vi.fn() };
  return { s, box, m, props };
}

/** Die Abfrage der Antwortadresse bleibt offen, bis `fertig` sie beantwortet */
function abfrage(...emails: string[]) {
  let done: (v: unknown) => void = () => undefined;
  const offen = new Promise((r) => (done = r));
  vi.spyOn(boot, "graphSync").mockReturnValue({ transport: { request: () => offen } } as unknown as ReturnType<typeof boot.graphSync>);
  return () => act(async () => done({ status: 200, body: { replyTo: emails.map((address) => ({ emailAddress: { address } })) } }));
}
const chips = (ui: { container: HTMLElement }) => [...ui.container.querySelectorAll(".ml-chip")].map((c) => c.getAttribute("data-address"));
const gesendet = (onSent: ReturnType<typeof vi.fn>) => getState().mails.find((x) => x.id === onSent.mock.calls[0]?.[0])?.to.map((a) => a.email);
const schreibe = (ui: { container: HTMLElement }, text: string) => {
  const el = ui.container.querySelector(".ml-rich")!;
  el.innerHTML = `<p>${text}</p>`;
  fireEvent.input(el);
};
const entwurf = (text: string) => getState().mails.find((x) => x.isDraft && x.body.includes(text));

it("speichert die Antwortadresse nach, wenn der Entwurf schon vorher gespeichert war", async () => {
  const { props } = lage();
  const fertig = abfrage(ziel);
  const ui = render(createElement(Antwortfeld, props));
  schreibe(ui, "Freigabe folgt");
  await waitFor(() => expect(entwurf("Freigabe folgt")).toBeTruthy(), { timeout: 3000 });
  await fertig();
  await waitFor(() => expect(chips(ui)).toEqual([ziel]));
  ui.unmount();
  expect(entwurf("Freigabe folgt")?.to.map((a) => a.email)).toEqual([ziel]);
});

it("behält Absender und hineingezogenen Kontakt im Entwurf, wenn das Feld vor der Antwortadresse verlassen wird", async () => {
  const { s, m, props } = lage();
  abfrage(ziel);
  const ui = render(createElement(Antwortfeld, props));
  schreibe(ui, "Plan liegt bei");
  const c = s.contacts.find((x) => x.emails[0])!;
  const p = { kind: "contact", items: [{ kind: "contact", id: c.id, title: c.name }] } as unknown as DragPayload;
  act(() => void composerDrop(p)!.run!(p));
  ui.unmount();
  expect(entwurf("Plan liegt bei")?.to.map((a) => a.email)).toEqual([m.from.email, c.emails[0]]);
});

it.each(["AW: Plan", "Interne Beurteilung"])("setzt in einen Entwurf ohne Empfänger nie jemanden ein (%s)", async (subject) => {
  const { m, props } = lage();
  const fertig = abfrage(ziel);
  adoptLeaderState({ ...getState(), mails: getState().mails.map((x) => (x.id === m.id ? m : x)) });
  const draft: MailMessage = { ...m, id: "leer", graph: undefined, isDraft: true, direction: "out", from: adresse("ich@tal.example"), to: [], cc: [], bcc: [], subject, body: "Nur intern", inReplyTo: m.id };
  const ui = render(createElement(Antwortfeld, { ...props, s: getState(), draft }));
  await fertig();
  expect(ui.container.querySelector(".ml-chip-input input")).toBeTruthy();
  expect(chips(ui)).toEqual([]);
});

it("behält einen Kontakt, der während der Abfrage dazukommt", async () => {
  const { s, props } = lage();
  const fertig = abfrage(ziel);
  const ui = render(createElement(Antwortfeld, props));
  const c = s.contacts.find((x) => x.emails[0])!;
  const p = { kind: "contact", items: [{ kind: "contact", id: c.id, title: c.name }] } as unknown as DragPayload;
  act(() => void composerDrop(p)!.run!(p));
  await fertig();
  await waitFor(() => expect(chips(ui)).toEqual([ziel, c.emails[0]]));
  fireEvent.click(ui.container.querySelector(".vl-send")!);
  expect(gesendet(props.onSent)).toEqual([ziel, c.emails[0]]);
});

it("Weiterleiten während der Abfrage behält Empfänger und Text", async () => {
  const { props } = lage();
  const fertig = abfrage(ziel);
  const ui = render(createElement(Antwortfeld, props));
  schreibe(ui, "Bitte ansehen");
  ui.rerender(createElement(Antwortfeld, { ...props, anfrage: { art: "replyAll", nonce: 1 } }));
  ui.rerender(createElement(Antwortfeld, { ...props, anfrage: { art: "forward", nonce: 2 } }));
  const el = ui.container.querySelector(".ml-chip-input input")!;
  fireEvent.change(el, { target: { value: "till@tal.example" } });
  fireEvent.blur(el);
  await fertig();
  fireEvent.click(ui.container.querySelector(".vl-send")!);
  expect(gesendet(props.onSent)).toEqual(["till@tal.example"]);
});

it.each(["Eva Müller\teva@tal.example", "eva@tal.example"])("Einfügen ersetzt die markierte Eingabe (%j)", (text) => {
  const { s, box } = lage();
  const onSent = vi.fn();
  const ui = render(createElement(Composer, { s, initial: { mailboxId: box.id, to: [], cc: [], bcc: [], subject: "Plan", body: "Hallo", attachments: [] }, contextProjectId: null, onSent, onClose: vi.fn() }));
  const el = ui.container.querySelector<HTMLInputElement>(".ml-chip-input input")!;
  el.focus();
  fireEvent.change(el, { target: { value: "alt@tal.example" } });
  el.select();
  // eine nackte Adresse fügt der Browser selbst ein
  if (fireEvent.paste(el, { clipboardData: { getData: () => text } })) fireEvent.change(el, { target: { value: text } });
  fireEvent.blur(el);
  fireEvent.click(ui.container.querySelector(".ml-composer button.is-primary")!);
  expect(gesendet(onSent)).toEqual(["eva@tal.example"]);
});

it.each(["=?utf-8?Q?M=C3=BCller=2C_Eva?=", "=?utf-8?Q?M=C3=BCller,_Eva?=", '"Müller, Eva"'])("ein Komma im Namen der Antwortadresse trennt nicht (%s)", (name) => {
  const { s, m } = lage();
  const draft = replyInput(s, { ...m, replyTo: parseMime(`Reply-To: ${name} <info@tal.example>, Till <till@tal.example>\r\n\r\nText`).replyTo }, "reply");
  expect(draft.to).toEqual([{ name: "Müller, Eva", email: "info@tal.example" }, { name: "Till", email: "till@tal.example" }]);
  expect(validateDraft(draft)).toEqual([]);
});

it.each(["reply", "replyAll"] as const)("%s ans eigene Postfach, wenn sonst niemand übrig bleibt", (mode) => {
  const { s, m, box } = lage();
  expect(replyInput(s, { ...m, replyTo: [adresse(box.address)] }, mode).to.map((a) => a.email)).toEqual([box.address]);
});
