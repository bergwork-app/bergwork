// Unternehmenseinstellungen › Neue Projekte: Unternehmensvorlage anwenden (Vorschau, ergänzend), Vorlagenordner der
// Dokumentvorlagen („Neu aus Vorlage …“) und welche Datums-Eigenschaft in der Projekttabelle als Termin gilt.

import type { State } from "../../domain/types";
import { mutate } from "../../store/store";
import { openDialog } from "../../store/ui";
import { fmtDate } from "../../domain/dates";
import { companyFolderOptions, setDocTemplatesFolder } from "../../domain/doc-templates";
import { dateVariables, setDeadlineVariable } from "../../domain/deadline";
import { Btn } from "../../ui/primitives";
import { SelectMenu } from "../../ui/menu";
import { Section, SetRow } from "./fields";
import { t as tr } from "../../i18n";
import "../../i18n/einstellungen";
import "../../i18n/ansichten";

export function CompanyPresetSettings({ s, readOnly }: { s: State; readOnly: boolean }) {
  const applied = s.setup?.presets ?? [];
  const folders = companyFolderOptions(s);
  const docFolder = s.setup?.docTemplatesFolder ?? "";
  return (
    <>
      <Section title={tr("presets.section")}>
        <SetRow label={applied.length ? applied.map((p) => p.name).join(", ") : tr("presets.none")} hint={applied.length ? fmtDate(applied[applied.length - 1]!.at, { year: true }) : undefined} tip={tr("presets.sectionHint")}>
          <Btn disabled={readOnly} onClick={() => openDialog({ type: "company-preset" })}>
            {tr("presets.apply")}
          </Btn>
        </SetRow>
      </Section>
      <Section title={tr("docTemplates.section")}>
        <SetRow label={tr("docTemplates.folder")} tip={tr("docTemplates.folderHint")}>
          <SelectMenu
            className="ob-select"
            label={tr("docTemplates.folder")}
            value={docFolder}
            disabled={readOnly}
            options={[{ value: "", label: tr("onboarding.none") }, ...(docFolder && !folders.some((f) => f.value === docFolder) ? [{ value: docFolder, label: docFolder }] : []), ...folders]}
            onChange={(v) => mutate(tr("docTemplates.folderChosen"), (d) => setDocTemplatesFolder(d, v || undefined))}
          />
        </SetRow>
        <SetRow label={tr("presets.deadlineColumn")}>
          <SelectMenu
            className="ob-select"
            label={tr("presets.deadlineColumn")}
            value={s.setup?.deadlineVariable ?? ""}
            disabled={readOnly}
            options={[{ value: "", label: tr("presets.firstDate") }, ...dateVariables(s).map((v) => ({ value: v.key, label: v.label }))]}
            onChange={(v) => mutate(tr("presets.deadlineChanged"), (d) => setDeadlineVariable(d, v || undefined))}
          />
        </SetRow>
      </Section>
    </>
  );
}
