// Hinweis in der Einrichtung nach der Übernahme der Anhang-Regel (nachgeladen, Texte im Automations-Katalog)
import { Btn } from "../../ui/primitives";
import { SetRow } from "../onboarding/fields";
import { openDialog } from "../../store/ui";
import { ATTACHMENTS_AUTOMATION } from "../../domain/workspace";
import { t } from "../../i18n";
import "../../i18n/automations";

export default function AttachmentsMoved() {
  return (
    <SetRow label={t("automations.attachmentsMoved")}>
      <Btn variant="ghost" onClick={() => openDialog({ type: "automations", select: ATTACHMENTS_AUTOMATION })}>
        {t("automations.levelOpen")}
      </Btn>
    </SetRow>
  );
}
