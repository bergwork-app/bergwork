// „Überblick“ (Kontomenü, #343, Entwurf und Konzept #342: interne Notiz monitor-konzept-342). Ersetzt
// „Microsoft 365“ (#329) und „Ablagen“ (#335): oben ein Satz mit Ampel aus allen Bereichen und drei Bereichs-Chips,
// „Zu beheben“ nur mit Knopf, dann Ablagen (Zeile je Ablage, die zwei Orte auf Klick), Microsoft 365 (Dienste mit
// 24-h-Linie, Anfragen und Struktur im Fachblatt), Team (Personen × Ablagen), Verlauf und „Von Bergwork angelegt“.
// Desktop-first; am Handy Kopf, Zu beheben, Microsoft 365 ohne Linien und Team als Liste. Nachgeladen, nicht im
// Startpfad. Keine eigene Graph-Anfrage: alles aus Store, Hinweisen, Anfrage-Rekorder und Geräteberichten.

import { Fragment, useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore, type ReactNode } from "react";
import { nachladen } from "../../ui/nachladen";
import { createPortal } from "react-dom";
import type { DialogProps } from "../registry";
import { grundLabel } from "../ablagen/grund";
import { hauptablagePruefen } from "../../platform/filesync";
import { Avatar, Btn, Dialog, IconBtn, useMobile } from "../../ui/primitives";
import { getMode, getState, useStateOf } from "../../store/store";
import { fmtNumber } from "../../i18n/format";
import { t } from "../../i18n";
import "../../i18n/ablagen";
import "../../i18n/m365";
import "../../i18n/ueberblick";
import { isNative, platform } from "../../platform";
import { useHinweise } from "../../platform/hinweise";
import { openAppLink } from "../../platform/external-link";
import { teamsChatWith } from "../../domain/m365";
import { myAad } from "../../domain/personen";
import { currentAppVersion } from "../../domain/doc-format";
import { anfragenStand, fehlerQuellen, letzteAnfragen, onAnfragen, zaehler } from "../../graph/anfragen";
import { allAutomations } from "../../domain/automations";
import { openDialog } from "../../store/ui";
import { strukturInput } from "../m365/sammeln";
import { struktur } from "../m365/struktur";
import type { Reiter } from "../m365/Fachblatt";
import { ablagen, aktionen as tun, diesesGeraet, geraetAbo, MAIN_ID } from "../ablagen/quelle";
import { aktionen, istProblem, type Umgebung } from "../ablagen/modell";
import type { AblageZustand } from "../ablagen/schnittstelle";
import { OrdnerPruefung } from "../ablagen/OrdnerPruefung";
import { AblageDetail, AKTION_ICON, aktionText, ART_ICON, ausfuehren, imExplorer, LAGE_ICON, ProjektordnerDetail, ProjektZeile, projektZahlen } from "../ablagen/teile";
import { dienste as dienstListe, kopf as kopfVon, summen, wann, type Abschnitt, type Dienst, type DienstId, type Knopf, type Problem, type Stufe } from "./modell";
import { eigeneAblagen, teamStand, teamZeilen, type TeamGeraet, type TeamPerson, type Zelle } from "./team";
import { berichteAbo } from "./team-quelle";
import { canManageCompany } from "../../domain/onboarding";
import { DATEN_NAME } from "../../graph/datenbibliothek";
import type { DatenbibliothekStand } from "../../graph/sync";
import { verlauf, type Ereignis } from "./verlauf";
import {
  Calendar,
  ChevronRight,
  CircleAlert,
  CircleCheck,
  Cloud,
  CloudUpload,
  ExternalLink,
  Folder,
  FolderOpen,
  FolderPlus,
  FolderX,
  GitMerge,
  Hourglass,
  KeyRound,
  Library,
  Mail,
  MessageSquare,
  Monitor,
  NotebookPen,
  RefreshCw,
  Smartphone,
  SquareKanban,
  TriangleAlert,
  UserX,
  Users,
  Check,
} from "../../ui/icons";
import "./ueberblick.css";

// i18n-ignore (Kennung des Abschnitts, kein Anzeigetext)
const ANGELEGT = "angelegt";

const Fachblatt = nachladen("fachblatt", () => import("../m365/Fachblatt"));

type Icon = typeof Folder;

// ---------------------------------------------------------------- Takt

/** Uhr in halben Minuten (Drosselung läuft ab, „seit“ wandert) */
function useTakt(): number {
  return useSyncExternalStore(
    (cb) => {
      const id = setInterval(cb, 30_000);
      return () => clearInterval(id);
    },
    () => Math.floor(Date.now() / 30_000),
  );
}

/** Anfrage-Stand, höchstens einmal je Sekunde neu (der Abgleich feuert hunderte Anfragen) */
function useAnfragenTakt(): number {
  const [n, setN] = useState(anfragenStand());
  useEffect(() => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const off = onAnfragen(() => {
      timer ??= setTimeout(() => {
        timer = undefined;
        setN(anfragenStand());
      }, 1000);
    });
    return () => {
      off();
      clearTimeout(timer);
    };
  }, []);
  return n;
}

// ---------------------------------------------------------------- Bausteine

const STUFE_ICON: Record<Stufe, Icon> = { ok: Check, hinweis: TriangleAlert, fehler: TriangleAlert };
const DIENST_ICON: Record<DienstId, Icon> = { mail: Mail, calendar: Calendar, teams: Users, planner: SquareKanban, onenote: NotebookPen, files: Folder };
const dot = (s: Stufe | "off" | "warn" | "bad") => (s === "fehler" || s === "bad" ? "is-bad" : s === "hinweis" || s === "warn" ? "is-warn" : s === "off" ? "is-off" : "is-ok");

function problemIcon(p: Problem): Icon {
  if (p.lage === "dienst") return CircleAlert;
  if (p.lage === "konflikte") return GitMerge;
  if (p.abschnitt === "team") return p.lage === "anderesKonto" ? KeyRound : p.lage === "ordnerFehlt" ? FolderX : p.lage === "ausweich" ? CloudUpload : TriangleAlert;
  return LAGE_ICON[p.lage as keyof typeof LAGE_ICON] ?? TriangleAlert;
}

function KnopfBtn({ k }: { k: Knopf }) {
  if (k.art === "nachricht")
    return (
      <Btn variant="primary" icon={<MessageSquare size={14} />} onClick={() => void openAppLink(teamsChatWith([k.email]))}>
        {t("ueb.nachricht", { name: k.vorname })}
      </Btn>
    );
  const I = AKTION_ICON[k.id];
  return (
    <Btn variant="primary" icon={<I size={14} />} onClick={() => ausfuehren(k.ablage, k.id)}>
      {aktionText(k.id)}
    </Btn>
  );
}

function Abschnittskopf({ titel, n, children }: { titel: string; n?: ReactNode; children?: ReactNode }) {
  return (
    <div className="ueb-sec-h">
      <h3>{titel}</h3>
      {n !== undefined && <span className="ueb-n">{n}</span>}
      <span className="ueb-sp" />
      {children}
    </div>
  );
}

// ---------------------------------------------------------------- Ablagen

/** Weg Microsoft 365 ↔ dieser PC: zwei Knoten, der gelesene blau, ein fehlender PC-Ordner gestrichelt */
function Weg({ a, env }: { a: AblageZustand; env: Umgebung }) {
  if (!a.m365 && !a.lokal) return null;
  const l = env.lokal ? a.lokal : null;
  const pc = !l || l.zustand === "notSynced" ? "none" : l.zustand === "missing" || l.zustand === "shortcut" ? "warn" : l.zustand === "otherAccount" || l.zustand === "mismatch" ? "bad" : "ok";
  const online = a.liest.weg === "online";
  return (
    <>
      <span className="ueb-route" aria-hidden>
        {a.m365 && (
          <span className={`ueb-nd${online ? " is-read" : ""}${a.m365.zustand === "blocked" ? " is-bad" : a.m365.zustand === "throttled" ? " is-warn" : ""}`}>
            <Cloud size={14} />
          </span>
        )}
        {a.m365 && env.lokal && <span className={`ueb-ln${pc === "none" ? " is-cut" : ""}`} />}
        {env.lokal && (
          <span className={`ueb-nd${!online && pc !== "none" ? " is-read" : ""}${pc === "none" ? " is-none" : pc === "warn" ? " is-warn" : pc === "bad" ? " is-bad" : ""}`}>
            <Monitor size={14} />
          </span>
        )}
      </span>
      <span className="ueb-reads">{online ? t("ueb.liestOnline") : t("ueb.liestLokal")}</span>
    </>
  );
}

function Zustand({ ton, icon: I, text }: { ton: "ok" | "warn" | "bad" | "info"; icon?: Icon; text: string }) {
  if (ton === "ok")
    return (
      <span className="ueb-state is-ok">
        {text}
        <CircleCheck size={15} aria-hidden />
      </span>
    );
  const J = I ?? CircleAlert;
  return (
    <span className={`ueb-state is-${ton}`}>
      <J size={15} aria-hidden />
      <span className="app-ellipsis">{text}</span>
    </span>
  );
}

function ablageZustandAnzeige(a: AblageZustand, env: Umgebung): ReactNode {
  const x = aktionen(a, env);
  if (!istProblem(x.lage)) return <Zustand ton="ok" text={t("ueb.aktuell")} />;
  const ton = x.lage === "falscherOrt" || x.lage === "anderesKonto" || x.lage === "nichtLesbar" ? "bad" : "warn";
  return <Zustand ton={ton} icon={LAGE_ICON[x.lage]} text={x.lage === "ordnerFehlt" && a.lokal?.grund ? grundLabel(a.lokal.grund) : t(`abl.lage.${x.lage}`)} />;
}

function Zeile({ id, offen, toggle, ziel, icon: I, titel, sub, mitte, zustand, lage, children }: { id: string; offen: boolean; toggle: (id: string) => void; ziel: string | null; icon: Icon; titel: string; sub?: string; mitte?: ReactNode; zustand: ReactNode; lage?: string; children?: ReactNode }) {
  return (
    <div className={`ueb-item${offen ? " is-open" : ""}${ziel === id ? " is-target" : ""}`} data-ablage={id} data-lage={lage}>
      <button type="button" className="ueb-row is-click" aria-expanded={offen} onClick={() => toggle(id)}>
        <span className="ueb-ic">
          <I size={16} aria-hidden />
        </span>
        <span className="ueb-main">
          <span className="ueb-t">{titel}</span>
          {sub && <span className="ueb-s">{sub}</span>}
        </span>
        <span className="ueb-end">
          {mitte && <span className="ueb-mid">{mitte}</span>}
          <span className="ueb-zustand">{zustand}</span>
          <ChevronRight size={16} className="ueb-chev" aria-hidden />
        </span>
      </button>
      {offen && children}
    </div>
  );
}

function ablageSub(a: AblageZustand): string {
  if (a.art === "main") return a.name;
  const m = a.m365;
  return (m ? [m.site, m.library, m.path.split("/").join(" › ")].filter(Boolean).join(" › ") : "") || a.name;
}

/** Websiteinhalte der Site („Neu › Dokumentbibliothek“, graph/datenbibliothek-pflege.ts) */
const websiteinhalte = (siteUrl: string) => `${siteUrl.replace(/\/+$/, "")}/_layouts/15/viewlsts.aspx`;
const syncNow = () => import("../../graph/boot").then((m) => m.graphSync());

/** Sites.Manage.All fehlt (Büro mit älterer Freigabe): der eine Zustimmungslink für die ganze Liste */
async function datenErlauben() {
  const [{ authConfig }, { adminConsentUrl }] = await Promise.all([import("../onboarding/firstrun/shared"), import("../../domain/access")]);
  const cfg = await authConfig();
  if (!cfg?.clientId) return;
  openAppLink(adminConsentUrl({ clientId: cfg.clientId, tenant: getState().graph?.account?.tenantId ?? cfg.tenantId, authorityHost: cfg.authorityHost }));
}

/**
 * Datenbibliothek „berg:work-Daten“ (#344, aus der früheren Ansicht „Ablagen“ übernommen): da bzw. fehlt. Mit
 * Sites.Manage.All legt berg:work sie selbst an. Fehlt die Zustimmung, sehen Verwalter „Anlegen erlauben“ und als
 * Rückgriff „In SharePoint öffnen“; danach prüft berg:work von selbst (alle 20 s, 10 min lang, solange offen).
 */
function DatenZeile({ offen, toggle, ziel }: { offen: boolean; toggle: (id: string) => void; ziel: string | null }) {
  const [stand, setStand] = useState<DatenbibliothekStand | null>(null);
  const [warte, setWarte] = useState(false);
  const [erlaubt, setErlaubt] = useState(false);
  const st = useStateOf((x) => [x.people, x.me, x.setup]);
  const verwalter = canManageCompany(st.people.find((p) => p.id === st.me), st);
  useEffect(() => {
    let aus: (() => void) | undefined;
    let tot = false;
    void syncNow().then((g) => {
      if (tot || !g?.datenbibliothek) return;
      setStand(g.datenbibliothek());
      setErlaubt(!!g.status().capabilities?.dataLibraryCreate);
      aus = g.datenbibliothekAbo?.(() => {
        setStand(g.datenbibliothek!());
        setErlaubt(!!g.status().capabilities?.dataLibraryCreate);
      });
    });
    return () => {
      tot = true;
      aus?.();
    };
  }, []);
  useEffect(() => {
    if (!warte) return;
    let n = 0;
    const id = setInterval(() => {
      n += 1;
      void syncNow()
        .then((g) => g?.pruefeDatenbibliothek?.())
        .then((x) => {
          if (x) setStand(x);
          if (x?.art === "da" || n >= 30) setWarte(false);
        });
    }, 20_000);
    return () => clearInterval(id);
  }, [warte]);
  if (!stand) return null;
  const da = stand.art === "da";
  const fehlt = stand.art === "fehlt";
  const zustand = da ? <Zustand ton="ok" text={t("abl.daten.da")} /> : <Zustand ton={fehlt ? "warn" : "info"} icon={warte ? Hourglass : fehlt ? TriangleAlert : Cloud} text={warte ? t("abl.daten.pruefen") : fehlt ? (verwalter ? t("abl.daten.anlegen", { name: DATEN_NAME }) : t("abl.daten.fehlt")) : t("abl.daten.unbekannt")} />;
  return (
    <Zeile id="datenbibliothek" offen={offen} toggle={toggle} ziel={ziel} icon={Library} titel={DATEN_NAME} zustand={zustand} lage={stand.art}>
      {fehlt && verwalter && stand.siteUrl ? (
        <div className="abl-detail">
          <div className="abl-actions">
            {!erlaubt && (
              <Btn
                variant="primary"
                icon={<CircleCheck size={14} />}
                onClick={() => {
                  void datenErlauben();
                  setWarte(true);
                }}
              >
                {t("abl.daten.erlauben")}
              </Btn>
            )}
            <Btn
              variant={erlaubt ? "primary" : "default"}
              icon={<ExternalLink size={14} />}
              onClick={() => {
                openAppLink(websiteinhalte(stand.siteUrl!));
                setWarte(true);
              }}
            >
              {t("abl.daten.oeffnen")}
            </Btn>
            <Btn icon={<RefreshCw size={14} />} onClick={() => void syncNow().then((g) => g?.pruefeDatenbibliothek?.()).then((x) => x && setStand(x))}>
              {t("abl.daten.erneut")}
            </Btn>
          </div>
        </div>
      ) : null}
    </Zeile>
  );
}

function Ablagen({ data, env, offen, toggle, ziel }: { data: ReturnType<typeof ablagen>; env: Umgebung; offen: Set<string>; toggle: (id: string) => void; ziel: string | null }) {
  const zahlen = useMemo(() => projektZahlen(data.projekte, env), [data.projekte, env]);
  const reihe = (a: AblageZustand) => (
    <Zeile key={a.id} id={a.id} offen={offen.has(a.id)} toggle={toggle} ziel={ziel} icon={ART_ICON[a.art]} titel={t(`abl.art.${a.art}`)} sub={ablageSub(a)} mitte={<Weg a={a} env={env} />} zustand={ablageZustandAnzeige(a, env)} lage={aktionen(a, env).lage}>
      <AblageDetail a={a} env={env} />
    </Zeile>
  );
  const n = data.projekte.length;
  const proj = n > 0 && (
    <Zeile
      key="projects"
      id="projects"
      offen={offen.has("projects")}
      toggle={toggle}
      ziel={ziel === "projects" ? "projects" : null}
      icon={Folder}
      titel={t("abl.projects")}
      sub={t("ueb.ordner", { count: n })}
      mitte={
        <>
          <span className="ueb-mix" aria-hidden>
            {zahlen.lokal > 0 && <span className="is-ok" style={{ flex: zahlen.lokal }} />}
            {zahlen.online > 0 && <span className="is-info" style={{ flex: zahlen.online }} />}
            {zahlen.fehlt + zahlen.probleme > 0 && <span className="is-warn" style={{ flex: Math.max(zahlen.fehlt + zahlen.probleme, n / 40) }} />}
          </span>
          <span className="ueb-reads">{t("ueb.jeOrdner")}</span>
        </>
      }
      zustand={zahlen.fehlt && !zahlen.probleme ? <Zustand ton="warn" text={t("ueb.chip.fehlt", { count: zahlen.fehlt })} /> : zahlen.fehlt + zahlen.probleme ? <Zustand ton="warn" text={t("ueb.chip.zuBeheben", { count: zahlen.fehlt + zahlen.probleme })} /> : <Zustand ton="ok" text={t("ueb.aktuell")} />}
    >
      <ProjektordnerDetail projekte={data.projekte} env={env} ziel={ziel} />
    </Zeile>
  );
  const linkedProb = data.verknuepft.filter((a) => istProblem(aktionen(a, env).lage)).length;
  return (
    <div className="ueb-grp">
      {data.main && reihe(data.main)}
      <DatenZeile offen={offen.has("datenbibliothek")} toggle={toggle} ziel={ziel} />
      {proj}
      {data.weitere.map(reihe)}
      {data.verknuepft.length > 0 && (
        <Zeile id="linked" offen={offen.has("linked")} toggle={toggle} ziel={null} icon={FolderOpen} titel={t("abl.linked")} sub={fmtNumber(data.verknuepft.length)} zustand={linkedProb ? <Zustand ton="warn" text={t("ueb.chip.zuBeheben", { count: linkedProb })} /> : <Zustand ton="ok" text={t("ueb.aktuell")} />}>
          <div className="abl-detail">
            <ul className="abl-rows">
              {data.verknuepft.map((a) => (
                <ProjektZeile key={a.id} a={a} env={env} ziel={ziel} />
              ))}
            </ul>
          </div>
        </Zeile>
      )}
    </div>
  );
}

// ---------------------------------------------------------------- Microsoft 365

function Linie({ stunden, max }: { stunden: Dienst["stunden"]; max: number }) {
  return (
    <span className="ueb-spark" aria-hidden>
      {stunden.map((b, i) => {
        const n = b.ok + b.thr + b.err;
        return <i key={i} className={b.err ? "is-bad" : b.thr ? "is-warn" : ""} style={{ height: n ? `${Math.max(2, Math.round((n / max) * 18))}px` : "1px" }} />;
      })}
    </span>
  );
}

function dienstSub(d: Dienst): string {
  switch (d.id) {
    case "mail":
      return t("ueb.sub.mail", { count: d.zahl.n });
    case "calendar":
      return t("ueb.sub.calendar", { count: d.zahl.n });
    case "teams":
      return d.zahl.n ? t("ueb.sub.teams", { count: d.zahl.kanaele ?? 0 }) : "";
    case "planner":
      return t("ueb.sub.planner", { count: d.zahl.n });
    case "onenote":
      return t("ueb.sub.onenote", { count: d.zahl.n });
    case "files":
      return t("ueb.sub.files", { count: d.zahl.n });
  }
}

function Dienste({ list, mobile, oeffne }: { list: Dienst[]; mobile: boolean; oeffne: (r: Reiter) => void }) {
  const zs = useMemo(() => summen(zaehler()), [list]);
  const max = Math.max(1, ...list.flatMap((d) => d.stunden.map((b) => b.ok + b.thr + b.err)));
  return (
    <div className="ueb-grp">
      {list.map((dienst) => {
        const d = dienst;
        const I = DIENST_ICON[d.id];
        const zustand =
          d.zustand === "blocked" ? (
            <Zustand ton="bad" text={t("abl.online.blocked")} />
          ) : d.zustand === "throttled" ? (
            <Zustand ton="warn" icon={Hourglass} text={d.bis ? t("ueb.gedrosseltBis", { time: wann(d.bis, Date.now()) }) : t("abl.online.throttled")} />
          ) : d.fehlerStunde ? (
            <Zustand ton="warn" text={t("ueb.chip.fehler", { count: d.fehlerStunde })} />
          ) : d.zustand === "off" ? (
            <span className="ueb-state is-off">{t("abl.online.off")}</span>
          ) : (
            <span className="ueb-state is-ok" aria-label={t("abl.online.ok")}>
              <CircleCheck size={15} aria-hidden />
            </span>
          );
        return (
          <div key={d.id} className="ueb-row is-svc" data-dienst={d.id} data-zustand={d.zustand}>
            <span className="ueb-ic">
              <I size={15} aria-hidden />
            </span>
            <span className="ueb-main is-inline">
              <span className="ueb-t">{t(`ueb.dienst.${d.id}`)}</span>
              <span className="ueb-s">{dienstSub(dienst)}</span>
            </span>
            <span className="ueb-end">
              {!mobile && d.zustand === "ok" && !d.fehlerStunde && <Linie stunden={d.stunden} max={max} />}
              {zustand}
            </span>
          </div>
        );
      })}
      <div className="ueb-foot">
        <span>
          <b>{fmtNumber(zs.d)}</b> {t("ueb.anfragen24")}
        </span>
        {zs.thr > 0 ? (
          <span>
            <b className="is-warn">{fmtNumber(zs.thr)}</b> {t("ueb.gedrosselt")}
          </span>
        ) : (
          <span>
            <b className={zs.err ? "is-bad" : ""}>{fmtNumber(zs.err)}</b> {t("ueb.fehler")}
          </span>
        )}
        <span className="ueb-sp" />
        <Btn variant="ghost" className="ueb-sm" onClick={() => oeffne("anfragen")}>
          {t("m365.requests")}
          <ChevronRight size={14} aria-hidden />
        </Btn>
      </div>
    </div>
  );
}

// ---------------------------------------------------------------- Team

const ZELL_ICON = { ok: CircleCheck, warn: CircleAlert, bad: CircleAlert, none: null } as const;

function ZelleAnzeige({ z }: { z: Zelle | undefined }) {
  if (!z || z.ton === "none") return <span className="ueb-cell is-none">–</span>;
  const I = ZELL_ICON[z.ton];
  return (
    <span className={`ueb-cell is-${z.ton}`}>
      {I && <I size={15} aria-hidden />}
      {t(`ueb.z.${z.text}`, { n: fmtNumber(z.n ?? 0) })}
    </span>
  );
}

const geraetIcon = (g: TeamGeraet): Icon => (g.plattform === "ios" || g.plattform === "android" ? Smartphone : Monitor);

function Abgeglichen({ g, now }: { g: TeamGeraet; now: number }) {
  return <span className={g.veraltet ? "ueb-stale" : ""}>{g.seen ? wann(g.seen, now) : "—"}</span>;
}

function TeamDetail({ p, now }: { p: TeamPerson; now: number }) {
  const g = p.problem?.geraet ?? p.geraete[0]!;
  const konflikte = p.geraete.flatMap((x) => x.konflikte);
  return (
    <div className="ueb-conf">
      {konflikte.map((k, i) => (
        <div key={i} className="ueb-conf-c">
          <GitMerge size={15} aria-hidden />
          <span className="ueb-main">
            <span className="ueb-t">{[k.datei, k.ablage].filter(Boolean).join(" · ")}</span>
            {k.staende?.length ? <span className="ueb-s">{k.staende.map((s) => `${s.name} ${wann(Date.parse(s.at), now)}`).join(" · ")}</span> : null}
          </span>
        </div>
      ))}
      <div className="ueb-conf-acts">
        <span className="ueb-lbl">{g.konto ? t("ueb.team.konto", { geraet: g.name, konto: g.konto }) : p.problem && p.problem.lage !== "konflikte" ? t(`abl.lage.${p.problem.lage}`) : ""}</span>
        <span className="ueb-sp" />
        {p.email && (
          <Btn variant="primary" icon={<MessageSquare size={14} />} onClick={() => void openAppLink(teamsChatWith([p.email!]))}>
            {t("ueb.nachricht", { name: p.name.split(/\s+/)[0] ?? p.name })}
          </Btn>
        )}
      </div>
    </div>
  );
}

function Team({ list, offen, toggle, ziel, mobile, now }: { list: TeamPerson[]; offen: Set<string>; toggle: (id: string) => void; ziel: string | null; mobile: boolean; now: number }) {
  const mitFirma = list.some((p) => p.geraete.some((g) => g.zellen.company));
  if (mobile)
    return (
      <div className="ueb-grp">
        {list.map((p) => {
          const g = p.geraete[0]!;
          return (
            <div key={p.id} className="ueb-row" data-person={p.id}>
              <Avatar person={{ name: p.name }} size={28} title={false} />
              <span className="ueb-main">
                <span className="ueb-t">
                  {p.name}
                  {p.ich && <span className="ueb-me">{t("ueb.ich")}</span>}
                </span>
                <span className="ueb-s">{p.problem ? (p.problem.lage === "konflikte" ? t("ueb.team.konflikte", { count: p.problem.konflikte }) : t(`abl.lage.${p.problem.lage}`)) : g.name}</span>
              </span>
              <span className="ueb-end">
                {p.problem ? <CircleAlert size={15} className={p.problem.lage === "anderesKonto" || p.problem.lage === "falscherOrt" ? "is-bad" : "is-warn"} aria-hidden /> : <CircleCheck size={15} className="is-ok" aria-hidden />}
                <Abgeglichen g={g} now={now} />
              </span>
            </div>
          );
        })}
      </div>
    );
  const spalten = mitFirma ? 7 : 6;
  return (
    <div className="ueb-grp">
      <table className="ueb-matrix">
        <thead>
          <tr>
            <th>{t("ueb.team.person")}</th>
            <th className="ueb-wide">{t("ueb.team.version")}</th>
            <th>{t("abl.art.main")}</th>
            <th>{t("abl.projects")}</th>
            {mitFirma && <th>{t("ueb.team.firma")}</th>}
            <th>{t("ueb.team.konflikteSpalte")}</th>
            <th className="is-r">{t("ueb.team.abgeglichen")}</th>
          </tr>
        </thead>
        <tbody>
          {list.map((p) => {
            const [g, ...weitere] = p.geraete;
            if (!g) return null;
            const klickbar = !!p.problem || p.konflikte > 0;
            const auf = klickbar && offen.has(`person:${p.id}`);
            return (
              <Fragment key={p.id}>
                <tr className={`${klickbar ? "is-click" : ""}${ziel === `person:${p.id}` ? " is-target" : ""}`} data-person={p.id} aria-expanded={klickbar ? auf : undefined} onClick={klickbar ? () => toggle(`person:${p.id}`) : undefined}>
                  <td>
                    <span className="ueb-who">
                      <Avatar person={{ name: p.name }} size={28} title={false} />
                      <span>
                        <span className="ueb-t">
                          {p.name}
                          {p.ich && <span className="ueb-me">{t("ueb.ich")}</span>}
                        </span>
                        <span className="ueb-s">{g.name}</span>
                      </span>
                    </span>
                  </td>
                  <td className={`ueb-wide ueb-ver${g.alt ? " is-old" : ""}`}>{g.app ?? "—"}</td>
                  <td>
                    <ZelleAnzeige z={g.zellen.main} />
                  </td>
                  <td>
                    <ZelleAnzeige z={g.zellen.project} />
                  </td>
                  {mitFirma && (
                    <td>
                      <ZelleAnzeige z={g.zellen.company} />
                    </td>
                  )}
                  <td>
                    {p.konflikte ? (
                      <span className="ueb-cell is-warn">
                        <GitMerge size={15} aria-hidden />
                        {fmtNumber(p.konflikte)}
                      </span>
                    ) : (
                      <span className="ueb-cell is-none">–</span>
                    )}
                  </td>
                  <td className="is-r">
                    <Abgeglichen g={g} now={now} />
                  </td>
                </tr>
                {weitere.map((w) => {
                  const I = geraetIcon(w);
                  return (
                    <tr key={w.geraet} className="is-sub" data-geraet={w.geraet}>
                      <td>
                        <span className="ueb-who is-sub">
                          <I size={15} aria-hidden />
                          {w.name}
                        </span>
                      </td>
                      <td className={`ueb-wide ueb-ver${w.alt ? " is-old" : ""}`}>{w.app ?? "—"}</td>
                      <td colSpan={spalten - 3} />
                      <td className="is-r">
                        <Abgeglichen g={w} now={now} />
                      </td>
                    </tr>
                  );
                })}
                {auf && (
                  <tr className="is-detail">
                    <td colSpan={spalten}>
                      <TeamDetail p={p} now={now} />
                    </td>
                  </tr>
                )}
              </Fragment>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}

// ---------------------------------------------------------------- Verlauf und Angelegt

const EREIGNIS_ICON: Record<Ereignis["art"], Icon> = { angelegt: FolderPlus, fehlt: FolderX, eingelesen: RefreshCw, drossel: Hourglass, team: UserX };

function Verlauf({ list, now }: { list: Ereignis[]; now: number }) {
  return (
    <div className="ueb-grp">
      <ul className="ueb-tl">
        {list.map((e) => {
          const I = e.art === "team" && e.ton === "bad" ? KeyRound : EREIGNIS_ICON[e.art];
          return (
            <li key={e.id} className={e.vorbei ? "is-past" : ""} data-ereignis={e.art}>
              <span className="ueb-time">{wann(e.at, now)}</span>
              <span className={`ueb-mk${e.ton ? ` is-${e.ton}` : ""}`}>
                <I size={14} aria-hidden />
              </span>
              <span className="ueb-txt">
                {e.teile.map((x, i) => (typeof x === "string" ? <Fragment key={i}>{x}</Fragment> : <b key={i}>{x.b}</b>))}
                {e.zusatz && <span> · {e.zusatz}</span>}
              </span>
            </li>
          );
        })}
      </ul>
    </div>
  );
}

function Angelegt({ env, stand, now }: { env: Umgebung; stand: string; now: number }) {
  const list = useMemo(() => tun.angelegt(), [stand]);
  const [alle, setAlle] = useState(false);
  if (!list.length) return null;
  return (
    <section className="ueb-sec" data-abschnitt={ANGELEGT} aria-label={t("abl.created")}>
      <Abschnittskopf titel={t("abl.created")} />
      <div className="ueb-grp">
        {list.slice(0, alle ? 30 : 4).map((o) => {
          const teile = o.name.split(" › ");
          const name = teile.at(-1) ?? o.name;
          const wo = teile.slice(0, -1).join(" › ");
          return (
            <div key={o.id} className="ueb-row is-made" data-angelegt={o.id}>
              <span className="ueb-ic">
                <FolderPlus size={15} aria-hidden />
              </span>
              <span className="ueb-main">
                <span className="ueb-t is-plain">{name}</span>
                {wo && <span className="ueb-s">{wo}</span>}
              </span>
              <span className="ueb-end">
                <span className="ueb-lbl">{wann(o.at, now)}</span>
                {env.lokal && o.pfad && <IconBtn small label={t("abl.do.explorer")} icon={<FolderOpen size={15} />} onClick={() => void imExplorer(o.pfad!)} />}
                {o.webUrl && <IconBtn small label={t("abl.do.browser")} icon={<ExternalLink size={15} />} onClick={() => void openAppLink(o.webUrl!)} />}
              </span>
            </div>
          );
        })}
        {list.length > 4 && (
          <button type="button" className="ueb-more" onClick={() => setAlle(!alle)}>
            {alle ? t("abl.showLess") : t("ueb.alleZeigen")}
          </button>
        )}
      </div>
    </section>
  );
}

// ---------------------------------------------------------------- Dialog

type Anfrage = { type: "ueberblick" | "ablagen" | "m365"; ablage?: string; abschnitt?: Abschnitt; fachblatt?: Reiter };

export default function UeberblickDialog({ request, onClose }: DialogProps<Anfrage>) {
  const s = useStateOf((x) => [x.fileRoots, x.projects, x.setup, x.personalSetup, x.templates, x.devices, x.graph, x.people, x.mailboxes, x.channels, x.notebooks, x.projectGroups, x.company]);
  const hinweise = useHinweise();
  const takt = useTakt();
  const anfragen = useAnfragenTakt();
  const leseweg = useSyncExternalStore(geraetAbo.subscribe, geraetAbo.stand);
  const berichte = useSyncExternalStore(berichteAbo.subscribe, berichteAbo.stand);
  const mobile = useMobile();
  const env = useMemo<Umgebung>(() => ({ lokal: !mobile && (isNative || !!platform.files || getMode() === "demo") }), [mobile]);
  const now = useMemo(() => Date.now(), [takt, hinweise, leseweg, anfragen, berichte]);
  const state = s ?? getState();
  const data = useMemo(() => ablagen(state, hinweise, now, env.lokal), [state, hinweise, now, env, leseweg]);
  const alle = useMemo(() => [...(data.main ? [data.main] : []), ...data.weitere, ...data.projekte, ...data.verknuepft], [data]);
  const mitAktionen = useMemo(() => alle.map((ablage) => ({ ablage, aktionen: aktionen(ablage, env) })), [alle, env]);
  const wurzel = useMemo(() => struktur(strukturInput(state, hinweise, now)), [state, hinweise, now]);
  const verbunden = getMode() !== "real" || !!state.graph?.account;
  const dienste = useMemo(() => dienstListe(wurzel, zaehler(now), now, verbunden, fehlerQuellen(now)), [wurzel, now, verbunden]);
  const automationen = useMemo(() => Object.fromEntries(allAutomations(state).map((e) => [e.def.id, e.def.manifest.name])), [state]);
  const team = useMemo(() => {
    const device = diesesGeraet(state);
    const app = platform.info.version || currentAppVersion();
    const ich = env.lokal ? { geraet: device.id, name: device.name || platform.info.hostName || "", plattform: platform.info.platform, ...(app ? { app } : {}), seen: wurzel.zuletzt ?? null, ablagen: eigeneAblagen(alle) } : null;
    const aad = myAad(state);
    return teamZeilen({ s: state, berichte, now, ...(aad ? { meinAad: aad } : {}), ich });
  }, [state, berichte, now, env, alle, wurzel]);
  const k = useMemo(() => kopfVon({ now, ablagen: mitAktionen, dienste, team, automationen, ...(wurzel.zuletzt ? { zuletzt: wurzel.zuletzt } : {}) }), [now, mitAktionen, dienste, team, wurzel, automationen]);
  const ereignisse = useMemo(() => verlauf({ now, hinweise, anfragen: letzteAnfragen(), angelegt: tun.angelegt(), ablagen: alle, team }), [now, hinweise, anfragen, alle, team, leseweg]);

  // Einstieg: aus einem Hinweis („Im Überblick zeigen“) auf eine Ablage, sonst ein Abschnitt bzw. das Fachblatt
  const start = request.ablage ?? null;
  const startProjekt = !!start && data.projekte.some((p) => p.id === start);
  const [offen, setOffen] = useState<Set<string>>(() => new Set(start ? [startProjekt ? "projects" : start === "projects" ? "projects" : start] : []));
  const [ziel, setZiel] = useState<string | null>(start);
  // Projektordner fehlt in Microsoft 365 (#353): der Hinweis springt auf seine Zeile unter „Zu beheben“ (mit dem Knopf)
  const [zielZeile] = useState<string | null>(() => (start && mitAktionen.find((x) => x.ablage.id === start)?.aktionen.lage === "fehltOnline" ? (k.zuBeheben.find((p) => p.ablagen?.includes(start))?.id ?? null) : null));
  const [blatt, setBlatt] = useState<Reiter | null>(request.fachblatt ?? (request.type === "m365" ? "anfragen" : null));
  const body = useRef<HTMLDivElement>(null);
  const [dlg, setDlg] = useState<HTMLElement | null>(null);
  useLayoutEffect(() => setDlg(body.current?.closest<HTMLElement>(".app-dialog") ?? null), []);

  const toggle = (id: string) =>
    setOffen((cur) => {
      const next = new Set(cur);
      if (!next.delete(id)) next.add(id);
      return next;
    });

  const scrollZu = (sel: string, smooth = true) =>
    requestAnimationFrame(() => {
      const el = body.current?.querySelector<HTMLElement>(sel);
      el?.scrollIntoView({ block: "center", behavior: smooth ? "smooth" : "auto" });
    });

  // Ordner der Hauptablage jetzt ansehen, nicht erst im Takt (#398)
  useEffect(() => void hauptablagePruefen(), []);
  useEffect(() => {
    if (zielZeile) scrollZu(`[data-problem="${CSS.escape(zielZeile)}"]`, false);
    else if (start) scrollZu(`.ueb-ablagen [data-ablage="${CSS.escape(start)}"]`, false);
    else if (request.abschnitt) scrollZu(`[data-abschnitt="${request.abschnitt}"]`, false);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const zeigen = (p: Problem) => {
    const id = p.ziel.abschnitt === "team" ? `person:${p.ziel.id}` : p.ziel.id;
    setOffen((cur) => new Set(cur).add(id));
    setZiel(id);
    if (p.ziel.abschnitt === "ablagen") scrollZu(`.ueb-ablagen [data-ablage="${CSS.escape(p.ziel.id)}"]`);
    else if (p.ziel.abschnitt === "team") scrollZu(`[data-person="${CSS.escape(p.ziel.id)}"]`);
    else scrollZu(`[data-dienst="${CSS.escape(p.ziel.id)}"]`);
  };

  const stand = teamStand(team);
  const glyph = STUFE_ICON[k.stufe];
  const zeigeAblagen = !mobile && alle.length > 0;

  return (
    <Dialog
      title={t("ueberblick.menu")}
      onClose={onClose}
      width={1180}
      className={`ueb-dialog${blatt ? " is-blatt" : ""}`}
      actions={
        getMode() === "real" || env.lokal ? (
          <Btn variant="ghost" icon={<RefreshCw size={14} />} onClick={() => tun.neuEinlesen(MAIN_ID)}>
            {t("abl.do.einlesen")}
          </Btn>
        ) : undefined
      }
    >
      <div className="ueb" ref={body} data-stufe={k.stufe}>
        <div className="ueb-hero">
          <span className={`ueb-glyph is-${k.stufe}`} aria-hidden>
            {(() => {
              const G = glyph;
              return <G size={22} />;
            })()}
          </span>
          <div className="ueb-hero-text">
            <h2 data-satz>{k.satz}</h2>
            {k.unterzeile && (
              <p data-unterzeile>
                {k.sprung && k.unterzeile.endsWith(k.sprung.text) ? (
                  <>
                    {k.unterzeile.slice(0, -k.sprung.text.length)}
                    <button type="button" className="ueb-sprung" data-sprung={k.sprung.art} onClick={() => openDialog({ type: "automations", select: k.sprung!.id })}>
                      {k.sprung.text}
                    </button>
                  </>
                ) : (
                  k.unterzeile
                )}
              </p>
            )}
            {k.hinweise.map((h) => (
              <p key={h} data-hinweis-zeile>
                <span className="ueb-dot is-warn" />
                {h}
              </p>
            ))}
          </div>
          <div className="ueb-facets">
            {k.bereiche.map((b) => (
              <button key={b.id} type="button" className="ueb-facet" data-bereich={b.id} data-stufe={b.stufe} onClick={() => scrollZu(`[data-abschnitt="${b.id}"]`)}>
                <span className={`ueb-dot ${dot(b.stufe)}`} />
                {t(`ueb.bereich.${b.id}`)}
                <b>{b.wort}</b>
              </button>
            ))}
          </div>
        </div>

        {k.zuBeheben.length > 0 && (
          <section className="ueb-sec" data-abschnitt="fix" aria-label={t("abl.fix")}>
            <Abschnittskopf titel={t("abl.fix")} n={fmtNumber(k.zuBeheben.length)} />
            <div className="ueb-grp">
              {k.zuBeheben.slice(0, 12).map((p) => {
                const I = problemIcon(p);
                const [erst, ...rest] = p.teile;
                return (
                  <div key={p.id} className={`ueb-row is-fix${zielZeile === p.id ? " is-target" : ""}`} data-problem={p.id} data-lage={p.lage}>
                    <span className={`ueb-bar is-${p.ton}`} />
                    <span className={`ueb-ic is-${p.ton}`}>
                      <I size={16} aria-hidden />
                    </span>
                    <span className="ueb-main">
                      <span className="ueb-t">{p.titel}</span>
                      <span className="ueb-s">
                        {erst && <b>{erst}</b>}
                        {rest.length ? ` · ${rest.join(" · ")}` : ""}
                      </span>
                    </span>
                    <span className="ueb-end">
                      {p.knopf && <KnopfBtn k={p.knopf} />}
                      <IconBtn label={t("ueb.zeigen")} icon={<ChevronRight size={16} />} onClick={() => zeigen(p)} />
                    </span>
                  </div>
                );
              })}
            </div>
          </section>
        )}

        <div className="ueb-cols">
          {zeigeAblagen && (
            <section className="ueb-sec ueb-ablagen" data-abschnitt="ablagen" aria-label={t("ueb.bereich.ablagen")}>
              <Abschnittskopf titel={t("ueb.bereich.ablagen")} />
              <Ablagen data={data} env={env} offen={offen} toggle={toggle} ziel={ziel} />
            </section>
          )}
          <section className="ueb-sec" data-abschnitt="m365" aria-label={t("ueb.m365")}>
            <Abschnittskopf titel={t("ueb.m365")}>
              {!mobile && (
                <Btn variant="ghost" className="ueb-sm" onClick={() => setBlatt("struktur")}>
                  {t("m365.structure")}
                </Btn>
              )}
            </Abschnittskopf>
            <Dienste list={dienste} mobile={mobile} oeffne={setBlatt} />
          </section>
        </div>

        {team.length > 0 && (
          <section className="ueb-sec" data-abschnitt="team" aria-label={t("ueb.bereich.team")}>
            <Abschnittskopf titel={t("ueb.bereich.team")} n={`${t("ueb.team.personen", { count: stand.personen })} · ${t("ueb.team.geraete", { count: stand.geraete })}`} />
            <Team list={team} offen={offen} toggle={toggle} ziel={ziel} mobile={mobile} now={now} />
          </section>
        )}

        {!mobile && (
          <div className="ueb-cols">
            {ereignisse.length > 0 && (
              <section className="ueb-sec" data-abschnitt="verlauf" aria-label={t("ueb.verlauf")}>
                <Abschnittskopf titel={t("ueb.verlauf")} />
                <Verlauf list={ereignisse} now={now} />
              </section>
            )}
            <Angelegt env={env} stand={leseweg} now={now} />
          </div>
        )}
        {/* volle Breite: die Zeilen tragen Knöpfe (Zusammenführen, Hochladen) */}
        {!mobile && <OrdnerPruefung lokal={env.lokal} />}
      </div>
      {blatt &&
        dlg &&
        createPortal(
          <>
            <div className="ueb-shade" onClick={() => setBlatt(null)} />
            <Fachblatt reiter={blatt} setReiter={setBlatt} onClose={() => setBlatt(null)} />
          </>,
          dlg,
        )}
    </Dialog>
  );
}
