// „Dieser PC“ in der Dateien-Ansicht: Symbole je Laufwerksart, Kacheln mit Platzanzeige wie im Explorer, Menüeinträge
// (anheften, in Suche aufnehmen, auswerfen). Daten: domain/drives.ts, platform/drives.ts.

import type { MouseEvent as ReactMouseEvent, ReactNode } from "react";
import { Disc3, HardDrive, Pin, Search, Server, Smartphone, Usb } from "../../ui/icons";
import type { DriveRef, FileRoot } from "../../domain/types";
import type { Drive, PortableDevice } from "../../platform/types";
import { driveHere } from "../../domain/drives";
import { fmtSize } from "../../ui/primitives";
import { fmtDate } from "./format";
import { t } from "../../i18n";
import "../../i18n/laufwerke";

export function DriveIcon({ kind, system, size = 16 }: { kind: DriveRef["kind"]; system?: boolean; size?: number }) {
  const Icon = kind === "removable" ? Usb : kind === "network" ? Server : kind === "optical" ? Disc3 : HardDrive;
  return <Icon size={size} strokeWidth={1.6} className={system ? "fx-drive-system" : undefined} />;
}

/** Tooltip eines fehlenden, angehefteten Laufwerks bzw. Ordners darauf */
export function absentTip(r: FileRoot): string {
  const what = r.drive?.kind === "network" ? t("drives.notConnected") : t("drives.notPlugged");
  return r.drive?.lastSeen ? `${what} · ${t("drives.lastSeen", { date: fmtDate(r.drive.lastSeen) })}` : what;
}

/** Leerzustand eines fehlenden Laufwerks */
export function absentTitle(r: FileRoot, name: string): string {
  return r.drive?.kind === "network" ? t("drives.notConnectedTitle", { name }) : t("drives.notPluggedTitle", { name });
}

function Tile(props: { root: FileRoot; drive?: Drive; active: boolean; name: string; onOpen: () => void; onSelect: () => void; onContext: (e: ReactMouseEvent) => void; onMiddle?: () => void }) {
  const { root, drive } = props;
  const used = drive?.total ? Math.min(1, Math.max(0, 1 - (drive.free ?? 0) / drive.total)) : null;
  const status = !drive ? absentTip(root) : drive.total !== undefined && drive.free !== undefined ? t("drives.free", { free: fmtSize(drive.free), total: fmtSize(drive.total) }) : "";
  return (
    <button
      type="button"
      className={`fx-drive${props.active ? " is-selected" : ""}${drive ? "" : " is-absent"}`}
      data-drive={root.id}
      onClick={props.onSelect}
      onMouseDown={(e) => e.button === 1 && props.onMiddle && e.preventDefault()}
      onAuxClick={(e) => {
        if (e.button !== 1 || !props.onMiddle) return;
        e.preventDefault();
        props.onMiddle();
      }}
      onDoubleClick={props.onOpen}
      onKeyDown={(e) => {
        if (e.key === "Enter") props.onOpen();
      }}
      onContextMenu={(e) => {
        props.onSelect();
        props.onContext(e);
      }}
    >
      <span className="fx-drive-icon">
        <DriveIcon kind={root.drive!.kind} system={root.drive!.system} size={30} />
      </span>
      <span className="fx-drive-main">
        <span className="fx-drive-name app-ellipsis">
          {props.name}
          {root.drive!.pinned && <Pin size={12} className="fx-drive-mark" aria-label={t("drives.pin")} />}
          {root.drive!.search && <Search size={12} className="fx-drive-mark" data-tip={t("drives.searchTip")} aria-label={t("files.inSearch")} />}
        </span>
        {used !== null && (
          <span className={`fx-drive-bar${used > 0.9 ? " is-full" : ""}`} aria-hidden>
            <span style={{ width: `${Math.round(used * 100)}%` }} />
          </span>
        )}
        {status && <span className="fx-drive-status app-muted">{status}</span>}
      </span>
    </button>
  );
}

/** Tragbares Gerät (MTP) wie im Explorer: Symbol und Name, ohne Platzanzeige */
function DeviceTile(props: { device: PortableDevice; active: boolean; onOpen: () => void; onSelect: () => void }) {
  return (
    <button
      type="button"
      className={`fx-drive${props.active ? " is-selected" : ""}`}
      data-device={props.device.id}
      onClick={props.onSelect}
      onDoubleClick={props.onOpen}
      onKeyDown={(e) => {
        if (e.key === "Enter") props.onOpen();
      }}
    >
      <span className="fx-drive-icon">
        <Smartphone size={30} strokeWidth={1.6} />
      </span>
      <span className="fx-drive-main">
        <span className="fx-drive-name app-ellipsis">{props.device.name || t("drives.portable")}</span>
        <span className="fx-drive-status app-muted">{t("drives.portable")}</span>
      </span>
    </button>
  );
}

/** Kacheln „Geräte und Laufwerke“ bzw. „Netzwerkadressen“ */
export function ThisPcView(props: {
  roots: FileRoot[];
  drives: Drive[];
  /** tragbare Geräte ohne Buchstaben (stehen bei „Geräte und Laufwerke“ hinter den Laufwerken, wie im Explorer) */
  devices?: PortableDevice[] | null;
  onOpenDevice?: (d: PortableDevice) => void;
  onSelectDevice?: (d: PortableDevice) => void;
  selected: string | null;
  name: (r: FileRoot) => string;
  onSelect: (r: FileRoot) => void;
  onOpen: (r: FileRoot) => void;
  onContext: (e: ReactMouseEvent, r: FileRoot) => void;
  /** Mittelklick auf ein Laufwerk: in neuem Tab */
  onMiddle?: (r: FileRoot) => void;
  empty: ReactNode;
}) {
  const devices = props.devices ?? [];
  if (!props.roots.length && !devices.length) return <>{props.empty}</>;
  const groups: [string, FileRoot[]][] = [
    [t("drives.devices"), props.roots.filter((r) => r.drive?.kind !== "network")],
    [t("drives.network"), props.roots.filter((r) => r.drive?.kind === "network")],
  ];
  const local = t("drives.devices");
  return (
    <div className="fx-thispc">
      {groups
        .filter(([title, list]) => list.length || (title === local && devices.length))
        .map(([title, list]) => (
          <section key={title} className="fx-thispc-group" aria-label={title}>
            <h3 className="fx-section-head">{title}</h3>
            <div className="fx-drives">
              {list.map((r) => (
                <Tile key={r.id} root={r} drive={driveHere(r, props.drives)} name={props.name(r)} active={props.selected === r.id} onSelect={() => props.onSelect(r)} onOpen={() => props.onOpen(r)} onContext={(e) => props.onContext(e, r)} onMiddle={props.onMiddle && (() => props.onMiddle!(r))} />
              ))}
              {title === local &&
                devices.map((d) => <DeviceTile key={d.id} device={d} active={props.selected === d.id} onSelect={() => props.onSelectDevice?.(d)} onOpen={() => props.onOpenDevice?.(d)} />)}
            </div>
          </section>
        ))}
    </div>
  );
}
