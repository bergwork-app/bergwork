// Inhalt eines Teils (eigener Text, Signatur, Hinweis, eingebettete Nachricht) in einer Karte: HTML bereinigt wie im
// Lesebereich (domain/mail-html.ts sanitizeMailHtml), aber in einem Shadow-Root statt eines iframes – leicht genug für
// viele Karten, die Schrift folgt der App ([Entscheidung] interne Notiz mail-verlauf). Im Dunkelmodus werden die
// Farben der Mail an die Karte angepasst (domain/mail-farben.ts, wie im Lesebereich); „Original hell anzeigen“ der Karte
// (HellKontext) zeigt sie als helles Blatt.
// `contain: paint` hält auch fest positionierte Elemente der Mail in der Karte; Links öffnen außerhalb wie im Lesebereich.
// Ohne HTML: der Klartext in Absätzen mit erkannten Verweisen (LocLinks).

import { createContext, useContext, useEffect, useLayoutEffect, useMemo, useRef } from "react";
import { sanitizeMailHtml } from "../../../domain/mail-html";
import { farbAnpassung } from "../../../domain/mail-farben";
import type { Teil } from "../../../domain/mail-zerleger";
import { LocLinks } from "../../locate/LocLinks";
import { followLink } from "../../locate/looks";
import { useDunkel, useMailFarben } from "../mailFarben";
import { trimBlank } from "./logic";

/** „Original hell anzeigen“ der Karte (Dunkelmodus): alle Teile der Mail hell wie im Original */
export const HellKontext = createContext(false);

const CSS = `
:host{display:block;contain:layout paint;overflow:hidden;max-width:100%}
.b{overflow-wrap:anywhere;word-break:normal}
.b a{-webkit-user-drag:none}
.b *{font-family:inherit!important;max-width:100%}
.b pre,.b code,.b tt,.b kbd,.b samp{font-family:ui-monospace,SFMono-Regular,Consolas,monospace!important}
.b p{margin:0 0 .45em}
.b p:last-child{margin-bottom:0}
.b img{max-width:100%;height:auto}
.b img[data-cid]{display:none}
.b table{border-collapse:collapse}
.b pre{white-space:pre-wrap}
.b blockquote{margin:.4em 0;padding-left:12px;border-left:2px solid var(--ui-line-control)}
.b a{color:var(--app-link,var(--app-accent))}
.b hr{border:0;border-top:1px solid var(--ui-line-separator)}
.b .MsoNormal{margin:0}
:host(.is-light){background:#fff;color:#1f1f1f;color-scheme:light;padding:6px 8px;border-radius:var(--ui-radius-inner,6px)}
:host(.is-light) .b a{color:#0b5cad}
`;

export function TeilAnsicht(props: { teil: Teil; inline?: ReadonlyMap<string, string>; allowRemote?: boolean; className?: string; onBlocked?: (n: number) => void }) {
  const { teil } = props;
  if (teil.html !== undefined && teil.html.trim()) return <HtmlTeil html={teil.html} inline={props.inline} allowRemote={!!props.allowRemote} className={props.className} onBlocked={props.onBlocked} />;
  return <TextTeil text={teil.text} className={props.className} />;
}

export function TextTeil({ text, className }: { text: string; className?: string }) {
  const parts = useMemo(() => text.replace(/\r\n?/g, "\n").replace(/^\n+|\s+$/g, "").split(/\n{2,}/), [text]);
  return (
    <div className={`vl-text${className ? ` ${className}` : ""}`}>
      {parts.map((p, i) => (
        <p key={i}>
          <LocLinks text={p} />
        </p>
      ))}
    </div>
  );
}

function HtmlTeil(props: { html: string; inline?: ReadonlyMap<string, string>; allowRemote: boolean; className?: string; onBlocked?: (n: number) => void }) {
  const host = useRef<HTMLDivElement>(null);
  const dunkel = useDunkel();
  const light = useContext(HellKontext);
  const farben = useMailFarben(host);
  const f = dunkel && !light ? farben : null;
  const anpassung = useMemo(() => (f ? farbAnpassung(f) : undefined), [f]);
  // bis die Farben der Karte gemessen sind (vor dem ersten Zeichnen), nichts bereinigen
  const pending = dunkel && !light && !farben;
  const clean = useMemo(() => {
    if (pending) return null;
    const r = sanitizeMailHtml(props.html, { inline: props.inline, allowRemote: props.allowRemote, farben: anpassung });
    return { ...r, html: trimBlank(r.html) };
  }, [props.html, props.inline, props.allowRemote, anpassung, pending]);
  const onBlocked = useRef(props.onBlocked);
  onBlocked.current = props.onBlocked;
  useEffect(() => {
    if (clean) onBlocked.current?.(clean.blocked);
  }, [clean?.blocked]); // eslint-disable-line react-hooks/exhaustive-deps

  useLayoutEffect(() => {
    const el = host.current;
    if (!el || !clean) return;
    const root = el.shadowRoot ?? el.attachShadow({ mode: "open" });
    root.innerHTML = `<style>${CSS}</style><div class="b">${clean.html}</div>`;
  }, [clean?.html]); // eslint-disable-line react-hooks/exhaustive-deps

  // Links im Shadow-DOM: am Host (immer da, auch bevor im Dunkelmodus die Farben gemessen sind – vorher hing der
  // Zuhörer nur am ersten Shadow-Root und fehlte dann, #297); derselbe Weg wie überall (features/locate/looks.ts),
  // der Klick klappt die Karte nicht auf oder zu
  return <div ref={host} className={`vl-html${dunkel && light ? " is-light" : ""}${props.className ? ` ${props.className}` : ""}`} onClick={(e) => followLink(e.nativeEvent, false) && e.stopPropagation()} />;
}

