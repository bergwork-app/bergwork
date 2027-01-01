// „Über berg:work Projects“ (Kontomenü): Version, Update-Kanal Stabil/Test, Rückweg auf die vorige Version
// (src/platform/update.ts, src-tauri/src/update.rs, docs/RELEASE.md) und die Lizenzen der mitgelieferten
// Fremdbibliotheken (public/third-party-licenses.json aus scripts/licenses.mjs, erst beim Öffnen geladen).

import { useEffect, useMemo, useState } from "react";
import type { DialogProps } from "../registry";
import { Btn, Dialog, Segments } from "../../ui/primitives";
import { SetRow } from "../onboarding/fields";
import { useUpdateState, type UpdateInfo } from "../../platform/update-state";
import { isNative } from "../../platform";
import { confirmAction, openDialog, toast } from "../../store/ui";
import { appLog, errorText } from "../../platform/applog";
import { reasonText } from "../../platform/update-reason";
import { t, useLang } from "../../i18n";
import { ENTERPRISE_TEXT, legalLinks } from "@bergwork/schliff/enterprise/enterpriseText";
import { openAppLink } from "../../platform/external-link";
import "../../i18n/about";
import "./about.css";

type Channel = "stable" | "test";
const update = () => import("../../platform/update");

export default function AboutDialog({ onClose }: DialogProps<{ type: "about" }>) {
  const [view, setView] = useState<"main" | "licenses">("main");
  if (view === "licenses") return <LicensesView onBack={() => setView("main")} onClose={onClose} />;
  return (
    <Dialog title={t("about.menu")} onClose={onClose} width={520} className="about-dialog" footer={<Btn variant="primary" onClick={onClose}>{t("common.close")}</Btn>}>
      {isNative && <UpdateRows />}
      <SetRow label={t("about.licenses")}>
        <Btn onClick={() => setView("licenses")}>{t("about.show")}</Btn>
      </SetRow>
      <LegalRows />
    </Dialog>
  );
}

/** Lizenz, Nutzungsbedingungen, Datenschutz, Impressum (bergwork.app) und „Für Firmen“ */
function LegalRows() {
  const lang = useLang();
  return (
    <>
      <SetRow label={t("about.legal")} stacked>
        <div className="about-actions about-legal">
          {legalLinks(lang).map((link) => (
            <Btn key={link.key} variant="ghost" onClick={() => openAppLink(link.url)}>
              {link.label}
            </Btn>
          ))}
        </div>
      </SetRow>
      <SetRow label={ENTERPRISE_TEXT[lang].paidHead}>
        <Btn onClick={() => openDialog({ type: "enterprise" })}>{ENTERPRISE_TEXT[lang].button}</Btn>
      </SetRow>
    </>
  );
}

function UpdateRows() {
  const u = useUpdateState();
  const [previous, setPrevious] = useState<UpdateInfo | null>(null);
  const busy = u.phase === "checking" || u.phase === "downloading" || u.phase === "installing";
  // Stand noch nicht gelesen (Projektfenster, Start läuft noch): jetzt lesen, sonst stünde hier keine Version
  useEffect(() => {
    if (!u.loaded) void update().then((m) => m.loadUpdateStatus()).catch((error) => appLog("warn", "update", errorText(error)));
  }, [u.loaded]);
  useEffect(() => {
    let live = true;
    if (u.supported) void update().then((m) => m.previousVersion()).then((p) => live && setPrevious(p));
    return () => {
      live = false;
    };
  }, [u.supported, u.channel]);

  const channel: Channel = u.channel === "stable" ? "stable" : "test";
  const channelName = (c: Channel) => (c === "stable" ? t("about.stable") : t("about.test"));
  const pick = (c: Channel) =>
    void update()
      .then((m) => m.setChannel(c))
      .then(() => toast(t("about.channelSet", { channel: channelName(c) })))
      .catch((error) => {
        // i18n-ignore (Protokoll, nicht für Nutzer)
        appLog("warn", "update", `Kanal nicht gesetzt: ${errorText(error)}`);
        toast(t("about.channelFailed"));
      });
  const back = (p: UpdateInfo) =>
    confirmAction(
      t("about.rollbackTitle", { version: p.version }),
      t("about.rollback", { version: p.version }),
      () =>
        void update()
          .then((m) => m.rollback())
          .catch((error) => {
            // i18n-ignore (Protokoll, nicht für Nutzer)
            appLog("warn", "update", `Rückweg fehlgeschlagen: ${errorText(error)}`);
            toast(t("about.rollbackFailed"));
          }),
      { body: t("about.rollbackBody") },
    );

  const hint = u.channelFixed ? t("about.channelFixed") : u.skip ? t("about.skipped", { version: u.skip }) : undefined;
  return (
    <>
      <SetRow label={t("about.version", { version: u.currentVersion })}>
        <div className="about-actions">
          {previous && (
            <Btn variant="ghost" disabled={busy} onClick={() => back(previous)}>
              {t("about.rollback", { version: previous.version })}
            </Btn>
          )}
          <Btn disabled={!u.supported || busy} onClick={() => update().then((m) => m.checkForUpdates())}>
            {u.phase === "checking" ? t("update.checking") : t("update.checkForUpdates")}
          </Btn>
        </div>
      </SetRow>
      {u.loaded && !u.supported && (
        <SetRow label={t("about.updates")} hint={t("about.notSelfUpdating", { reason: reasonText(u.reason) })}>
          <Btn onClick={() => update().then((m) => m.openDownloadPage())}>{t("update.openDownloads")}</Btn>
        </SetRow>
      )}
      {u.supported && (
        <SetRow label={t("about.channel")} hint={hint}>
          {u.channelFixed ? (
            <span className="app-secondary">{channelName(channel)}</span>
          ) : (
            <Segments<Channel>
              label={t("about.channel")}
              value={channel}
              onChange={pick}
              options={[
                { value: "stable", label: t("about.stable"), tip: t("about.stableTip") },
                { value: "test", label: t("about.test"), tip: t("about.testTip") },
              ]}
            />
          )}
        </SetRow>
      )}
    </>
  );
}

// ---------------------------------------------------------------- Lizenzen

interface LicensePackage {
  /** Name, Version, SPDX-Ausdruck, Herkunft (npm/cargo, `file` = ohne Paketverwaltung mitgeliefert), Texte (Indizes), Projektseite, Quelle (MPL) */
  n: string;
  v: string;
  l: string;
  s: "npm" | "cargo" | "file";
  t: number[];
  r?: string;
  src?: string;
}

interface LicenseFile {
  packages: LicensePackage[];
  texts: string[];
}

let cache: Promise<LicenseFile> | null = null;
function loadLicenses(): Promise<LicenseFile> {
  cache ??= fetch(`${import.meta.env.BASE_URL}third-party-licenses.json`).then((r) => {
    if (!r.ok) throw new Error(`${r.status}`);
    return r.json() as Promise<LicenseFile>;
  });
  cache.catch(() => (cache = null));
  return cache;
}

function LicensesView({ onBack, onClose }: { onBack: () => void; onClose: () => void }) {
  const [data, setData] = useState<LicenseFile | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [query, setQuery] = useState("");
  const [open, setOpen] = useState<string | null>(null);
  useEffect(() => {
    void loadLicenses().then(setData, (e) => setError(String(e)));
  }, []);
  const list = useMemo(() => {
    const q = query.trim().toLowerCase();
    return (data?.packages ?? []).filter((p) => !q || p.n.toLowerCase().includes(q) || p.l.toLowerCase().includes(q));
  }, [data, query]);

  return (
    <Dialog
      title={t("about.licenses")}
      onClose={onClose}
      width={640}
      className="about-dialog about-licenses"
      footer={
        <>
          <Btn variant="ghost" onClick={onBack}>
            {t("common.back")}
          </Btn>
          <Btn variant="primary" onClick={onClose}>
            {t("common.close")}
          </Btn>
        </>
      }
    >
      {error && <p className="about-error">{t("about.licensesFailed", { error })}</p>}
      {data && (
        <>
          <div className="about-search">
            <input className="app-input" type="search" autoFocus aria-label={t("about.searchPackages")} placeholder={t("about.searchPackages")} value={query} onChange={(e) => setQuery(e.target.value)} />
            <span className="app-secondary">{t("about.licensesCount", { count: list.length })}</span>
          </div>
          <ul className="about-list">
            {list.map((p) => {
              const key = `${p.s}:${p.n}@${p.v}`;
              const expanded = open === key;
              return (
                <li key={key}>
                  <button type="button" className="about-row" aria-expanded={expanded} onClick={() => setOpen(expanded ? null : key)}>
                    <span className="about-name app-ellipsis">{p.n}</span>
                    <span className="about-version app-secondary">{p.v}</span>
                    <span className="about-license app-secondary app-ellipsis">{p.l}</span>
                  </button>
                  {expanded && (
                    <div className="about-text">
                      {(p.r || p.src) && (
                        <p className="about-links">
                          {p.r && (
                            <a href={p.r} target="_blank" rel="noreferrer">
                              {t("about.project")}
                            </a>
                          )}
                          {p.src && (
                            <a href={p.src} target="_blank" rel="noreferrer">
                              {t("about.source")}
                            </a>
                          )}
                        </p>
                      )}
                      {p.t.map((i) => (
                        <pre key={i}>{data.texts[i]}</pre>
                      ))}
                    </div>
                  )}
                </li>
              );
            })}
          </ul>
          {!list.length && <p className="app-secondary">{t("about.noMatch")}</p>}
        </>
      )}
    </Dialog>
  );
}
