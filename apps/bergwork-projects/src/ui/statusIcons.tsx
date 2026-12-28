// Symbole der Status: Form + Notion-Farbe je Status (frei wählbar), sonst die der Grundart. Auswahl = Statusformen
// (Linear-artig) und alle Projektsymbole.
import {
  Archive, BadgeCheck, Circle, CircleCheck, CircleDashed, CircleDot, CircleDotDashed, CirclePause, CircleSlash, CircleX, Clock3, Contrast, Eye, Hourglass, Inbox, Send,
  type LucideIcon,
} from "./icons";
import type { StatusDef, StatusKind, TaskColor } from "../domain/types";
import { KIND_INFO, statusColor, statusIcon } from "../domain/status";
import { NamedIcon, PROJECT_ICONS, iconLabel, tagClass } from "./primitives";
import { t } from "../i18n";

const SHAPES: Record<string, { icon: LucideIcon; label: () => string }> = {
  circle: { icon: Circle, label: () => t("status.iconCircle") },
  "circle-dashed": { icon: CircleDashed, label: () => t("status.iconCircleDashed") },
  "circle-dot-dashed": { icon: CircleDotDashed, label: () => t("status.iconCircleDashed") },
  "circle-dot": { icon: CircleDot, label: () => t("status.iconCircleDot") },
  contrast: { icon: Contrast, label: () => t("status.iconHalf") },
  "clock-3": { icon: Clock3, label: () => t("status.iconClock") },
  hourglass: { icon: Hourglass, label: () => t("status.iconHourglass") },
  "circle-pause": { icon: CirclePause, label: () => t("status.iconPause") },
  eye: { icon: Eye, label: () => t("status.iconEye") },
  send: { icon: Send, label: () => t("status.iconSend") },
  inbox: { icon: Inbox, label: () => t("status.iconInbox") },
  "badge-check": { icon: BadgeCheck, label: () => t("status.iconBadgeCheck") },
  "circle-check": { icon: CircleCheck, label: () => t("status.iconCheck") },
  "circle-x": { icon: CircleX, label: () => t("status.iconSlash") },
  "circle-slash": { icon: CircleSlash, label: () => t("status.iconSlash") },
  archive: { icon: Archive, label: () => t("status.iconArchive") },
};

/** Auswahl im Symbolraster: zuerst Statusformen, dann Projektsymbole */
export const STATUS_ICONS = [...Object.keys(SHAPES), ...PROJECT_ICONS.filter((n) => !(n in SHAPES))];
export const statusIconLabel = (name: string) => SHAPES[name]?.label() ?? iconLabel(name);

/** Symbol per Name in einer Datenfarbe (`null` = Textfarbe, z. B. in einer farbigen Marke) */
export function StatusIconByName({ name, size = 14, color }: { name: string; size?: number; color?: TaskColor | null }) {
  const Shape = SHAPES[name]?.icon;
  const style = color && color !== "default" ? { color: `var(--tc-${color})` } : undefined;
  if (Shape) return <Shape size={size} strokeWidth={1.9} aria-hidden style={style} />;
  return <NamedIcon name={name} size={size} strokeWidth={1.9} color={color && color !== "default" ? color : undefined} />;
}

/** Symbol eines Status (`colored = false` in Marken, die selbst die Farbe tragen) */
export function statusIconEl(st: Pick<StatusDef, "kind" | "icon" | "color">, size = 14, colored = true) {
  return <StatusIconByName name={statusIcon(st)} size={size} color={colored ? statusColor(st) : null} />;
}

/** Symbol einer Grundart (projektübergreifende Spalten, Grundart-Auswahl) */
export function kindIconEl(kind: StatusKind, size = 14, colored = true) {
  return <StatusIconByName name={KIND_INFO[kind].icon} size={size} color={colored ? KIND_INFO[kind].color : null} />;
}

/** Klasse der Marke eines Status (Pastellfläche in Statusfarbe) */
export const statusTagClass = (st: Pick<StatusDef, "kind" | "color">, extra?: string) => tagClass(statusColor(st), extra);

/** Marke „Symbol + Name“ eines Status */
export function StatusTag({ status, size = 12, className }: { status: Pick<StatusDef, "kind" | "icon" | "color" | "name">; size?: number; className?: string }) {
  return (
    <span className={statusTagClass(status, className)}>
      {statusIconEl(status, size, false)} {status.name}
    </span>
  );
}
