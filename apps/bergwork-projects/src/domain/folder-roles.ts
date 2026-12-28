// Eingangs- und Ausgangsordner eines Projekts: kein Merkmal des Ordners und keine Projektvariable, sondern ein Muster
// des Unternehmens (Eingang: `CompanySetup.inboxPattern`, Vorgabe `*Eingang*`; Ausgang: `*Ausgang*`). Rückmeldung
// 23.11.2026: ein Eingangsordner ist büroeigen und gehört deshalb in die Automation, nicht in eine Projektvariable. Rollen älterer Stände
// (`folderRoles` am Projekt und in projekt.json, `role` an Vorlagenordnern) werden nicht mehr gelesen.

import type { FileNode, FolderRole, ID, State, TemplateFolder } from "./types";
import { incomingFolder, outgoingFolder } from "../i18n";

export const FOLDER_ROLES: FolderRole[] = ["incoming", "outgoing"];

/** Struktur für Projekte ohne Vorlage: Eingang + Ausgang, Namen in Nutzersprache */
export const defaultCompanyFolders = (): TemplateFolder[] => [
  { name: incomingFolder(), children: [] },
  { name: outgoingFolder(), children: [] },
];

export function companyFolders(s: State): TemplateFolder[] {
  return s.setup?.folders ?? defaultCompanyFolders();
}

/** Ordner unter einem Pfad (Indizes) im Vorlagenbaum */
export function folderAt(folders: TemplateFolder[], path: number[]): TemplateFolder | undefined {
  let list = folders;
  let node: TemplateFolder | undefined;
  for (const i of path) {
    node = list[i];
    if (!node) return undefined;
    list = node.children;
  }
  return node;
}

/** Vorhandener Eingangs- bzw. Ausgangsordner nach dem Muster des Unternehmens (domain/mail.ts) */
export { roleFolderId } from "./mail";

/** Ordner unter einem Namenspfad in der Projektablage (ohne Groß-/Kleinschreibung) */
export function folderByPath(s: State, rootId: ID, names: string[]): FileNode | undefined {
  let parent: ID | null = null;
  let node: FileNode | undefined;
  for (const name of names) {
    node = s.files.find((f) => f.rootId === rootId && f.parentId === parent && f.kind === "folder" && !f.trashedAt && f.name.toLowerCase() === name.toLowerCase());
    if (!node) return undefined;
    parent = node.id;
  }
  return node;
}
