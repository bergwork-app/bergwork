// Ordnerstruktur einer Vorlage bzw. der Unternehmenseinrichtung bearbeiten: Ordner umbenennen, anlegen, löschen.
// Ohne `onEdit` nur Anzeige.

import type { ReactNode } from "react";
import { Folder, FolderPlus, MoreHorizontal, Plus, Trash2 } from "../../ui/icons";
import type { TemplateFolder } from "../../domain/types";
import { folderAt } from "../../domain/folder-roles";
import { IconBtn, InlineText } from "../../ui/primitives";
import { useMenu, type MenuEntry } from "../../ui/menu";
import { t as tr } from "../../i18n";

type Edit = (label: string, fn: (folders: TemplateFolder[]) => void) => void;

export function FolderTreeEditor({ folders, onEdit, empty }: { folders: TemplateFolder[]; onEdit?: Edit; empty?: ReactNode }) {
  const menu = useMenu();
  const entries = (path: number[], f: TemplateFolder): MenuEntry[] =>
    onEdit
      ? [
          { label: tr("folderRoles.newSubfolder"), icon: <FolderPlus size={16} />, onSelect: () => onEdit(tr("folderRoles.folderAdded"), (list) => void folderAt(list, path)!.children.push({ name: tr("common.newFolder"), children: [] })) },
          "divider",
          { label: tr("common.delete"), icon: <Trash2 size={16} />, danger: true, onSelect: () => onEdit(tr("folderRoles.folderRemoved"), (list) => void (path.length > 1 ? folderAt(list, path.slice(0, -1))!.children : list).splice(path.at(-1)!, 1)) },
        ]
      : [];
  const rows = (list: TemplateFolder[], prefix: number[]): ReactNode[] =>
    list.flatMap((f, i) => {
      const path = [...prefix, i];
      return [
        <div
          key={path.join(".")}
          className={`ft-row${onEdit ? " is-edit" : ""}`}
          style={{ paddingLeft: 4 + prefix.length * 16 }}
          onContextMenu={onEdit ? (e) => menu.openAt(e, entries(path, f), f.name) : undefined}
        >
          <Folder size={14} className="ft-icon" />
          {onEdit ? (
            <InlineText ariaLabel={tr("common.folder")} value={f.name} onChange={(v) => v.trim() && onEdit(tr("folderRoles.folderRenamed"), (l) => void (folderAt(l, path)!.name = v.trim()))} />
          ) : (
            <span className="ft-name app-ellipsis">{f.name}</span>
          )}
          {onEdit && (
            <span className="app-row-actions">
              <IconBtn small label={tr("common.menu")} icon={<MoreHorizontal size={14} />} onClick={(e) => menu.openBelow(e.currentTarget, entries(path, f), f.name)} />
            </span>
          )}
        </div>,
        ...rows(f.children, path),
      ];
    });
  return (
    <div className="ft-tree">
      {rows(folders, [])}
      {!folders.length && (empty ?? <span className="app-muted ft-empty">{tr("common.none")}</span>)}
      {onEdit && (
        <button type="button" className="app-btn is-ghost ft-add" onClick={() => onEdit(tr("folderRoles.folderAdded"), (list) => void list.push({ name: tr("common.newFolder"), children: [] }))}>
          <Plus size={14} /> {tr("common.folder")}
        </button>
      )}
      {menu.element}
    </div>
  );
}
