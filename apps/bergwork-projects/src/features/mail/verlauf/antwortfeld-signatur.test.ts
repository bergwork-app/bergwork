// @vitest-environment happy-dom
// #287 Nachgang (Wache 30.11.2026): Absenderwechsel im Antwortfeld selbst. Das Postfach wechselt dort über die Grundlage
// (Antwort auf eine Mail im eigenen Postfach bzw. in info@, wie „Antworten“ an einer Karte). Die Signatur im Editor wechselt
// mit – mit → mit, mit → ohne, ohne → mit –, solange niemand sie verändert hat; bearbeitet bleibt sie stehen.

import { createElement } from "react";
import { act, cleanup, render } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ID, MailMessage, State } from "../../../domain/types";
import { seed } from "../../../domain/seed";
import { setSignature } from "../../../domain/signature-draft";
import { adoptLeaderState, getState } from "../../../store/store";
import { Antwortfeld, type AntwortAnfrage } from "./Antwortfeld";
import { eigeneAdressen } from "./logic";

const editor = () => document.querySelector<HTMLElement>(".vl-reply-input")!;
const signatur = () => editor().querySelector<HTMLElement>("#Signature");
const flush = async () => act(async () => void (await new Promise((r) => setTimeout(r, 0))));

interface Lage {
  s: State;
  personal: ID;
  info: ID;
  /** eingegangene Mail im eigenen Postfach bzw. in info@ */
  mine: MailMessage;
  shared: MailMessage;
}

function lage(sig: { personal: string; info: string }): Lage {
  const s = seed();
  const personal = s.mailboxes.find((b) => b.kind === "personal" && b.ownerId === s.me)!.id;
  const info = s.company.sharedMailboxId;
  setSignature(s, personal, sig.personal ? { html: sig.personal, images: [] } : { html: "", images: [] });
  setSignature(s, info, sig.info ? { html: sig.info, images: [] } : { html: "", images: [] });
  const incoming = (box: ID) => s.mails.find((m) => m.mailboxId === box && m.direction === "in" && !m.isDraft && m.from.email)!;
  const mine = incoming(personal);
  const shared = incoming(info);
  expect(mine && shared).toBeTruthy();
  adoptLeaderState(s);
  return { s: getState(), personal, info, mine, shared };
}

function feld(l: Lage, start: MailMessage) {
  const boxes = [l.personal, l.info];
  // die neueste Karte bestimmt den Start (Antwort darauf)
  const thread = [start === l.mine ? l.shared : l.mine, start];
  const props = (anfrage: AntwortAnfrage | null) =>
    createElement(Antwortfeld, {
      s: getState(),
      own: eigeneAdressen(getState(), boxes),
      boxes,
      convId: null,
      thread,
      contextProjectId: null,
      mobile: false,
      anfrage,
      homeBox: l.personal,
      onSent: () => undefined,
      onBig: () => undefined,
    });
  const view = render(props(null));
  let nonce = 0;
  return {
    /** „Antworten“ an der Karte dieser Mail */
    antworte: async (m: MailMessage) => {
      nonce += 1;
      view.rerender(props({ art: "reply", base: m.id, nonce }));
      await flush();
    },
  };
}

describe("Antwortfeld: Signatur beim Absenderwechsel (#287)", () => {
  beforeEach(() => {
    vi.stubGlobal("requestAnimationFrame", (f: FrameRequestCallback) => setTimeout(() => f(0), 0));
  });
  afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
  });

  it("ohne → mit → ohne: Start auf info@ ohne Signatur, eigenes Postfach setzt seine ein, zurück nimmt sie wieder weg", async () => {
    const l = lage({ personal: "<div>Gruß Alex</div>", info: "" });
    const f = feld(l, l.shared);
    await flush();
    expect(signatur()).toBeNull();
    await f.antworte(l.mine);
    expect(signatur()?.textContent).toBe("Gruß Alex");
    await f.antworte(l.shared);
    expect(signatur()).toBeNull();
    // und wieder hin: auch nach einem Wechsel, der den Block entfernt hat
    await f.antworte(l.mine);
    expect(signatur()?.textContent).toBe("Gruß Alex");
  });

  it("mit → mit: eigene Signatur wird die von info@ und zurück", async () => {
    const l = lage({ personal: "<div>Gruß Alex</div>", info: "<div>Ihr Büro-Team</div>" });
    const f = feld(l, l.mine);
    await flush();
    expect(signatur()?.textContent).toBe("Gruß Alex");
    await f.antworte(l.shared);
    expect(signatur()?.textContent).toBe("Ihr Büro-Team");
    expect(editor().querySelectorAll("#Signature")).toHaveLength(1);
    await f.antworte(l.mine);
    expect(signatur()?.textContent).toBe("Gruß Alex");
  });

  it("mit → ohne: Signatur verschwindet, eigener Text bleibt", async () => {
    const l = lage({ personal: "<div>Gruß Alex</div>", info: "" });
    const f = feld(l, l.mine);
    await flush();
    await act(async () => {
      editor().firstElementChild!.textContent = "Hallo";
      editor().dispatchEvent(new Event("input", { bubbles: true }));
    });
    await f.antworte(l.shared);
    expect(signatur()).toBeNull();
    expect(editor().textContent).toContain("Hallo");
  });

  it("bearbeitete Signatur bleibt beim Wechsel stehen", async () => {
    const l = lage({ personal: "<div>Gruß Alex</div>", info: "<div>Ihr Büro-Team</div>" });
    const f = feld(l, l.mine);
    await flush();
    await act(async () => {
      signatur()!.firstElementChild!.textContent = "Gruß Alex, heute mobil";
      editor().dispatchEvent(new Event("input", { bubbles: true }));
    });
    await f.antworte(l.shared);
    expect(signatur()?.textContent).toBe("Gruß Alex, heute mobil");
  });

  it("selbst eingefügter Signaturblock auf einem Postfach ohne Signatur bleibt beim Wechsel stehen", async () => {
    const l = lage({ personal: "<div>Gruß Alex</div>", info: "" });
    const f = feld(l, l.shared);
    await flush();
    await act(async () => {
      editor().insertAdjacentHTML("beforeend", '<div id="Signature"><div>Eigene Zeile</div></div>');
      editor().dispatchEvent(new Event("input", { bubbles: true }));
    });
    await f.antworte(l.mine);
    expect(signatur()?.textContent).toBe("Eigene Zeile");
  });
});
