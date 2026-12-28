// ! bis zum Eintrag (#262, Rückmeldung 27.11.2026: die Zeichen sollen bis zum Eintrag führen): dieselbe Marke wie an der
// Projektzeile (shell/Sidebar.tsx `project-flag`) an Reitern und Fenster-Tabs – beim Überfahren ein Haken, Klick nimmt
// alle offenen Einträge darunter zur Kenntnis – und als dezentes ! an der Zeile selbst (Mail, Aufgabe, Termin, Chat),
// das mit dem Öffnen verschwindet (features/notices/live.ts `seenOnOpen`).
import type { MouseEvent } from "react";
import type { LinkKind } from "../domain/object-link";
import type { ID } from "../domain/types";
import { Check } from "../ui/icons";
import { t } from "../i18n";

/** In einem Reiter bzw. Tab (selbst ein Knopf): darum kein <button> im <button>, sondern eine Rolle */
export function NoticeFlag({ onAck, className, card, cardN }: { onAck: () => void; className?: string; card?: string; cardN?: number }) {
  const ack = (e: MouseEvent | React.KeyboardEvent) => {
    e.stopPropagation();
    e.preventDefault();
    onAck();
  };
  return (
    <span
      role="button"
      tabIndex={-1}
      className={`notice-flag${className ? ` ${className}` : ""}`}
      aria-label={t("shell.noticesAck")}
      data-tip={t("shell.noticesAck")}
      data-count-card={card}
      data-count-n={card ? (cardN ?? 0) : undefined}
      onClick={ack}
      onMouseDown={(e) => e.stopPropagation()}
      onKeyDown={(e) => (e.key === "Enter" || e.key === " ") && ack(e)}
    >
      <span className="notice-flag-bang" aria-hidden>
        !
      </span>
      <Check size={12} className="notice-flag-tick" aria-hidden />
    </span>
  );
}

/** An der Zeile (Mail, Aufgabe, Termin, Chat): wie am Reiter – Haken beim Überfahren, Klick nimmt diesen Eintrag zur Kenntnis */
export function NoticeDot({ kind, id, className }: { kind: LinkKind; id: ID; className?: string }) {
  // Liste der Benachrichtigungen ist nachgeladen (nicht im Startpfad): erst beim Klick holen
  const ack = () => void import("../features/notices/live").then((m) => m.ackObject(kind, id));
  return <NoticeFlag onAck={ack} className={`is-row${className ? ` ${className}` : ""}`} />;
}
