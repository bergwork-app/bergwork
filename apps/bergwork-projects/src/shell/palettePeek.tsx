// Vorschau des markierten Treffers in Strg K (#246): die echte Dateivorschau der App (wie im Dateien-Reiter) an der
// Fundstelle, bei Koordinaten die Lage (Karte erst nach „Karte zeigen“, paletteMap.tsx), bei Mail, Aufgabe, Termin …
// das Wichtigste mit hervorgehobenem Suchwort. Nachgeladen erst mit dem ersten markierten Treffer (Palette.tsx).

import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { nachladen } from "../ui/nachladen";
import { useAppState } from "../store/store";
import { openProject } from "../store/nav";
import { setPalette } from "../store/ui";
import { ProjectIcon } from "../ui/primitives";
import { eventById } from "../domain/calendar-series";
import { taskById } from "../domain/indexes";
import { fmtDateRange, fmtDateTime, fmtDate } from "../domain/dates";
import { rootById, rootLabel } from "../domain/files";
import type { FileNode, ID, State } from "../domain/types";
import { setPdfPage } from "../features/files/contents/jump";
import { spotAt, SpotText } from "../features/files/contents/ContentsSection";
import { systemLabel } from "../features/files/contents/coords";
import { nodeOfHit, openHitAt } from "./paletteFiles";
import { distanceLabel, midEllipsis, type Peek } from "./Palette";
import { t } from "../i18n";
import "../i18n/suche";
import "../features/files/files.css";

const ContentView = nachladen("suche-inhalt", () => import("../features/files/Preview").then((m) => ({ default: m.ContentView })));
const CoordMap = nachladen("suche-karte", () => import("./paletteMap"), { platzhalter: <div className="pk-map is-loading" /> });

/** Text mit hervorgehobenen Suchwörtern */
function Marked({ text, words }: { text: string; words: string[] }) {
  if (!words.length) return <>{text}</>;
  const rx = new RegExp(`(${words.map((w) => w.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")).join("|")})`, "ig");
  return <>{text.split(rx).map((p, i) => (i % 2 ? <mark key={i}>{p}</mark> : p))}</>;
}

/** Erste Fundstelle in den Blick (lange Mail, Beschreibung) */
function useFirstMark<T extends HTMLElement>() {
  const ref = useRef<T>(null);
  useLayoutEffect(() => {
    ref.current?.querySelector("mark")?.scrollIntoView({ block: "center" });
  }, []);
  return ref;
}

function Head({ icon, title, children }: { icon?: ReactNode; title: ReactNode; children?: ReactNode }) {
  return (
    <div className="pk-head">
      <div className="pk-title">
        {icon}
        <span className="app-ellipsis">{title}</span>
      </div>
      {children && <div className="pk-place">{children}</div>}
    </div>
  );
}

function ProjectLink({ s, id }: { s: State; id: ID | undefined }) {
  const p = id ? s.projects.find((x) => x.id === id) : undefined;
  if (!p) return null;
  return (
    <button type="button" className="pk-proj" onClick={() => (setPalette(false), openProject(p.id))}>
      <ProjectIcon project={p} size={13} />
      <span className="app-ellipsis">{p.name}</span>
    </button>
  );
}

function Fields({ rows }: { rows: [string, ReactNode][] }) {
  const shown = rows.filter(([, v]) => v !== undefined && v !== null && v !== "");
  if (!shown.length) return null;
  return (
    <dl className="pk-fields">
      {shown.map(([k, v], i) => (
        <div key={i}>
          <dt>{k}</dt>
          <dd>{v}</dd>
        </div>
      ))}
    </dl>
  );
}

function TextBody({ text, words }: { text: string; words: string[] }) {
  const ref = useFirstMark<HTMLDivElement>();
  if (!text.trim()) return null;
  return (
    <div className="pk-text" ref={ref}>
      <Marked text={text} words={words} />
    </div>
  );
}

// ---------------------------------------------------------------- Datei

function FilePeek({ peek, words }: { peek: Extract<Peek, { type: "file" }>; words: string[] }) {
  const s = useAppState();
  const [id, setId] = useState<ID | undefined>(peek.nodeId && s.files.some((f) => f.id === peek.nodeId) ? peek.nodeId : undefined);
  useEffect(() => {
    if (id) return;
    let live = true;
    void nodeOfHit(peek.rootId, peek.rel, peek.nodeId).then((x) => live && setId(x));
    return () => void (live = false);
  }, []); // eslint-disable-line react-hooks/exhaustive-deps
  const node: FileNode | undefined = id ? s.files.find((f) => f.id === id) : undefined;
  const hit = peek.hit;
  // PDF an der ersten Fundstelle mit Seite
  const page = hit?.spots.find((x) => x.page)?.page;
  useEffect(() => {
    if (node && page) setPdfPage(node.id, page);
    return () => void (node && page && setPdfPage(node.id, null));
  }, [node?.id, page]); // eslint-disable-line react-hooks/exhaustive-deps
  const root = node ? rootById(s, node.rootId) : peek.rootId ? rootById(s, peek.rootId) : undefined;
  // Pfad ab Projektordner: aus dem Index-Pfad bzw. aus den Elternordnern des Knotens
  const parents: string[] = [];
  for (let p = node?.parentId ? s.files.find((f) => f.id === node.parentId) : undefined; p; p = p.parentId ? s.files.find((f) => f.id === p!.parentId) : undefined) parents.unshift(p.name);
  const folder = node ? parents.join(" › ") : (peek.rel ?? "").split("/").filter(Boolean).slice(0, -1).join(" › ");
  const name = node?.name ?? peek.rel?.split("/").pop() ?? "";
  const coord = peek.coord;
  return (
    <div className="pk is-file">
      <Head title={name}>
        {root?.kind === "project" ? <ProjectLink s={s} id={root.projectId} /> : root ? <span>{rootLabel(s, root)}</span> : null}
        {folder && <span className="pk-path" title={folder}>{midEllipsis(folder, 56)}</span>}
      </Head>
      {coord && (
        <div className="pk-coord">
          <div className="pk-coord-line">
            <span>{systemLabel(coord.hit.system)}</span>
            <span className="pk-dot">·</span>
            <strong>{distanceLabel(coord.hit.distance)}</strong>
          </div>
          <CoordMap point={[coord.reading.lat, coord.reading.lon]} bounds={coord.hit.bounds} />
        </div>
      )}
      {hit && hit.spots.length > 0 && (
        <div className="pk-spots">
          {hit.spots.slice(0, 4).map((spot, i) => (
            <button key={i} type="button" className="pk-spot" onClick={() => (setPalette(false), void openHitAt(hit, i))}>
              <SpotText parts={spot.parts} />
              <span className="pk-spot-at">{spotAt(hit, spot)}</span>
            </button>
          ))}
        </div>
      )}
      <div className="pk-file">
        {node && (
          <ContentView node={node} full />
        )}
      </div>
    </div>
  );
}

// ---------------------------------------------------------------- Mail, Aufgabe, Termin …

function MailPeek({ id, words }: { id: ID; words: string[] }) {
  const s = useAppState();
  const m = s.mails.find((x) => x.id === id);
  if (!m) return null;
  return (
    <div className="pk">
      <Head title={<Marked text={m.subject} words={words} />} />
      <Fields
        rows={[
          [t("suche.peekFrom"), m.from.name ? `${m.from.name} <${m.from.email}>` : m.from.email],
          [t("suche.peekTo"), m.to.map((a) => a.name || a.email).join(", ")],
          ["", fmtDateTime(m.date)],
        ]}
      />
      <TextBody text={m.body} words={words} />
    </div>
  );
}

function TaskPeek({ id, words }: { id: ID; words: string[] }) {
  const s = useAppState();
  const task = taskById(s, id);
  if (!task) return null;
  const bucket = s.buckets?.find((b) => b.id === task.bucketId);
  return (
    <div className="pk">
      <Head title={<Marked text={task.title} words={words} />}>
        <ProjectLink s={s} id={task.projectId} />
      </Head>
      <Fields
        rows={[
          [t("suche.peekStatus"), bucket?.name],
          [t("suche.peekDue"), task.due ? fmtDate(task.due, { weekday: true }) : undefined],
        ]}
      />
      <TextBody text={task.notes ?? ""} words={words} />
    </div>
  );
}

function EventPeek({ id, words }: { id: ID; words: string[] }) {
  const s = useAppState();
  const ev = eventById(s, id);
  if (!ev) return null;
  return (
    <div className="pk">
      <Head title={<Marked text={ev.title} words={words} />}>
        <ProjectLink s={s} id={ev.projectId} />
      </Head>
      <Fields
        rows={[
          ["", fmtDateRange(new Date(ev.start), new Date(ev.end))],
          [t("suche.peekWhere"), ev.location],
        ]}
      />
      <TextBody text={ev.description ?? ""} words={words} />
    </div>
  );
}

function ProjectPeek({ id }: { id: ID }) {
  const s = useAppState();
  const p = s.projects.find((x) => x.id === id);
  if (!p) return null;
  const owner = s.people.find((x) => x.id === p.ownerId);
  return (
    <div className="pk">
      <Head icon={<ProjectIcon project={p} size={18} />} title={p.name} />
      <Fields
        rows={[
          ["", p.number],
          ["", owner?.name],
        ]}
      />
    </div>
  );
}

function OtherPeek({ peek, words }: { peek: { type: "contact" | "person" | "note"; id: ID }; words: string[] }) {
  const s = useAppState();
  if (peek.type === "contact") {
    const c = s.contacts.find((x) => x.id === peek.id);
    if (!c) return null;
    return (
      <div className="pk">
        <Head title={<Marked text={c.name} words={words} />} />
        <Fields rows={[["", c.organization], ["", c.emails.join(", ")], ["", c.phones.join(", ")]]} />
        <TextBody text={c.notes ?? ""} words={words} />
      </div>
    );
  }
  if (peek.type === "person") {
    const p = s.people.find((x) => x.id === peek.id);
    if (!p) return null;
    return (
      <div className="pk">
        <Head title={<Marked text={p.name} words={words} />} />
        <Fields rows={[["", p.title], ["", p.email], ["", p.phone]]} />
      </div>
    );
  }
  const pg = s.pages.find((x) => x.id === peek.id);
  if (!pg) return null;
  return (
    <div className="pk">
      <Head title={<Marked text={pg.title} words={words} />}>{fmtDate(pg.updatedAt, { year: true })}</Head>
      <TextBody text={pg.blocks.map((b) => b.text).filter(Boolean).join("\n")} words={words} />
    </div>
  );
}

export default function PalettePeek({ peek, words }: { peek: Peek; words: string[]; onClose: () => void }) {
  if (peek.type === "file") return <FilePeek peek={peek} words={words} />;
  if (peek.type === "mail") return <MailPeek id={peek.id} words={words} />;
  if (peek.type === "task") return <TaskPeek id={peek.id} words={words} />;
  if (peek.type === "event") return <EventPeek id={peek.id} words={words} />;
  if (peek.type === "project") return <ProjectPeek id={peek.id} />;
  return <OtherPeek peek={peek as { type: "contact" | "person" | "note"; id: ID }} words={words} />;
}
