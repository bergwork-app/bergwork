// Lokaler Modus der Desktop-App, solange keine Microsoft-App-Registrierung (Client-ID) eingerichtet ist: echter
// Zustand (keine Beispieldaten) mit der persönlichen Ablage im OneDrive-Ordner dieses Computers und einem leeren
// eigenen Postfach (die Oberfläche setzt eins voraus). Meldet man sich später mit Microsoft an, beginnt der Abgleich
// mit Microsoft 365 (graph/sync).

import type { MailFolderKind, State } from "../domain/types";
import { initials } from "../domain/selectors";
import { emptyState } from "../graph/map";
import type { DeviceInfo, SyncRoot } from "./types";
import { t } from "../i18n";

export const LOCAL_USER_ID = "u-local";

export function localState(info: Pick<DeviceInfo, "deviceId" | "hostName" | "userName">, syncs: SyncRoot[], companyName: string): State {
  const s = emptyState();
  const name = info.userName || info.hostName || companyName;
  s.me = LOCAL_USER_ID;
  s.people = [{ id: LOCAL_USER_ID, name, initials: initials(name), email: "", title: "" }];
  s.company = { ...s.company, name: companyName };
  const mailbox = "mb-local";
  s.mailboxes.push({ id: mailbox, kind: "personal", ownerId: LOCAL_USER_ID, name, address: "" });
  const folders: [string, MailFolderKind][] = [
    [t("common.inbox"), "inbox"],
    [t("common.drafts"), "drafts"],
    [t("common.sent"), "sent"],
    [t("common.archive"), "archive"],
    [t("common.deletedItems"), "trash"],
    [t("common.projects"), "projects"],
  ];
  for (const [folderName, kind] of folders) s.mailFolders.push({ id: `${mailbox}:${kind}`, mailboxId: mailbox, parentId: null, name: folderName, kind });
  // Persönliches OneDrive vor SharePoint-Bibliotheken; ohne Sync-Ordner wählt man den Ordner in „Dateien“
  const onedrive = syncs.find((x) => x.kind === "onedrive") ?? syncs[0];
  s.fileRoots.push({
    id: `root:personal:${LOCAL_USER_ID}`,
    kind: "personal",
    ownerId: LOCAL_USER_ID,
    label: name,
    ...(onedrive ? { location: onedrive.path, localPaths: { [info.deviceId]: onedrive.path } } : {}),
  });
  return s;
}
