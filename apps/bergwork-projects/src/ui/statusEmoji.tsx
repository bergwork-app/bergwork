// Eigene Zeichen im Stil der OpenMoji (flache Farbe, schwarzer Umriss) für Play, Pause und den Hinweis !.
// Rückmeldung 21.12.2026: Ausrufezeichen, Play und Pause sollen zum Emoji-Satz passen und mehr auffallen, ohne Kreis
// darum; Pause sind nur zwei Balken. Selbst gezeichnet (keine OpenMoji-Vorlage), daher ohne Lizenzauflage.
// Sie tragen die Klasse `app-emoji`, bekommen im Dunkeln also denselben dunkelgrauen Umriss wie die OpenMoji (styles/tinte.css).
// Lucides Play/Pause werden in ui/icons.ts durch diese ersetzt; die Props von lucide (size, className, aria-hidden …)
// werden angenommen, Strich- und Füllangaben ignoriert.

import type { SVGProps } from "react";

type Props = Omit<SVGProps<SVGSVGElement>, "ref"> & { size?: number | string; strokeWidth?: number | string; absoluteStrokeWidth?: boolean };

const LINE = { stroke: "#000", strokeWidth: 2.2, strokeLinecap: "round", strokeLinejoin: "round", fill: "none" } as const;

function Shell({ size = 16, className, children, strokeWidth: _sw, absoluteStrokeWidth: _asw, fill: _fill, stroke: _stroke, ...rest }: Props & { children: React.ReactNode }) {
  return (
    <svg
      viewBox="8 8 56 56"
      width={size}
      height={size}
      className={`app-emoji app-status-emoji${className ? ` ${className}` : ""}`}
      aria-hidden={rest["aria-label"] ? undefined : true}
      focusable="false"
      {...rest}
    >
      {children}
    </svg>
  );
}

export function PlayEmoji(props: Props) {
  return (
    <Shell {...props}>
      <path d="M24 16 L54 36 L24 56 Z" fill="#B1CC33" />
      <path d="M24 16 L54 36 L24 56 Z" {...LINE} />
    </Shell>
  );
}

export function PauseEmoji(props: Props) {
  return (
    <Shell {...props}>
      <rect x="21" y="16" width="11" height="40" rx="2.5" fill="#F4AA41" />
      <rect x="40" y="16" width="11" height="40" rx="2.5" fill="#F4AA41" />
      <rect x="21" y="16" width="11" height="40" rx="2.5" {...LINE} />
      <rect x="40" y="16" width="11" height="40" rx="2.5" {...LINE} />
    </Shell>
  );
}

/** Hinweis ! (Glocke oben rechts) */
export function NoticeEmoji(props: Props) {
  return (
    <Shell {...props}>
      <rect x="30" y="12" width="12" height="32" rx="6" fill="#EA5A47" />
      <circle cx="36" cy="55" r="6" fill="#EA5A47" />
      <rect x="30" y="12" width="12" height="32" rx="6" {...LINE} />
      <circle cx="36" cy="55" r="6" {...LINE} />
    </Shell>
  );
}
