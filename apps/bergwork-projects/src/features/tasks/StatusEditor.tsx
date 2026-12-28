// Status-Editor (Linear/Notion-Einstellungen): eine Zeile je Status – Ziehgriff, Symbol & Farbe, Name, Grundart,
// Anzahl Aufgaben, „…“. Aufgeklappt die Eigenschaften als Schalter (Erklärung im Tooltip) und der Startstatus.
// Derselbe Editor für Projekt (Buckets), Vorlage und Unternehmensablauf; die Aufrufer liefern die Änderungen.
// Ein einzelner Status (Board: Rechtsklick auf den Spaltenkopf → Status bearbeiten) nutzt `StatusDetail`.

import { swallowNextClick } from "../../ui/dnd";
import { useRef, useState, type PointerEvent as ReactPointerEvent } from "react";
import { ArrowDown, ArrowUp, ChevronDown, ChevronRight, Flag, GripVertical, MoreHorizontal, Plus, RotateCcw, Trash2 } from "../../ui/icons";
import type { StatusDef, StatusFlag, StatusKind, TaskColor } from "../../domain/types";
import { KIND_INFO, STATUS_FLAGS, STATUS_KINDS, canBeDefault, flagLabel, flagOf, flagTip, kindLabel, statusColor, statusIcon, type StatusPatch } from "../../domain/status";
import { undoThis, useAppState } from "../../store/store";
import { toast } from "../../store/ui";
import { Btn, Dialog, IconBtn, useMobile } from "../../ui/primitives";
import { SelectMenu, useMenu, type MenuEntry } from "../../ui/menu";
import { IconPicker, usePopover } from "../../ui/popover";
import { STATUS_ICONS, StatusIconByName, kindIconEl, statusIconEl, statusIconLabel } from "../../ui/statusIcons";
import { Toggle } from "../onboarding/fields";
import "./status.css";
import { t as tr } from "../../i18n";

export interface StatusRow {
  key: string;
  def: StatusDef & { unconfirmed?: boolean };
  /** Aufgaben in diesem Status (Projekt) bzw. Vorlagenaufgaben */
  count?: number;
}

/** Lücken im Ablauf (`workflowNotice`): Zeilen unter der Liste, Marke am Status, der dafür einspringt */
export interface StatusNotice {
  lines: string[];
  tags: Record<string, { label: string; tip: string }>;
}

export interface StatusEditorProps {
  rows: StatusRow[];
  notice?: StatusNotice;
  readOnly?: boolean;
  onPatch: (key: string, patch: StatusPatch, label: string) => void;
  onMove: (key: string, index: number) => void;
  onAdd: () => void;
  onDelete: (key: string) => void;
  /** anfangs aufgeklappte Zeile */
  open?: string | null;
}

/** Liste aller Status eines Ablaufs */
export function StatusEditor(props: StatusEditorProps) {
  const [open, setOpen] = useState<string | null>(props.open ?? null);
  const [drag, setDrag] = useState<{ key: string; index: number } | null>(null);
  const listRef = useRef<HTMLDivElement>(null);

  // Ziehen zum Sortieren: Zeilen ordnen sich live um, losgelassen wird verschoben
  const order = (() => {
    if (!drag) return props.rows;
    const rest = props.rows.filter((r) => r.key !== drag.key);
    rest.splice(drag.index, 0, props.rows.find((r) => r.key === drag.key)!);
    return rest;
  })();

  const startDrag = (e: ReactPointerEvent<HTMLElement>, key: string) => {
    if (props.readOnly || e.button !== 0) return;
    e.preventDefault();
    let index = props.rows.findIndex((r) => r.key === key);
    setDrag({ key, index });
    const move = (ev: PointerEvent) => {
      const rows = [...(listRef.current?.querySelectorAll<HTMLElement>(":scope > .st-row") ?? [])].filter((r) => r.dataset.key !== key);
      let next = 0;
      for (const r of rows) {
        const box = r.getBoundingClientRect();
        if (box.top + box.height / 2 < ev.clientY) next += 1;
      }
      if (next !== index) {
        index = next;
        setDrag({ key, index });
      }
    };
    const up = () => {
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", up);
      window.removeEventListener("pointercancel", up);
      setDrag(null);
      swallowNextClick();
      if (index !== props.rows.findIndex((r) => r.key === key)) props.onMove(key, index);
    };
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", up);
    window.addEventListener("pointercancel", up);
  };

  return (
    <div className={`st-list${drag ? " is-dragging" : ""}`} ref={listRef} role="list" aria-label={tr("status.statuses")}>
      {order.map((row) => (
        <Row
          {...props}
          key={row.key}
          row={row}
          index={props.rows.indexOf(row)}
          total={props.rows.length}
          open={open === row.key}
          dragging={drag?.key === row.key}
          onToggle={() => setOpen(open === row.key ? null : row.key)}
          onGrip={(e) => startDrag(e, row.key)}
        />
      ))}
      {!props.readOnly && (
        <button type="button" className="app-btn is-ghost st-add" onClick={props.onAdd}>
          <Plus size={14} /> {tr("status.add")}
        </button>
      )}
      {props.notice?.lines.map((line) => (
        <p key={line} className="st-gap-note" role="status">
          {line}
        </p>
      ))}
    </div>
  );
}

type RowProps = Omit<StatusEditorProps, "open"> & { row: StatusRow; index: number; total: number; open: boolean; dragging: boolean; onToggle: () => void; onGrip: (e: ReactPointerEvent<HTMLElement>) => void };

function Row(props: RowProps) {
  const { row, index } = props;
  const st = row.def;
  const menu = useMenu();
  const s = useAppState();
  const patch = (p: StatusPatch, label = tr("status.changed")) => props.onPatch(row.key, p, label);
  const entries = (): MenuEntry[] => [
    { label: props.open ? tr("common.collapse2") : tr("status.properties"), icon: props.open ? <ChevronDown size={16} /> : <ChevronRight size={16} />, onSelect: props.onToggle },
    { label: flagLabel("isDefault"), icon: <Flag size={16} />, checked: st.isDefault ? true : undefined, disabled: !canBeDefault(st), onSelect: () => patch({ isDefault: true }) },
    "divider",
    { label: tr("common.moveUp"), icon: <ArrowUp size={16} />, disabled: index === 0, onSelect: () => props.onMove(row.key, index - 1) },
    { label: tr("common.moveDown"), icon: <ArrowDown size={16} />, disabled: index === props.total - 1, onSelect: () => props.onMove(row.key, index + 1) },
    "divider",
    { label: tr("common.delete"), icon: <Trash2 size={16} />, danger: true, onSelect: () => props.onDelete(row.key) },
  ];
  return (
    <div
      className={`st-row${props.open ? " is-open" : ""}${props.dragging ? " is-drag" : ""}`}
      role="listitem"
      data-key={row.key}
      aria-label={st.name}
      onContextMenu={(e) => {
        if (props.readOnly || (e.target as Element).closest("input")) return;
        menu.openAt(e, entries(), st.name);
      }}
    >
      <div className="st-line">
        {!props.readOnly && (
          <button
            type="button"
            className="st-grip"
            aria-label={tr("status.dragToSort")}
            data-tip={tr("status.dragToSort")}
            onPointerDown={props.onGrip}
            onKeyDown={(e) => {
              if (e.key === "ArrowUp" && index > 0) {
                e.preventDefault();
                props.onMove(row.key, index - 1);
              }
              if (e.key === "ArrowDown" && index < props.total - 1) {
                e.preventDefault();
                props.onMove(row.key, index + 1);
              }
            }}
          >
            <GripVertical size={14} />
          </button>
        )}
        <IconColorButton status={st} disabled={props.readOnly} onPatch={patch} />
        <NameInput value={st.name} readOnly={props.readOnly} onChange={(name) => patch({ name }, tr("status.renamed"))} />
        {st.isDefault && (
          <span className="app-tag st-start" data-tip={flagTip("isDefault")} aria-label={flagLabel("isDefault")}>
            <Flag size={12} aria-hidden />
            <span className="st-start-label">{flagLabel("isDefault")}</span>
          </span>
        )}
        {props.notice?.tags[row.key] && (
          <span className="app-tag st-gap" data-tip={props.notice.tags[row.key]!.tip}>
            {props.notice.tags[row.key]!.label}
          </span>
        )}
        {st.unconfirmed && !props.readOnly && (
          <button type="button" className="app-tag is-yellow st-guess" data-tip={tr("status.guessed", { kind: kindLabel(st.kind, s) })} onClick={() => patch({ kind: st.kind }, tr("status.confirmed"))}>
            {tr("status.confirm")}
          </button>
        )}
        <KindSelect value={st.kind} disabled={props.readOnly} onChange={(kind) => changeKind(st, kind, patch, s)} />
        {row.count !== undefined && <span className="st-count app-num">{tr("status.nTasks", { count: row.count })}</span>}
        <IconBtn small label={props.open ? tr("common.collapse2") : tr("status.properties")} expanded={props.open} popup={false} icon={props.open ? <ChevronDown size={15} /> : <ChevronRight size={15} />} onClick={props.onToggle} />
        {!props.readOnly && <IconBtn small label={tr("common.menu")} icon={<MoreHorizontal size={15} />} expanded={menu.isOpen} onClick={(e) => menu.openBelow(e.currentTarget, entries(), st.name)} />}
      </div>
      {props.open && <Flags status={st} readOnly={props.readOnly} onPatch={patch} />}
      {menu.element}
    </div>
  );
}

/** Name: tippt lokal, übernimmt beim Verlassen bzw. Enter (leer = alter Name) */
function NameInput({ value, readOnly, onChange, autoFocus }: { value: string; readOnly?: boolean; onChange: (v: string) => void; autoFocus?: boolean }) {
  const [draft, setDraft] = useState<string | null>(null);
  const commit = () => {
    if (draft !== null && draft.trim() && draft.trim() !== value) onChange(draft.trim());
    setDraft(null);
  };
  return (
    <input
      className="app-bare st-name"
      aria-label={tr("common.name")}
      autoFocus={autoFocus}
      value={draft ?? value}
      readOnly={readOnly}
      onChange={(e) => setDraft(e.target.value)}
      onBlur={commit}
      onKeyDown={(e) => {
        if (e.key === "Enter") e.currentTarget.blur();
        if (e.key === "Escape") {
          e.stopPropagation();
          setDraft(null);
        }
      }}
    />
  );
}

/** Symbol- und Farbwahl (Popover mit Statusformen, Projektsymbolen, Palette) */
export function IconColorButton({ status, disabled, onPatch, size = 16 }: { status: StatusDef; disabled?: boolean; onPatch: (p: StatusPatch, label?: string) => void; size?: number }) {
  const pop = usePopover();
  const own = status.icon !== undefined || status.color !== undefined;
  return (
    <>
      <button
        type="button"
        className="st-icon"
        aria-label={tr("common.iconAndColor")}
        data-tip={tr("common.iconAndColor")}
        aria-haspopup="dialog"
        aria-expanded={pop.isOpen}
        disabled={disabled}
        onClick={(e) => pop.open(e.currentTarget)}
      >
        {statusIconEl(status, size)}
      </button>
      {pop.render(
        () => (
          <IconPicker
            icon={statusIcon(status)}
            color={statusColor(status)}
            icons={STATUS_ICONS}
            labelOf={statusIconLabel}
            renderIcon={(name, color: TaskColor) => <StatusIconByName name={name} size={18} color={color} />}
            onIcon={(icon) => onPatch({ icon }, tr("common.iconChanged"))}
            onColor={(color) => onPatch({ color }, tr("common.iconColorChanged"))}
          >
            {own && (
              <button type="button" className="app-btn is-ghost st-reset" onClick={() => onPatch({ icon: undefined, color: undefined }, tr("common.iconChanged"))}>
                <RotateCcw size={14} /> {tr("status.resetProperties")}
              </button>
            )}
          </IconPicker>
        ),
        { label: tr("common.iconAndColor") },
      )}
    </>
  );
}

/**
 * Grundart wechseln: setzt die Eigenschaften auf den Standard der neuen Grundart. Hatte der Status eigene, sagt das ein
 * Hinweis mit Rückgängig, statt sie still zu verlieren.
 */
function changeKind(st: StatusDef, kind: StatusKind, patch: (p: StatusPatch) => void, s: Parameters<typeof kindLabel>[1]) {
  if (kind === st.kind) return;
  const own = STATUS_FLAGS.some((f) => st[f] !== undefined);
  patch({ kind });
  if (own) toast(tr("status.propertiesReset", { kind: kindLabel(kind, s) }), { label: tr("common.undo"), run: undoThis() });
}

/** Auswahl der Grundart */
export function KindSelect({ value, onChange, disabled }: { value: StatusKind; onChange: (k: StatusKind) => void; disabled?: boolean }) {
  const s = useAppState();
  return (
    <SelectMenu
      bare
      className="st-kind"
      label={tr("status.kind")}
      value={value}
      disabled={disabled}
      options={STATUS_KINDS.map((k) => ({ value: k, label: kindLabel(k, s), icon: kindIconEl(k, 15) }))}
      onChange={onChange}
    />
  );
}

/** Eigenschaften als Schalter; Erklärung im Tooltip, Abweichung vom Standard der Grundart ist markiert */
export function Flags({ status, readOnly, onPatch }: { status: StatusDef; readOnly?: boolean; onPatch: (p: StatusPatch, label?: string) => void }) {
  const own = STATUS_FLAGS.some((f) => status[f] !== undefined);
  return (
    <div className="st-flags">
      {STATUS_FLAGS.map((f: StatusFlag) => (
        <div key={f} className={`st-flag${status[f] !== undefined ? " is-custom" : ""}`}>
          <span className="st-flag-label" data-tip={flagTip(f)}>
            {flagLabel(f)}
          </span>
          <Toggle label={flagLabel(f)} on={flagOf(status, f)} disabled={readOnly} onChange={(v) => onPatch({ [f]: v })} />
        </div>
      ))}
      <div className="st-flag">
        <span className="st-flag-label" data-tip={canBeDefault(status) ? flagTip("isDefault") : tr("status.defaultNotDone")}>
          {flagLabel("isDefault")}
        </span>
        <Toggle label={flagLabel("isDefault")} on={!!status.isDefault} disabled={readOnly || !!status.isDefault || !canBeDefault(status)} onChange={() => onPatch({ isDefault: true })} />
      </div>
      {own && !readOnly && (
        <button type="button" className="app-btn is-ghost st-reset" onClick={() => onPatch(Object.fromEntries(STATUS_FLAGS.map((f) => [f, KIND_INFO[status.kind].flags[f]])) as StatusPatch)}>
          <RotateCcw size={14} /> {tr("status.resetProperties")}
        </button>
      )}
    </div>
  );
}

/** Ein Status allein (Popover am Spaltenkopf): Symbol, Name, Grundart, Eigenschaften */
export function StatusDetail({ status, count, onPatch }: { status: StatusDef & { unconfirmed?: boolean }; count?: number; onPatch: (p: StatusPatch, label?: string) => void }) {
  const s = useAppState();
  return (
    <div className="st-detail">
      <div className="st-line">
        <IconColorButton status={status} onPatch={onPatch} size={18} />
        <NameInput autoFocus value={status.name} onChange={(name) => onPatch({ name }, tr("status.renamed"))} />
        {count !== undefined && <span className="st-count app-num">{tr("status.nTasks", { count })}</span>}
      </div>
      <div className="st-flag">
        <span className="st-flag-label">{tr("status.kind")}</span>
        <span className="st-kind-cell">
          {status.unconfirmed && (
            <button type="button" className="app-tag is-yellow st-guess" data-tip={tr("status.guessed", { kind: kindLabel(status.kind, s) })} onClick={() => onPatch({ kind: status.kind }, tr("status.confirmed"))}>
              {tr("status.confirm")}
            </button>
          )}
          <KindSelect value={status.kind} onChange={(kind) => changeKind(status, kind, onPatch, s)} />
        </span>
      </div>
      <Flags status={status} onPatch={onPatch} />
    </div>
  );
}

/** Löschen: enthaltene Aufgaben wandern in einen anderen Status */
export function DeleteStatusDialog(props: { name: string; count: number; targets: { key: string; def: StatusDef }[]; initial?: string | null; onConfirm: (target: string | null) => boolean; onClose: () => void }) {
  const [target, setTarget] = useState<string | null>(props.initial ?? props.targets[0]?.key ?? null);
  const mobile = useMobile();
  return (
    <Dialog
      title={tr("status.deleteNamed", { name: props.name })}
      onClose={props.onClose}
      width={mobile ? undefined : 420}
      footer={
        <>
          <Btn variant="ghost" onClick={props.onClose}>
            {tr("common.cancel")}
          </Btn>
          <Btn variant="danger" onClick={() => props.onConfirm(target) && props.onClose()}>
            {tr("common.delete")}
          </Btn>
        </>
      }
    >
      {props.count > 0 ? (
        <>
          <p className="app-secondary" style={{ margin: "0 0 8px" }}>
            {props.count === 1 ? tr("tasks.move1TaskTo") : tr("tasks.moveTasksTo", { count: props.count })}
          </p>
          <div className="tk-target-list" role="radiogroup" aria-label={tr("tasks.targetBucket")}>
            {props.targets.map((b) => (
              <button key={b.key} type="button" role="radio" aria-checked={target === b.key} className={`tk-pick-row${target === b.key ? " is-on" : ""}`} onClick={() => setTarget(b.key)}>
                {statusIconEl(b.def, 15)}
                <span className="tk-pick-text">{b.def.name}</span>
                <span className="app-muted">{kindLabel(b.def.kind)}</span>
              </button>
            ))}
          </div>
        </>
      ) : (
        <p className="app-secondary" style={{ margin: 0 }}>
          {tr("status.noTaskMoved")}
        </p>
      )}
    </Dialog>
  );
}
