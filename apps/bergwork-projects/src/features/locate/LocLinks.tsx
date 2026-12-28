// Text mit anklickbaren Orten (Mail, Chat, Aufgaben-Notizen und -Kommentare, Terminbeschreibungen, Notizseiten,
// Kontakt-Notizen): Adressen, berg:work-Links (`bergwork://o/…`, alte `http://tauri.localhost/#/…`) und ganze
// Pfad-Zeilen. Klick → in berg:work zum Objekt bzw. Projekt/Ordner (features/locate/goTo.ts); liegt der Ort nirgends in
// berg:work, öffnet eine Adresse wie gewohnt im Browser.
//
// Ein berg:work-Objektlink erscheint als kurzer Verweis – Symbol und Name des Objekts, der volle Link im Tooltip
// (#240, Rückmeldung 27.11.2026: die Adresse wird nicht als anklickbarer Link gezeigt – vorher stand die rohe Adresse über
// drei Zeilen da, ohne Link-Gestaltung außerhalb der Mail).

import { Fragment, type ReactNode } from "react";
import { endsSelection, looksLikeLocation, openContentLink } from "./looks";
import { contentUrl, isWebUrl } from "../../domain/external-url";
import { splitLinks } from "../../domain/link-text";
import { parseObjectLink, type LinkKind, type ObjectLink } from "../../domain/object-link";
import { resolveObjectLink } from "../../domain/object-link-resolve";
import { projectTitle } from "../../domain/selectors";
import { getState } from "../../store/store";
import type { State } from "../../domain/types";
import { Calendar, CheckSquare, File, Folder, FolderKanban, Link2, Mail, MessageSquare, NotebookText, User } from "../../ui/icons";
import { t as tr } from "../../i18n";
import "./loclinks.css";

/** Enthält ein Text eine Adresse? (der eine Finder: domain/link-text.ts) */
export { hasLink } from "../../domain/link-text";

const ICON: Record<LinkKind, typeof File> = { project: FolderKanban, task: CheckSquare, mail: Mail, event: Calendar, file: File, note: NotebookText, chat: MessageSquare, contact: User };

/** Letzter Teil eines Pfads im Link (`r=Ordner/Unterordner` → „Unterordner“) */
const lastPart = (path: string | undefined) => path?.split("/").filter(Boolean).pop();

/** Name des Objekts hinter einem berg:work-Link: aus diesem Gerät, sonst aus dem Link (Pfad, Projektname) */
export function refOf(s: State, l: ObjectLink): { name: string; folder: boolean } {
  const target = resolveObjectLink(s, l);
  const id = target.id;
  let name: string | undefined;
  let folder = false;
  if (id)
    switch (l.kind) {
      case "project": {
        const p = s.projects.find((x) => x.id === id);
        name = p && projectTitle(p, s);
        break;
      }
      case "task":
        name = s.tasks.find((x) => x.id === id)?.title;
        break;
      case "mail":
        name = s.mails.find((x) => x.conversationId === id)?.subject;
        break;
      case "event":
        name = s.events.find((x) => x.id === id.split("@")[0])?.title;
        break;
      case "file": {
        const f = s.files.find((x) => x.id === id);
        name = f?.name;
        folder = f?.kind === "folder";
        break;
      }
      case "note":
        name = s.pages.find((x) => x.id === id)?.title;
        break;
      case "chat":
        name = s.channels.find((x) => x.id === (target.channelId ?? id))?.name;
        break;
      case "contact":
        name = s.contacts.find((x) => x.id === id)?.name;
        break;
    }
  if (!name && l.kind === "project") {
    const p = target.projectId ? s.projects.find((x) => x.id === target.projectId) : undefined;
    name = p ? projectTitle(p, s) : l.pn;
  }
  return { name: name?.trim() || lastPart(l.r) || l.pn || tr("common.reference"), folder };
}

/** Ein Ort als Link (für eigene Darstellungen, z. B. Chat-Nachrichten); berg:work-Objektlinks als Verweis mit Namen */
export function LocLink({ target, className, children }: { target: string; className?: string; children?: ReactNode }) {
  // Ziel, das aus fremdem Inhalt nie öffnen darf (Office-, Teams-, OneDrive-Schema, javascript: …): schlichter Text,
  // kein Link (Rückmeldung 03.12.2026, enge Liste domain/external-url.ts)
  if (!contentUrl(target) && !/^(?:bergwork|tauri):\/\//i.test(target.trim()) && !looksLikeLocation(target)) return <>{children ?? target}</>;
  const object = children === undefined ? parseObjectLink(target) : null;
  const ref = object ? refOf(getState(), object) : null;
  const Icon = object ? (ref?.folder ? Folder : ICON[object.kind] ?? Link2) : null;
  return (
    <a
      href={isWebUrl(target) ? target : (contentUrl(target) ?? undefined)}
      className={`${className ?? "loc-link"}${ref ? " is-ref" : ""}`}
      role="link"
      tabIndex={0}
      // Verweis bzw. Link mit eigenem Text: das Ziel im Tooltip
      data-tip={ref || children !== undefined ? target : undefined}
      onClick={(e) => {
        e.preventDefault();
        // nicht die umgebende Karte bzw. das Feld öffnen (Board, Notizen)
        e.stopPropagation();
        // Text im Link markiert (zum Kopieren): nicht öffnen
        if (!endsSelection(e.currentTarget)) openContentLink(target);
      }}
      onKeyDown={(e) => {
        if (e.key !== "Enter") return;
        e.preventDefault();
        e.stopPropagation();
        openContentLink(target);
      }}
    >
      {Icon && <Icon size={13} aria-hidden className="loc-link-icon" />}
      {children ?? (ref ? ref.name : target)}
    </a>
  );
}

/** Fließtext: Adressen im Text und Zeilen, die ganz ein Pfad sind, werden zu Orten */
export function LocLinks({ text }: { text: string }) {
  const lines = text.split("\n");
  return (
    <>
      {lines.map((line, i) => (
        <Fragment key={i}>
          {i > 0 && "\n"}
          {looksLikeLocation(line) && !/^https?:/i.test(line.trim()) ? (
            <LocLink target={line.trim()} />
          ) : (
            splitLinks(line).map((seg, j) => (seg.link ? <LocLink key={j} target={seg.text} /> : <Fragment key={j}>{seg.text}</Fragment>))
          )}
        </Fragment>
      ))}
    </>
  );
}
