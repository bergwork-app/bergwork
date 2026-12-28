// „Ablegen in“: Dateien aus dem Betriebssystem oder aus dem Dateien-Reiter auf ein Projekt in der Seitenleiste ziehen.
// Kleines Popover an der Projektzeile mit Ordnerwahl (Vorgabe Eingangsordner; fehlt er, steht er vorgewählt in der Liste
// und wird beim Ablegen angelegt wie beim Ziehen eines Anhangs), bei Dateien aus der Ablage Verschieben/Kopieren, bei
// gleichen Namen die Auflösung. Angelegt wird über die normalen Dateifunktionen.

import { meldeFehler } from "../../platform/hinweis-melden";
import { useEffect, useMemo, useRef, useState } from "react";
import { Check, FolderClosed, FolderOpen } from "../../ui/icons";
import type { ID } from "../../domain/types";
import { bleibtDaneben, canTransfer, findConflicts, nodeById, nodeSize, projectRootId, rootById, rootLabel, transferNodes, type Resolution, type Target } from "../../domain/files";
import { defaultDropFolder, ensureDropTarget, folderOptions, newInboxName, targetLabel, type FolderOption } from "../../domain/files-drop";
import { getState, mutate, useAppState, undoThis } from "../../store/store";
import { toast } from "../../store/ui";
import { Btn, fmtSize, ProjectIcon, Segments } from "../../ui/primitives";
import { Popover } from "../../ui/popover";
import { importIncoming, uploadClashes, type Incoming } from "./upload";
import { listForTransfer, listForUpload } from "../../platform/filesync";
import { nurKopieren } from "../../platform/ablage-wechsel";
import "./files.css";
import { t } from "../../i18n";

type Rect = { left: number; top: number; right: number; bottom: number };

export type ProjectDropRequest =
  | { kind: "os"; projectId: ID; anchor: Rect; incoming: Promise<Incoming[]> }
  | { kind: "files"; projectId: ID; anchor: Rect; ids: ID[]; copy: boolean };

/** Eingangsordner, den es noch nicht gibt (entsteht beim Ablegen, domain/files-drop.ts `ensureDropTarget`) */
const NEW_INBOX = "@new-inbox";

const RESOLUTIONS: { value: Resolution; label: string }[] = [
  { value: "keep-both", get label() { return t("files.keepBoth"); } },
  { value: "replace", get label() { return t("files.replace"); } },
  { value: "skip", get label() { return t("common.skip"); } },
];

export function ProjectDropPopover({ req, onClose }: { req: ProjectDropRequest; onClose: () => void }) {
  const s = useAppState();
  const rootId = projectRootId(req.projectId);
  const root = rootById(s, rootId);
  const project = s.projects.find((p) => p.id === req.projectId);
  const rootName = project?.name ?? rootLabel(s, root);
  const moving = useMemo(() => new Set(req.kind === "files" ? req.ids : []), [req]);
  // fehlt der Eingangsordner (Muster des Unternehmens), wird er vorgeschlagen und erst beim Ablegen angelegt
  const [inboxMissing] = useState(() => !!project && !!root && defaultDropFolder(s, rootId) === null);
  const options = useMemo((): FolderOption[] => {
    if (!root) return [];
    const list = folderOptions(s, rootId, rootName, 3, moving);
    return inboxMissing ? [list[0]!, { id: NEW_INBOX, name: newInboxName(s), depth: 1, parent: false }, ...list.slice(1)] : list;
  }, [s, root, rootId, rootName, moving, inboxMissing]);
  const [folder, setFolder] = useState<ID | null>(() => (inboxMissing ? NEW_INBOX : defaultDropFolder(s, rootId)));
  const newInbox = folder === NEW_INBOX;
  const [mode, setMode] = useState<"move" | "copy">(req.kind === "files" && req.copy ? "copy" : "move");
  const [resolution, setResolution] = useState<Resolution>("keep-both");
  const [incoming, setIncoming] = useState<Incoming[] | null>(req.kind === "os" ? null : []);
  const [busy, setBusy] = useState(false);
  const listRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (req.kind !== "os") return;
    let alive = true;
    req.incoming.then(
      (list) => alive && setIncoming(list),
      // nie still (#303): Einsammeln ganz gescheitert – melden, der Dialog zeigt nichts zum Ablegen
      (err: unknown) => {
        if (!alive) return;
        setIncoming([]);
        meldeFehler(err, { key: "dateien:ablegen", bereich: "dateien", was: t("files.couldnTFile"), laut: true });
      },
    );
    return () => {
      alive = false;
    };
  }, [req]);

  useEffect(() => {
    listRef.current?.querySelector(".is-selected")?.scrollIntoView({ block: "nearest" });
  }, [folder]);
  useEffect(() => listRef.current?.focus({ preventScroll: true }), []);

  const target: Target = { rootId, parentId: newInbox ? null : folder };
  const nodes = req.kind === "files" ? req.ids.map((id) => nodeById(s, id)).filter((n): n is NonNullable<typeof n> => !!n) : [];
  const files = (incoming ?? []).filter((i) => !i.path.endsWith("/"));
  const names = req.kind === "files" ? nodes.map((n) => n.name) : [...new Set((incoming ?? []).map((i) => i.path.split("/")[0]!).filter(Boolean))];
  // Beim Verschieben innerhalb desselben Ordners gibt es keinen Konflikt mit sich selbst
  // gleichnamige Ordner werden zusammengeführt: gefragt wird nur nach gleichnamigen Dateien (auch darin)
  const clashes = newInbox ? [] : req.kind === "files" ? [...new Set(findConflicts(s, nodes.map((n) => n.id), target).map((c) => c.source.name))] : uploadClashes(s, (incoming ?? []).map((i) => i.path), target);
  const size = req.kind === "files" ? nodes.reduce((sum, n) => sum + nodeSize(s, n), 0) : files.reduce((sum, i) => sum + i.file.size, 0);
  const count = req.kind === "files" ? nodes.length : names.length;
  const what = count === 1 ? `„${names[0] ?? ""}“` : req.kind === "os" && files.length > count ? t("files.itemsFiles", { count, count2: files.length }) : t("files.items2", { count });
  const valid = req.kind === "os" ? !!incoming?.length : nodes.length > 0 && canTransfer(s, nodes.map((n) => n.id), target, mode);
  const where = newInbox ? `${rootName} › ${newInboxName(s)}` : targetLabel(s, target, rootName);

  const run = async () => {
    if (!valid || busy) return;
    if (req.kind === "files" && mode === "move" && nurKopieren(s, nodes.map((n) => n.id), target)) return toast(`${t("sync.notMoved")} · ${t("sync.onlyCopyBetweenStorages")}`);
    setBusy(true);
    try {
      if (req.kind === "os") {
        let into: Target | null = target;
        if (newInbox) mutate(t("projects.folderCreated"), (d) => void (into = ensureDropTarget(d, req.projectId)));
        if (!into) throw new Error("no target");
        if (!newInbox) await listForUpload(into, incoming!.map((i) => i.path));
        const { count: n } = await importIncoming(incoming!, into, clashes.length ? resolution : "keep-both", `In ${rootName} abgelegt`);
        // nichts Lesbares dabei: schon gemeldet (upload.ts), kein „0 Dateien →“
        if (n) toast(`${n === 1 ? `„${files[0]?.file.name ?? names[0]}“` : t("files.files2", { count: n })} → ${where}`, { label: t("common.undo"), run: undoThis() });
      } else {
        let result: ID[] = [];
        // gleichnamige Ordner werden zusammengeführt: vorher ganz einlesen (platform/filesync listForTransfer)
        await listForTransfer(nodes.map((n) => n.id), target, mode);
        const daneben = mode === "copy" && clashes.length && resolution === "replace" ? bleibtDaneben(getState(), nodes.map((n) => n.id), target) : undefined;
        mutate(mode === "move" ? t("files.movedTo", { rootName }) : t("files.copiedTo", { rootName }), (d) => {
          const into = newInbox ? ensureDropTarget(d, req.projectId) : target;
          result = into ? transferNodes(d, nodes.map((n) => n.id), into, mode, clashes.length ? resolution : "keep-both") : [];
        });
        if (result.length) toast(`${t("files.items2", { count: result.length })} ${mode === "move" ? t("files.moved2") : t("common.copied")} → ${where}`, { label: t("common.undo"), run: undoThis() });
        if (daneben) toast(t("platform.savedUnderOtherName", daneben));
      }
    } catch (err) {
      meldeFehler(err, { key: "dateien:ablegen", bereich: "dateien", was: t("files.couldnTFile"), laut: true });
    }
    onClose();
  };

  const step = (delta: number) => {
    const i = options.findIndex((o) => o.id === folder);
    const next = options[Math.max(0, Math.min(options.length - 1, i + delta))];
    if (next) setFolder(next.id);
  };

  return (
    <Popover anchor={req.anchor} onClose={onClose} label={t("files.saveTo")} className="fx-drop-pop">
      <div
        className="fx-drop"
        onKeyDown={(e) => {
          if (e.key === "ArrowDown" || e.key === "ArrowUp") {
            e.preventDefault();
            step(e.key === "ArrowDown" ? 1 : -1);
          } else if (e.key === "Enter") {
            e.preventDefault();
            void run();
          }
        }}
      >
        <div className="fx-drop-head">
          <span className="fx-drop-title">{t("files.saveTo")}</span>
          {project && (
            <span className="fx-drop-project app-ellipsis">
              <ProjectIcon project={project} size={14} />
              <span className="app-ellipsis">{project.name}</span>
            </span>
          )}
        </div>
        <div className="fx-drop-what app-secondary">
          {req.kind === "os" && incoming === null ? (
            t("files.reading")
          ) : (
            <>
              <span className="app-ellipsis">{what}</span>
              {size > 0 && <span className="app-num app-muted">{fmtSize(size)}</span>}
            </>
          )}
        </div>
        <div className="fx-drop-list" ref={listRef} role="listbox" aria-label={t("files.destinationFolder")} tabIndex={0}>
          {options.map((o) => (
            <button
              key={o.id ?? "root"}
              type="button"
              role="option"
              aria-selected={o.id === folder}
              className={`app-row fx-drop-row${o.id === folder ? " is-selected" : ""}`}
              style={{ paddingLeft: 6 + o.depth * 14 }}
              onClick={() => setFolder(o.id)}
              onDoubleClick={() => {
                setFolder(o.id);
                void Promise.resolve().then(run);
              }}
            >
              {o.depth === 0 && project ? <ProjectIcon project={project} size={15} /> : o.id === folder ? <FolderOpen size={15} /> : <FolderClosed size={15} />}
              <span className="app-ellipsis">{o.name}</span>
              {o.id === folder && <Check size={14} className="fx-drop-check" />}
            </button>
          ))}
        </div>
        {req.kind === "files" && <Segments label={t("files.action")} value={mode} onChange={setMode} options={[{ value: "move", label: t("common.move") }, { value: "copy", label: t("common.copy") }]} />}
        {clashes.length > 0 && (
          <div className="fx-drop-clash">
            <span className="app-secondary">
              {clashes.length === 1 ? t("files.alreadyExistsThere", { clashes: clashes[0] }) : t("files.namesAlreadyExistThere", { count: clashes.length })}
            </span>
            <Segments label={t("files.ifTheNameExists")} value={resolution} onChange={setResolution} options={RESOLUTIONS} />
          </div>
        )}
        <div className="fx-drop-foot">
          <Btn variant="ghost" onClick={onClose}>
            {t("common.cancel")}
          </Btn>
          <Btn variant="primary" disabled={!valid || busy} onClick={() => run()}>
            {req.kind === "files" ? (mode === "copy" ? t("common.copy") : t("common.move")) : t("shell.file")}
          </Btn>
        </div>
      </div>
    </Popover>
  );
}
