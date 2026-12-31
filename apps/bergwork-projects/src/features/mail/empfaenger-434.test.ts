// @vitest-environment happy-dom
import { createElement } from "react";
import { cleanup, fireEvent, render } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { seed } from "../../domain/seed";
import { adoptLeaderState, getState } from "../../store/store";
import { RecipientField } from "./fields";
import { Composer } from "./Composer";
import { Antwortfeld } from "./verlauf/Antwortfeld";

const ziel = "lea.moos@wald.example";
const andere = "leamoos@wald.example";
const eins = { name: "Jan Stern", email: "jan@stern.example" };
beforeEach(() => {
  const s = seed();
  s.contacts.push({ ...s.contacts[0]!, id: "moos", name: "Lea Moos", emails: [andere] });
  adoptLeaderState(s);
});
afterEach(cleanup);

function feld() {
  const onChange = vi.fn();
  const ui = render(createElement(RecipientField, { s: getState(), label: "An", value: [], projectId: null, onChange }));
  const el = ui.getByRole("textbox");
  fireEvent.focus(el);
  fireEvent.change(el, { target: { value: ziel } });
  return { ui, el, onChange };
}

it.each(["Enter", "Tab", ",", ";", "blur"])("behält die ganze Adresse bei %s", (key) => {
  const { ui, el, onChange } = feld();
  expect(ui.getByRole("option").textContent).toContain(andere);
  fireEvent.mouseMove(ui.getByRole("option"));
  if (key === "blur") fireEvent.blur(el);
  else fireEvent.keyDown(el, { key });
  expect(onChange).toHaveBeenCalledWith([{ email: ziel, name: ziel }]);
});

it("übernimmt einen ausdrücklich gewählten Vorschlag", () => {
  const { el, onChange } = feld();
  fireEvent.keyDown(el, { key: "ArrowDown" });
  fireEvent.keyDown(el, { key: "Enter" });
  expect(onChange.mock.calls[0]![0][0].email).toBe(andere);
});

it("übernimmt einen angeklickten Vorschlag", () => {
  const { ui, onChange } = feld();
  fireEvent.click(ui.getByRole("option"));
  expect(onChange.mock.calls[0]![0][0].email).toBe(andere);
});

it("ergänzt nur den Namen beim genauen Treffer", () => {
  const { el, onChange } = feld();
  fireEvent.change(el, { target: { value: andere.toUpperCase() } });
  fireEvent.keyDown(el, { key: "Tab" });
  expect(onChange).toHaveBeenCalledWith([{ email: andere.toUpperCase(), name: "Lea Moos" }]);
});
function schreiben(verlauf: boolean) {
  const s = getState();
  const onSent = vi.fn();
  const ui = render(verlauf
    ? createElement(Antwortfeld, { s, own: new Set<string>(), boxes: ["mb-alex"], convId: null, thread: [], contextProjectId: null, mobile: true, anfrage: null, neuAn: [eins], homeBox: "mb-alex", onSent, onBig: vi.fn() })
    : createElement(Composer, { s, initial: { mailboxId: "mb-alex", to: [eins], cc: [], bcc: [], subject: "Plan", body: "Hallo", attachments: [] }, contextProjectId: null, onClose: vi.fn(), onSent }));
  const el = ui.container.querySelector<HTMLInputElement>(".ml-chip-input input")!;
  el.focus();
  return { el, onSent };
}

it.each([false, true])("Strg+Enter übernimmt den zweiten Empfänger (Verlauf %s)", (verlauf) => {
  const { el, onSent } = schreiben(verlauf);
  fireEvent.change(el, { target: { value: ziel } });
  fireEvent.keyDown(el, { key: "Enter", ctrlKey: true });
  expect(onSent).toHaveBeenCalledOnce();
  expect(getState().mails.find((m) => m.id === onSent.mock.calls[0]![0])?.to.map((a) => a.email)).toEqual([eins.email, ziel]);
});

it.each([false, true])("Strg+Enter blockiert ungültige Eingabe (Verlauf %s)", (verlauf) => {
  const { el, onSent } = schreiben(verlauf);
  fireEvent.change(el, { target: { value: "kaputt@" } });
  fireEvent.keyDown(el, { key: "Enter", ctrlKey: true });
  expect(onSent).not.toHaveBeenCalled();
  expect(document.activeElement).toBe(el);
});

it.each([false, true])("der Sendeknopf übernimmt alle drei offenen Felder (Verlauf %s)", (verlauf) => {
  const { onSent } = schreiben(verlauf);
  fireEvent.click(document.querySelector(".ml-field-toggle")!);
  const fields = document.querySelectorAll<HTMLInputElement>(".ml-chip-input input");
  expect(fields).toHaveLength(3);
  const emails = [ziel, "cc@tal.example", "bcc@tal.example"];
  fields.forEach((field, i) => fireEvent.change(field, { target: { value: emails[i] } }));
  fireEvent.click(document.querySelector(verlauf ? ".vl-send" : ".ml-composer button.is-primary")!);
  expect(onSent).toHaveBeenCalledOnce();
  const sent = getState().mails.find((m) => m.id === onSent.mock.calls[0]![0])!;
  expect(sent.to.map((a) => a.email)).toEqual([eins.email, ziel]);
  expect(sent.cc.map((a) => a.email)).toEqual([emails[1]]);
  expect(sent.bcc?.map((a) => a.email)).toEqual([emails[2]]);
});

it.each([false, true])("setzt den Fokus bei ungültiger Blindkopie (Verlauf %s)", (verlauf) => {
  const { el, onSent } = schreiben(verlauf);
  fireEvent.click(document.querySelector(".ml-field-toggle")!);
  const bcc = document.querySelectorAll<HTMLInputElement>(".ml-chip-input input")[2]!;
  fireEvent.change(bcc, { target: { value: "keine@" } });
  fireEvent.keyDown(el, { key: "Enter", metaKey: true });
  expect(onSent).not.toHaveBeenCalled();
  expect(document.activeElement).toBe(bcc);
});

it("zeigt die wirkliche Adresse auch bei einem schon gespeicherten Chip", () => {
  const ui = render(createElement(RecipientField, { s: getState(), label: "An", value: [{ email: ziel, name: andere }], projectId: null, onChange: vi.fn() }));
  expect(ui.container.querySelector(".ml-chip")?.textContent).toContain(ziel);
});

it.each([true, false])("prüft alte Nachrichten vor dem Antworten nach (online %s)", async (online) => {
  const s = getState();
  const box = s.mailboxes.find((b) => b.kind === "personal" && b.ownerId === s.me)!;
  const m = { ...s.mails.find((m) => m.mailboxId === box.id && m.direction === "in")!, graph: { id: "alt" }, replyTo: undefined };
  const request = vi.fn(async () => {
    if (!online) throw new Error("offline");
    return { status: 200, body: { replyTo: [{ emailAddress: { address: ziel } }] } };
  });
  const boot = await import("../../graph/boot");
  const spy = vi.spyOn(boot, "graphSync").mockReturnValue({ transport: { request } } as unknown as ReturnType<typeof boot.graphSync>);
  try {
    const onSent = vi.fn();
    const ui = render(createElement(Antwortfeld, { s, own: new Set([box.address]), boxes: [box.id], convId: null, thread: [m], contextProjectId: null, mobile: false, anfrage: null, homeBox: box.id, onSent, onBig: vi.fn() }));
    fireEvent.keyDown(ui.container.querySelector(".vl-reply")!, { key: "Enter", ctrlKey: true });
    expect(onSent).not.toHaveBeenCalled();
    await ui.findByRole("textbox", { name: /^(An|an|to|To)$/ });
    expect(request).toHaveBeenCalledWith(expect.objectContaining({ path: "/me/messages/alt?$select=replyTo" }));
    expect(ui.container.querySelector(".ml-chip")?.getAttribute("data-address")).toBe(online ? ziel : m.from.email);
  } finally {
    spy.mockRestore();
  }
});

it("wartet höchstens fünf Sekunden auf die Antwortadresse", async () => {
  const m = { ...getState().mails.find((x) => x.direction === "in")!, graph: { id: "langsam" }, replyTo: undefined };
  const boot = await import("../../graph/boot");
  const { replyTarget } = await import("./mailContent");
  const spy = vi.spyOn(boot, "graphSync").mockReturnValue({ transport: { request: () => new Promise(() => {}) } } as unknown as ReturnType<typeof boot.graphSync>);
  vi.useFakeTimers();
  try {
    const target = replyTarget(m);
    await vi.advanceTimersByTimeAsync(5000);
    expect((await target).from).toEqual(m.from);
  } finally {
    vi.useRealTimers();
    spy.mockRestore();
  }
});
