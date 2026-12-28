// Verbesserungen des Verlaufs für die klassische Darstellung (Rückmeldung 27.11.2026: die Verbesserungen auch für die
// klassische Darstellung einbauen): der zitierte Verlauf über den Zerleger gegliedert (je eingebettete Nachricht
// Kopf mit Zeit im App-Format, Handy-Formen erkannt, Weitergeleitetes mit Kopf), Signatur gedämpft, Zwischenmails
// gestrichelt und Hops in der Konversation. Nur Anzeige – was gesendet wird, berührt das nicht (Antworten zitieren
// weiter über domain/mail-compose). Wird erst geladen, wenn die klassische Konversation offen ist (Startpfad).
// Erkennt der Zerleger nichts sicher (keine eingebettete Nachricht), bleibt alles wie bisher (features/mail/MailBody).

import type { ReactNode } from "react";
import type { Attachment, ID, MailMessage, State } from "../../../domain/types";
import type { ConvRef } from "../actions";
import type { MenuEntry } from "../../../ui/menu";
import type { Zerlegung } from "../../../domain/mail-zerleger";
import { zerlegeMail } from "../../../domain/mail-zerleger";
import { QuoteToggle, useZitatOffen } from "../QuoteToggle";
import { eigeneAdressen, eintragKey, nameOf, titel, type Art } from "./logic";
import { FWD_SUBJECT, HopZeile, Weitergeleitet, Zitat, ZwischenKarte, type KartenKontext } from "./Karte";
import { TeilAnsicht } from "./Inhalt";
import { eintragFinder, verlaufVon, zerlegtHtml } from "./zerlegt";
import "../../../i18n/verlauf";
import "./verlauf.css";

export { HopZeile, ZwischenKarte, verlaufVon, eintragFinder, eintragKey, titel };
export type { KartenKontext };

/** Kontext der Karten-Bausteine in der klassischen Konversation */
export function kontext(x: {
  s: State;
  conv: ConvRef;
  thread: MailMessage[];
  mobile: boolean;
  contextProjectId: ID | null;
  onReply: (art: Art, m: MailMessage) => void;
  onJump: (key: string) => void;
  eintragVon: KartenKontext["eintragVon"];
  onPreview: (m: MailMessage, a: Attachment) => void;
  openMenu: (e: React.MouseEvent | HTMLElement, entries: () => MenuEntry[], label: string) => void;
}): KartenKontext {
  return { ...x, own: eigeneAdressen(x.s, x.conv.boxes), ich: eigeneAdressen(x.s, []), multiBox: x.conv.boxes.length > 1, zitatOffen: true };
}

const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
const teilHtml = (t: { html?: string; text: string }) => t.html ?? `<p style="white-space:pre-wrap">${esc(t.text)}</p>`;

/** Weiterleitung: Art aus dem Zerleger oder am Betreff (WG:/FW:, nicht „AW: WG:“) */
const weitergeleitet = (z: Zerlegung, m: MailMessage) => (z.eingebettet && (z.eingebettet.art === "weiterleitung" || z.eingebettet.art === "anlage" || FWD_SUBJECT.test(m.subject)) ? z.eingebettet : null);

/**
 * Zitierter Verlauf gegliedert: Antwort „···“ (zu), aufgeklappt je eingebettete Nachricht Kopf und Text; Weiterleitung
 * offen unter „Weitergeleitete Nachricht von …“ mit eigenem Kopf
 */
export function GegliedertesZitat(props: { k: KartenKontext; m: MailMessage; z: Zerlegung; inline?: ReadonlyMap<string, string>; allowRemote: boolean }) {
  const { k, m, z } = props;
  const fwd = weitergeleitet(z, m);
  // derselbe Zustand wie das ungegliederte Zitat vor dem Nachladen (#316)
  const [open, toggle] = useZitatOffen(!!fwd);
  if (fwd)
    return (
      <QuoteToggle open={open} onToggle={toggle} forwardFrom={fwd.kopf.from ? nameOf(fwd.kopf.from) : ""}>
        <div className="vl-body ml-gegliedert">
          <Weitergeleitet k={k} e={fwd} inline={props.inline} allowRemote={props.allowRemote} from={m} />
        </div>
      </QuoteToggle>
    );
  if (!z.eingebettet) return null;
  return (
    <div className="vl-body ml-gegliedert">
      <Zitat k={k} z={z} inline={props.inline} allowRemote={props.allowRemote} from={m} open={open} onToggle={toggle} />
    </div>
  );
}

/** Gliederung einer Nachricht für MailBody: null = nicht sicher erkannt, dann wie bisher */
export interface Gliederung {
  /** Outlook-HTML: eigener Teil (fürs iframe, Signatur gedämpft) und das gegliederte Zitat darunter */
  html: (content: string) => { eigen: string; zitat: (inline: ReadonlyMap<string, string> | undefined, allowRemote: boolean) => ReactNode } | null;
  /** Text aus dem Abgleich (bis das HTML da ist bzw. ohne Microsoft 365): eigener Teil, Signatur, Hinweis, Zitat */
  ausAbgleich: () => ReactNode | null;
}

export function gliederung(k: KartenKontext, m: MailMessage): Gliederung {
  return {
    html: (content) => {
      const z = zerlegtHtml(m, content);
      if (!z.eingebettet) return null;
      // eigener Teil wie geschrieben (Outlook-Klassen aus dem Kopf gelten weiter), Signatur und Rechtshinweis gedämpft
      const eigen = `${teilHtml(z.eigen)}${z.signatur ? `<div data-bw-part="sig" style="opacity:.72">${teilHtml(z.signatur)}</div>` : ""}${z.hinweis ? `<div data-bw-part="note" style="opacity:.6;font-size:smaller">${teilHtml(z.hinweis)}</div>` : ""}`;
      return { eigen, zitat: (inline, allowRemote) => <GegliedertesZitat k={k} m={m} z={z} inline={inline} allowRemote={allowRemote} /> };
    },
    ausAbgleich: () => {
      const z = zerlegeMail(m);
      if (!z.eingebettet) return null;
      return (
        <>
          {(z.eigen.text.trim() || (z.eigen.html ?? "").trim()) && <TeilAnsicht teil={z.eigen} className="vl-own" />}
          {z.signatur && <TeilAnsicht teil={z.signatur} className="vl-sig" />}
          {z.hinweis && <TeilAnsicht teil={z.hinweis} className="vl-sig" />}
          <GegliedertesZitat k={k} m={m} z={z} allowRemote={false} />
        </>
      );
    },
  };
}
