// Einstellungen aus Kern-Paket A: Projektmails teilen und nicht zugewiesene Aufgaben (Unternehmenseinstellungen ›
// Arbeitsweise), Zahl am eigenen Namen (Meine Einstellungen), Sichtbarkeit der Firmenpostfächer mit IT-Anleitung
// (Unternehmenseinstellungen › Team und Postfach). Eigene Datei, damit die gemeinsamen Dialoge nur je eine Zeile tragen.

import { useState, type ReactNode } from "react";
import { ChevronDown, ChevronRight } from "../../ui/icons";
import type { ID, State } from "../../domain/types";
import { mutate } from "../../store/store";
import { ensureSetup, updatePersonalSetup } from "../../domain/onboarding";
import { sharesProjectMails } from "../../domain/mail-share";
import { unassignedRole, unassignedRoleOptions } from "../../domain/responsibility";
import { areaCountMode } from "../../domain/intake";
import { eventCountMode } from "../../domain/selectors";
import { mailboxAccessOf, setMailboxAccess } from "../../domain/mailbox-access";
import { ADMIN_LINKS } from "../../domain/onboarding-setup";
import { Avatar, Btn, Checkbox, Segments } from "../../ui/primitives";
import { downloadsCountMode, downloadsRoot, openDownloadsCount, type DownloadsCount } from "../../domain/downloads";
import { setDownloadsCountMode } from "../../domain/downloads-edit";
import { platform } from "../../platform";
import { SelectMenu } from "../../ui/menu";
import { ExtLink, Section, SetRow, Toggle } from "./fields";
import { t as tr } from "../../i18n";
import "./work.css";
import "../../i18n/downloads";
import "../../i18n/einstellungen";
import "../../i18n/ansichten";

const Hint = ({ children }: { children: ReactNode }) => <span className="wk-hint">{children}</span>;

/** Unternehmenseinstellungen › Arbeitsweise › Mail: Projektmails mit dem Projektteam teilen (Voreinstellung an) */
export function CompanyMailSharing({ s, readOnly }: { s: State; readOnly: boolean }) {
  return (
    <SetRow label={tr("share.setting")} tip={tr("share.settingHint")}>
      <Toggle label={tr("share.setting")} on={sharesProjectMails(s)} disabled={readOnly} onChange={(v) => mutate(tr("share.settingChanged"), (d) => void (ensureSetup(d).shareProjectMails = v))} />
    </SetRow>
  );
}

/** Unternehmenseinstellungen › Arbeitsweise › Aufgaben: nicht zugewiesene Aufgaben zählen für niemanden / eine Rolle */
export function CompanyUnassigned({ s, readOnly }: { s: State; readOnly: boolean }) {
  return (
    <Section title={tr("common.tasks")}>
      <SetRow label={tr("work.unassignedTasks")} tip={tr("work.unassignedTasksHint")}>
        <SelectMenu
          className="ob-select"
          label={tr("work.unassignedTasks")}
          value={unassignedRole(s) ?? ""}
          disabled={readOnly}
          options={[{ value: "", label: tr("work.nobody") }, ...unassignedRoleOptions(s).map((o) => ({ value: o.key, label: o.label }))]}
          onChange={(v) => mutate(tr("work.unassignedChanged"), (d) => void (v ? (ensureSetup(d).unassignedTasksFor = v) : delete ensureSetup(d).unassignedTasksFor))}
        />
      </SetRow>
    </Section>
  );
}

/** Meine Einstellungen › Postfächer: Zahl an meinem Namen – Eingang (Standard) oder alles Offene */
export function PersonalAreaCount({ s }: { s: State }) {
  return (
    <SetRow label={tr("work.areaCount")} tip={tr("work.areaCountHint")}>
      <Segments
        label={tr("work.areaCount")}
        value={areaCountMode(s)}
        onChange={(v) => mutate(tr("work.areaCountChanged"), (d) => updatePersonalSetup(d, { areaCount: v === "intake" ? undefined : v }))}
        options={[
          { value: "intake", label: tr("work.areaIntake") },
          { value: "all", label: tr("work.areaAll") },
        ]}
      />
    </SetRow>
  );
}

/** Meine Einstellungen › Postfächer: ab wann Termine zur Offen-Zahl zählen (Variante B, Rückmeldung 21.11.) – ohne Erklärzeile */
export function PersonalEventCount({ s }: { s: State }) {
  return (
    <SetRow label={tr("work.eventCount")}>
      <Segments
        label={tr("work.eventCount")}
        value={eventCountMode(s)}
        onChange={(v) => mutate(tr("work.eventCountChanged"), (d) => updatePersonalSetup(d, { eventCount: v === "day" ? undefined : v }))}
        options={[
          { value: "day", label: tr("work.eventCountDay") },
          { value: "eve", label: tr("work.eventCountEve") },
          { value: "now", label: tr("work.eventCountNow") },
        ]}
      />
    </SetRow>
  );
}

/**
 * Meine Einstellungen › Downloads: offene Downloads zählen an meinem Namen (seit Einrichtung / alle / aus) und Ort des
 * Ordners mit Herkunft („erkannt aus dem Systemordner“ bzw. „selbst gewählt“) und „Ändern“.
 */
export function PersonalDownloads({ s }: { s: State }) {
  const mode = downloadsCountMode(s);
  const root = downloadsRoot(s);
  const desktop = !!platform.files && !platform.caps.mobile;
  const path = root?.localPaths?.[platform.info.deviceId] ?? root?.location;
  const system = platform.info.platform === "win32" ? "Windows" : platform.info.platform === "darwin" ? "macOS" : "Linux";
  const source = !root ? (desktop ? tr("downloads.notFound") : tr("downloads.desktopOnly")) : root.extra?.auto ? tr("downloads.fromSystem", { system }) : tr("downloads.chosen");
  const folder = () => import("../../platform/downloads-folder");
  const change = (v: DownloadsCount) => {
    mutate(tr("downloads.countChanged"), (d) => setDownloadsCountMode(d, v));
    // wieder eingeschaltet, Ordner fehlt: aus dem System erkennen
    if (v !== "off" && !root && desktop) void folder().then((m) => m.detectDownloadsFolder());
  };
  const open = root && mode !== "off" ? openDownloadsCount(s) : 0;
  return (
    <Section title={tr("files.downloads")}>
      <SetRow label={tr("downloads.count")} tip={tr("downloads.countHint")}>
        <Segments
          label={tr("downloads.count")}
          value={mode}
          onChange={change}
          options={[
            { value: "since", label: tr("downloads.since") },
            { value: "all", label: tr("downloads.all") },
            { value: "off", label: tr("downloads.off") },
          ]}
        />
      </SetRow>
      <SetRow label={tr("downloads.folder")} hint={<Hint>{[path, source, open ? tr("downloads.countTip", { count: open }) : ""].filter(Boolean).join(" · ")}</Hint>}>
        {desktop && (
          <span className="wk-actions">
            {root && !root.extra?.auto && (
              <Btn variant="ghost" onClick={() => folder().then((m) => m.useSystemDownloadsFolder())}>
                {tr("downloads.useSystem")}
              </Btn>
            )}
            <Btn variant="ghost" onClick={() => folder().then((m) => m.chooseDownloadsFolder())}>
              {root ? tr("downloads.change") : tr("downloads.choose")}
            </Btn>
          </span>
        )}
      </SetRow>
    </Section>
  );
}

/** Unternehmenseinstellungen › Team und Postfach: wer sieht das Firmenpostfach in Bergwork (+ IT-Anleitung) */
export function MailboxVisibility({ s, mailboxId, readOnly }: { s: State; mailboxId: ID; readOnly: boolean }) {
  const rule = mailboxAccessOf(s, mailboxId);
  const box = s.mailboxes.find((m) => m.id === mailboxId);
  const set = (policy: "all" | "selected", personIds = rule.personIds) => mutate(tr("onboarding.mailboxAccessChanged"), (d) => (ensureSetup(d), setMailboxAccess(d, mailboxId, { policy, personIds })));
  return (
    <>
      <SetRow label={tr("onboarding.visibleInBergwork")} tip={tr("onboarding.mailboxAccessHint")}>
        <Segments
          label={tr("onboarding.visibleInBergwork")}
          value={rule.policy}
          onChange={(v) => !readOnly && set(v, v === "selected" && !rule.personIds.length ? s.people.filter((p) => p.msRoles?.includes("shared-mailbox-full-access")).map((p) => p.id) : rule.personIds)}
          options={[
            { value: "all", label: tr("onboarding.allWithAccess") },
            { value: "selected", label: tr("onboarding.selectedPeople") },
          ]}
        />
      </SetRow>
      {rule.policy === "selected" && (
        <div className="ob-list">
          {s.people.map((p) => {
            const exchange = !!p.msRoles?.includes("shared-mailbox-full-access");
            return (
              <div key={p.id} className="ob-item">
                <Avatar person={p} size={24} title={false} />
                <span className="ob-item-main">
                  <span>{p.name}</span>
                  {!exchange && <span className="ob-item-sub">{tr("onboarding.noExchangeAccess")}</span>}
                </span>
                {readOnly ? (
                  <span className={`ob-right${rule.personIds.includes(p.id) ? " is-on" : ""}`}>{rule.personIds.includes(p.id) ? tr("common.allowed") : "—"}</span>
                ) : (
                  <Checkbox checked={rule.personIds.includes(p.id)} label={`${p.name}: ${tr("onboarding.visibleInBergwork")}`} onChange={(v) => set("selected", v ? [...rule.personIds, p.id] : rule.personIds.filter((x) => x !== p.id))} />
                )}
              </div>
            );
          })}
        </div>
      )}
      <ItGuide mailbox={box?.address ?? ""} />
    </>
  );
}

/** Kurze IT-Anleitung (Exchange-Vollzugriff) – Texte unter `itGuide.sharedMailbox.*`, auch fürs spätere Onboarding-Paket */
export function ItGuide({ mailbox }: { mailbox: string }) {
  const [open, setOpen] = useState(false);
  return (
    <div className="wk-guide">
      <button type="button" className="wk-guide-toggle" aria-expanded={open} onClick={() => setOpen((o) => !o)}>
        {open ? <ChevronDown size={14} /> : <ChevronRight size={14} />}
        {tr("itGuide.show")}
      </button>
      {open && (
        <div className="wk-guide-body">
          <ol>
            <li>{tr("itGuide.sharedMailbox.step1", { mailbox })}</li>
            <li>{tr("itGuide.sharedMailbox.step2")}</li>
            <li>{tr("itGuide.sharedMailbox.step3")}</li>
            <li>{tr("itGuide.sharedMailbox.step4")}</li>
          </ol>
          <code className="wk-guide-code">{tr("itGuide.sharedMailbox.powershell", { mailbox })}</code>
          <ExtLink app="outlook" href={ADMIN_LINKS.exchangeMailboxes} quiet>
            {tr("onboarding.exchangeAdminCenter")}
          </ExtLink>
        </div>
      )}
    </div>
  );
}
