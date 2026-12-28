// Vorschaubilder unter der Notiz einer Aufgabe (#300): jedes Bild unter den Anhängen – eingefügt, gezogen, in Planner,
// Teams oder am Handy angehängt. Wie Teams/Planner eine Reihe kleiner Bilder; Klick öffnet die Vorschau der App
// (features/preview), mit ← → durch die Bilder der Aufgabe. Hochladen läuft sichtbar (Balken am Bild, Übertragungsliste),
// was nicht ankommt, trägt die Warnmarke wie in der Anhangsliste. Nachgeladen mit der ersten Aufgabe, die Bilder hat.

import { useEffect, useMemo, useState } from "react";
import { ChevronLeft, ChevronRight, FolderOpen, TriangleAlert, X } from "../../ui/icons";
import type { FileNode, State, Task, TaskAttachment } from "../../domain/types";
import { imageAttachments, ownImageKey } from "../../domain/task-images";
import { removeAttachment } from "../../domain/tasks-planner";
import { tasksHome } from "../../graph/task-attachments";
import { mutate } from "../../store/store";
import { navigate } from "../../store/nav";
import { Btn, Dialog, IconBtn, ProgressBar } from "../../ui/primitives";
import { useHinweiseFuer } from "../../platform/hinweise";
import { fraction, useNodeTransfer } from "../../platform/transfers";
import { FileIcon, GeneratedArt, Thumb, artRatio, useBlobUrl } from "../files/previews";
import { ContentView } from "../files/Preview";
import { FilePreview } from "../preview/FilePreview";
import { graphContent } from "../preview/graph";
import type { PreviewSource } from "../preview/source";
import { todoImageKey } from "./todo-attachment";
import { t as tr } from "../../i18n";
import "../../i18n/aufgaben-bilder";
import "../../i18n/aufgaben-anhaenge";
// Kacheln und Vorschau wie im Dateien-Reiter (geladen, auch wenn der Reiter noch nicht offen war)
import "../files/files.css";

/** Knoten für Vorschaubild und Vorschau: die Datei der Ablage, sonst ein Platzhalter für das, was Microsoft 365 hat */
function nodeOf(s: State, a: TaskAttachment, todoKey: string | null | undefined): FileNode | null {
  const file = a.fileId ? s.files.find((f) => f.id === a.fileId && !f.trashedAt) : undefined;
  if (file) return file;
  const base = { id: `@task-img:${a.id}`, rootId: "", parentId: null, name: a.name, kind: "file" as const, size: a.todo?.size, createdAt: "", modifiedAt: "", modifiedBy: s.me };
  const key = a.blob ?? todoKey;
  if (key) return { ...base, content: { type: "blob", key } };
  const url = a.ref ?? a.url;
  // Verweis eines Kollegen (Planner/Teams), Datei hier nicht synchronisiert: Bild aus Microsoft 365, nie herunterladen
  if (url) return { ...base, cloud: "online", graph: { id: "", webUrl: url } };
  return null;
}

/** Nur in To Do (dort angehängt, z. B. am Handy): Inhalt einmal laden und auf dem Gerät behalten */
function useTodoKey(task: Task, a: TaskAttachment): string | null | undefined {
  const wanted = !a.fileId && !a.blob && a.todo?.kind === "file";
  const [key, setKey] = useState<string | null | undefined>(undefined);
  useEffect(() => {
    if (!wanted) return;
    let live = true;
    void todoImageKey(task, a).then((k) => live && setKey(k));
    return () => void (live = false);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- neu nur bei anderem To-Do-Anhang
  }, [wanted, a.todo?.id]);
  return wanted ? key : undefined;
}

function ImageTile({ s, task, a, onOpen }: { s: State; task: Task; a: TaskAttachment; onOpen: () => void }) {
  const todoKey = useTodoKey(task, a);
  const node = nodeOf(s, a, todoKey);
  const transfer = useNodeTransfer(a.fileId);
  // eingefügte Bytes auf diesem Gerät: Vorschaubild sofort, auch solange der Upload läuft (#308 – vorher Datei-Symbol)
  const own = useBlobUrl(a.sha ? ownImageKey(a.sha) : undefined);
  // Hochladen der Datei abgelehnt (Hinweis der Warteschlange nennt die Datei) oder Verweis nicht angekommen
  const uploadFailed = useHinweiseFuer((h) => !!a.fileId && !!h.refs?.includes(a.fileId)).length > 0;
  const failed = uploadFailed || (!!a.error && !a.error.wait && a.error.code !== "share");
  const pending = !failed && !a.inM365 && !!tasksHome(task) && !a.conversationId;
  const state = failed ? tr("taskImg.failed") : pending ? tr("taskImg.uploading") : undefined;
  return (
    <li className={`tk-img${pending ? " is-pending" : ""}${failed ? " is-failed" : ""}`}>
      <button type="button" className="tk-img-btn" aria-label={state ? `${a.name} · ${state}` : a.name} data-tip={a.error?.text ?? state ?? a.name} onClick={onOpen}>
        {own ? (
          <span className="fx-thumb is-art">
            <img src={own} alt="" draggable={false} />
          </span>
        ) : node ? (
          <Thumb node={node} />
        ) : (
          <span className="fx-thumb is-icon">
            <FileIcon node={{ kind: "file", name: a.name }} size={28} />
          </span>
        )}
        {/* echter Fortschritt in Bytes, nur solange hochgeladen wird */}
        {transfer && <ProgressBar percent={(fraction(transfer) ?? 0) * 100} height={3} />}
        {(failed || (a.error && a.error.code === "share")) && <TriangleAlert size={14} className={`tk-img-mark${failed ? "" : " is-wait"}`} aria-hidden />}
      </button>
      <IconBtn small className="tk-img-remove" label={tr("taskAtt.remove")} icon={<X size={12} />} onClick={() => mutate(tr("tasks.attachmentRemoved"), (d) => removeAttachment(d, task.id, a.id))} />
    </li>
  );
}

function ImageDialog({ s, task, list, index, onIndex, onClose }: { s: State; task: Task; list: TaskAttachment[]; index: number; onIndex: (i: number) => void; onClose: () => void }) {
  const a = list[index]!;
  const todoKey = useTodoKey(task, a);
  const node = nodeOf(s, a, todoKey);
  const file = a.fileId ? s.files.find((f) => f.id === a.fileId && !f.trashedAt) : undefined;
  const url = a.ref ?? a.url;
  // Verweis ohne Datei hier: Vorschau aus Microsoft 365 (Bild bzw. kleine Datei direkt), wie Teams-Anlagen
  const remote = useMemo<PreviewSource | null>(
    () => (!node?.content && url ? { key: `ref:${url}`, name: a.name, origin: "chat", onlineOnly: true, webUrl: url, bytes: () => graphContent(url) } : null),
    [node?.content, url, a.name],
  );
  const many = list.length > 1;
  const step = (d: number) => onIndex((index + d + list.length) % list.length);
  useEffect(() => {
    if (!many) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.defaultPrevented || e.altKey || e.ctrlKey || e.metaKey) return;
      if (e.key === "ArrowLeft") step(-1);
      else if (e.key === "ArrowRight") step(1);
      else return;
      e.preventDefault();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  });
  const root = file && s.fileRoots.find((r) => r.id === file.rootId);
  return (
    <Dialog
      title={a.name}
      icon={<FileIcon node={{ kind: "file", name: a.name }} />}
      onClose={onClose}
      width={960}
      className="ml-preview-dialog tk-img-dialog"
      footer={
        <>
          {many && (
            <span className="tk-img-step">
              <IconBtn small label={tr("common.previous")} icon={<ChevronLeft size={15} />} onClick={() => step(-1)} />
              <span className="app-muted app-num">{tr("taskImg.count", { n: index + 1, total: list.length })}</span>
              <IconBtn small label={tr("common.next")} icon={<ChevronRight size={15} />} onClick={() => step(1)} />
            </span>
          )}
          <span style={{ marginRight: "auto" }} />
          {file && root && (
            <Btn
              icon={<FolderOpen size={15} />}
              onClick={() => {
                onClose();
                if (root.projectId) navigate({ projectId: root.projectId, tab: "files", item: file.id });
                else navigate({ scope: root.kind === "company" ? "company" : "personal", tab: "files", item: file.id });
              }}
            >
              {tr("taskImg.showInFiles")}
            </Btn>
          )}
        </>
      }
    >
      <div className="ml-preview">
        {node?.content?.type === "generated" ? (
          // Beispieldaten: Bild im eigenen Seitenverhältnis (die Vollansicht der Dateien füllt die Fläche)
          <div className="fx-art tk-img-art" style={{ aspectRatio: String(artRatio(node.content)) }}>
            <GeneratedArt content={node.content} />
          </div>
        ) : node?.content ? (
          <ContentView key={node.id} node={node} full />
        ) : remote ? (
          <FilePreview key={remote.key} full source={remote} />
        ) : null}
      </div>
    </Dialog>
  );
}

export default function TaskImages({ s, task }: { s: State; task: Task }) {
  const list = imageAttachments(task);
  const [open, setOpen] = useState<number | null>(null);
  if (!list.length) return null;
  const shown = open !== null && list[open] ? open : null;
  return (
    <>
      <ul className="tk-imgs" aria-label={tr("taskImg.images")}>
        {list.map((a, i) => (
          <ImageTile key={a.id} s={s} task={task} a={a} onOpen={() => setOpen(i)} />
        ))}
      </ul>
      {shown !== null && <ImageDialog s={s} task={task} list={list} index={shown} onIndex={setOpen} onClose={() => setOpen(null)} />}
    </>
  );
}
