// Ordner neuer Projekte: lokal zuerst auf Geräten mit synchronisierter Ablage (interne Notiz vorlage-ordner-cloud)

import { addCatalog, type Catalog } from "./index";

export const vorlageOrdnerDe = {
  "vo.sync.waitUpload": "Wartet, bis OneDrive den Projektordner hochlädt",
  "vo.sync.waitScopes": "Ablage wird auf diesem Gerät noch zugeordnet",
  "vo.hw.notCreated": "Projektordner nicht angelegt: {name}",
  "vo.hw.notCreatedWhy": "Ließ sich auf diesem PC nicht anlegen.",
  "vo.hw.twoFolders": "Projektordner doppelt: „{old}“ und „{name}“",
  "vo.hw.twoFoldersWhy": "Nach dem Umbenennen liegt der alte Ordner noch auf diesem PC.",
  "vo.hw.notRenamed": "Projektordner nicht umbenannt: {name}",
  "vo.hw.notRenamedWhy": "Ließ sich auf diesem PC nicht umbenennen.",
} as const;

export const vorlageOrdnerEn: Catalog<typeof vorlageOrdnerDe> = {
  "vo.sync.waitUpload": "Waiting for OneDrive to upload the project folder",
  "vo.sync.waitScopes": "Storage is still being matched on this device",
  "vo.hw.notCreated": "Project folder not created: {name}",
  "vo.hw.notCreatedWhy": "Couldn’t be created on this PC.",
  "vo.hw.twoFolders": "Project folder twice: “{old}” and “{name}”",
  "vo.hw.twoFoldersWhy": "After renaming, the old folder is still on this PC.",
  "vo.hw.notRenamed": "Project folder not renamed: {name}",
  "vo.hw.notRenamedWhy": "Couldn’t be renamed on this PC.",
};

addCatalog(vorlageOrdnerDe, vorlageOrdnerEn);
