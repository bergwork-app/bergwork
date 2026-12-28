// @vitest-environment happy-dom
// 0.1.54 `projects-build` (mobil-rest.spec.ts:397, 28.11.2026): Langes Drücken auf einen Reiter gleich nach dem Start
// wurde zum Tippen (Reiter gewechselt statt Aktionsblatt). Ob es lang war, entschied ein Timer – ist der Hauptfaden
// beim Start belegt, kommt das Loslassen vor dem überfälligen Timer an. Jetzt zählt die Zeit der Ereignisse selbst.
// Hier: Aufsetzen und Loslassen im selben belegten Abschnitt (der Timer kann nicht dazwischen laufen).
import { describe, expect, it, vi } from "vitest";

// useLongPress ohne React aufrufen: useRef als einfaches Objekt
vi.mock("react", async (orig) => ({ ...(await orig<typeof import("react")>()), useRef: <T,>(v: T) => ({ current: v }) }));
const { installLongPress, LONG_PRESS_MS, useLongPress } = await import("@bergwork/schliff/touch/longPress");

function pointer(type: string, init: { x?: number; y?: number } = {}): PointerEvent {
  return new PointerEvent(type, { bubbles: true, cancelable: true, composed: true, pointerType: "touch", isPrimary: true, clientX: init.x ?? 10, clientY: init.y ?? 10 });
}

/** belegter Hauptfaden: hält `ms` an, ohne Timer laufen zu lassen */
function busy(ms: number) {
  const until = performance.now() + ms;
  while (performance.now() < until) {
    /* warten */
  }
}

describe("langes Drücken bei belegtem Hauptfaden (Start)", () => {
  it("installLongPress: lang gehalten → contextmenu beim Loslassen, auch wenn der Timer noch nicht lief", () => {
    installLongPress(document);
    const tab = document.createElement("button");
    document.body.append(tab);
    const menus: Event[] = [];
    tab.addEventListener("contextmenu", (e) => menus.push(e));
    tab.dispatchEvent(pointer("pointerdown"));
    busy(LONG_PRESS_MS + 80);
    tab.dispatchEvent(pointer("pointerup"));
    expect(menus).toHaveLength(1);
    // der Klick des Loslassens gehört nicht zum Reiter
    const click = new MouseEvent("click", { bubbles: true, cancelable: true });
    tab.dispatchEvent(click);
    expect(click.defaultPrevented).toBe(true);
  });

  it("installLongPress: kurz getippt bleibt Tippen", () => {
    const tab = document.createElement("button");
    document.body.append(tab);
    const menus: Event[] = [];
    tab.addEventListener("contextmenu", (e) => menus.push(e));
    tab.dispatchEvent(pointer("pointerdown"));
    tab.dispatchEvent(pointer("pointerup"));
    expect(menus).toHaveLength(0);
  });

  it("useLongPress: lang gehalten löst aus, auch wenn der Timer noch nicht lief", () => {
    const fired: HTMLElement[] = [];
    const el = document.createElement("div");
    const h = useLongPress((t) => fired.push(t));
    // wie ein React-Ereignis: Felder des Zeigers, `currentTarget`, `timeStamp` beim Entstehen
    const ev = (type: string) => ({ type, pointerType: "touch", clientX: 10, clientY: 10, currentTarget: el, timeStamp: performance.now() }) as unknown as Parameters<typeof h.onPointerDown>[0];
    h.onPointerDown(ev("pointerdown"));
    busy(LONG_PRESS_MS + 80);
    (h.onPointerUp as (e: unknown) => void)(ev("pointerup"));
    expect(fired).toEqual([el]);
  });

  // Wache 28.11.2026 zu 8041407e2: Bewegung und Abbruch dürfen danach beim Loslassen nichts mehr auslösen – sonst
  // startet langsames Wischen an der Mailzeile (SwipeRow) die Auswahl, langsames Ziehen an der Aufgabe das Aktionsblatt
  for (const [name, between] of [
    ["über 10 px bewegt", (h: ReturnType<typeof useLongPress>, ev: (type: string, x?: number) => never) => h.onPointerMove(ev("pointermove", 40))],
    ["abgebrochen (pointercancel)", (h: ReturnType<typeof useLongPress>) => h.onPointerCancel()],
  ] as const) {
    it(`useLongPress: ${name}, losgelassen nach über ${LONG_PRESS_MS} ms – löst nicht aus, Klick bleibt`, () => {
      const fired: HTMLElement[] = [];
      const el = document.createElement("div");
      const h = useLongPress((t) => fired.push(t));
      const ev = (type: string, x = 10) => ({ type, pointerType: "touch", clientX: x, clientY: 10, currentTarget: el, timeStamp: performance.now() }) as never;
      h.onPointerDown(ev("pointerdown"));
      between(h, ev);
      busy(LONG_PRESS_MS + 80);
      h.onPointerUp(ev("pointerup", 40));
      expect(fired).toEqual([]);
      const click = { preventDefault: () => (clicked.prevented = true), stopPropagation: () => undefined };
      const clicked = { prevented: false };
      h.onClickCapture(click as never);
      expect(clicked.prevented).toBe(false);
    });
  }

  it("installLongPress: über 10 px bewegt, losgelassen nach über 450 ms – kein Menü", () => {
    const row = document.createElement("div");
    document.body.append(row);
    const menus: Event[] = [];
    row.addEventListener("contextmenu", (e) => menus.push(e));
    row.dispatchEvent(pointer("pointerdown"));
    row.dispatchEvent(pointer("pointermove", { x: 60 }));
    busy(LONG_PRESS_MS + 80);
    row.dispatchEvent(pointer("pointerup", { x: 60 }));
    expect(menus).toHaveLength(0);
  });
});

// #395: Am Touchscreen etwas länger auf „Zuweisen“ gedrückt – der Druck galt als langes Drücken, der Klick wurde
// verschluckt und nichts öffnete. Ein Menüeintrag hat kein eigenes Menü: dort ist auch der lange Druck ein Tippen.
describe("langes Drücken auf einen Menüeintrag (#395)", () => {
  const eintrag = (role: string) => {
    const el = document.createElement("button");
    el.setAttribute("role", role);
    const text = document.createElement("span");
    el.append(text);
    document.body.append(el);
    const log: string[] = [];
    el.addEventListener("contextmenu", () => log.push("menü"));
    el.addEventListener("click", (e) => log.push(`klick ${e.detail}`));
    return { el, text, log };
  };
  const geraet = (el: Element) => el.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true, detail: 1 }));

  for (const role of ["menuitem", "menuitemcheckbox", "menuitemradio"])
    it(`${role}: genau ein Klick, ob der Browser selbst noch einen schickt oder nicht`, () => {
      const { text, log } = eintrag(role);
      text.dispatchEvent(pointer("pointerdown"));
      busy(LONG_PRESS_MS + 80);
      text.dispatchEvent(pointer("pointerup"));
      // detail 1 = Zeiger; 0 hieße Tastatur (MenuSub setzt dann den Fokus ins Untermenü)
      expect(log).toEqual(["klick 1"]);
      geraet(text);
      expect(log).toEqual(["klick 1"]);
    });

  it("gleich danach getippt: der nächste Klick zählt", () => {
    const { text, log } = eintrag("menuitem");
    text.dispatchEvent(pointer("pointerdown"));
    busy(LONG_PRESS_MS + 80);
    text.dispatchEvent(pointer("pointerup"));
    text.dispatchEvent(pointer("pointerdown"));
    text.dispatchEvent(pointer("pointerup"));
    geraet(text);
    expect(log).toEqual(["klick 1", "klick 1"]);
  });

  it("weggezogen oder abgebrochen: kein Klick", () => {
    const { text, log } = eintrag("menuitem");
    for (const zwischen of [pointer("pointermove", { x: 60 }), pointer("pointercancel")]) {
      text.dispatchEvent(pointer("pointerdown"));
      text.dispatchEvent(zwischen);
      busy(LONG_PRESS_MS + 80);
      text.dispatchEvent(pointer("pointerup", { x: 60 }));
    }
    expect(log).toEqual([]);
  });
});

// Windows (Abnahme 22.12.2026, InjectTouchInput): das eigene `contextmenu` des Systems kommt erst nach dem Loslassen,
// nicht wie unter Android während des Haltens. Es darf weder ein zweites Menü öffnen noch das eben geöffnete Untermenü stören.
describe("contextmenu des Systems nach dem Loslassen (Windows, #395)", () => {
  const nachzuegler = (el: Element) => {
    const e = new MouseEvent("contextmenu", { bubbles: true, cancelable: true, button: 2 });
    el.dispatchEvent(e);
    return e;
  };
  const element = (role?: string) => {
    const el = document.createElement("button");
    if (role) el.setAttribute("role", role);
    document.body.append(el);
    const log: string[] = [];
    el.addEventListener("contextmenu", () => log.push("menü"));
    el.addEventListener("click", () => log.push("klick"));
    return { el, log };
  };

  it("Menüeintrag: nur der Klick, kein Menü", () => {
    const { el, log } = element("menuitem");
    el.dispatchEvent(pointer("pointerdown"));
    busy(LONG_PRESS_MS + 80);
    el.dispatchEvent(pointer("pointerup"));
    expect(nachzuegler(el).defaultPrevented).toBe(true);
    expect(log).toEqual(["klick"]);
  });

  it("Zeile: genau ein Menü", () => {
    const { el, log } = element();
    el.dispatchEvent(pointer("pointerdown"));
    busy(LONG_PRESS_MS + 80);
    el.dispatchEvent(pointer("pointerup"));
    nachzuegler(el);
    expect(log).toEqual(["menü"]);
  });

  it("gleich danach Rechtsklick mit der Maus: zählt", () => {
    const { el, log } = element();
    el.dispatchEvent(pointer("pointerdown"));
    busy(LONG_PRESS_MS + 80);
    el.dispatchEvent(pointer("pointerup"));
    el.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true, pointerType: "mouse", isPrimary: true, button: 2 }));
    expect(nachzuegler(el).defaultPrevented).toBe(false);
    expect(log).toEqual(["menü", "menü"]);
  });
});
