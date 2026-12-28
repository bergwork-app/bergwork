// Ablage-Baustein (ABLAUF.md Grundsatz 2, Bau-Reihenfolge 1): EIN Baustein für Ersteinrichtung, Unternehmens-
// einstellungen und Beitreten. Drei Wege – Liste echter Ablagen, Ordner im Explorer, Link einfügen – führen zur
// selben Bestätigung (Brotkrumen, echte Unterordner, eine Ebene hoch/tiefer). Erst „Diesen Ordner verwenden“
// speichert, und zwar als feste Drive-/Item-ID. Liegt dort schon eine Einrichtung: „eingerichtet von … – beitreten“.

import { useEffect, useState } from "react";
import { ChevronLeft, Cloud, FolderTree, HardDrive, Link as LinkIcon, Users } from "../../ui/icons";
import type { State, StorageLocation } from "../../domain/types";
import { applyExternal, getState, mutate } from "../../store/store";
import { openDialog, toast } from "../../store/ui";
import { companySetup, oneDriveStorage, storageLabel } from "../../domain/workspace";
import { chooseAnchor, stopWaiting } from "../../domain/einrichtung";
import { networkStorage, tenantLibraries } from "../../domain/onboarding-setup";
import { MAX_PROJECT_DEPTH, projectDepth, setProjectDepth, splitByDepth, suggestDepth, type FolderNode } from "../../domain/project-depth";
import { readDriveTree } from "../../graph/folder-tree";
import { fmtDate } from "../../domain/dates";
import type { SyncedRoot } from "../../domain/storage-pick";
import { folderFromLink, folderFromLocalPath, openChild, openFolder, openLibrary, setupAt, setupInLibrary, teamOfView, type FolderView, type SetupHeader } from "../../graph/ablage";
import { driveByUrl } from "../../graph/pull";
import { graphSync } from "../../graph/boot";
import { isNative, platform } from "../../platform";
import { pickFolder, syncRootsHere } from "../../platform/filesync";
import { nativeCommand } from "../../platform/session";
import { appLog, errorText } from "../../platform/applog";
import { readLocalTree, refreshLocalCandidates } from "../projects/localCandidates";
import { Btn, Segments } from "../../ui/primitives";
import { t } from "../../i18n";
import "../../i18n/einrichtung";
import "./ablage.css";
import "../../i18n/einstellungen";
import { userError } from "../../ui/errors";

type Stage =
  | { kind: "choose" }
  | { kind: "confirm"; view: FolderView }
  | { kind: "network"; loc: StorageLocation; path: string; dirs: string[] }
  | { kind: "demo"; loc: StorageLocation }
  /** `elsewhere`: Einrichtung liegt in einem anderen Ordner derselben Bibliothek (über deren Wegweiser gefunden) */
  | { kind: "found"; view: FolderView; header: SetupHeader; elsewhere?: boolean };

/** Echte Anbindung (angemeldet) oder Beispieldaten */
const live = () => {
  const sync = graphSync();
  return sync?.status().account ? sync : null;
};

export function AblagePicker({ s, readOnly, mode = "owner", onDone, onPicked }: { s: State; readOnly?: boolean; mode?: "owner" | "join" | "personal"; onDone?: (result: "chosen" | "joined") => void; /** persönlicher Projektordner: gewählter Ort + Tiefe (statt Firmen-Hauptablage) */ onPicked?: (loc: StorageLocation, depth: number) => void }) {
  const [stage, setStage] = useState<Stage>({ kind: "choose" });
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<{ text: string; needLink?: boolean } | null>(null);
  const [link, setLink] = useState("");
  const [roots, setRoots] = useState<SyncedRoot[]>([]);
  const [depth, setDepth] = useState<number | null>(null);
  const sync = live();

  useEffect(() => {
    let alive = true;
    void syncRootsHere().then((r) => alive && setRoots(r));
    return () => {
      alive = false;
    };
  }, []);

  const run = async (label: string, fn: () => Promise<void>) => {
    setBusy(true);
    setProblem(null);
    try {
      await fn();
    } catch (error) {
      // i18n-ignore (Protokoll, nicht für Nutzer) – protokoll-namen-ok: fester Schritt („Link einfügen“), kein Name
      appLog("warn", "hauptablage", label);
      setProblem({ text: t("einr.pick.failed", { error: userError(error, "storage") }) });
    } finally {
      setBusy(false);
    }
  };

  // ------------------------------------------------------------ drei Wege
  const teams = (s.graph?.joinedTeams ?? []).filter((x) => x.driveId);
  const norm = (u: string) => decodeURIComponent(u).replace(/\/+$/, "").toLowerCase();
  const synced = roots.filter((r) => r.kind === "sharepoint" && r.url && !teams.some((x) => x.driveUrl && norm(x.driveUrl) === norm(r.url!)));

  // i18n-ignore-start (Bezeichnungen der Schritte nur fürs Protokoll)
  const openTeam = (driveId: string) => run("Team-Ablage öffnen", async () => setStage({ kind: "confirm", view: await openLibrary(sync!.transport, driveId) }));
  const openSynced = (url: string) => run("synchronisierte Bibliothek öffnen", async () => setStage({ kind: "confirm", view: await openLibrary(sync!.transport, (await driveByUrl(sync!.transport, url)).id) }));
  const openOwn = () => run("eigenes OneDrive öffnen", async () => {
    const res = await sync!.transport.request<{ id: string }>({ method: "GET", path: "/me/drive?$select=id" });
    if (res.status !== 200) throw new Error(`HTTP ${res.status}`);
    setStage({ kind: "confirm", view: await openLibrary(sync!.transport, res.body.id) });
  });
  const explorer = () => run("Ordner im Explorer", async () => {
    const path = await pickFolder(t("einr.pick.explorer"));
    if (!path) return;
    const r = await folderFromLocalPath(sync?.transport ?? null, path, roots, oneDriveStorage(getState(), getState().me));
    if (!r.ok) return setProblem({ text: r.reason, needLink: r.needLink });
    if ("network" in r) return setStage({ kind: "network", loc: r.network, path, dirs: await localDirs(path) });
    setStage({ kind: "confirm", view: r.view });
  });
  const paste = () => run("Link einfügen", async () => {
    if (!link.trim() || !sync) return;
    const r = await folderFromLink(sync.transport, link);
    if (!r.ok) return setProblem({ text: r.reason });
    setLink("");
    setStage({ kind: "confirm", view: r.view });
  });

  // ------------------------------------------------------------ Bestätigung
  const go = (fn: () => Promise<FolderView>) => run("Ordner öffnen", async () => setStage({ kind: "confirm", view: await fn() }));
  const use = (view: FolderView) => run("Ordner verwenden", async () => {
    if (mode === "personal") {
      onPicked?.(view.location, depth ?? 0);
      setStage({ kind: "choose" });
      return;
    }
    // still: Einrichtung: ohne Antwort keine Vorschläge bzw. kein Fund – die Auswahl bleibt bedienbar, der Abgleich prüft erneut
    const header = await setupAt(sync!.transport, view.location.driveId!, view.location.itemId!).catch(() => null);
    const ours = !!header?.at && header.at === getState().setup?.origin?.at;
    if (header && !ours) return setStage({ kind: "found", view, header });
    // Hier keine, aber an anderer Stelle derselben Bibliothek: dieser beitreten statt eine zweite Firma anzulegen
    if (!header) {
      // still: Einrichtung: ohne Antwort keine Vorschläge bzw. kein Fund – die Auswahl bleibt bedienbar, der Abgleich prüft erneut
      const near = await setupInLibrary(sync!.transport, view.location.driveId!, view.location.itemId!).catch(() => null);
      if (near && !(near.header.at && near.header.at === getState().setup?.origin?.at)) return setStage({ kind: "found", view: await openFolder(sync!.transport, near.driveId, near.itemId), header: near.header, elsewhere: true });
    }
    if (mode === "join") return setProblem({ text: t("einr.found.none") });
    const team = teamOfView(view, getState().graph?.joinedTeams ?? []);
    mutate(t("einr.confirm.saved", { label: crumbs(view.location) }), (d) => {
      chooseAnchor(d, view.location, team ?? null);
      if (depth !== null) setProjectDepth(d, depth);
    });
    toast(t("einr.confirm.saved", { label: crumbs(view.location) }));
    void sync?.syncNow();
    setStage({ kind: "choose" });
    onDone?.("chosen");
  });
  // i18n-ignore-end
  const join = (view: FolderView, header: SetupHeader) => run("beitreten", async () => {
    // Schon selbst eingerichtet: abweichende eigene Werte zeigen, wählen, vorher sichern (JoinDialog.tsx) – nie still ersetzen
    const cur = getState();
    if (cur.setup?.origin && cur.setup.origin.at !== header.at && cur.people.some((p) => p.id === cur.me && !!p.email && p.email.toLowerCase() === cur.setup!.origin!.email?.toLowerCase())) {
      openDialog({ type: "setup-join", anchor: `${view.location.driveId}/${view.location.itemId}`, company: header.company });
      setStage({ kind: "choose" });
      onDone?.("joined");
      return;
    }
    // Nur der Ort wird übernommen (ohne Änderung, die etwas schreiben würde); der Abgleich liest die Einrichtung dort
    applyExternal((d) => {
      d.setup = { ...companySetup(d), projectsStorage: view.location };
      stopWaiting(d);
    });
    await sync?.syncNow();
    toast(t("einr.found.joined", { company: header.company || getState().company.name }));
    setStage({ kind: "choose" });
    onDone?.("joined");
  });
  const useNetwork = (loc: StorageLocation) => {
    if (mode === "personal") {
      onPicked?.(loc, depth ?? 0);
      setStage({ kind: "choose" });
      return;
    }
    mutate(t("einr.confirm.saved", { label: storageLabel(loc) }), (d) => {
      chooseAnchor(d, loc);
      if (depth !== null) setProjectDepth(d, depth);
    });
    void refreshLocalCandidates().then((e) => e && toast(t("storage.localUnreadable", { error: e })));
    setStage({ kind: "choose" });
    onDone?.("chosen");
  };
  const useDemo = (loc: StorageLocation) => {
    mutate(t("einr.confirm.saved", { label: storageLabel(loc) }), (d) => chooseAnchor(d, loc));
    setStage({ kind: "choose" });
    onDone?.("chosen");
  };

  // ------------------------------------------------------------ Darstellung
  if (stage.kind === "found")
    return (
      <div className="ab-box" aria-live="polite">
        <Crumbs loc={stage.view.location} />
        <div className="ab-found">
          <strong>{stage.elsewhere ? t("einr.found.elsewhereTitle") : t("einr.found.title")}</strong>
          <span>{stage.header.by ? t("einr.found.by", { company: stage.header.company, name: stage.header.by, date: stage.header.at ? fmtDate(stage.header.at, { year: true }) : "" }) : t("einr.found.byUnknown", { company: stage.header.company })}</span>
          <span className="app-muted">{stage.elsewhere ? t("einr.found.elsewhereHint", { place: crumbs(stage.view.location) }) : t("einr.found.joinHint")}</span>
        </div>
        <div className="ab-actions">
          <Btn variant="primary" disabled={busy} onClick={() => join(stage.view, stage.header)}>
            {t("einr.found.join")}
          </Btn>
          <Btn variant="ghost" disabled={busy} onClick={() => setStage({ kind: "choose" })}>
            {t("einr.found.other")}
          </Btn>
        </div>
      </div>
    );

  if (stage.kind === "confirm" || stage.kind === "network" || stage.kind === "demo") {
    const loc = stage.kind === "confirm" ? stage.view.location : stage.loc;
    const children = stage.kind === "confirm" ? stage.view.children.map((c) => ({ key: c.id, name: c.name })) : stage.kind === "network" ? stage.dirs.map((d) => ({ key: d, name: d })) : demoChildren(s);
    const up = stage.kind === "confirm" && stage.view.parentId ? () => go(() => openFolder(sync!.transport, loc.driveId!, (stage as { view: FolderView }).view.parentId!)) : stage.kind === "network" && parentPath(stage.path) ? () => void openNetwork(parentPath(stage.path)!) : undefined;
    const down = (key: string, name: string) => (stage.kind === "confirm" ? go(() => openChild(sync!.transport, loc.driveId!, key)) : stage.kind === "network" ? void openNetwork(joinPath(stage.path, name)) : undefined);
    const shown = children.slice(0, 12);
    return (
      <div className="ab-box" aria-live="polite">
        <div className="ab-head">
          <span className="ab-title">{t("einr.confirm.title")}</span>
          {up && (
            <button type="button" className="ab-link" disabled={busy} onClick={up}>
              {t("einr.confirm.up")}
            </button>
          )}
        </div>
        <Crumbs loc={loc} />
        <p className="ab-count">{t("einr.confirm.folders", { count: children.length })}</p>
        {!!children.length && (
          <>
            <div className="ab-children" role="list" aria-label={t("einr.confirm.deeper")}>
              {shown.map((c) => (
                <button key={c.key} type="button" role="listitem" className="ab-child" disabled={busy || stage.kind === "demo"} onClick={() => down(c.key, c.name)}>
                  <FolderTree size={14} className="app-muted" />
                  <span className="app-ellipsis">{c.name}</span>
                </button>
              ))}
              {children.length > shown.length && <span className="ab-more app-muted">{t("einr.confirm.more", { count: children.length - shown.length })}</span>}
            </div>
            {stage.kind !== "demo" && <p className="ab-hint app-muted">{t("einr.confirm.deeper")}</p>}
          </>
        )}
        {stage.kind !== "demo" && <DepthChooser key={stage.kind === "confirm" ? stage.view.location.itemId : stage.path} load={() => (stage.kind === "confirm" ? readDriveTree(sync!.transport, { driveId: loc.driveId!, itemId: loc.itemId! }, MAX_PROJECT_DEPTH) : readLocalTree(stage.path, MAX_PROJECT_DEPTH))} initial={mode === "personal" ? null : sameFolder(loc, companySetup(s).projectsStorage) ? projectDepth(s) : null} value={depth} onChange={setDepth} />}
        {loc.sharedBy && <p className="ab-warn">{t("einr.confirm.sharedBy", { name: loc.sharedBy })}</p>}
        {loc.kind === "network" && <p className="ab-warn">{t("einr.confirm.network")}</p>}
        {problem && <p className="ab-problem" role="alert">{problem.text}</p>}
        <div className="ab-actions">
          <Btn variant="primary" disabled={busy || readOnly} onClick={() => (stage.kind === "confirm" ? void use(stage.view) : stage.kind === "network" ? useNetwork(stage.loc) : useDemo(stage.loc))}>
            {busy ? t("einr.pick.busy") : t("einr.confirm.use")}
          </Btn>
          <Btn variant="ghost" icon={<ChevronLeft size={14} />} disabled={busy} onClick={() => setStage({ kind: "choose" })}>
            {t("einr.confirm.back")}
          </Btn>
        </div>
      </div>
    );
  }

  async function openNetwork(path: string) {
    setStage({ kind: "network", loc: networkStorage(path), path, dirs: await localDirs(path) });
  }

  // Auswahl
  const demo = !sync;
  const demoList = demo ? [...tenantLibraries(s), oneDriveStorage(s, s.me)] : [];
  return (
    <div className="ab-box">
      <div className="ab-ways">
        <section className="ab-way" aria-label={t("einr.pick.list")}>
          <span className="ab-way-title" data-tip={t("einr.pick.listHint")}>
            <Users size={15} />
            {t("einr.pick.list")}
          </span>
          <div className="ab-list">
            {!demo &&
              teams.map((x) => (
                <button key={x.id} type="button" className="ab-item" disabled={busy || readOnly} onClick={() => void openTeam(x.driveId!)}>
                  <Users size={14} className="app-muted" />
                  <span className="app-ellipsis">{t("einr.pick.team", { name: x.name })}</span>
                </button>
              ))}
            {!demo &&
              synced.map((r) => (
                <button key={r.path} type="button" className="ab-item" disabled={busy || readOnly} onClick={() => void openSynced(r.url!)}>
                  <FolderTree size={14} className="app-muted" />
                  <span className="ab-item-text">
                    <span className="app-ellipsis">{r.label}</span>
                    <span className="ab-item-hint app-ellipsis">{t("einr.pick.synced")}</span>
                  </span>
                </button>
              ))}
            {!demo && (
              <button type="button" className="ab-item" disabled={busy || readOnly} onClick={() => void openOwn()}>
                <Cloud size={14} className="app-muted" />
                <span className="app-ellipsis">{t("einr.pick.ownOneDrive")}</span>
              </button>
            )}
            {demo &&
              demoList.map((loc) => (
                <button key={`${loc.kind}:${loc.url}`} type="button" className="ab-item" disabled={readOnly} onClick={() => setStage({ kind: "demo", loc })}>
                  {loc.kind === "onedrive" ? <Cloud size={14} className="app-muted" /> : <FolderTree size={14} className="app-muted" />}
                  <span className="app-ellipsis">{storageLabel(loc)}</span>
                </button>
              ))}
          </div>
          {!demo && !teams.length && !synced.length && <span className="ab-way-hint">{t("einr.pick.noLists")}</span>}
          {demo && <span className="ab-way-hint">{t("einr.pick.noListsDemo")}</span>}
        </section>
        {isNative && (
          <section className="ab-way" aria-label={t("einr.pick.explorer")}>
            <span className="ab-way-title">
              <HardDrive size={15} />
              {t("einr.pick.explorer")}
            </span>
            <span className="ab-way-hint">{t("einr.pick.explorerHint")}</span>
            <Btn disabled={busy || readOnly} onClick={() => explorer()}>
              {t("einr.pick.explorer")}
            </Btn>
          </section>
        )}
        {!demo && (
          <section className={`ab-way${problem?.needLink ? " is-wanted" : ""}`} aria-label={t("einr.pick.link")}>
            <span className="ab-way-title">
              <LinkIcon size={15} />
              {t("einr.pick.link")}
            </span>
            <span className="ab-way-hint">{t("einr.pick.linkHint")}</span>
            <span className="ab-link-row">
              <input className="app-input" placeholder={t("einr.pick.linkPlaceholder")} aria-label={t("einr.pick.link")} value={link} disabled={busy || readOnly} autoFocus={!!problem?.needLink} onChange={(e) => setLink(e.target.value)} onKeyDown={(e) => e.key === "Enter" && void paste()} />
              <Btn disabled={busy || readOnly || !link.trim()} onClick={() => paste()}>
                {busy ? t("einr.pick.busy") : t("einr.pick.linkOpen")}
              </Btn>
            </span>
          </section>
        )}
      </div>
      {problem && <p className="ab-problem" role="alert">{problem.text}</p>}
    </div>
  );
}

/** Brotkrumen „Seite › Bibliothek › Extern › Projekte“ (bestätigt) bzw. Ablage-Beschriftung */
export function Crumbs({ loc }: { loc: StorageLocation }) {
  const list = loc.crumbs?.length ? loc.crumbs : storageLabel(loc).split(" › ");
  return (
    <span className="ab-crumbs" title={storageLabel(loc)}>
      {loc.kind === "network" ? <HardDrive size={14} /> : loc.kind === "onedrive" ? <Cloud size={14} /> : <FolderTree size={14} />}
      {list.map((c, i) => (
        <span key={`${i}:${c}`} className={i === list.length - 1 ? "is-last" : ""}>
          {c}
        </span>
      ))}
    </span>
  );
}

/** Beschriftung einer Ablage aus den Brotkrumen */
export const crumbs = (loc: StorageLocation) => (loc.crumbs?.length ? loc.crumbs.join(" › ") : storageLabel(loc));

async function localDirs(path: string): Promise<string[]> {
  if (!isNative) return [];
  // still: Ordnerliste: leer, wenn nicht lesbar – die Auswahl bleibt bedienbar
  const dirs = await nativeCommand<{ name: string }[]>("list_local_dirs", { path }).catch(() => []);
  return dirs.map((d) => d.name).filter((n) => !n.startsWith(".")).sort((a, b) => a.localeCompare(b, "de"));
}

const parentPath = (p: string) => {
  const parts = p.replace(/[\\/]+$/, "").split(/[\\/]/);
  if (parts.length <= 2 || (p.startsWith("\\\\") && parts.length <= 4)) return null;
  return parts.slice(0, -1).join(p.includes("\\") ? "\\" : "/");
};
const joinPath = (p: string, name: string) => `${p.replace(/[\\/]+$/, "")}${p.includes("\\") ? "\\" : "/"}${name}`;

/** Beispieldaten: die Ordner, die die Durchsicht kennt (Projektordner + Ordner ohne Projekt) */
function demoChildren(s: State) {
  const names = new Set([...(s.folderCandidates ?? []).map((c) => c.name), ...s.fileRoots.filter((r) => r.kind === "project" && r.storage).map((r) => r.storage!.path.split("/").pop()!)]);
  return [...names].sort((a, b) => a.localeCompare(b, "de")).map((n) => ({ key: n, name: n }));
}

const sameFolder = (a: StorageLocation, b: StorageLocation) => (a.itemId && b.itemId ? a.itemId === b.itemId : a.url === b.url && a.path === b.path);

/**
 * „Projekte liegen direkt hier | 1 | 2 | 3 Ebenen tiefer“ (Rückmeldung 20.11.) mit Live-Vorschau an den echten Ordnern;
 * Zwischenebenen werden Gruppen in der Projektleiste. Vorschlag aus der Struktur (domain/project-depth.ts
 * `suggestDepth`), die Wahl trifft der Mensch.
 */
function DepthChooser({ load, initial, value, onChange }: { load: () => Promise<FolderNode[]>; initial: number | null; value: number | null; onChange: (n: number) => void }) {
  const [nodes, setNodes] = useState<FolderNode[] | null>(null);
  const [suggested, setSuggested] = useState<number | null>(null);
  useEffect(() => {
    let alive = true;
    void load()
      .then((n) => {
        if (!alive) return;
        setNodes(n);
        const sug = suggestDepth(n).depth;
        setSuggested(sug);
        onChange(initial ?? sug);
      })
      .catch(() => alive && setNodes([]));
    return () => {
      alive = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  if (!nodes || value === null) return null;
  const split = splitByDepth(nodes, value);
  const sample = split.projects.slice(0, 5);
  return (
    <div className="ab-depth">
      <span className="ab-title">{t("einr.depth.title")}</span>
      <Segments
        label={t("einr.depth.title")}
        value={String(value)}
        onChange={(v) => onChange(Number(v))}
        options={Array.from({ length: MAX_PROJECT_DEPTH + 1 }, (_, n) => ({ value: String(n), label: n === 0 ? t("einr.depth.here") : t("einr.depth.deeper", { count: n }) }))}
      />
      {suggested !== null && <span className="ab-hint app-muted">{t("einr.depth.suggested", { label: suggested === 0 ? t("einr.depth.here") : t("einr.depth.deeper", { count: suggested }) })}</span>}
      <span className="ab-count">{t("einr.depth.counts", { groups: split.groups.length, projects: split.projects.length })}</span>
      <div className="ab-children" role="list" aria-label={t("einr.depth.preview")}>
        {sample.map((x) => (
          <span key={x.node.id} role="listitem" className="ab-child">
            <FolderTree size={14} className="app-muted" />
            <span className="app-ellipsis">{[...x.path, x.node.name].join(" › ")}</span>
          </span>
        ))}
        {split.projects.length > sample.length && <span className="ab-more app-muted">{t("einr.confirm.more", { count: split.projects.length - sample.length })}</span>}
      </div>
    </div>
  );
}
