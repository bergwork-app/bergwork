// „+“ an der Projektleiste: eigenen Projekt-Überordner hinzufügen – derselbe Baustein wie in Meine Einstellungen ›
// Projektordner (features/onboarding/Einrichtung.tsx PersonalProjectFolders, Ablage-Baustein mit Tiefe).

import type { DialogProps } from "../registry";
import { useAppState } from "../../store/store";
import { Btn, Dialog } from "../../ui/primitives";
import { PersonalProjectFolders } from "../onboarding/Einrichtung";
import { t } from "../../i18n";

export default function ProjectFoldersDialog({ onClose }: DialogProps<{ type: "project-folders" }>) {
  const s = useAppState();
  return (
    <Dialog title={t("einr.folders.title")} onClose={onClose} width={720} footer={<Btn variant="primary" onClick={onClose}>{t("common.done")}</Btn>}>
      <PersonalProjectFolders s={s} startAdding />
    </Dialog>
  );
}
