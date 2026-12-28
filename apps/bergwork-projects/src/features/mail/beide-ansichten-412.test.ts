// @vitest-environment happy-dom
// #412: Der Verlauf (Standard) kann, was die klassische Ansicht kann. Beide Ansichten mit demselben Zustand zeichnen und
// prüfen, dass dieselben Teile in beiden vorkommen: Neu-Knopf (Handy), Warnzeichen und SyncMark an der Zeile, „Ältere
// Mails laden“ (Handy), Suche in älteren Mails, leere Zustände, gestrichelter Haken mit Grund (Rechner) und „Trotzdem
// zählen“ im ⋯ der geöffneten Unterhaltung (Handy). Landet etwas nur in einer Ansicht, fällt es hier am PC auf.
import "fake-indexeddb/auto";
import { createElement } from "react";
import { act, cleanup, fireEvent, render } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";

// Browser-Speicher (Node überdeckt den von happy-dom ohne `--localstorage-file`)
function speicher(): Storage {
  const m = new Map<string, string>();
  return {
    getItem: (k) => m.get(k) ?? null,
    setItem: (k, v) => void m.set(k, String(v)),
    removeItem: (k) => void m.delete(k),
    clear: () => m.clear(),
    key: (i) => [...m.keys()][i] ?? null,
    get length() {
      return m.size;
    },
  };
}
for (const name of ["localStorage", "sessionStorage"] as const) Object.defineProperty(globalThis, name, { value: speicher(), configurable: true, writable: true });

type Ansicht = "classic" | "verlauf";
const ANSICHTEN: Ansicht[] = ["classic", "verlauf"];
const flush = async (n = 20) => {
  for (let i = 0; i < n; i++) await act(async () => void (await new Promise((r) => setTimeout(r, 0))));
};

/** Handy bzw. Rechner (Breakpoints aus schliff: Handy = grober Zeiger bis 760 px) */
function geraet(handy: boolean) {
  window.matchMedia = ((q: string) => ({
    matches: handy ? /max-width: 7\d\dpx|pointer: coarse/.test(q) : false,
    media: q,
    onchange: null,
    addEventListener: () => undefined,
    removeEventListener: () => undefined,
    addListener: () => undefined,
    removeListener: () => undefined,
    dispatchEvent: () => false,
  })) as unknown as typeof window.matchMedia;
}

/** Darstellung gewählt (wie im „…“-Menü: Fläche und Startwert), echter Betrieb mit den Beispieldaten */
async function zeichne(ansicht: Ansicht, handy: boolean, vorbereiten?: (store: typeof import("../../store/store")) => void, item: string | null = null) {
  geraet(handy);
  location.hash = item ? `#/personal/mail?item=${item}` : "#/personal/mail";
  const store = await import("../../store/store");
  const { MAIN_VIEW, accountBackend, resetViewSurfaces, writeView } = await import("../../ui/ansicht");
  resetViewSurfaces();
  writeView(MAIN_VIEW, "mail:layout", ansicht, accountBackend);
  await store.startDemo();
  // echter Betrieb mit den Beispieldaten (ältere Mails auf Abruf, Suche in Microsoft 365, „noch nicht gelesen“)
  store.startReal(structuredClone(store.getState()));
  // Postfächer und Ordner aus Microsoft 365 (sonst gäbe es keine älteren Mails auf Abruf)
  store.applyExternal((d) => {
    for (const b of d.mailboxes) b.graph = { id: `g-${b.id}` };
    for (const f of d.mailFolders) f.graph = { id: `g-${f.id}` };
  });
  vorbereiten?.(store);
  const { default: MailView } = await import("./MailView");
  // Platz der Kopfleiste, in den sich Knöpfe der geöffneten Mail einhängen (ui/navActions.tsx)
  const app = document.createElement("div");
  app.className = "app";
  app.innerHTML = '<div class="bw-navbar"><div class="bw-navbar-actions"></div></div>';
  document.body.appendChild(app);
  const view = render(createElement(MailView, { scope: "personal", projectId: null, item }));
  await flush();
  // der Verlauf wird nachgeladen
  await bis(() => !!document.querySelector(ansicht === "verlauf" ? ".vl-view" : ".ml-view:not(.vl-view)"), `${ansicht} gezeichnet`);
  await flush();
  return { store, view };
}

/** Warten, bis `ok` gilt (nachgeladene Teile) */
async function bis(ok: () => boolean, was: string, ms = 10_000) {
  const ende = Date.now() + ms;
  while (!ok()) {
    if (Date.now() > ende) throw new Error(`nicht erschienen: ${was}`);
    await act(async () => void (await new Promise((r) => setTimeout(r, 25))));
  }
}

/** Eine eingegangene, nicht abgehakte Mail vor dem Beginn (zählt nicht), von Microsoft 365 abgelehnt, mit wartender Übertragung */
function testMail(store: typeof import("../../store/store")) {
  store.applyExternal((d) => {
    const box = d.mailboxes.find((b) => b.kind === "personal" && b.ownerId === d.me)!.id;
    d.personalSetup![d.me] = { ...d.personalSetup![d.me]!, since: new Date(Date.now() + 3_600_000).toISOString() };
    const vorlage = d.mails.find((m) => m.direction === "in")!;
    d.mails.unshift({ ...structuredClone(vorlage), id: "m-412", mailboxId: box, folderId: `${box}:inbox`, conversationId: "conv-412", subject: "Rückfrage Bauabschnitt 412", date: new Date(Date.now() - 60_000).toISOString(), done: false, read: true, isDraft: false, shared: undefined, graph: { id: "g-m-412", conflict: { at: new Date().toISOString(), text: "Microsoft 365 hat die Änderung nicht übernommen" } } });
  });
  void import("../../store/outbox").then((o) => o.publishOutbox([{ id: "op-412", key: "mail.patch:m-412", kind: "mail.patch", ref: "m-412", createdAt: Date.now(), attempts: 0, waits: 0, nextAt: 0 } as never]));
}

/** Unterhaltung mit zwei Nachrichten, die neueste ohne Marke; `aelter` wartet bzw. ein Hinweis nennt sie */
function zweiNachrichten(art: "wartet" | "hinweis") {
  return (store: typeof import("../../store/store")) => {
    store.applyExternal((d) => {
      const box = d.mailboxes.find((b) => b.kind === "personal" && b.ownerId === d.me)!.id;
      const vorlage = d.mails.find((m) => m.direction === "in")!;
      const neu = (id: string, minuten: number) => ({ ...structuredClone(vorlage), id, mailboxId: box, folderId: `${box}:inbox`, conversationId: "conv-412", subject: "Rückfrage Bauabschnitt 412", date: new Date(Date.now() - minuten * 60_000).toISOString(), done: false, read: true, isDraft: false, shared: undefined, graph: { id: `g-${id}` } });
      d.mails.unshift(neu("m-412-neu", 1), neu("m-412-alt", 120));
    });
    if (art === "wartet") void import("../../store/outbox").then((o) => o.publishOutbox([{ id: "op-alt", key: "mail.patch:m-412-alt", kind: "mail.patch", ref: "m-412-alt", createdAt: Date.now(), attempts: 0, waits: 0, nextAt: 0 } as never]));
    else void import("../../platform/hinweise").then((h) => h.melde({ key: "test:412-alt", bereich: "mail", was: "Kennzeichnung nicht übernommen", refs: ["m-412-alt"] }));
  };
}

const zeile = (ansicht: Ansicht) => document.querySelector<HTMLElement>(`${ansicht === "verlauf" ? ".vl-row" : ".ml-row"}[data-conv="conv-412"]`) ?? [...document.querySelectorAll<HTMLElement>(ansicht === "verlauf" ? ".vl-row" : ".ml-row")].find((r) => r.textContent?.includes("Rückfrage Bauabschnitt 412")) ?? null;

afterEach(async () => {
  // Nachladen (Verlauf, Aktionsblatt, Kataloge) erst fertig werden lassen: ein Modul-Reset mitten in einem laufenden
  // dynamischen Import ließ den nächsten Start hängen
  await flush(10);
  await new Promise((r) => setTimeout(r, 300));
  cleanup();
  document.body.innerHTML = "";
});

describe("Verlauf und klassische Ansicht haben dieselben Teile (#412)", { timeout: 60_000 }, () => {
  for (const ansicht of ANSICHTEN) {
    it(`Handy (${ansicht}): Neu-Knopf, Zeichen an der Zeile, „Ältere Mails laden“`, async () => {
      await zeichne(ansicht, true, testMail);
      await flush();
      expect(document.querySelector(".ml-fab"), "Neu-Knopf").not.toBeNull();
      const z = zeile(ansicht);
      expect(z, "Zeile der Testmail").not.toBeNull();
      expect(z!.querySelector(".hw-mark"), "Warnzeichen").not.toBeNull();
      expect(z!.querySelector("[data-sync-mark]"), "SyncMark").not.toBeNull();
      // Handy: kein gestrichelter Haken in der Liste
      expect(document.querySelector(".is-settled")).toBeNull();
      // „Alle Mails“ wäre die zusammengefasste Ansicht; im Posteingang reicht der Ordner mit Graph-ID
      expect(document.body.textContent).toContain("Ältere Mails laden");
    });

    it(`Rechner (${ansicht}): Zeichen an der Zeile und gestrichelter Haken mit Grund`, async () => {
      await zeichne(ansicht, false, testMail);
      await flush();
      const z = zeile(ansicht);
      expect(z, "Zeile der Testmail").not.toBeNull();
      expect(z!.querySelector(".hw-mark"), "Warnzeichen").not.toBeNull();
      expect(z!.querySelector("[data-sync-mark]"), "SyncMark").not.toBeNull();
      const haken = z!.querySelector(".is-settled [data-tip]") ?? z!.querySelector(".is-settled");
      expect(haken, "gestrichelter Haken").not.toBeNull();
      expect(z!.innerHTML).toContain("Zählt nicht als offen");
    });

    it(`Rechner (${ansicht}): Suche zeigt die Suche in älteren Mails`, async () => {
      await zeichne(ansicht, false, testMail);
      // wenig Breite gemessen: Suche als Lupe
      if (!document.querySelector('input[aria-label="Mails durchsuchen"]')) {
        const lupe = [...document.querySelectorAll<HTMLButtonElement>('button[aria-label="Suchen"]')][0];
        if (lupe) await act(async () => void fireEvent.click(lupe));
        await flush();
      }
      const feld = document.querySelector<HTMLInputElement>('input[aria-label="Mails durchsuchen"]');
      expect(feld, "Suchfeld").not.toBeNull();
      await act(async () => void fireEvent.change(feld!, { target: { value: "Bauabschnitt" } }));
      await bis(() => !!document.querySelector(".ml-older"), "Suche in älteren Mails");
    });

    it(`Rechner (${ansicht}): leerer Posteingang eines nie gelesenen Postfachs`, async () => {
      await zeichne(ansicht, false, (store) =>
        store.applyExternal((d) => {
          // kein Postfach je aus Outlook gelesen, keine Mails
          for (const b of d.mailboxes) delete b.graph;
          d.mails = [];
        }),
      );
      await flush();
      expect(document.body.textContent).toContain("Postfach noch nicht gelesen");
    });

    it(`Handy (${ansicht}): ⋯ der geöffneten Unterhaltung mit „Trotzdem zählen“ und Grund`, async () => {
      await zeichne(ansicht, true, testMail, "conv-412");
      await flush(40);
      // das ⋯ der Unterhaltung (Kopfleiste bzw. Kopf des Threads), nicht das einer einzelnen Nachricht
      const mehr = document.querySelector<HTMLButtonElement>('.bw-navbar-actions button[aria-label="Weitere Aktionen"], .vl-head-actions button[aria-label="Weitere Aktionen"]');
      expect(mehr, "⋯").toBeTruthy();
      await act(async () => void fireEvent.click(mehr!));
      await bis(() => !!document.body.textContent?.includes("Trotzdem zählen"), "„Trotzdem zählen“ im ⋯");
      expect(document.body.textContent).toContain("Zählt nicht als offen");
    });

    it(`Rechner (${ansicht}): ältere Nachricht der Unterhaltung wartet → SyncMark an der Zeile`, async () => {
      await zeichne(ansicht, false, zweiNachrichten("wartet"));
      await bis(() => !!zeile(ansicht)?.querySelector("[data-sync-mark]"), "SyncMark zur älteren Nachricht");
    });

    it(`Rechner (${ansicht}): Hinweis zu einer älteren Nachricht → Warnzeichen an der Zeile`, async () => {
      await zeichne(ansicht, false, zweiNachrichten("hinweis"));
      await bis(() => !!zeile(ansicht)?.querySelector(".hw-mark"), "Warnzeichen zur älteren Nachricht");
      (await import("../../platform/hinweise")).behoben("test:412-alt");
    });

    it(`Handy (${ansicht}): Zeile wischbar, Antippen des Kreises wählt aus, Auswahlleiste erscheint`, async () => {
      await zeichne(ansicht, true, testMail);
      const z = zeile(ansicht);
      expect(z, "Zeile der Testmail").not.toBeNull();
      expect(z!.closest(".bw-swipe"), "wischbar").not.toBeNull();
      const kreis = z!.querySelector<HTMLButtonElement>('button[aria-label="Auswählen"]');
      expect(kreis, "Auswahlkreis").not.toBeNull();
      await act(async () => void fireEvent.click(kreis!));
      await bis(() => !!document.body.textContent?.includes("1 ausgewählt"), "Auswahlleiste");
      // in der Auswahl kein Neu-Knopf
      expect(document.querySelector(".ml-fab")).toBeNull();
    });

    it(`Rechner (${ansicht}): geöffnete Unterhaltung zeigt, was aus ihr entstanden ist (LinkedWork)`, async () => {
      await zeichne(
        ansicht,
        false,
        (store) => {
          testMail(store);
          store.applyExternal((d) => {
            const vorlage = d.events[0]!;
            d.events.push({ ...structuredClone(vorlage), id: "ev-412", title: "Ortstermin Bauabschnitt", fromConversation: "conv-412" });
          });
        },
        "conv-412",
      );
      await bis(() => !!document.querySelector(".ml-linked"), "LinkedWork");
      expect(document.querySelector(".ml-linked")!.textContent).toContain("Ortstermin Bauabschnitt");
    });
  }
});
