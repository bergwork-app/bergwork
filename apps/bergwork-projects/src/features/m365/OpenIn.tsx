// „In Outlook/Teams/OneNote … öffnen“: gemeinsamer Baustein aller Reiter für alles, was Bergwork bewusst
// nicht nachbaut. Öffnet die Microsoft-Adresse in einem neuen Tab (Protokoll-Links wie ms-word: direkt).

import type { ReactNode } from "react";
import { ExternalLink } from "../../ui/icons";
import { calmUi } from "../../shell/theme";
import { APP_NAMES, type M365App } from "../../domain/m365";
import type { MenuEntry } from "../../ui/menu";
import { isNative, platform } from "../../platform";
import "./m365.css";
import { t } from "../../i18n";

const LETTER: Record<M365App, string> = { outlook: "O", teams: "T", planner: "P", onenote: "N", onedrive: "", sharepoint: "S", word: "W", excel: "X", powerpoint: "P" };

// Nach außen öffnen: platform/external-link.ts (#297); eigene Adressen der App über die weite Liste, Links aus fremdem
// Inhalt nie über diesen Weg (dafür openContentUrl bzw. features/locate/looks.ts openContentLink)
export { openAppLink, openContentUrl } from "../../platform/external-link";
import { openAppLink } from "../../platform/external-link";

/** Kleines App-Zeichen in der Markenfarbe (wie die Office-Symbole, ruhig gehalten) */
export function AppMark({ app, size = 16 }: { app: M365App; size?: number }) {
  return (
    <span className={`m365-mark is-${app}`} style={{ width: size, height: size, fontSize: Math.round(size * 0.62) }} aria-hidden>
      {app === "onedrive" ? (
        <svg viewBox="0 0 16 16" width={size * 0.78} height={size * 0.78}>
          <path fill="currentColor" d="M4.3 12.5a2.8 2.8 0 0 1-.5-5.55 4.2 4.2 0 0 1 8.05-1.1 3.35 3.35 0 0 1 .45 6.65z" />
        </svg>
      ) : (
        LETTER[app]
      )}
    </span>
  );
}

export const openLabel = (app: M365App, what?: string) => (what ? `${what} in ${APP_NAMES[app]}` : t("common.openIn", { APP_NAMES: APP_NAMES[app] }));

/** Menüeintrag „In … öffnen“ */
export function openInEntry(app: M365App, url: string, label = openLabel(app)): MenuEntry {
  return { label, icon: <AppMark app={app} />, hint: "↗", onSelect: () => openAppLink(url) };
}

/**
 * Knopf „In … öffnen“ – überall gleich (Notion-Textknopf): farbiges App-Zeichen, Text, Pfeil nach außen.
 * `compact` (Mobil, enge Leisten) zeigt nur das App-Zeichen mit Tooltip. `primary` ist veraltet und sieht gleich aus.
 */
// Ruhig (calmUi): nur das App-Zeichen, Beschriftung im Tooltip
export function OpenInButton({ app, url, label, compact: compactProp, className }: { app: M365App; url: string; label?: ReactNode; compact?: boolean; primary?: boolean; className?: string }) {
  const compact = compactProp || calmUi;
  const text = label ?? openLabel(app);
  return (
    <button
      type="button"
      className={`app-btn is-ghost m365-open${compact ? " is-compact" : ""}${className ? ` ${className}` : ""}`}
      data-tip={compact ? (typeof text === "string" ? text : APP_NAMES[app]) : undefined}
      aria-label={compact && typeof text === "string" ? text : undefined}
      onClick={() => openAppLink(url)}
    >
      <AppMark app={app} />
      {!compact && <span className="app-ellipsis">{text}</span>}
      {!compact && <ExternalLink size={13} className="m365-out" aria-hidden />}
    </button>
  );
}

/**
 * „Teams beitreten“ – die Hauptaktion einer Besprechung, darum immer mit Text (auch bei ruhiger Bedienung, wo
 * „In … öffnen“ nur das App-Zeichen zeigt). Gemeinsam für Einladungs-Mails und Termine aus Anhängen.
 */
export function TeamsJoinButton({ url, label }: { url: string; label: string }) {
  return (
    <button type="button" className="app-btn m365-open m365-join" onClick={() => openAppLink(url)}>
      <AppMark app="teams" />
      <span className="app-ellipsis">{label}</span>
      <ExternalLink size={13} className="m365-out" aria-hidden />
    </button>
  );
}
