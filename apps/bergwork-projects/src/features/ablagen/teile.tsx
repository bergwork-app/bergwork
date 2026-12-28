// Bausteine einer Ablage (#335, seit #343 im „Überblick“): die zwei Orte Microsoft 365 und dieser PC mit der Markierung,
// woher Bergwork liest, der Umschalter „Liest Lokal | Online“, die Aktionen der Ablage (modell.ts) und die Projektordner
// mit ihren Problemzeilen. Der Überblick (features/ueberblick) zeigt sie im aufgeklappten Detail einer Ablage-Zeile.

import { useMemo, useState, type ReactNode } from "react";
import { Btn, IconBtn, Segments } from "../../ui/primitives";
import { MenuButton, type MenuEntry } from "../../ui/menu";
import { toast } from "../../store/ui";
import { fmtRelative, fmtTime } from "../../domain/dates";
import { fmtNumber } from "../../i18n/format";
import { t } from "../../i18n";
import "../../i18n/ablagen";
import "../../i18n/ueberblick";
import { openAppLink } from "../../platform/external-link";
import { grundLabel } from "./grund";
import { aktionen as tun } from "./quelle";
import { aktionen, istProblem, lokalLesbar, zusammenfassen, type AktionId, type Aktionen, type Lage, type Umgebung } from "./modell";
import type { AblageArt, AblageZustand, LokalZustand, OnlineZustand } from "./schnittstelle";
import {
  ArrowLeftRight,
  Ban,
  Building2,
  CircleCheck,
  Cloud,
  CloudDownload,
  CloudOff,
  Archive,
  ArchiveRestore,
  FolderPlus,
  Ellipsis,
  ExternalLink,
  Folder,
  FolderInput,
  FolderOpen,
  FolderX,
  HardDrive,
  Hourglass,
  Library,
  Link2,
  Monitor,
  MonitorCheck,
  RefreshCw,
  RotateCw,
  Search,
  TriangleAlert,
  UserX,
} from "../../ui/icons";
import "./ablagen.css";

export type Icon = typeof Folder;

// ---------------------------------------------------------------- Darstellung

export const LAGE_ICON: Record<Lage, Icon> = {
  fehltOnline: CloudOff,
  ordnerFehlt: FolderX,
  falscherOrt: TriangleAlert,
  anderesKonto: UserX,
  nichtLesbar: Ban,
  lokalUngleich: ArrowLeftRight,
  verknuepft: Link2,
  gedrosselt: Hourglass,
  nurOnline: Cloud,
  ok: CircleCheck,
};
/** Farbton je Lage (CSS `is-…`) */
export const LAGE_TON: Record<Lage, "danger" | "warn" | "thr" | "info" | "ok"> = {
  fehltOnline: "danger",
  ordnerFehlt: "warn",
  falscherOrt: "danger",
  anderesKonto: "danger",
  nichtLesbar: "danger",
  lokalUngleich: "warn",
  verknuepft: "warn",
  gedrosselt: "thr",
  nurOnline: "info",
  ok: "ok",
};
const LOKAL_ICON: Record<LokalZustand, Icon> = { synced: MonitorCheck, chosen: Folder, shortcut: Link2, notSynced: Monitor, missing: FolderX, otherAccount: UserX, mismatch: TriangleAlert };
const LOKAL_TON: Record<LokalZustand, "danger" | "warn" | "info" | "ok" | "off"> = { synced: "ok", chosen: "ok", shortcut: "warn", notSynced: "off", missing: "warn", otherAccount: "danger", mismatch: "danger" };
const ONLINE_ICON: Record<OnlineZustand, Icon> = { ok: CircleCheck, throttled: Hourglass, blocked: Ban, missing: CloudOff, off: Cloud };
const ONLINE_TON: Record<OnlineZustand, "danger" | "thr" | "ok" | "off"> = { ok: "ok", throttled: "thr", blocked: "danger", missing: "danger", off: "off" };
export const ART_ICON: Record<AblageArt, Icon> = { main: Library, company: Building2, onedrive: HardDrive, project: Folder, other: FolderOpen };
export const AKTION_ICON: Record<AktionId, Icon> = { einlesen: RefreshCw, online: Cloud, lokal: MonitorCheck, zuordnen: FolderInput, sync: CloudDownload, browser: ExternalLink, erneut: RotateCw, papierkorb: ArchiveRestore, neuAnlegen: FolderPlus, archivieren: Archive };

const uhr = (ms: number) => fmtTime(new Date(ms));
const wann = (ms: number) => fmtRelative(new Date(ms).toISOString());
export const aktionText = (id: AktionId) => t(`abl.do.${id}`);

/** „lokal 120 · online 134“ */
export const vergleichText = (v: NonNullable<AblageZustand["vergleich"]>) => t("abl.compare", { lokal: v.lokal === null ? "—" : fmtNumber(v.lokal), online: fmtNumber(v.online) });

/** „Automatisch · seit 18.12.“ bzw. „Selbst gewählt · seit …“ (#355) */
const zuordnungText = (l: NonNullable<AblageZustand["lokal"]>) => [t(l.gewaehlt ? "abl.how.chosen" : "abl.how.auto"), l.zugeordnet ? t("abl.since", { when: wann(l.zugeordnet) }) : ""].filter(Boolean).join(" · ");

/** Kurzangaben zur Lage: Zahlen der Abweichung, seit/bis, Code */
export function lageDetail(a: AblageZustand, l: Lage): string {
  const v = a.vergleich;
  if (l === "lokalUngleich" && v) return vergleichText(v);
  if (l === "gedrosselt" && a.m365?.bis && a.m365.bis > Date.now()) return t("abl.until", { when: uhr(a.m365.bis) });
  if (l === "nichtLesbar") return [a.m365?.code?.split(" ")[0], a.m365?.seit ? t("abl.since", { when: wann(a.m365.seit) }) : ""].filter(Boolean).join(" · ");
  if (l === "fehltOnline" && a.m365?.geloescht) return [t("abl.online.deleted"), a.m365.seit ? t("abl.since", { when: wann(a.m365.seit) }) : ""].filter(Boolean).join(" · ");
  if (l === "fehltOnline" && a.m365?.seit) return t("abl.since", { when: wann(a.m365.seit) });
  if (l === "ordnerFehlt" && a.lokal?.seit) return t("abl.since", { when: wann(a.lokal.seit) });
  if (l === "anderesKonto" && a.lokal?.konto) return t("abl.account", { account: a.lokal.konto });
  if (l === "falscherOrt" && a.lokal?.bildetAb) return t("abl.mapsTo", { where: a.lokal.bildetAb });
  return "";
}

// ---------------------------------------------------------------- Aktionen ausführen

export async function ausfuehren(a: AblageZustand, id: AktionId) {
  switch (id) {
    case "erneut":
      await tun.erneut(a.id);
      toast(t("abl.done.erneut"));
      return;
    case "papierkorb":
      await tun.papierkorb(a.id);
      return;
    case "neuAnlegen":
      if (await tun.neuAnlegen(a.id)) toast(t("abl.done.neuAnlegen"));
      return;
    case "archivieren":
      if (await tun.archivieren(a.id)) toast(t("abl.done.archivieren"));
      return;
    case "einlesen":
      await tun.neuEinlesen(a.id);
      toast(t("abl.done.read"));
      return;
    case "online":
    case "lokal":
      await tun.lesen(a.id, id === "online" ? "online" : "local");
      toast(t(id === "online" ? "abl.done.readsOnline" : "abl.done.readsLocal", { name: a.name }));
      return;
    case "zuordnen": {
      const r = await tun.ordnerZuordnen(a.id);
      if (r?.ok) toast(t("abl.done.mapped"));
      else if (r) toast(t("abl.done.notMapped", { grund: r.grund }));
      return;
    }
    case "sync": {
      const url = await tun.syncLink(a.id);
      if (url) openAppLink(url);
      return;
    }
    case "browser":
      if (a.m365) openAppLink(a.m365.webUrl);
      return;
  }
}

export async function imExplorer(pfad: string) {
  const { openDownloaded } = await import("../../platform/filesync");
  await openDownloaded(pfad, true);
}

/** Pfad im Explorer zeigbar: lokaler Ordner da (nicht fehlend, nicht nur „nicht synchronisiert“) */
export const zeigbar = (a: AblageZustand) => !!a.lokal?.pfad && a.lokal.zustand !== "missing" && a.lokal.zustand !== "notSynced";

function menuEintraege(a: AblageZustand, x: Aktionen, ohne: AktionId[] = []): MenuEntry[] {
  const out: MenuEntry[] = x.liste.filter((id) => !ohne.includes(id)).map((id) => {
    const I = AKTION_ICON[id];
    return { label: aktionText(id), icon: <I size={16} />, onSelect: () => void ausfuehren(a, id) };
  });
  if (a.m365) out.push({ label: aktionText("browser"), icon: <ExternalLink size={16} />, onSelect: () => void ausfuehren(a, "browser") });
  if (zeigbar(a)) out.push({ label: t("abl.do.explorer"), icon: <FolderOpen size={16} />, onSelect: () => void imExplorer(a.lokal!.pfad!) });
  return out;
}

// ---------------------------------------------------------------- Bausteine

export function Ton({ ton, icon: I, children, size = 14 }: { ton: string; icon: Icon; children?: ReactNode; size?: number }) {
  return (
    <span className={`abl-state is-${ton}`}>
      <I size={size} aria-hidden />
      {children !== undefined && <span className="app-ellipsis">{children}</span>}
    </span>
  );
}

export function AktionKnopf({ a, id, primary }: { a: AblageZustand; id: AktionId; primary?: boolean }) {
  const I = AKTION_ICON[id];
  return (
    <Btn variant={primary ? "primary" : "default"} icon={<I size={14} />} onClick={() => ausfuehren(a, id)} className="abl-do">
      {aktionText(id)}
    </Btn>
  );
}

/** Die zwei Orte einer Ablage: Microsoft 365 und dieser PC; der, aus dem Bergwork liest, ist markiert */
export function Orte({ a, env }: { a: AblageZustand; env: Umgebung }) {
  const m = a.m365;
  const l = env.lokal ? a.lokal : null;
  const liestOnline = a.liest.weg === "online";
  return (
    <div className={`abl-places${l ? "" : " is-single"}`}>
      <div className={`abl-place${liestOnline ? " is-read" : ""}`} data-ort="m365">
        <div className="abl-place-head">
          <Cloud size={14} aria-hidden />
          <span>{t("abl.where.m365")}</span>
          {liestOnline && <span className="abl-reads">{t("abl.readsHere")}</span>}
        </div>
        {m ? (
          <>
            <div className="abl-place-name app-ellipsis" title={[m.site, m.library, m.path].filter(Boolean).join(" › ")}>
              {[m.site, m.library].filter(Boolean).join(" › ")}
            </div>
            <div className="abl-place-path app-ellipsis">{m.path ? m.path.split("/").join(" › ") : m.kind === "onedrive" ? "OneDrive" : "SharePoint"}</div>
            <div className="abl-place-foot">
              <Ton ton={ONLINE_TON[m.zustand]} icon={ONLINE_ICON[m.zustand]}>
                {t(`abl.online.${m.zustand}`)}
                {m.zustand === "throttled" && m.bis && m.bis > Date.now() ? ` · ${t("abl.until", { when: uhr(m.bis) })}` : ""}
                {m.zustand === "blocked" && m.code ? ` · ${m.code.split(" ")[0]}` : ""}
                {m.zustand === "missing" && m.geloescht ? ` · ${t("abl.online.deleted")}` : ""}
                {m.zustand === "missing" && m.seit ? ` · ${t("abl.since", { when: wann(m.seit) })}` : ""}
              </Ton>
              <IconBtn small className="abl-link" label={t("abl.do.browser")} icon={<ExternalLink size={14} />} onClick={() => void ausfuehren(a, "browser")} />
            </div>
          </>
        ) : (
          <div className="abl-place-path">—</div>
        )}
      </div>
      {l && (
        <div className={`abl-place${!liestOnline ? " is-read" : ""}`} data-ort="pc">
          <div className="abl-place-head">
            <Monitor size={14} aria-hidden />
            <span>{t("abl.where.pc")}</span>
            {!liestOnline && <span className="abl-reads">{t("abl.readsHere")}</span>}
          </div>
          <div className={`abl-place-name abl-mono${l.pfad ? "" : " is-none"}`} title={l.pfad}>
            {l.pfad ?? t("abl.noPath")}
          </div>
          <div className="abl-place-path app-ellipsis">
            {l.zustand === "otherAccount" && l.konto ? t("abl.account", { account: l.konto }) : l.zustand === "mismatch" && l.bildetAb ? t("abl.mapsTo", { where: l.bildetAb }) : (l.zustand === "missing" || l.zustand === "notSynced") && l.seit ? t("abl.since", { when: wann(l.seit) }) : l.pfad && l.zustand !== "notSynced" ? zuordnungText(l) : " "}
          </div>
          <div className="abl-place-foot">
            <Ton ton={LOKAL_TON[l.zustand]} icon={LOKAL_ICON[l.zustand]}>
              {l.grund ? grundLabel(l.grund) : t(`abl.lokal.${l.zustand}`)}
            </Ton>
            {zeigbar(a) && <IconBtn small className="abl-link" label={t("abl.do.explorer")} icon={<FolderOpen size={14} />} onClick={() => void imExplorer(l.pfad!)} />}
          </div>
        </div>
      )}
    </div>
  );
}

/** „Liest Lokal | Online“, gelesen um, Abweichung; rechts die Aktionen der Ablage */
export function Liest({ a, env, children }: { a: AblageZustand; env: Umgebung; children?: ReactNode }) {
  const x = aktionen(a, env);
  const umschaltbar = env.lokal && !!a.m365 && lokalLesbar(a.lokal?.zustand) && !a.liest.fix;
  const v = a.vergleich;
  return (
    <div className="abl-reads-row">
      <span className="abl-reads-label">{a.liest.fix ? t("ueb.liestJeOrdner") : t("ueb.liest")}</span>
      {umschaltbar ? (
        <Segments
          label={t("abl.reads")}
          value={a.liest.weg}
          onChange={(w) => void ausfuehren(a, w === "online" ? "online" : "lokal")}
          options={[
            { value: "local", label: t("abl.weg.local") },
            { value: "online", label: t("abl.weg.online") },
          ]}
        />
      ) : (
        !a.liest.fix && <span className="abl-weg">{t(`abl.weg.${a.liest.weg}`)}</span>
      )}
      {a.liest.zuletzt && <span className="abl-meta">{t("abl.readAt", { when: uhr(a.liest.zuletzt) })}</span>}
      {v && env.lokal && (
        <span className={`abl-diff${x.lage === "lokalUngleich" ? " is-on" : ""}`} data-vergleich>
          <ArrowLeftRight size={12} aria-hidden />
          {vergleichText(v)}
          <span className="abl-meta">{uhr(v.at)}</span>
        </span>
      )}
      <span className="abl-actions">{children}</span>
    </div>
  );
}

/** Aufgeklappte Ablage: zwei Orte, Leseweg, Aktionen (die empfohlene hervorgehoben) */
export function AblageDetail({ a, env }: { a: AblageZustand; env: Umgebung }) {
  const x = aktionen(a, env);
  const knoepfe = x.liste.filter((id) => id !== "online" && id !== "lokal");
  const empfohlenImUmschalter = x.empfohlen === "online" || x.empfohlen === "lokal";
  return (
    <div className="abl-detail" data-detail={a.id}>
      <Orte a={a} env={env} />
      <Liest a={a} env={env}>
        {empfohlenImUmschalter && <AktionKnopf a={a} id={x.empfohlen!} primary />}
        {knoepfe.map((id) => (
          <AktionKnopf key={id} a={a} id={id} primary={x.empfohlen === id} />
        ))}
      </Liest>
    </div>
  );
}

/** Zeile eines Projektordners: Zustand, Name, Pfad, Leseweg, empfohlene Aktion, Menü */
export function ProjektZeile({ a, env, ziel }: { a: AblageZustand; env: Umgebung; ziel: string | null }) {
  const x = aktionen(a, env);
  const I = LAGE_ICON[x.lage];
  const detail = lageDetail(a, x.lage);
  return (
    <li className={`abl-row${istProblem(x.lage) ? " is-problem" : ""}${ziel === a.id ? " is-target" : ""}`} data-ablage={a.id} data-lage={x.lage}>
      <span className={`abl-state is-${LAGE_TON[x.lage]}`} aria-label={t(`abl.lage.${x.lage}`)} data-tip={t(`abl.lage.${x.lage}`)}>
        <I size={14} aria-hidden />
      </span>
      <span className="abl-row-name app-ellipsis">{a.name}</span>
      <span className="abl-row-where app-ellipsis">
        {istProblem(x.lage) ? (
          <span className={`abl-row-lage is-${LAGE_TON[x.lage]}`}>
            {t(`abl.lage.${x.lage}`)}
            {detail ? ` · ${detail}` : ""}
          </span>
        ) : (
          <span className="abl-mono">{(env.lokal && a.lokal?.pfad) || (a.m365?.path ? a.m365.path.split("/").join(" › ") : "")}</span>
        )}
      </span>
      <span className={`abl-weg is-small${a.liest.weg === "online" ? " is-online" : ""}`}>{t(`abl.weg.${a.liest.weg}`)}</span>
      <span className="abl-row-do">
        {x.empfohlen && <AktionKnopf a={a} id={x.empfohlen} primary />}
        <MenuButton label={t("abl.more")} entries={() => menuEintraege(a, x, x.empfohlen ? [x.empfohlen] : [])}>
          <Ellipsis size={16} />
        </MenuButton>
      </span>
    </li>
  );
}

const ZEILEN_MAX = 60;

/** Zahlen der Projektordner für Zeile und Mischbalken: lokal gelesen, online, fehlt (bzw. sonst ein Problem) */
export function projektZahlen(projekte: readonly AblageZustand[], env: Umgebung): { lokal: number; online: number; fehlt: number; probleme: number } {
  let lokal = 0;
  let online = 0;
  let fehlt = 0;
  let probleme = 0;
  for (const p of projekte) {
    const l = aktionen(p, env).lage;
    if (l === "ordnerFehlt") fehlt += 1;
    else if (istProblem(l)) probleme += 1;
    else if (p.liest.weg === "local") lokal += 1;
    else online += 1;
  }
  return { lokal, online, fehlt, probleme };
}

/** Aufgeklappte Projektordner: Problemzeilen mit Knopf, Zahlen, „Alle n zeigen“ mit Suche */
export function ProjektordnerDetail({ projekte, env, ziel }: { projekte: AblageZustand[]; env: Umgebung; ziel: string | null }) {
  const z = useMemo(() => zusammenfassen(projekte, env), [projekte, env]);
  const zahlen = useMemo(() => projektZahlen(projekte, env), [projekte, env]);
  const zielIstProblem = z.probleme.some((p) => p.ablage.id === ziel);
  const [alle, setAlle] = useState(!!ziel && projekte.some((p) => p.id === ziel) && !zielIstProblem);
  const [suche, setSuche] = useState("");
  const q = suche.trim().toLowerCase();
  const gezeigt = alle ? projekte.filter((p) => !q || p.name.toLowerCase().includes(q) || p.id === ziel).sort((p, r) => p.name.localeCompare(r.name, "de", { numeric: true })) : [];
  const zielZuerst = (list: AblageZustand[]) => (ziel ? [...list.filter((p) => p.id === ziel), ...list.filter((p) => p.id !== ziel)] : list);
  const teile = [
    env.lokal ? t("ueb.n.lokal", { n: fmtNumber(zahlen.lokal) }) : "",
    t("ueb.n.online", { n: fmtNumber(zahlen.online) }),
    zahlen.fehlt ? t("ueb.n.fehlt", { n: fmtNumber(zahlen.fehlt) }) : "",
    zahlen.probleme ? t("ueb.n.probleme", { n: fmtNumber(zahlen.probleme) }) : "",
  ].filter(Boolean);
  return (
    <div className="abl-detail is-projects" data-detail="projects">
      {z.probleme.length > 0 && !alle && (
        <ul className="abl-rows">
          {z.probleme.slice(0, ZEILEN_MAX).map((p) => (
            <ProjektZeile key={p.ablage.id} a={p.ablage} env={env} ziel={ziel} />
          ))}
        </ul>
      )}
      {alle && (
        <>
          <label className="abl-search">
            <Search size={14} aria-hidden />
            <input type="search" value={suche} placeholder={t("abl.filter")} aria-label={t("abl.filter")} onChange={(e) => setSuche(e.target.value)} />
          </label>
          <ul className="abl-rows">
            {zielZuerst(gezeigt)
              .slice(0, q ? 200 : ZEILEN_MAX * 4)
              .map((p) => (
                <ProjektZeile key={p.id} a={p} env={env} ziel={ziel} />
              ))}
          </ul>
        </>
      )}
      <div className="abl-reads-row">
        <span className="abl-meta" data-projekt-zahlen>
          {teile.join(" · ")}
        </span>
        <span className="abl-actions">
          <Btn onClick={() => setAlle(!alle)}>{alle ? t("abl.showLess") : t("abl.showAll", { count: projekte.length })}</Btn>
        </span>
      </div>
    </div>
  );
}
