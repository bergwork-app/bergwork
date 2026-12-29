// Dialoge des Explorers: Kollision, Eigenschaften, Verschieben/Kopieren nach, Speicherort wählen.

import { useEffect, useMemo, useRef, useState, type KeyboardEvent as ReactKeyboardEvent } from "react";
import { ChevronDown, ChevronRight, Search, Cloud, Copy, Download, FolderPlus, HardDrive, Link2, Mail, Replace, RotateCcw, Share2, SkipForward, X } from "../../ui/icons";
import type { FileNode, FileRoot, ID, ShareLink, State } from "../../domain/types";
import { createShareLink, removeShareLink, restoreVersion, shareLabel, shareUrl, versionContent, versionsOf } from "../../domain/files-share";
import { fileWebUrl } from "../../domain/m365";
import { mutate, undoThis } from "../../store/store";
import { navigate } from "../../store/nav";
import { toast } from "../../store/ui";
import { requestCompose } from "../mail/outbox";
import { downloadAttachment } from "../mail/attachments";
import { OpenInButton } from "../m365/OpenIn";
import { childrenOf, folderStats, fullPath, rootLabel, typeLabel, type Resolution, type Target } from "../../domain/files";
import { person } from "../../domain/selectors";
import { Avatar, Btn, Checkbox, Dialog, fmtSize, IconBtn, Segments, useMobile } from "../../ui/primitives";
import "../../i18n/mobil3";
import "../../i18n/mobil";
import { matcher } from "../../domain/fold";
import { recentProjectIds } from "../../store/recent";
import { FileIcon } from "./previews";
import { AppIcon, canOpenWith, chooseApp, systemProperties, typeInfoOf, useTypeInfo } from "./openWith";
import { fmtDate } from "./format";
import { t as tr } from "../../i18n";
import "../../i18n/ansichten";
import "../../i18n/auswahl";

// ---------------------------------------------------------------- Kollision

export function ConflictDialog(props: { names: string[]; mode: "move" | "copy" | "upload" | "extract"; targetName: string; onResolve: (r: Resolution) => void; onClose: () => void }) {
  const verb = props.mode === "move" ? tr("files.moved2") : props.mode === "copy" ? tr("common.copied") : props.mode === "extract" ? "entpackt" : "hochgeladen";
  const n = props.names.length;
  const options: { r: Resolution; icon: JSX.Element; title: string; sub: string }[] = [
    { r: "replace", icon: <Replace size={18} />, title: n === 1 ? tr("files.replaceTheFileInThe") : tr("files.replaceItemsInTheDestination", { count: n }), sub: props.mode === "upload" ? tr("files.uploadNewVersion") : tr("files.existingItemsGoToThe") },
    { r: "keep-both", icon: <Copy size={18} />, title: tr("files.keepBoth"), sub: tr("files.newItemsGetANumber") },
    { r: "skip", icon: <SkipForward size={18} />, title: n === 1 ? tr("common.skip") : tr("files.skipItems", { count: n }), sub: tr("files.onlyItemsWithoutAName") + verb },
  ];
  return (
    <Dialog className="fx-dialog" title={n === 1 ? tr("files.itemWithTheSameName") : tr("files.itemsWithTheSameName", { count: n })} onClose={props.onClose} width={480}>
      <p className="fx-dialog-lead">
        {tr("files.inTheDestination")} <strong>{props.targetName}</strong> {n === 1 ? tr("files.alreadyExists") : tr("files.thereAreAlreadyItemsNamed")} {props.names.slice(0, 3).map((x) => `„${x}“`).join(", ")}
        {n > 3 ? tr("files.andMore", { count: n - 3 }) : ""}.
      </p>
      <div className="fx-choices">
        {options.map((o) => (
          <button key={o.r} type="button" className="fx-choice" onClick={() => props.onResolve(o.r)} autoFocus={o.r === "keep-both"}>
            {o.icon}
            <span>
              <strong>{o.title}</strong>
              <span className="app-muted">{o.sub}</span>
            </span>
          </button>
        ))}
      </div>
    </Dialog>
  );
}

// ---------------------------------------------------------------- Eigenschaften

export function PropertiesDialog({ s, node, root, onClose, many }: { s: State; node: FileNode | null; root: FileRoot | undefined; onClose: () => void; many?: FileNode[] }) {
  useTypeInfo(node?.kind === "file" && !many ? node.name : null);
  if (many && many.length > 1) return <ManyProperties s={s} nodes={many} onClose={onClose} />;
  const stats = node ? (node.kind === "folder" ? folderStats(s, node.id) : null) : null;
  const rootStats = !node && root ? childrenOf(s, root.id, null).reduce((acc, c) => {
    if (c.kind === "folder") {
      const st = folderStats(s, c.id);
      acc.files += st.files;
      acc.folders += st.folders + 1;
      acc.size += st.size;
    } else {
      acc.files += 1;
      acc.size += c.size ?? 0;
    }
    return acc;
  }, { files: 0, folders: 0, size: 0 }) : null;
  const by = node ? person(s, node.modifiedBy) : undefined;
  const mail = node?.sourceMailId ? s.mails.find((m) => m.id === node.sourceMailId) : undefined;
  const title = node ? node.name : rootLabel(s, root);
  const st = stats ?? rootStats;
  const rows: [string, string][] = [
    [tr("common.type2"), node ? typeLabel(node) : tr("common.storage")],
    [tr("common.location"), node ? fullPath(s, node) : root?.location ?? tr("common.notSetUp")],
    [tr("files.size"), st ? fmtSize(st.size) : fmtSize(node?.size ?? 0)],
  ];
  if (st) rows.push([tr("common.content"), tr("files.filesFolders", { files: st.files, folders: st.folders })]);
  if (node) {
    rows.push([tr("files.created2"), fmtDate(node.createdAt)], [tr("files.modified"), `${fmtDate(node.modifiedAt)}${by ? ` · ${by.name}` : ""}`]);
    if (mail) rows.push([tr("common.source2"), tr("files.emailFrom", { name: mail.from.name, subject: mail.subject })]);
    if (node.trashedAt) rows.push([tr("common.deleted"), fmtDate(node.trashedAt)]);
  }
  // Windows wie im Explorer: Typname, „Öffnet mit … Ändern“, Eigenschaften-Fenster des Systems (Sicherheit, Details)
  const local = node && canOpenWith(node) ? node : null;
  const info = local ? typeInfoOf(local.name) : undefined;
  if (local && info?.typeName) rows[0] = [tr("common.type2"), info.typeName];
  const footer = (
    <>
      {local && <Btn variant="ghost" onClick={() => systemProperties(local)}>{tr("openWith.systemProperties")}</Btn>}
      <Btn variant="primary" onClick={onClose}>OK</Btn>
    </>
  );
  return (
    <Dialog className="fx-dialog" title={tr("common.properties")} onClose={onClose} width={500} footer={footer}>
      <div className="fx-props-head">
        {node ? <FileIcon node={node} size={32} /> : <FileIcon node={{ kind: "folder", name: title }} size={32} />}
        <strong className="app-ellipsis">{title}</strong>
      </div>
      <div className="app-props">
        {rows.map(([k, v]) => (
          <div key={k} style={{ display: "contents" }}>
            <span className="app-prop-label">{k}</span>
            <span className="app-prop-value fx-wrap">{v}</span>
          </div>
        ))}
        {local && (
          <div style={{ display: "contents" }}>
            <span className="app-prop-label">{tr("openWith.opensWithLabel")}</span>
            <span className="app-prop-value fx-opens-with">
              {info?.appIcon && <AppIcon src={info.appIcon} />}
              <span className="app-ellipsis">{info?.appName ?? tr("openWith.noApp")}</span>
              <Btn variant="ghost" onClick={() => chooseApp(local)}>{tr("openWith.change")}</Btn>
            </span>
          </div>
        )}
      </div>
    </Dialog>
  );
}

/** Eigenschaften mehrerer Elemente (Explorer): Anzahl, Typen, Ort, Gesamtgröße und Inhalt */
function ManyProperties({ s, nodes, onClose }: { s: State; nodes: FileNode[]; onClose: () => void }) {
  const acc = { files: 0, folders: 0, size: 0 };
  for (const n of nodes) {
    if (n.kind === "folder") {
      const st = folderStats(s, n.id);
      acc.files += st.files;
      acc.folders += st.folders + 1;
      acc.size += st.size;
    } else {
      acc.files += 1;
      acc.size += n.size ?? 0;
    }
  }
  const types = new Set(nodes.map((n) => typeLabel(n)));
  const places = new Set(nodes.map((n) => `${n.rootId}|${n.parentId ?? ""}`));
  const rows: [string, string][] = [
    [tr("common.type2"), types.size === 1 ? [...types][0]! : tr("auswahl.severalTypes")],
    [tr("common.location"), places.size === 1 ? fullPath(s, nodes[0]!).replace(/[\\/][^\\/]*$/, "") : tr("auswahl.severalPlaces")],
    [tr("files.size"), fmtSize(acc.size)],
    [tr("common.content"), tr("files.filesFolders", { files: acc.files, folders: acc.folders })],
  ];
  return (
    <Dialog className="fx-dialog" title={tr("common.properties")} onClose={onClose} width={500} footer={<Btn variant="primary" onClick={onClose}>OK</Btn>}>
      <div className="fx-props-head">
        <FileIcon node={{ kind: nodes.every((n) => n.kind === "folder") ? "folder" : "file", name: nodes[0]!.name }} size={32} />
        <strong className="app-ellipsis">{tr("files.itemsSelectedCount", { count: nodes.length })}</strong>
      </div>
      <div className="app-props">
        {rows.map(([k, v]) => (
          <div key={k} style={{ display: "contents" }}>
            <span className="app-prop-label">{k}</span>
            <span className="app-prop-value fx-wrap">{v}</span>
          </div>
        ))}
      </div>
    </Dialog>
  );
}

// ---------------------------------------------------------------- Verschieben/Kopieren nach

export function MoveDialog(props: {
  s: State;
  roots: FileRoot[];
  count: number;
  initial: Target | null;
  exclude: Set<ID>;
  onPick: (target: Target, mode: "move" | "copy") => void;
  onNewFolder: (target: Target) => Target | null;
  onClose: () => void;
  /** „Speichern unter“: eigener Titel und nur ein Knopf */
  title?: string;
  saveLabel?: string;
}) {
  const [target, setTarget] = useState<Target | null>(props.initial);
  const [open, setOpen] = useState<Set<string>>(() => new Set(props.initial ? [props.initial.rootId] : []));
  const tree = useRef<HTMLDivElement>(null);
  const search = useRef<HTMLInputElement>(null);
  // wie die gemeinsame Projektwahl: Tippsuche mit der Suchform der App, zuletzt benutzte Projekte oben
  const [q, setQ] = useState("");
  const roots = useMemo(() => {
    const recent = recentProjectIds();
    const rank = (r: FileRoot) => (r.kind !== "project" ? -1 : r.projectId && recent.includes(r.projectId) ? recent.indexOf(r.projectId) : recent.length);
    const hit = matcher(q);
    const number = (r: FileRoot) => (r.projectId ? props.s.projects.find((p) => p.id === r.projectId)?.number : undefined);
    return props.roots.filter((r) => !q.trim() || hit(rootLabel(props.s, r), number(r))).sort((a, b) => rank(a) - rank(b));
  }, [props.roots, props.s, q]);
  const toggle = (key: string, to?: boolean) => setOpen((o) => {
    const n = new Set(o);
    if (to ?? !n.has(key)) n.add(key);
    else n.delete(key);
    return n;
  });
  const foldersIn = (rootId: ID, parentId: ID | null) =>
    childrenOf(props.s, rootId, parentId).filter((f) => f.kind === "folder" && !props.exclude.has(f.id)).sort((a, b) => a.name.localeCompare(b.name, "de", { numeric: true }));
  // Sichtbare Zeilen in Reihenfolge (für die Tastatur, WAI-ARIA Tree View): Schlüssel = Ordner-ID bzw. Ablage-ID
  type Row = { key: string; rootId: ID; parentId: ID | null; parentKey: string | null; label: string; depth: number; kids: FileNode[] };
  const rows: Row[] = [];
  const walk = (rootId: ID, node: FileNode | null, depth: number, label: string, parentKey: string | null) => {
    const key = node?.id ?? rootId;
    const kids = foldersIn(rootId, node?.id ?? null);
    rows.push({ key, rootId, parentId: node?.id ?? null, parentKey, label, depth, kids });
    if (open.has(key)) for (const k of kids) walk(rootId, k, depth + 1, k.name, key);
  };
  for (const r of roots) walk(r.id, null, 0, rootLabel(props.s, r), null);
  const isSelected = (r: Row) => target?.rootId === r.rootId && target.parentId === r.parentId;
  const current = rows.findIndex(isSelected);
  const choose = (r: Row | undefined) => r && setTarget({ rootId: r.rootId, parentId: r.parentId });
  // Auswahl per Tastatur: der Fokus folgt der gewählten Zeile
  useEffect(() => {
    if (!tree.current?.contains(document.activeElement)) return;
    tree.current.querySelector<HTMLElement>("[role=treeitem][aria-selected=true]")?.focus({ preventScroll: false });
  }, [target]);
  // Ziel gilt nur, solange seine Ablage zu sehen ist – das Suchfeld kann sie ausblenden (sonst ginge „Verschieben“ an
  // einen Ort, den man nicht mehr sieht)
  const shown = target && roots.some((r) => r.id === target.rootId) ? target : null;
  const primary = () => shown && props.onPick(shown, props.saveLabel ? "copy" : "move");
  const onTreeKey = (e: ReactKeyboardEvent) => {
    if (e.ctrlKey || e.metaKey || e.altKey) return;
    const at = rows[current];
    if (e.key === "ArrowDown") choose(rows[Math.min(rows.length - 1, current + 1)]);
    // ↑ in der obersten Zeile zurück ins Suchfeld, Buchstaben tippen dort weiter (wie Strg K, VS Code)
    else if (e.key === "ArrowUp" && current <= 0) search.current?.focus();
    else if (e.key === "ArrowUp") choose(rows[Math.max(0, current - 1)]);
    else if (e.key.length === 1 && e.key !== " ") {
      setQ((x) => x + e.key);
      search.current?.focus();
    }
    else if (e.key === "Home") choose(rows[0]);
    else if (e.key === "End") choose(rows.at(-1));
    else if (e.key === "ArrowRight" && at) {
      if (at.kids.length && !open.has(at.key)) toggle(at.key, true);
      else if (at.kids.length) choose(rows[current + 1]);
    } else if (e.key === "ArrowLeft" && at) {
      if (open.has(at.key) && at.kids.length) toggle(at.key, false);
      else choose(rows.find((r) => r.key === at.parentKey));
    } else if (e.key === "Enter" && !e.repeat) primary();
    else return;
    e.preventDefault();
    e.stopPropagation();
  };
  const focusable = current >= 0 ? current : 0;
  const row = (r: Row, i: number): JSX.Element => {
    const isOpen = open.has(r.key);
    const selected = isSelected(r);
    return (
      <div
        key={r.key}
        role="treeitem"
        aria-level={r.depth + 1}
        aria-selected={selected}
        aria-expanded={r.kids.length ? isOpen : undefined}
        tabIndex={i === focusable ? 0 : -1}
        data-autofocus={i === focusable || undefined}
        className={`app-row fx-pick-row${selected ? " is-selected" : ""}`}
        style={{ paddingLeft: 4 + r.depth * 16 }}
        onClick={() => choose(r)}
        onDoubleClick={() => toggle(r.key)}
      >
        <button type="button" tabIndex={-1} className="fx-twisty" aria-label={isOpen ? tr("common.collapse") : tr("common.expand")} style={{ visibility: r.kids.length ? "visible" : "hidden" }} onClick={(e) => {
          e.stopPropagation();
          toggle(r.key);
        }}>
          {isOpen ? <ChevronDown size={14} /> : <ChevronRight size={14} />}
        </button>
        <FileIcon node={{ kind: "folder", name: r.label }} />
        <span className="app-ellipsis">{r.label}</span>
      </div>
    );
  };
  return (
    <Dialog className="fx-dialog"
      title={props.title ?? (props.count === 1 ? tr("files.moveOrCopyItem") : tr("files.moveOrCopyItems", { count: props.count }))}
      onClose={props.onClose}
      width={520}
      footer={
        <>
          <Btn variant="ghost" icon={<FolderPlus size={15} />} disabled={!shown} onClick={() => {
            if (!shown) return;
            const t = props.onNewFolder(shown);
            if (t) {
              setOpen((o) => new Set([...o, shown.parentId ?? shown.rootId]));
              setTarget(t);
            }
          }}>
            {tr("common.newFolder")}
          </Btn>
          <span className="app-spacer" style={{ flex: 1 }} />
          {props.saveLabel ? (
            <Btn variant="primary" disabled={!shown} onClick={() => shown && props.onPick(shown, "copy")}>{props.saveLabel}</Btn>
          ) : (
            <>
              <Btn disabled={!shown} onClick={() => shown && props.onPick(shown, "copy")}>{tr("common.copy")}</Btn>
              <Btn variant="primary" disabled={!shown} onClick={() => shown && props.onPick(shown, "move")}>{tr("common.move")}</Btn>
            </>
          )}
        </>
      }
    >
      <label className="fx-pick-search">
        <Search size={14} />
        <input
          ref={search}
          autoFocus
          className="app-bare"
          value={q}
          placeholder={tr("mobil.pickSearch")}
          aria-label={tr("mobil.pickSearch")}
          onChange={(e) => setQ(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter" && roots[0]) {
              e.preventDefault();
              setTarget({ rootId: roots[0].id, parentId: null });
              setOpen((o) => new Set([...o, roots[0]!.id]));
            } else if (e.key === "ArrowDown" && rows.length) {
              // weiter in den Baum (Pfeiltasten wie dort)
              e.preventDefault();
              if (current < 0) choose(rows[0]);
              // erst nach dem Zeichnen der Auswahl – aber nicht, wenn inzwischen weitergetippt wurde (schnelle Eingabe
              // landete sonst im Suchfeld und der Fokus sprang danach doch in den Baum)
              const typed = e.currentTarget.value;
              requestAnimationFrame(() => {
                if (document.activeElement !== search.current || search.current?.value !== typed) return;
                tree.current?.querySelector<HTMLElement>("[role=treeitem][tabindex='0']")?.focus();
              });
            }
          }}
        />
      </label>
      <div ref={tree} className="fx-pick" role="tree" aria-label={tr("common.destination")} onKeyDown={onTreeKey}>
        {rows.map(row)}
      </div>
    </Dialog>
  );
}

// ---------------------------------------------------------------- Speicherort

export function LocationChooser({ s, root, onPick, compact }: { s: State; root: FileRoot; onPick: (location: string) => void; compact?: boolean }) {
  const me = person(s, s.me);
  const cloud = root.kind === "company" ? tr("files.sharepointStorage", { name: s.company.name }) : `OneDrive – ${s.company.name} › ${me?.name ?? ""}`;
  const user = (me?.email.split("@")[0] ?? "benutzer").replace(/\W+/g, ".");
  const [kind, setKind] = useState<"cloud" | "local">(root.location && !root.location.startsWith("OneDrive") && !root.location.startsWith("SharePoint") ? "local" : "cloud");
  const [local, setLocal] = useState(root.location && kind === "local" ? root.location : root.kind === "company" ? "\\\\server\\ablage" : `C:\\Users\\${user}\\Dokumente`);  // i18n-ignore – Beispielpfad
  return (
    <form
      className={`fx-location${compact ? " is-compact" : ""}`}
      onSubmit={(e) => {
        e.preventDefault();
        onPick(kind === "cloud" ? cloud : local);
      }}
    >
      <div className="fx-choices" role="radiogroup" aria-label={tr("common.location")} data-roving="focus">
        <button type="button" role="radio" className={`fx-choice${kind === "cloud" ? " is-on" : ""}`} onClick={() => setKind("cloud")} aria-checked={kind === "cloud"}>
          <Cloud size={18} />
          <span>
            <strong>{root.kind === "company" ? "SharePoint" : "OneDrive"}</strong>
            <span className="app-muted">{cloud}</span>
          </span>
        </button>
        <button type="button" role="radio" className={`fx-choice${kind === "local" ? " is-on" : ""}`} onClick={() => setKind("local")} aria-checked={kind === "local"}>
          <HardDrive size={18} />
          <span>
            <strong>{root.kind === "company" ? tr("files.networkDriveOrLocalFolder") : tr("common.localFolder")}</strong>
            {kind === "local" ? (
              <input className="app-input fx-location-input" value={local} onChange={(e) => setLocal(e.target.value)} onClick={(e) => e.stopPropagation()} aria-label={tr("files.folderPath")} autoFocus />
            ) : (
              <span className="app-muted">{local}</span>
            )}
          </span>
        </button>
      </div>
      <Btn type="submit" variant="primary" disabled={kind === "local" && !local.trim()}>
        {tr("files.connectFolder")}
      </Btn>
    </form>
  );
}

export function LocationDialog({ s, root, onPick, onDisconnect, onClose }: { s: State; root: FileRoot; onPick: (l: string) => void; onDisconnect: () => void; onClose: () => void }) {
  return (
    <Dialog className="fx-dialog" title={tr("files.locationOf", { rootLabel: rootLabel(s, root) })} onClose={onClose} width={520}>
      <LocationChooser s={s} root={root} onPick={onPick} compact />
      {root.location && (
        <div className="fx-location-foot">
          <span className="app-muted app-ellipsis">{tr("files.connected")} {root.location}</span>
          <Btn variant="ghost" className="is-danger" onClick={onDisconnect}>{tr("files.disconnect")}</Btn>
        </div>
      )}
    </Dialog>
  );
}

// ---------------------------------------------------------------- Freigeben (nur intern)

export function ShareDialog({ s, node: initial, onClose }: { s: State; node: FileNode; onClose: () => void }) {
  const node = s.files.find((f) => f.id === initial.id) ?? initial;
  const [scope, setScope] = useState<ShareLink["scope"]>("org");
  const [edit, setEdit] = useState(true);
  const [people, setPeople] = useState<ID[]>([]);
  const root = s.fileRoots.find((r) => r.id === node.rootId);
  const make = (): string | null => {
    let url: string | null = null;
    mutate(tr("files.linkShared"), (d) => {
      const link = createShareLink(d, node.id, { scope, edit, peopleIds: people });
      const n = d.files.find((f) => f.id === node.id);
      if (link && n) url = shareUrl(d, n, link);
    });
    if (!url) toast(tr("files.chooseAtLeastOnePerson"));
    return url;
  };
  const copy = () => {
    const url = make();
    if (url) navigator.clipboard?.writeText(url).then(() => toast(tr("common.linkCopied")), () => toast(tr("common.clipboardNotAvailable")));
  };
  // Handy: Link über das Teilen-Blatt des Systems (WhatsApp, Signal …) – die Datei bleibt eine Datei, kein Anhang
  const mobile = useMobile();
  const system = () => {
    const url = make();
    // still: Teilen abgebrochen
    if (url) void navigator.share?.({ title: node.name, url }).catch(() => {});
  };
  const mail = () => {
    const url = make();
    if (!url) return;
    const to = scope === "people" ? people.map((id) => s.people.find((p) => p.id === id)!).map((p) => ({ name: p.name, email: p.email })) : [];
    requestCompose({ to, subject: node.name, body: `${node.name}\n${url}\n\n`, projectId: root?.projectId ?? null });
    onClose();
    navigate({ tab: "mail", item: null });
  };
  return (
    <Dialog
      className="fx-dialog"
      title={tr("files.share2", { name: node.name })}
      onClose={onClose}
      width={460}
      footer={
        <>
          <Btn variant="ghost" icon={<Mail size={15} />} onClick={mail}>
            {tr("files.sendByEmail")}
          </Btn>
          {mobile && typeof navigator.share === "function" && (
            <Btn variant="ghost" icon={<Share2 size={15} />} onClick={system}>
              {tr("mobil3.shareVia")}
            </Btn>
          )}
          <span className="app-spacer" style={{ flex: 1 }} />
          <Btn variant="primary" icon={<Link2 size={15} />} onClick={copy}>
            {tr("common.copyLink")}
          </Btn>
        </>
      }
    >
      <div className="fx-share">
        <Segments
          label={tr("common.who")}
          value={scope}
          onChange={setScope}
          options={[
            { value: "org", label: tr("files.everyoneIn", { name: s.company.name }) },
            { value: "people", label: tr("files.specificPeople") },
          ]}
        />
        {scope === "people" && (
          <div className="fx-share-people">
            {s.people
              .filter((p) => p.id !== s.me)
              .map((p) => (
                <label key={p.id} className="app-row fx-share-person">
                  <Checkbox checked={people.includes(p.id)} label={p.name} onChange={(v) => setPeople((x) => (v ? [...x, p.id] : x.filter((y) => y !== p.id)))} />
                  <Avatar person={p} size={22} title={false} />
                  <span className="app-ellipsis">{p.name}</span>
                </label>
              ))}
          </div>
        )}
        <Segments
          label={tr("files.permission")}
          value={edit ? "edit" : "view"}
          onChange={(v) => setEdit(v === "edit")}
          options={[
            { value: "edit", label: tr("common.edit") },
            { value: "view", label: tr("common.show") },
          ]}
        />
        {!!node.shares?.length && (
          <div className="fx-share-links">
            <div className="app-group-head">{tr("files.sharedWith")}</div>
            {node.shares.map((l) => (
              <div key={l.id} className="app-row fx-share-link">
                <Link2 size={14} />
                <span className="app-ellipsis">{shareLabel(s, l)}</span>
                <span className="app-spacer" />
                <IconBtn small label={tr("common.copyLink")} icon={<Copy size={13} />} onClick={() => navigator.clipboard?.writeText(shareUrl(s, node, l)).then(() => toast(tr("common.linkCopied")))} />
                <IconBtn small label={tr("files.stopSharing")} icon={<X size={13} />} onClick={() => {
                  mutate(tr("files.sharingStopped"), (d) => removeShareLink(d, node.id, l.id));
                  toast(tr("files.sharingStopped"), { label: tr("common.undo"), run: undoThis() });
                }} />
              </div>
            ))}
          </div>
        )}
        {root && <OpenInButton app={root.kind === "personal" ? "onedrive" : "sharepoint"} url={fileWebUrl(s, root, node)} label={tr("files.manageAccess")} className="fx-share-manage" />}
      </div>
    </Dialog>
  );
}

// ---------------------------------------------------------------- Versionsverlauf

export function VersionsDialog({ s, node, onClose }: { s: State; node: FileNode; onClose: () => void }) {
  const live = s.files.find((f) => f.id === node.id) ?? node;
  const rows = versionsOf(live);
  return (
    <Dialog className="fx-dialog" title={tr("files.versionHistory2", { name: live.name })} onClose={onClose} width={560}>
      <div className="fx-versions" role="table" aria-label={tr("files.versions")}>
        {rows.map((v) => {
          const who = person(s, v.by);
          return (
            <div key={v.id} className="app-row fx-version" role="row">
              <span className="app-num fx-version-no">{v.number}</span>
              <span className="app-num app-secondary">{fmtDate(v.at)}</span>
              <span className="fx-version-by">
                <Avatar person={who} size={18} title={false} />
                <span className="app-ellipsis app-secondary">{who?.name}</span>
              </span>
              <span className="app-num app-secondary fx-version-size">{fmtSize(v.size)}</span>
              {v.current ? (
                <span className="app-tag is-quiet">{tr("files.current")}</span>
              ) : (
                <span className="fx-version-actions">
                  <IconBtn small label={tr("common.download")} icon={<Download size={13} />} onClick={() => void downloadAttachment({ name: live.name, mime: live.mime ?? "application/octet-stream", content: versionContent(live, v.id) })} />
                  <Btn
                    variant="ghost"
                    icon={<RotateCcw size={14} />}
                    onClick={() => {
                      mutate(tr("files.versionRestored", { number: v.number }), (d) => void restoreVersion(d, live.id, v.id as ID));
                      toast(tr("files.versionRestored", { number: v.number }));
                    }}
                  >
                    {tr("common.restore")}
                  </Btn>
                </span>
              )}
            </div>
          );
        })}
      </div>
    </Dialog>
  );
}
