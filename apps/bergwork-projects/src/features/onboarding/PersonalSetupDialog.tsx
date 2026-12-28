// Persönliche Einrichtung je Mitarbeiter (danach „Meine Einstellungen“): Konto, eigener OneDrive-Ordner,
// Synchronisierung der Projektablage auf diesem Gerät, Postfächer und Kalender, Stempeluhr.

import { useState, useSyncExternalStore } from "react";
import { nachladen } from "../../ui/nachladen";
import { accountPrefs, PREF_GROUPS, type PrefGroup } from "../../domain/account-prefs";
import { Clock, Cloud, Laptop, LogOut, Mail, Monitor, Pencil, Plug, RefreshCw, Smartphone, Tablet, User } from "../../ui/icons";
import type { DialogProps } from "../registry";
import type { Device, State } from "../../domain/types";
import { mutate, useAppState } from "../../store/store";
import { toast } from "../../store/ui";
import { me, projectTitle } from "../../domain/selectors";
import { fmtRelative } from "../../domain/dates";
import { outlookSettings } from "../../domain/m365";
import { confirmOneDrive, personalSetupOf, setTimeTracking, timeTrackingEnabled } from "../../domain/onboarding";
import { ADMIN_LINKS, MS_ROLE_LABEL, completePersonalSetup, personalSteps, type PersonalStepKey } from "../../domain/onboarding-setup";
import { chooseLocalPath, companySetup, currentDevice, defaultSyncPath, devicesOf, isMobileDevice, oneDriveStorage, storageUrl, syncLibrary, syncState } from "../../domain/workspace";
import { Avatar, Btn, Dialog, IconBtn, ProjectIcon, Segments, useMobile } from "../../ui/primitives";
import { openDocEntry } from "../m365/open-doc";
import { ExtLink, Section, SetRow, SetupLayout, StorageText, Toggle, type NavItem } from "./fields";
import { apiAvailable } from "../../platform/api";
import { isNative, platform } from "../../platform";
import { LANG_NAMES, langPref, setLangPref, systemLang, t, type LangPref } from "../../i18n";
import { PersonalMailWork, WorkingTime } from "./WorkSettings";
import { PersonalDownloads } from "./IntakeSettings";
import { PersonalTabs } from "./naming";
import { moduleOn } from "../../domain/modules";
import { DeviceSetup, PersonalCalendars, PersonalMailboxes, PersonalNotify, PersonalProjectFolders } from "./Einrichtung";
import "../../i18n/einrichtung";
// derselbe Weg wie im Kontomenü (Prüfung 20.11.2026, Befund 3: hier setzte der Knopf nur `signedIn = false`)
import { signOut } from "../../shell/sign-out";
import "../../i18n/einstellungen";
import "../../i18n/ansichten";

// Verbindungen (REST/MCP) gibt es nur in der Desktop-App
const ConnectionsSettings = nachladen("connections", () => import("../api/Connections").then((m) => ({ default: m.ConnectionsSettings })));
type SectionKey = PersonalStepKey | "connections";

const ICONS: Record<PersonalStepKey, JSX.Element> = {
  account: <User size={16} />,
  onedrive: <Cloud size={16} />,
  sync: <RefreshCw size={16} />,
  mail: <Mail size={16} />,
  time: <Clock size={16} />,
};

export default function PersonalSetupDialog({ request, onClose }: DialogProps<{ type: "personal-setup"; section?: SectionKey }>) {
  const s = useAppState();
  const mobile = useMobile();
  const setup = personalSetupOf(s);
  const steps = personalSteps(s, mobile);
  const finished = !!setup.completedAt;
  const [active, setActive] = useState<SectionKey>(request.section ?? (finished ? "account" : steps.find((x) => x.state === "open")?.key ?? "account"));
  const index = steps.findIndex((x) => x.key === active);
  const nav: NavItem<SectionKey>[] = steps.map((x) => ({ key: x.key, label: x.label, icon: ICONS[x.key], state: finished ? undefined : x.state }));
  if (finished && apiAvailable()) nav.push({ key: "connections", label: t("onboarding.connections"), icon: <Plug size={16} /> });

  return (
    <Dialog
      title={t("common.mySettings")}
      icon={<Avatar person={me(s)} size={22} title={false} />}
      onClose={onClose}
      width={880}
      className="ob-dialog"
      footer={
        finished ? (
          <Btn variant="primary" onClick={onClose}>
            {t("common.done")}
          </Btn>
        ) : (
          <>
            <span className="app-muted" style={{ flex: 1 }}>
              {index + 1} {t("onboarding.of")} {steps.length}
            </span>
            {index > 0 && (
              <Btn variant="ghost" onClick={() => setActive(steps[index - 1]!.key)}>
                {t("common.back")}
              </Btn>
            )}
            {index < steps.length - 1 ? (
              <Btn variant="primary" onClick={() => setActive(steps[index + 1]!.key)}>
                {t("common.next")}
              </Btn>
            ) : (
              <Btn
                variant="primary"
                onClick={() => {
                  mutate(t("onboarding.setupComplete"), (d) => completePersonalSetup(d));
                  onClose();
                  toast(t("onboarding.setUp"));
                }}
              >
                {t("onboarding.finishSetup2")}
              </Btn>
            )}
          </>
        )
      }
    >
      {/* i18n-ignore (Dateinamen) */}
      <SetupLayout nav={nav} active={active} onSelect={setActive} files={() => [openDocEntry(s, { kind: "app", key: "personal", file: "einstellungen.json" }, mobile), s.graph?.docs?.time ? openDocEntry(s, { kind: "app", key: "time", file: "zeiten.json" }, mobile) : null]}>
        {active === "account" && (
          <>
            <Account s={s} />
            <PersonalTabs s={s} />
          </>
        )}
        {active === "onedrive" && <OneDrive s={s} />}
        {active === "sync" && <Devices s={s} mobile={mobile} />}
        {active === "mail" && <MailAndCalendar s={s} />}
        {active === "time" && <TimeTracking s={s} />}
        {active === "connections" && (
          <ConnectionsSettings />
        )}
      </SetupLayout>
    </Dialog>
  );
}

function Account({ s }: { s: State }) {
  const user = me(s);
  return (
    <>
    <Section title={t("common.account")} actions={<ExtLink href={ADMIN_LINKS.myAccount} quiet>{t("common.microsoftAccount")}</ExtLink>}>
      <SetRow icon={<Avatar person={user} size={32} title={false} />} label={user.name} hint={`${user.email} · ${user.title}`}>
        <Btn variant="ghost" icon={<LogOut size={14} />} onClick={() => void signOut()}>
          {t("common.signOut")}
        </Btn>
      </SetRow>
      <LanguageRow />
      <SetRow label={t("onboarding.rolesInMicrosoft365")}>
        {(user.msRoles ?? []).map((r) => (
          <span key={r} className={`app-tag ${r === "global-admin" ? "is-purple" : r === "team-owner" ? "is-blue" : "is-grey"}`}>
            {MS_ROLE_LABEL[r]}
          </span>
        ))}
      </SetRow>
    </Section>
    {/* aus der Einrichtung (Persönlich): Benachrichtigungen – derselbe Baustein (Einrichtung.tsx); die Zahl am Namen
        steht hier nur einmal, unter Postfächer › Mail (PersonalAreaCount), nicht doppelt */}
    <Section title={t("einr.personal.notify")}>
      <PersonalNotify s={s} count={false} />
    </Section>
    {/* Projekt-Überordner: Firma + eigene (gleicher Ablage-Baustein mit Tiefe) */}
    <Section title={t("einr.folders.title")}>
      <PersonalProjectFolders s={s} />
    </Section>
    </>
  );
}

/** Sprache der App: sofort wirksam, folgt dem Microsoft-Konto (Ausnahme „Nur auf diesem Gerät“ unter Geräte) */
function LanguageRow() {
  const [pref, setPref] = useState<LangPref>(langPref());
  const pick = (next: LangPref) => {
    setPref(next);
    void setLangPref(next);
  };
  return (
    <SetRow label={t("onboarding.language")}>
      <Segments
        label={t("onboarding.language")}
        value={pref}
        onChange={pick}
        options={[
          { value: "system", label: t("onboarding.systemLanguage", { name: LANG_NAMES[systemLang()] }) },
          { value: "de", label: LANG_NAMES.de },
          { value: "en", label: LANG_NAMES.en },
        ]}
      />
    </SetRow>
  );
}

function OneDrive({ s }: { s: State }) {
  const setup = personalSetupOf(s);
  const root = s.fileRoots.find((r) => r.id === `root:personal:${s.me}`);
  const loc = root?.storage ?? oneDriveStorage(s, s.me);
  return (
    <Section title={t("onboarding.myOnedrive")} actions={<ExtLink app="onedrive" href={storageUrl(loc)} quiet>{t("common.openInOnedrive")}</ExtLink>}>
      <SetRow label={<StorageText loc={loc} />} hint={loc.url}>
        {setup.oneDriveConfirmed ? (
          <span className="app-tag is-green">{t("onboarding.confirmed")}</span>
        ) : (
          <Btn variant="primary" onClick={() => mutate(t("onboarding.onedriveConfirmed"), (d) => confirmOneDrive(d))}>
            {t("common.confirm")}
          </Btn>
        )}
      </SetRow>
    </Section>
  );
}

const deviceIcon = (d: Device) => (d.platform === "ios" ? <Smartphone size={16} /> : d.platform === "android" ? <Tablet size={16} /> : /laptop/i.test(d.name) ? <Laptop size={16} /> : <Monitor size={16} />);
/** „Mit Windows starten“ (#249, Rückmeldung 27.11.2026: Autostart anbieten) – nur dieses Gerät */
function AutostartRow({ s }: { s: State }) {
  const label = platform.info.platform === "win32" ? t("einr.device.autostartWin") : t("einr.device.autostart");
  const on = s.automationBackground?.autostart !== false;
  return (
    <SetRow label={label} tip={t("einr.device.autostartTip")}>
      <Toggle label={label} on={on} onChange={(v) => mutate(label, (d) => void (d.automationBackground = { ...d.automationBackground, autostart: v }))} />
    </SetRow>
  );
}

const PLATFORM: Record<Device["platform"], string> = { windows: "Windows", mac: "macOS", linux: "Linux", ios: "iOS", android: "Android" };

function Devices({ s, mobile }: { s: State; mobile: boolean }) {
  const lib = companySetup(s).projectsStorage;
  const current = currentDevice(s, mobile);
  const devices = devicesOf(s).sort((a, b) => Number(b.id === current?.id) - Number(a.id === current?.id) || b.lastSeen.localeCompare(a.lastSeen));
  const chosen = current ? s.fileRoots.filter((r) => r.localPaths?.[current.id]) : [];
  return (
    <>
      <FollowAccount />
      {/* Dieser PC: wo die Hauptablage hier liegt (echte Sync-Ordner), sonst „In SharePoint öffnen“ (Einrichtung.tsx).
       * Nicht am Handy (Android-App und Web-Vorschau am Handy): dort laufen Dateien direkt über Microsoft 365, ein
       * Abschnitt „Dieser PC“ mit Sync-Ordner-Anleitung wäre falsch */}
      {!(platform.caps.mobile || (mobile && !isNative)) && (
        <Section title={t("einr.device.title")}>
          {/* #249: mit Windows starten wie Outlook und Teams (minimiert; src-tauri/src/background.rs), je Gerät */}
          {platform.background && <AutostartRow s={s} />}
          <DeviceSetup s={s} />
        </Section>
      )}
      <Section title={t("onboarding.projectStorageOnMyDevices")}>
        <SetRow label={<StorageText loc={lib} />} />
        <div className="ob-list">
          {devices.map((d) => (
            <DeviceRow key={d.id} s={s} d={d} current={d.id === current?.id} />
          ))}
        </div>
      </Section>
      {current && chosen.length > 0 && (
        <Section title={t("onboarding.individuallyChosenFolders")}>
          <div className="ob-list">
            {chosen.map((r) => {
              const p = s.projects.find((x) => x.id === r.projectId);
              return (
                <div key={r.id} className="ob-item">
                  {p ? <ProjectIcon project={p} size={18} /> : null}
                  <span className="ob-item-main">
                    <span>{p ? `${projectTitle(p, s)}` : r.label}</span>
                    <span className="ob-path">{r.localPaths![current.id]}</span>
                  </span>
                  <Btn variant="ghost" onClick={() => mutate(t("onboarding.foldersAutomatically"), (d) => chooseLocalPath(d, r.id, current.id, null))}>
                    {t("common.automatic")}
                  </Btn>
                </div>
              );
            })}
          </div>
        </Section>
      )}
    </>
  );
}

/** Was dem Konto folgt, je Einstellung mit „Nur auf diesem Gerät“ (Rückmeldung 21.11.2026) */
function FollowAccount() {
  const prefs = accountPrefs();
  useSyncExternalStore(prefs.subscribe, () => PREF_GROUPS.map((g) => prefs.localOnly(g)).join());
  const rows: { g: PrefGroup; label: string; hint?: string; tip?: string }[] = [
    // i18n-ignore (Schlüssel, kein Text)
    { g: "lang", label: t("einr.follow.lang") },
    { g: "theme", label: t("einr.follow.theme") },
    { g: "views", label: t("einr.follow.views"), hint: t("einr.follow.viewsHint") },
    { g: "tabs", label: t("einr.follow.tabs") },
    { g: "chat", label: t("einr.follow.chat"), hint: t("einr.follow.chatHint"), tip: t("einr.follow.chatTip") },
    { g: "mailImages", label: t("einr.follow.mailImages"), hint: t("einr.follow.mailImagesHint") },
  ];
  return (
    <Section title={t("einr.follow.title")}>
      <p className="app-muted" data-tip={t("einr.follow.leadTip")}>{t("einr.follow.lead")}</p>
      {/* Spaltenkopf einmal statt je Zeile (am Handy bliebe sonst kaum Platz für die Bezeichnung) */}
      <SetRow label="">
        <span className="ob-row-hint">{t("einr.follow.localOnly")}</span>
      </SetRow>
      {rows.map((r) => (
        <SetRow key={r.g} label={r.label} hint={r.hint} tip={r.tip}>
          <Toggle label={`${r.label}: ${t("einr.follow.localOnly")}`} on={prefs.localOnly(r.g)} onChange={(on) => prefs.setLocalOnly(r.g, on)} />
        </SetRow>
      ))}
    </Section>
  );
}

function DeviceRow({ s, d, current }: { s: State; d: Device; current: boolean }) {
  const lib = companySetup(s).projectsStorage;
  const state = syncState(d, lib);
  const sync = d.syncs.find((x) => x.url === lib.url);
  const [edit, setEdit] = useState<string | null>(null);
  const save = (path: string) => {
    mutate(t("onboarding.syncFolderChanged"), (x) => syncLibrary(x, d.id, lib, path));
    setEdit(null);
  };
  return (
    <div className="ob-item">
      <span className={`ob-item-icon${state === "synced" ? " is-green" : state === "missing" ? " is-orange" : " is-blue"}`}>{deviceIcon(d)}</span>
      <span className="ob-item-main">
        <span>
          {d.name} {current && <span className="app-tag is-blue">{t("common.thisDevice")}</span>}
        </span>
        {edit !== null ? (
          <form
            className="ob-inline-form"
            onSubmit={(e) => {
              e.preventDefault();
              if (edit.trim()) save(edit);
            }}
          >
            <input className="app-input ob-path-input" autoFocus aria-label={t("common.localFolder")} value={edit} onChange={(e) => setEdit(e.target.value)} onKeyDown={(e) => e.key === "Escape" && (e.stopPropagation(), setEdit(null))} />
            <Btn type="submit" variant="primary">
              {t("common.save")}
            </Btn>
          </form>
        ) : sync ? (
          <span className="ob-path">{sync.localPath}</span>
        ) : (
          <span className="ob-item-sub">
            {PLATFORM[d.platform]} · {isMobileDevice(d) ? t("projects.onlineOnly") : t("common.notSynced")} · {fmtRelative(d.lastSeen)}
          </span>
        )}
      </span>
      {state === "synced" && edit === null && (
        <>
          <span className="app-tag is-green">{t("common.synced")}</span>
          <IconBtn small label={t("onboarding.changeFolder")} icon={<Pencil size={13} />} onClick={() => setEdit(sync?.localPath ?? defaultSyncPath(s, d, lib))} />
        </>
      )}
      {state === "online" && <span className="app-tag is-blue">{t("common.online")}</span>}
      {state === "missing" && edit === null && (
        <Btn
          variant={current ? "primary" : "default"}
          icon={<RefreshCw size={14} />}
          onClick={() => {
            mutate(t("common.synced"), (x) => syncLibrary(x, d.id, lib));
            toast(t("onboarding.syncsTo", { library: lib.library, name: d.name }));
          }}
        >
          {t("common.sync")}
        </Btn>
      )}
    </div>
  );
}

function MailAndCalendar({ s }: { s: State }) {
  // dieselben Bausteine wie in der Ersteinrichtung (Einrichtung.tsx): Firmenpostfach mit eigener Probe, Kalender der
  // Kollegen mit Freigabe-Status und „um Freigabe bitten“
  return (
    <>
      <Section title={t("onboarding.mailboxes")}>
        <PersonalMailboxes s={s} />
        <div className="ob-links">
          <ExtLink app="outlook" href={outlookSettings("signatures")} quiet>
            {t("onboarding.signature")}
          </ExtLink>
          <ExtLink app="outlook" href={outlookSettings("automaticReplies")} quiet>
            {t("onboarding.outOfOffice")}
          </ExtLink>
          <ExtLink app="outlook" href={outlookSettings("rules")} quiet>
            {t("onboarding.rules")}
          </ExtLink>
        </div>
      </Section>
      <PersonalMailWork s={s} />
      <PersonalDownloads s={s} />
      <Section title={t("common.calendar")}>
        <PersonalCalendars s={s} />
        <div className="ob-links">
          <ExtLink app="outlook" href={outlookSettings("calendar")} quiet>
            {t("onboarding.calendarsInOutlook")}
          </ExtLink>
        </div>
      </Section>
    </>
  );
}

function TimeTracking({ s }: { s: State }) {
  const setup = personalSetupOf(s);
  return (
    <>
      {/* Stempeluhr nur, wenn das Unternehmen sie nutzt (Modul) */}
      {moduleOn(s, "time") && <Section title={t("common.timeClock")}>
        <SetRow icon={<Clock size={16} />} label={t("onboarding.trackWorkingTimeAndActivities")}>
          <Toggle label={t("common.timeClock")} on={timeTrackingEnabled(s)} onChange={(on) => mutate(on ? t("common.timeClockOn") : t("common.timeClockOff"), (d) => setTimeTracking(d, on))} />
        </SetRow>
      </Section>}
      <WorkingTime s={s} />
    </>
  );
}
