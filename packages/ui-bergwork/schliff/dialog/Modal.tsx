// Das eine Fenster der kleinen geteilten Dialoge (Für Firmen, Fehlerbericht, KI-Assistent verbinden) in allen drei
// berg:work-Apps: am Desktop ein Dialog in der Mitte (Esc und Klick daneben schließen, Fokus kommt zurück, Tab bleibt
// im Dialog), am Handy (PHONE_MEDIA) ein Blatt von unten (touch/Sheet: Zurück-Taste und Wischen schließen).
// Dazu die zwei Helfer, die jeder dieser Dialoge braucht: Text kopieren und eine Adresse ohne Host-Hilfe öffnen.

import { useEffect, useRef, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { PHONE_MEDIA } from "../breakpoints";
import { Sheet } from "../touch/Sheet";
import "./modal.css";

export function usePhone(): boolean {
  const query = typeof matchMedia === "undefined" ? null : matchMedia(PHONE_MEDIA);
  const [phone, setPhone] = useState(() => !!query?.matches);
  useEffect(() => {
    if (!query) return;
    const on = () => setPhone(query.matches);
    query.addEventListener("change", on);
    return () => query.removeEventListener("change", on);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  return phone;
}

/** Text kopieren: Zwischenablage, sonst ein verstecktes Textfeld (WebView ohne Clipboard-API) */
export async function copyText(text: string): Promise<boolean> {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    const area = document.createElement("textarea");
    area.value = text;
    area.setAttribute("readonly", "");
    area.style.cssText = "position:fixed;opacity:0;pointer-events:none";
    document.body.append(area);
    area.select();
    let ok = false;
    try {
      ok = document.execCommand("copy");
    } catch {
      ok = false;
    }
    area.remove();
    return ok;
  }
}

/** Öffnet eine Adresse ohne Host-Hilfe: Mail über `location`, Web in einem neuen Fenster */
export const browserOpen = (url: string) => {
  if (url.startsWith("mailto:")) location.href = url;
  else window.open(url, "_blank", "noopener");
};

/** Öffnet über den Host (Tauri-Opener); kann er es nicht, der Browser-Weg */
export function openWith(openUrl: ((url: string) => void | Promise<void>) | undefined, url: string): void {
  try {
    void Promise.resolve((openUrl ?? browserOpen)(url)).catch(() => browserOpen(url));
  } catch {
    browserOpen(url);
  }
}

/** Dialog am Desktop bzw. Blatt am Handy, mit Titel und Schließen */
export function Modal(props: { title: string; closeLabel: string; onClose: () => void; children: ReactNode; className?: string | undefined; wide?: boolean | undefined }) {
  const phone = usePhone();
  if (phone)
    return (
      <Sheet label={props.title} onClose={props.onClose} className={`bw-modal-sheet${props.className ? ` ${props.className}` : ""}`} head={<h2 className="bw-modal-title">{props.title}</h2>}>
        {props.children}
      </Sheet>
    );
  return <DesktopModal {...props} />;
}

let titleIds = 0;

function DesktopModal(props: { title: string; closeLabel: string; onClose: () => void; children: ReactNode; className?: string | undefined; wide?: boolean | undefined }) {
  const panel = useRef<HTMLDivElement>(null);
  const close = useRef(props.onClose);
  close.current = props.onClose;
  const [titleId] = useState(() => `bw-modal-title-${++titleIds}`);
  useEffect(() => {
    const before = document.activeElement as HTMLElement | null;
    panel.current?.querySelector<HTMLElement>(".bw-modal-btn, .bw-modal-field")?.focus({ preventScroll: true });
    const key = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.stopPropagation();
        close.current();
        return;
      }
      if (event.key !== "Tab" || !panel.current) return;
      const items = [...panel.current.querySelectorAll<HTMLElement>("button:not(:disabled), a[href], textarea, input, summary")];
      const first = items[0];
      const last = items[items.length - 1];
      if (!first || !last) return;
      if (event.shiftKey && document.activeElement === first) {
        event.preventDefault();
        last.focus();
      } else if (!event.shiftKey && document.activeElement === last) {
        event.preventDefault();
        first.focus();
      }
    };
    window.addEventListener("keydown", key, true);
    return () => {
      window.removeEventListener("keydown", key, true);
      if (before && document.contains(before)) before.focus({ preventScroll: true });
    };
  }, []);
  return createPortal(
    <div className="bw-modal-backdrop" data-bw-popup="" onPointerDown={(event) => event.target === event.currentTarget && props.onClose()}>
      <div ref={panel} className={`bw-modal-dialog${props.wide ? " is-wide" : ""}${props.className ? ` ${props.className}` : ""}`} role="dialog" aria-modal="true" aria-labelledby={titleId}>
        <header className="bw-modal-top">
          <h2 id={titleId} className="bw-modal-title">{props.title}</h2>
          <button type="button" className="bw-modal-close" aria-label={props.closeLabel} data-tip={props.closeLabel} onClick={props.onClose}>
            <svg width="16" height="16" viewBox="0 0 16 16" aria-hidden="true">
              <path d="M4 4l8 8M12 4l-8 8" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" />
            </svg>
          </button>
        </header>
        {props.children}
      </div>
    </div>,
    document.body,
  );
}
