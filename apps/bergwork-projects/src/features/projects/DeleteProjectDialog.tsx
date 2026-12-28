// „Projekt löschen…“ (#135, domain/project-delete.ts): Teile des Projekts, jeder einzeln abwählbar, sicher vorangekreuzt.
// Endgültiges (Plan, Ordner ohne Papierkorb) und der Teams-Kanal fragen noch einmal nach. Den Kanal nur mit der
// Berechtigung `Channel.Delete.All`, sonst Link und „Berechtigung anfragen“ (gemeinsamer Hinweis-Typ); OneNote nur Link.

import { useEffect, useMemo, useState } from "react";
import { CheckSquare, Database, ExternalLink, Folder, Mail, MessagesSquare, NotebookPen, Trash2 } from "../../ui/icons";
import type { DialogProps } from "../registry";
import type { ID } from "../../domain/types";
import { getState, useAppState } from "../../store/store";
import { confirmAction } from "../../store/ui";
import { Btn, Checkbox, Dialog, ProjectIcon, fmtSize } from "../../ui/primitives";
import { projectTitle } from "../../domain/selectors";
import { deleteParts, effectiveChoice, folderPlace, mayDeleteChannels, type DeletePart, type DeletePartKey, type FolderInfo } from "../../domain/project-delete";
import { meldeUndZeige } from "../../ui/Hinweis";
import "../../i18n/hinweise";
import { driveFolderSize } from "../../graph/project-delete";
import { graphSync } from "../../graph/boot";
import { nativeCommand } from "../../platform/session";
import { isNative } from "../../platform";
import { openAppLink } from "../m365/OpenIn";
import { deleteProject, reportOutcome } from "./delete";
import { t } from "../../i18n";
import "../../i18n/projekt-loeschen";
import "./projects.css";
import { kurz } from "../../platform/applog";

/** Was über den Ordner zu wissen ist: Papierkorb, Dateien, Größe */
async function readFolder(projectId: ID): Promise<FolderInfo | null> {
  const s = getState();
  const p = s.projects.find((x) => x.id === projectId);
  if (!p) return null;
  const place = folderPlace(s, p);
  if (place.kind === "graph") {
    const sync = graphSync();
    const bytes = sync?.status().account ? await driveFolderSize(sync.transport, place.driveId, place.folderId) : undefined;
    return { bin: true, ...(bytes !== undefined ? { bytes } : {}) };
  }
  if (place.kind === "disk") {
    if (!isNative) return { bin: true };
    try {
      const st = await nativeCommand<{ files: number; bytes: number; capped: boolean; hasBin: boolean }>("files_folder_stats", { path: place.path });
      return { bin: st.hasBin, files: st.files, bytes: st.bytes, ...(st.capped ? { capped: true } : {}) };
    } catch {
      return { bin: false };
    }
  }
  // Beispieldaten ohne Microsoft 365: wie mit Papierkorb (nichts wird wirklich gelöscht)
  return s.graph ? null : { bin: true };
}

const ICONS: Record<DeletePartKey, JSX.Element> = {
  folder: <Folder size={15} />,
  data: <Database size={15} />,
  plan: <CheckSquare size={15} />,
  outlook: <Mail size={15} />,
  channel: <MessagesSquare size={15} />,
  notes: <NotebookPen size={15} />,
};

function label(part: DeletePart, info: FolderInfo | null): { title: string; tip?: string } {
  switch (part.key) {
    case "folder":
      if (!part.can) return { title: t("pdel.folderNone"), tip: t("pdel.folderNoneTip") };
      return info && !info.bin ? { title: t("pdel.folderForGood"), tip: t("pdel.folderForGoodTip") } : { title: t("pdel.folder"), tip: t("pdel.folderKeptTip") };
    case "data":
      return { title: t("pdel.data"), tip: t("pdel.dataTip") };
    case "plan":
      return { title: t("pdel.plan"), tip: t("pdel.planTip") };
    case "outlook":
      return { title: t("pdel.outlook") };
    case "channel":
      return part.can ? { title: t("pdel.channelDelete"), tip: t("pdel.channelDeleteTip") } : { title: t("pdel.channel"), tip: t("pdel.channelTip") };
    case "notes":
      return { title: t("pdel.notes"), tip: t("pdel.notesTip") };
  }
}

function detail(part: DeletePart, info: FolderInfo | null): string {
  const bits: string[] = [];
  if (part.key === "folder") {
    if (info?.files !== undefined) bits.push(info.capped ? t("pdel.filesMore", { count: info.files }) : t("pdel.files", { count: info.files }));
    if (info?.bytes) bits.push(fmtSize(info.bytes));
  }
  if (part.key === "data") bits.push(t("pdel.withFolder"));
  if (part.key === "plan") bits.push(t("pdel.tasks", { count: part.count ?? 0 }));
  if (part.key === "outlook") bits.push(t("pdel.mails", { count: part.count ?? 0 }));
  if (part.key === "channel") bits.push(t("pdel.messages", { count: part.count ?? 0 }));
  if ((part.key === "plan" || part.key === "channel") && part.others) bits.push(t("pdel.ofOthers", { count: part.others }));
  if (part.key === "outlook" && part.others) bits.push(t("pdel.outlookShared"));
  if ((part.key === "channel" && !part.can) || part.key === "notes") bits.push(t("pdel.stays"));
  return bits.join(" · ");
}

/** Kanal ohne Berechtigung: Hinweis mit Auswegen (Zugriff prüfen/anfragen, An Verwalter senden, In Teams öffnen) */
function askChannelRight(name: string, link?: string) {
  meldeUndZeige({
    key: "projekt-loeschen:kanal-recht",
    bereich: "chat",
    was: t("pdel.channelNoRight", { name }),
    protokoll: t("pdel.channelNoRight", { name: kurz(name) }),
    warum: t("hw.warum.denied"),
    wer: "it",
    ziel: { art: "kanal", name, ...(link ? { webUrl: link } : {}) },
    aktionen: [{ id: "zugriff", label: t("pdel.askRight") }],
  });
}

export default function DeleteProjectDialog({ request, onClose }: DialogProps<{ type: "delete-project"; projectId: ID }>) {
  const s = useAppState();
  const p = s.projects.find((x) => x.id === request.projectId);
  const [info, setInfo] = useState<FolderInfo | null>(null);
  const [loaded, setLoaded] = useState(false);
  const [chosen, setChosen] = useState<Set<DeletePartKey>>(() => new Set());
  // Kanäle löschen nur mit erteilter Berechtigung (optionale Stufe der IT-Freigabe); ohne sie wie bisher
  const account = graphSync()?.status().account;
  const channelDelete = mayDeleteChannels(account?.scopes);
  useEffect(() => {
    let live = true;
    void readFolder(request.projectId)
      .catch(() => null)
      .then((x) => {
        if (!live) return;
        setInfo(x);
        setLoaded(true);
        const proj = getState().projects.find((y) => y.id === request.projectId);
        if (proj) setChosen(new Set(deleteParts(getState(), proj, x).filter((part) => part.on && part.can).map((part) => part.key)));
      });
    return () => void (live = false);
  }, [request.projectId]);
  const parts = useMemo(() => (p ? deleteParts(s, p, info, { channelDelete }) : []), [s, p, info, channelDelete]);
  if (!p) return null;
  const effective = effectiveChoice(parts, chosen);
  const name = projectTitle(p, s);
  const toggle = (k: DeletePartKey, v: boolean) => setChosen((cur) => ((n) => (v ? n.add(k) : n.delete(k), n))(new Set(cur)));

  const run = async (permanent: boolean) => {
    onClose();
    const place = folderPlace(getState(), p);
    const ort = place.kind === "disk" ? { pfad: place.path } : { webUrl: s.fileRoots.find((r) => r.id === `root:${p.id}`)?.graph?.webUrl ?? p.graph?.webUrl };
    reportOutcome(p.id, name, await deleteProject(p.id, chosen, info, permanent, channelDelete), ort);
  };
  const submit = () => {
    const forGood = [effective.has("folder") && !info?.bin ? t("pdel.folderForGood") : "", ...parts.filter((x) => x.confirm && effective.has(x.key)).map((x) => label(x, info).title)].filter(Boolean);
    if (forGood.length) confirmAction(t("pdel.forGoodTitle"), t("pdel.forGoodConfirm"), () => void run(true), { body: t("pdel.forGoodBody"), items: forGood, danger: true });
    else void run(false);
  };

  return (
    <Dialog
      title={t("pdel.title", { name })}
      icon={<ProjectIcon project={p} size={18} />}
      onClose={onClose}
      width={560}
      footer={
        <>
          <span style={{ flex: 1 }} />
          <Btn variant="ghost" onClick={onClose}>
            {t("common.cancel")}
          </Btn>
          <Btn variant="danger" icon={<Trash2 size={14} />} disabled={!loaded} onClick={submit}>
            {t("pdel.delete")}
          </Btn>
        </>
      }
    >
      <div className="st-parts" data-testid="delete-project-parts">
        {parts.map((part) => {
          const { title, tip } = label(part, info);
          const on = part.key === "data" ? effective.has("data") : effective.has(part.key);
          const blocked = !part.can || !loaded || (!!part.needs && !chosen.has(part.needs));
          return (
            <section key={part.key} className={`st-part${on ? "" : " is-off"}`} data-part={part.key}>
              <div className="st-head">
                <Checkbox checked={on} label={title} tip={tip} disabled={blocked} onChange={(v) => toggle(part.key, v)} />
                <span className="st-title" data-tip={tip}>
                  {ICONS[part.key]}
                  <span>{title}</span>
                  <span className="app-muted st-hint">{detail(part, info)}</span>
                </span>
                {part.key === "channel" && part.noRight && !!account && (
                  <button type="button" className="app-btn is-ghost" onClick={() => askChannelRight(name, part.link)}>
                    {t("pdel.askRight")}
                  </button>
                )}
                {part.link && (
                  <button type="button" className="app-btn is-ghost" onClick={() => openAppLink(part.link!)} data-tip={part.key === "channel" ? t("pdel.openTeams") : t("pdel.openNotes")} aria-label={part.key === "channel" ? t("pdel.openTeams") : t("pdel.openNotes")}>
                    <ExternalLink size={14} />
                  </button>
                )}
              </div>
            </section>
          );
        })}
      </div>
    </Dialog>
  );
}
