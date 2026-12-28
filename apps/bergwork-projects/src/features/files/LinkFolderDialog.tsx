// „Weiteren Ordner verknüpfen“ im Dateien-Reiter eines Projekts (NAS, CAD-Daten …): am Desktop direkt über die
// Ordnerauswahl des Systems (Index und Überwachung wie beim Projektordner), sonst Name + Ort eintragen und den Inhalt
// optional vom Rechner einlesen. Der Ordner bleibt, wo er ist; „Verknüpfung lösen“ nimmt nur die Wurzel aus Bergwork.

import { useState } from "react";
import { FolderSymlink, Upload } from "../../ui/icons";
import type { DialogProps } from "../registry";
import type { ID } from "../../domain/types";
import { getState, mutate, undoThis } from "../../store/store";
import { openDialog, toast } from "../../store/ui";
import { linkFolder } from "../../domain/folder-projects";
import { isUnc, shareLinked, uncStorage } from "../../domain/ablagen";
import { teamStorageForPath } from "../../platform/ablagen-local";
import { currentDevice, isMobileDevice } from "../../domain/workspace";
import { platform } from "../../platform";
import { Btn, Dialog, FormRow } from "../../ui/primitives";
import { fromFileList, importIncoming, uploadKey } from "./upload";
import { t as tr } from "../../i18n";

/** Am Desktop sofort die Systemauswahl, sonst der Dialog */
export async function linkFolderInteractive(projectId: ID, mobile: boolean) {
  const s = getState();
  const device = currentDevice(s, mobile);
  const api = platform.files;
  if (api && device && !isMobileDevice(device)) {
    const path = await api.pickFolder(tr("folderProjects.linkTitle"));
    if (!path) return;
    const label = path.split(/[\\/]/).filter(Boolean).pop() ?? tr("common.folder");
    // Ort fürs Team (UNC, Netzlaufwerk, synchronisierte Bibliothek): dann sehen ihn alle Projektmitglieder (domain/ablagen.ts)
    const storage = await teamStorageForPath(s, path);
    mutate(tr("folderProjects.linked"), (d) => {
      const id = linkFolder(d, projectId, { label, location: path, device: { id: device.id, path } });
      const root = d.fileRoots.find((r) => r.id === id);
      if (root && storage && !root.storage) root.storage = storage;
      shareLinked(d, id);
    });
    toast(tr("folderProjects.linkedToast", { label }), { label: tr("common.undo"), run: undoThis() });
    return;
  }
  openDialog({ type: "link-folder", projectId });
}

export default function LinkFolderDialog({ request, onClose }: DialogProps<{ type: "link-folder"; projectId: ID }>) {
  const [label, setLabel] = useState("");
  const [location, setLocation] = useState("");
  const [files, setFiles] = useState<File[]>([]);
  const name = label.trim() || location.split(/[\\/]/).filter(Boolean).pop() || (files[0] ? (files[0] as File & { webkitRelativePath: string }).webkitRelativePath.split("/")[0] : "") || "";

  const pick = () => {
    const input = document.createElement("input");
    input.type = "file";
    (input as HTMLInputElement & { webkitdirectory: boolean }).webkitdirectory = true;
    input.onchange = () => setFiles(Array.from(input.files ?? []));
    input.click();
  };

  const create = async () => {
    if (!name) return;
    let id = "";
    const where = location.trim();
    mutate(tr("folderProjects.linked"), (d) => {
      id = linkFolder(d, request.projectId, { label: name, location: where || undefined, ...(isUnc(where) ? { storage: uncStorage(where) } : {}) });
      shareLinked(d, id);
    });
    if (files.length) {
      // Inhalt aus dem gewählten Ordner einlesen (oberste Ebene = Ordnername weglassen)
      const list = fromFileList(files).map((x) => ({ ...x, path: x.path.split("/").slice(1).join("/") || x.file.name }));
      // nie still: scheitert das Einlesen, wird es gemeldet; der verknüpfte Ordner bleibt (#303)
      await importIncoming(list, { rootId: id, parentId: null }, "keep-both", tr("folderProjects.linked")).catch((err: unknown) =>
        import("../../platform/hinweis-melden").then((m) => m.meldeFehler(err, { key: uploadKey(), bereich: "dateien", was: tr("files.uploadFailed"), laut: true })),
      );
    }
    onClose();
    toast(tr("folderProjects.linkedToast", { label: name }), { label: tr("common.undo"), run: undoThis() });
  };

  return (
    <Dialog confirmDiscard
      title={tr("folderProjects.linkTitle")}
      icon={<FolderSymlink size={18} />}
      onClose={onClose}
      onSubmit={name ? create : undefined}
      width={520}
      footer={
        <>
          <Btn variant="ghost" onClick={onClose}>
            {tr("common.cancel")}
          </Btn>
          <Btn variant="primary" disabled={!name} onClick={() => create()}>
            {tr("folderProjects.link")}
          </Btn>
        </>
      }
    >
      <FormRow label={tr("folderProjects.location")}>
        <input className="app-input" data-autofocus placeholder={tr("folderProjects.locationPlaceholder")} value={location} onChange={(e) => setLocation(e.target.value)} />
      </FormRow>
      <FormRow label={tr("common.name")}>
        <input className="app-input" placeholder={name || tr("common.folder")} value={label} onChange={(e) => setLabel(e.target.value)} />
      </FormRow>
      <FormRow label={tr("folderProjects.content")}>
        <Btn icon={<Upload size={14} />} onClick={pick}>
          {files.length ? tr("common.files2", { count: files.length }) : tr("folderProjects.readFolder")}
        </Btn>
      </FormRow>
    </Dialog>
  );
}
