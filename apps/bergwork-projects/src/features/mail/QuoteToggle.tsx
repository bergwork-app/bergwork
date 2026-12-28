// Zitierter Verlauf einer Nachricht (#169, #187): Antworten „…“ (eingeklappt wie Outlook), Weiterleitungen als
// „Weitergeleitete Nachricht von …“ (offen – das Weitergeleitete ist der Inhalt).

import { createContext, useContext, useState, type ReactNode } from "react";
import { ChevronDown, ChevronUp, CornerUpRight } from "../../ui/icons";
import { t } from "../../i18n";

/**
 * Auf/zu des zitierten Verlaufs je Nachricht (#316). Bis der Zerleger (verlauf/klassisch.tsx) nachgeladen ist, zeigt
 * MailBody das Zitat ungegliedert, danach gegliedert – zwei Darstellungen, ein Zustand: sonst ginge ein Klick auf „···“
 * vor dem Nachladen verloren und das Zitat wäre wieder zu. Ohne Anbieter (Verlauf-Karte, Vorschau) hält jede
 * Darstellung ihren eigenen Zustand.
 */
export const ZitatOffen = createContext<{ wahl: boolean | null; setze: (open: boolean) => void } | null>(null);

/** Auf/zu des zitierten Verlaufs: die Wahl des Nutzers geteilt, wenn die Nachricht sie anbietet (bis dahin `initial`
 * der Darstellung), sonst eigen */
export function useZitatOffen(initial: boolean): [open: boolean, toggle: () => void] {
  const shared = useContext(ZitatOffen);
  const [own, setOwn] = useState(initial);
  if (!shared) return [own, () => setOwn((v) => !v)];
  const open = shared.wahl ?? initial;
  return [open, () => shared.setze(!open)];
}

/** `forwardFrom`: Absender der weitergeleiteten Nachricht ("" = unbekannt), null = Antwortverlauf */
export function QuoteToggle(props: { open: boolean; onToggle: () => void; forwardFrom: string | null; children: ReactNode }) {
  const fwd = props.forwardFrom !== null;
  return (
    <div className={`ml-quote${fwd ? " is-forward" : ""}${props.open ? " is-open" : ""}`}>
      {fwd ? (
        <button type="button" className="ml-quote-fwd" aria-expanded={props.open} onClick={props.onToggle}>
          <CornerUpRight size={13} aria-hidden />
          <span className="app-ellipsis">{props.forwardFrom ? t("mail.forwardedFrom", { name: props.forwardFrom }) : t("mail.forwardedMessage")}</span>
          {props.open ? <ChevronUp size={13} aria-hidden /> : <ChevronDown size={13} aria-hidden />}
        </button>
      ) : (
        <button type="button" className="ml-quote-toggle" aria-expanded={props.open} aria-label={props.open ? t("mail.hideHistory") : t("mail.showHistory")} onClick={props.onToggle} data-tip={props.open ? t("mail.hideHistory") : t("mail.showHistory")}>
          ···
        </button>
      )}
      {props.open && props.children}
    </div>
  );
}

