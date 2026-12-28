// Tooltips, Hinweise, Dialog-Host und Bestätigungen.

import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { X } from "../ui/icons";
import { closeConfirm, closeDialog, dismissToast, holdToasts, useUI, type DialogRequest } from "../store/ui";
import { DIALOGS, type DialogProps } from "../features/registry";
import { nachladen, type Nachgeladen } from "../ui/nachladen";
import { appLog } from "../platform/applog";
import { ErrorBoundary } from "./Fault";
import { Btn, Dialog } from "../ui/primitives";
import { t as tr } from "../i18n";
import { splitMiddle } from "../ui/middle";

// Abgeschnittener Text: gemeinsamer Baustein der Schliff-UI (auch berg:work PDF/Image). Nachgeladen bei der ersten
// Zeigerbewegung bzw. dem ersten Fokus – nicht im Startpfad (Bundle-Budget, docs/PERFORMANCE.md)
type Clipped = typeof import("@bergwork/schliff/clipped");
let clippedMod: Clipped | null = null;
const loadClipped = () => import("@bergwork/schliff/clipped").then((m) => (clippedMod = m));

/**
 * Ein Tooltip für alle Elemente mit `data-tip` (wie in der Builder-UI) und für abgeschnittene Texte (nur wenn wirklich
 * abgeschnitten, `@bergwork/schliff/clipped`) – beim Überfahren und bei Tastatur-Fokus (Rückmeldung 20.11.).
 */
export function TooltipHost() {
  const [tip, setTip] = useState<{ text: string; x: number; y: number; below: boolean; clipped?: boolean } | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout>>();
  useEffect(() => {
    let current: Element | null = null;
    const hide = () => {
      clearTimeout(timer.current);
      current = null;
      setTip(null);
    };
    const target = (from: Element | null): { el: Element; text: string; clipped: boolean } | null => {
      // Zahl mit Karte (#275): die Karte zeigt, was dahinter steht – kein Text-Tooltip darüber
      if (from?.closest?.("[data-count-card], .cc-card")) return null;
      const tipped = from?.closest?.("[data-tip]") ?? null;
      const text = tipped?.getAttribute("data-tip");
      if (tipped && text) return { el: tipped, text, clipped: false };
      // ohne eigenes data-tip: abgeschnittener Text (zentral für Listen, Menüs, Felder, Kalender-Kästchen …)
      if (!clippedMod) {
        // noch nicht geladen: nach dem Laden für das Element unter dem Zeiger nachholen
        void loadClipped().then(() => from?.matches?.(":hover") && showFor(from, 300));
        return null;
      }
      const clip = clippedMod.clippedAt(from);
      return clip ? { el: clip.el, text: clip.text, clipped: true } : null;
    };
    const showFor = (from: Element | null, delay: number) => {
      const t = target(from);
      if ((t?.el ?? null) === current) return;
      clearTimeout(timer.current);
      setTip(null);
      current = t?.el ?? null;
      if (!t) return;
      timer.current = setTimeout(() => {
        if (!document.contains(t.el)) return;
        const r = t.el.getBoundingClientRect();
        const below = r.top < 60;
        setTip({ text: t.text, x: Math.min(window.innerWidth - 150, Math.max(150, r.left + r.width / 2)), y: below ? r.bottom + 6 : r.top - 6, below, clipped: t.clipped });
      }, delay);
    };
    const over = (e: PointerEvent) => {
      if (e.pointerType === "touch") return;
      showFor(e.target as Element | null, 450);
    };
    // Tastatur: Fokus per Tab zeigt den Tooltip des fokussierten Elements (nicht bei Klick-Fokus). Nach einem Tipp mit
    // dem Finger meldet Chromium den Fokus teils als :focus-visible – dann blieb „Weiter →“ stehen (Abnahme Etappe 0):
    // nur nach einer Taste, nie nach einem Zeiger
    let keyboard = false;
    const input = (e: Event) => void (keyboard = e.type === "keydown");
    const focus = (e: FocusEvent) => {
      if (!keyboard) return;
      const el = e.target as Element | null;
      if (!clippedMod) return void loadClipped().then((m) => m.keyboardFocus(el) && document.activeElement === el && showFor(el, 250));
      if (clippedMod.keyboardFocus(el)) showFor(el, 250);
    };
    // im Leerlauf nach dem Start vorladen (nicht im Startpfad, aber da, bevor jemand zeigt)
    const idle = (globalThis as { requestIdleCallback?: (cb: () => void) => number }).requestIdleCallback;
    if (idle) idle(() => void loadClipped());
    else setTimeout(() => void loadClipped(), 1500);
    document.addEventListener("keydown", input, true);
    document.addEventListener("pointerdown", input, true);
    document.addEventListener("pointerover", over);
    document.addEventListener("focusin", focus);
    document.addEventListener("focusout", hide);
    document.addEventListener("pointerdown", hide, true);
    window.addEventListener("blur", hide);
    window.addEventListener("scroll", hide, true);
    // Fenster schmaler/breiter gezogen (#320): Tooltip stand sonst an der alten Stelle, halb außerhalb des Fensters
    window.addEventListener("resize", hide);
    return () => {
      document.removeEventListener("keydown", input, true);
      document.removeEventListener("pointerdown", input, true);
      document.removeEventListener("pointerover", over);
      document.removeEventListener("focusin", focus);
      document.removeEventListener("focusout", hide);
      document.removeEventListener("pointerdown", hide, true);
      window.removeEventListener("blur", hide);
      window.removeEventListener("scroll", hide, true);
      window.removeEventListener("resize", hide);
    };
  }, []);
  return (
    <>
      {tip && (
        <div className={`app-tooltip${tip.clipped ? " is-clipped" : ""}`} role="tooltip" style={{ left: tip.x, top: tip.y, transform: `translate(-50%, ${tip.below ? "0" : "-100%"})` }}>
          {tip.text}
        </div>
      )}
      <CountCardHost />
    </>
  );
}

// ---------------------------------------------------------------- Karte an der Zahl (#275)
//
// Rückmeldung 28.11.2026 (Wortlaut in interne Notiz zahl-karte-275): zeigen, was hinter Zahl und ! steht, Einträge
// klickbar. Zahlen und ! tragen `data-count-card` (was sie zählen); die Karte selbst ist nachgeladen (shell/countCard.tsx) und rechnet erst beim
// Öffnen. Verhalten wie übliche Hover-Karten (GitHub, Linear): öffnet nach kurzem Verweilen bzw. bei Tastatur-Fokus,
// bleibt offen, solange der Zeiger vom Auslöser in die Karte wandert (Schonfrist), Esc schließt, ↓ führt hinein.

const CountCard = nachladen("zahl-karte", () => import("./countCard"));
// Rückmeldung 28.11.2026: nicht sofort beim Darüberfahren zeigen, sondern frühestens nach 1 s, sonst stört es – öffnet erst,
// wenn der Zeiger 1 s ruht (jede Bewegung über REST_PX beginnt neu: Überfahren löst nichts aus); Tastatur-Fokus ebenso.
// Ist schon eine offen, wechselt sie zum Nachbarn nach SWITCH_MS; die Einstiegstaste öffnet sofort.
const OPEN_MS = 1000;
const SWITCH_MS = 120;
const CLOSE_MS = 250;
const REST_PX = 4;

/** Element mit Karte zum Ziel eines Zeigers bzw. Fokus (Fokus auf Zeile, Reiter, Glocke: die Zahl darin) */
function cardAnchor(el: Element | null): HTMLElement | null {
  const own = el?.closest?.<HTMLElement>("[data-count-card]");
  if (own) return own;
  return el instanceof HTMLElement ? el.querySelector<HTMLElement>("[data-count-card]") : null;
}

/** Auslöser unter einem Punkt (nur der Auslöser selbst bzw. ein Kind davon, nicht die Zeile drumherum) */
function anchorAt(p: { x: number; y: number }): HTMLElement | null {
  return document.elementFromPoint(p.x, p.y)?.closest?.<HTMLElement>("[data-count-card]") ?? null;
}

function CountCardHost() {
  const [open, setOpen] = useState<{ anchor: HTMLElement; spec: string; keyboard: boolean; enter: boolean } | null>(null);
  const current = useRef<HTMLElement | null>(null);
  useEffect(() => {
    let openTimer: ReturnType<typeof setTimeout> | undefined;
    let closeTimer: ReturnType<typeof setTimeout> | undefined;
    let keyboard = false;
    /** Auslöser, dessen Zeit gerade läuft, und wo der Zeiger dabei ruht */
    let pending: HTMLElement | null = null;
    let at = { x: 0, y: 0 };
    /** letzte Position des Zeigers (Maus, Stift) über der Seite; null = keiner bzw. Touch */
    let pointer: { x: number; y: number } | null = null;
    const inCard = (el: EventTarget | null) => el instanceof Element && !!el.closest(".cc-card");
    const openNow = (anchor: HTMLElement, viaKeys: boolean, enter: boolean) => {
      clearTimeout(openTimer);
      pending = null;
      const spec = anchor.dataset.countCard;
      if (!spec || !document.contains(anchor)) return;
      current.current = anchor;
      setOpen({ anchor, spec, keyboard: viaKeys, enter });
    };
    const show = (anchor: HTMLElement, viaKeys: boolean, delay: number) => {
      clearTimeout(closeTimer);
      if (anchor === current.current) return;
      clearTimeout(openTimer);
      pending = anchor;
      // Zeiger: geöffnet wird, was nach der Ruhe unter ihm liegt – hat sich die Liste darunter verschoben (gefenstert neu
      // gezeichnet, Abgleich), nicht mehr der alte Auslöser (#292: Karte einer Nachbarzeile)
      openTimer = setTimeout(() => {
        const now = viaKeys ? anchor : anchorAt(at);
        if (now) openNow(now, viaKeys, false);
        else pending = null;
      }, delay);
    };
    const close = () => {
      clearTimeout(openTimer);
      clearTimeout(closeTimer);
      pending = null;
      current.current = null;
      setOpen(null);
    };
    const closeSoon = () => {
      clearTimeout(openTimer);
      clearTimeout(closeTimer);
      pending = null;
      if (current.current) closeTimer = setTimeout(close, CLOSE_MS);
    };
    const over = (e: PointerEvent) => {
      if (e.pointerType === "touch") return;
      pointer = { x: e.clientX, y: e.clientY };
      if (inCard(e.target)) return void clearTimeout(closeTimer);
      const anchor = (e.target as Element | null)?.closest?.<HTMLElement>("[data-count-card]") ?? null;
      if (anchor && anchor === pending) return;
      at = { x: e.clientX, y: e.clientY };
      if (anchor) return show(anchor, false, current.current ? SWITCH_MS : OPEN_MS);
      closeSoon();
    };
    // Zeiger bewegt sich auf dem Auslöser: Zeit beginnt neu (nur Ruhe öffnet)
    const move = (e: PointerEvent) => {
      if (e.pointerType !== "touch") pointer = { x: e.clientX, y: e.clientY };
      if (!pending || e.pointerType === "touch" || Math.hypot(e.clientX - at.x, e.clientY - at.y) <= REST_PX) return;
      at = { x: e.clientX, y: e.clientY };
      const anchor = pending;
      pending = null;
      show(anchor, false, current.current ? SWITCH_MS : OPEN_MS);
    };
    // Einstiegstaste am fokussierten Auslöser (Leiste →, sonst ↓): sofort öffnen und hinein; nie mit Modifikator
    const enterKey = (e: KeyboardEvent) => {
      if (e.defaultPrevented || e.altKey || e.ctrlKey || e.metaKey || e.shiftKey || e.isComposing) return;
      const active = document.activeElement;
      const anchor = active && !inCard(active) ? cardAnchor(active) : null;
      if (!anchor || anchor === current.current) return;
      if (e.key !== (anchor.closest(".sidebar") ? "ArrowRight" : "ArrowDown")) return;
      e.preventDefault();
      openNow(anchor, true, true);
    };
    const input = (e: Event) => void (keyboard = e.type === "keydown");
    const focusIn = (e: FocusEvent) => {
      if (inCard(e.target)) return void clearTimeout(closeTimer);
      const anchor = keyboard ? cardAnchor(e.target as Element | null) : null;
      if (anchor) show(anchor, true, OPEN_MS);
      else if (current.current) close();
    };
    const down = (e: PointerEvent) => {
      // Klick daneben (auch auf die Projektzeile selbst): schließen, der Klick geht ganz normal weiter
      if (!inCard(e.target)) close();
    };
    // Zeiger verlässt das Fenster: kein Ort mehr, an dem er ruht
    const left = (e: PointerEvent) => {
      if (!e.relatedTarget) pointer = null;
    };
    // Scrollen schließt die offene Karte (sie hinge sonst neben der falschen Zeile). Der Inhalt hat sich unter dem Zeiger
    // bewegt wie bei einer Bewegung: ruht er danach auf einer Zahl, beginnt die Zeit neu. Vorher verwarf ein Scrollen,
    // das erst nach dem Ankommen des Zeigers eintraf, die laufende Zeit endgültig – die Karte kam nie (#292)
    const scroll = (e: Event) => {
      if (inCard(e.target)) return;
      close();
      const anchor = pointer ? anchorAt(pointer) : null;
      if (anchor) {
        at = pointer!;
        show(anchor, false, OPEN_MS);
      }
    };
    document.addEventListener("keydown", input, true);
    document.addEventListener("pointerdown", input, true);
    document.addEventListener("pointerover", over);
    document.addEventListener("pointermove", move, { passive: true });
    document.addEventListener("pointerout", left);
    document.addEventListener("keydown", enterKey);
    document.addEventListener("focusin", focusIn);
    document.addEventListener("pointerdown", down, true);
    window.addEventListener("blur", close);
    window.addEventListener("scroll", scroll, true);
    window.addEventListener("resize", close);
    return () => {
      clearTimeout(openTimer);
      clearTimeout(closeTimer);
      document.removeEventListener("keydown", input, true);
      document.removeEventListener("pointerdown", input, true);
      document.removeEventListener("pointerover", over);
      document.removeEventListener("pointermove", move);
      document.removeEventListener("pointerout", left);
      document.removeEventListener("keydown", enterKey);
      document.removeEventListener("focusin", focusIn);
      document.removeEventListener("pointerdown", down, true);
      window.removeEventListener("blur", close);
      window.removeEventListener("scroll", scroll, true);
      window.removeEventListener("resize", close);
    };
  }, []);
  if (!open) return null;
  const close = () => {
    current.current = null;
    setOpen(null);
  };
  return (
    <CountCard key={open.spec + (open.anchor.id || "")} anchor={open.anchor} spec={open.spec} keyboard={open.keyboard} enter={open.enter} close={close} />
  );
}

/**
 * Text eines Hinweises unten (#237): immer eine Zeile, zu lang → in der Mitte gekürzt („Nach „Bestandsunter…Teil 2“
 * verschoben“), voller Text als Tooltip. Bis 0.1.42 brach er bei langen Ordnernamen auf mehrere Zeilen um.
 */
function ToastText({ text }: { text: string }) {
  const [head, tail] = splitMiddle(text);
  const ref = useRef<HTMLSpanElement>(null);
  const [clipped, setClipped] = useState(false);
  useLayoutEffect(() => {
    const first = ref.current?.firstElementChild as HTMLElement | null;
    setClipped(!!first && first.scrollWidth > first.clientWidth + 1);
  }, [text]);
  return (
    <span ref={ref} className="app-toast-text" data-tip={clipped ? text : undefined}>
      <span>{head}</span>
      {tail && <span>{tail}</span>}
    </span>
  );
}

export function Toasts() {
  const { toasts } = useUI();
  return (
    <div
      className="app-toasts"
      aria-live="polite"
      onPointerEnter={() => holdToasts(true)}
      onPointerLeave={() => holdToasts(false)}
      onFocus={() => holdToasts(true)}
      onBlur={(e) => !e.currentTarget.contains(e.relatedTarget as Node | null) && holdToasts(false)}
    >
      {toasts.map((t) => (
        <div key={t.id} className="app-toast">
          <ToastText text={t.text} />
          {t.second && (
            <button
              type="button"
              onClick={() => {
                t.second!.run();
                dismissToast(t.id);
              }}
            >
              {t.second.label}
            </button>
          )}
          {t.action && (
            <button
              type="button"
              onClick={() => {
                t.action!.run();
                dismissToast(t.id);
              }}
            >
              {t.action.label}
            </button>
          )}
          <button type="button" className="is-close" aria-label={tr("common.close")} data-tip={tr("common.close")} onClick={() => dismissToast(t.id)}>
            <X size={14} />
          </button>
        </div>
      ))}
    </div>
  );
}

/** Ab hier gilt ein geöffnetes Fenster als ausgeblieben (Protokoll) */
export const DIALOG_FRIST_MS = 3000;

/** Protokoll, wenn ein Fenster nach dem Öffnen nicht (rechtzeitig) erscheint (#389): nur Art, Dauer und ob die Datei da war */
function DialogWache({ art, dialog }: { art: string; dialog: Nachgeladen<DialogProps<never>> }) {
  const da = dialog.useDa();
  const seit = useRef(performance.now());
  const gemeldet = useRef(false);
  useEffect(() => {
    if (da) {
      const ms = Math.round(performance.now() - seit.current);
      // i18n-ignore (Protokoll, nicht für Nutzer)
      if (gemeldet.current || ms >= DIALOG_FRIST_MS) appLog("warn", "dialog", `${art}: erst nach ${ms} ms erschienen`);
      return;
    }
    const id = setTimeout(() => {
      gemeldet.current = true;
      // i18n-ignore (Protokoll, nicht für Nutzer)
      appLog("warn", "dialog", `${art}: nach ${DIALOG_FRIST_MS} ms nicht erschienen, Datei geladen: ${dialog.istDa() ? "ja" : "nein"}`);
    }, DIALOG_FRIST_MS);
    return () => clearTimeout(id);
  }, [da, art, dialog]);
  return null;
}

export function DialogHost() {
  const { dialog } = useUI();
  if (!dialog) return null;
  const confirm = dialog.type === "confirm" ? (dialog as Extract<DialogRequest, { type: "confirm" }>) : null;
  // Fenster unter einer Rückfrage bleibt an seiner Stelle eingehängt (behält Eingaben und Fokus)
  const base = confirm ? confirm.parent : dialog;
  const Cmp = base ? DIALOGS[base.type] : undefined;
  return (
    <>
      {base && Cmp && (
        // eigene Fehlergrenze (#389): fehlt die Datei des Fensters (nach einem Update, offline) oder stürzt es ab, steht das
        // in einem Fenster – vorher ersetzte das Fehlerbild die ganze App
        <ErrorBoundary key={base.type} where={`dialog:${base.type}`} inline rahmen={(bild) => <Dialog title={tr("fault.title")} onClose={closeDialog} width={520}>{bild}</Dialog>}>
          <Cmp request={base as never} onClose={closeDialog} />
          <DialogWache art={base.type} dialog={Cmp} />
        </ErrorBoundary>
      )}
      {confirm && <ConfirmDialog request={confirm} />}
    </>
  );
}

function ConfirmDialog({ request }: { request: Extract<DialogRequest, { type: "confirm" }> }) {
  return (
    <Dialog
      title={request.title}
      onClose={() => {
        closeConfirm();
        request.onDismiss?.();
      }}
      width={420}
      footer={
        <>
          <Btn
            variant="ghost"
            onClick={() => {
              closeConfirm();
              request.onCancel?.();
            }}
          >
            {request.cancel ?? tr("common.cancel")}
          </Btn>
          <Btn
            variant={request.danger ? "danger" : "primary"}
            onClick={() => {
              closeConfirm();
              request.onConfirm();
            }}
          >
            {request.confirm}
          </Btn>
        </>
      }
    >
      {request.body && <p className="app-secondary" style={{ margin: 0 }}>{request.body}</p>}
      {!!request.items?.length && (
        <ul className="app-secondary" style={{ margin: "8px 0 0", paddingLeft: 18 }}>
          {request.items.map((x) => (
            <li key={x}>{x}</li>
          ))}
        </ul>
      )}
    </Dialog>
  );
}
