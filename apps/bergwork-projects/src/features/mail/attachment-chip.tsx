// Anhang als Chip in Mail und Chat: Symbol, Name, Größe, generierte Vorschau. Eigenes kleines Modul (#264): die Mail-
// Startansicht zeigt Chips sofort, der Rest von attachments.tsx (Vorschau-Dialog, Download, Upload, Projektdatei wählen)
// lädt erst, wenn er gebraucht wird.

import type { ReactNode } from "react";
import { File, FileImage, FileSpreadsheet, FileText, X } from "../../ui/icons";
import type { Attachment, FileContent } from "../../domain/types";
import "./shared.css";
import { IconBtn, fmtSize } from "../../ui/primitives";
import { t } from "../../i18n";

// ---------------------------------------------------------------- Symbole

export function AttachmentIcon({ name, mime, size = 16 }: { name: string; mime?: string; size?: number }) {
  const ext = name.split(".").pop()?.toLowerCase() ?? "";
  if (mime?.startsWith("image/") || ["jpg", "jpeg", "png", "gif", "webp"].includes(ext)) return <FileImage size={size} />;
  if (["xls", "xlsx", "csv", "ods"].includes(ext) || mime?.includes("sheet")) return <FileSpreadsheet size={size} />;
  if (["pdf", "doc", "docx", "txt", "xml", "md"].includes(ext)) return <FileText size={size} />;
  return <File size={size} />;
}

export function AttachmentChip(props: {
  att: Attachment;
  onOpen?: () => void;
  onRemove?: () => void;
  onMenu?: (e: React.MouseEvent) => void;
  extra?: ReactNode;
  onPointerDown?: (e: React.PointerEvent) => void;
  /** Mehrfachauswahl (ui/selection.ts): Strg/Umschalt-Klick verarbeitet → true, sonst öffnet der Klick */
  onPick?: (e: React.MouseEvent) => boolean;
  selected?: boolean;
}) {
  const { att } = props;
  return (
    <span className={`ml-att${props.selected ? " is-selected" : ""}`} aria-selected={props.selected || undefined} onContextMenu={props.onMenu} onPointerDown={props.onPointerDown}>
      <button type="button" className="ml-att-main" onClick={(e) => (props.onPick?.(e) ? undefined : props.onOpen?.())} data-tip={props.onOpen ? t("common.preview") : undefined}>
        <span className="ml-att-thumb">{att.content?.type === "generated" ? <GeneratedPreview content={att.content} small /> : <AttachmentIcon name={att.name} mime={att.mime} />}</span>
        <span className="ml-att-text">
          <span className="app-ellipsis">{att.name}</span>
          <span className="app-muted app-num">{fmtSize(att.size)}</span>
        </span>
      </button>
      {props.extra}
      {props.onRemove && <IconBtn small label={t("common.removeAttachment")} icon={<X size={13} />} onClick={props.onRemove} />}
    </span>
  );
}

// ---------------------------------------------------------------- Generierte Vorschau

function rng(seed: number) {
  let x = (seed * 9301 + 49297) % 233280 || 1;
  return () => {
    x = (x * 9301 + 49297) % 233280;
    return x / 233280;
  };
}

/** Zeichnet Plan, Foto, Tabelle, Dokument … als ruhige Graustufen-Vorschau */
export function GeneratedPreview({ content, small }: { content: Extract<FileContent, { type: "generated" }>; small?: boolean }) {
  const r = rng(content.seed);
  const w = 400;
  const h = content.preview === "photo" ? 300 : 520;
  const fg = "var(--ui-fg-tertiary)";
  const line = "var(--ui-line-strong)";
  const body: ReactNode[] = [];
  switch (content.preview) {
    case "photo": {
      const sky = 110 + r() * 60;
      body.push(<rect key="sky" x={0} y={0} width={w} height={sky} fill="var(--ui-bg-thumb)" />);
      body.push(<path key="hill" d={`M0 ${sky} Q ${w * 0.3} ${sky - 60 * r()} ${w * 0.55} ${sky} T ${w} ${sky - 30} V ${h} H 0 Z`} fill="var(--ui-state-selected)" />);
      for (let i = 0; i < 5; i += 1) body.push(<rect key={`b${i}`} x={30 + i * 75 + r() * 20} y={sky + 10 + r() * 40} width={40 + r() * 30} height={60 + r() * 60} rx={3} fill={line} opacity={0.6} />);
      body.push(<circle key="sun" cx={w * 0.8} cy={50} r={18} fill={fg} opacity={0.5} />);
      break;
    }
    case "sheet": {
      for (let row = 0; row < 18; row += 1)
        for (let col = 0; col < 5; col += 1) {
          const x = 24 + col * 72;
          const y = 70 + row * 24;
          body.push(<rect key={`${row}-${col}`} x={x} y={y} width={70} height={22} fill={row === 0 ? "var(--ui-state-selected)" : "none"} stroke={line} strokeWidth={0.6} />);
          if (r() > 0.25) body.push(<rect key={`t${row}-${col}`} x={x + 6} y={y + 9} width={20 + r() * 38} height={4} rx={2} fill={fg} opacity={row === 0 ? 0.9 : 0.45} />);
        }
      break;
    }
    case "plan":
    case "cad": {
      const pts = Array.from({ length: 7 }, (_, i) => {
        const a = (i / 7) * Math.PI * 2;
        const rad = 110 + r() * 70;
        return [w / 2 + Math.cos(a) * rad, h / 2 + Math.sin(a) * rad * 1.1] as const;
      });
      body.push(<polygon key="parcel" points={pts.map((p) => p.join(",")).join(" ")} fill="none" stroke={fg} strokeWidth={1.4} />);
      body.push(<rect key="house" x={w / 2 - 50 + r() * 20} y={h / 2 - 40} width={100} height={70} fill="var(--ui-state-selected)" stroke={fg} strokeWidth={1.2} transform={`rotate(${r() * 30 - 15} ${w / 2} ${h / 2})`} />);
      for (let i = 0; i < 14; i += 1) {
        const x = r() * w;
        const y = r() * h;
        body.push(<line key={`l${i}`} x1={x} y1={y} x2={x + (r() - 0.5) * 160} y2={y + (r() - 0.5) * 160} stroke={line} strokeWidth={0.7} />);
      }
      for (const [i, p] of pts.entries()) body.push(<circle key={`p${i}`} cx={p[0]} cy={p[1]} r={3} fill={fg} />);
      body.push(<rect key="frame" x={12} y={12} width={w - 24} height={h - 24} fill="none" stroke={line} />);
      body.push(<rect key="title" x={w - 150} y={h - 60} width={138} height={48} fill="none" stroke={line} />);
      break;
    }
    case "points": {
      for (let i = 0; i < 220; i += 1) body.push(<circle key={i} cx={20 + r() * (w - 40)} cy={20 + r() * (h - 40)} r={1.4} fill={fg} opacity={0.4 + r() * 0.5} />);
      break;
    }
    default: {
      body.push(<rect key="head" x={36} y={48} width={180} height={10} rx={3} fill={fg} />);
      let y = 90;
      for (let i = 0; i < 22; i += 1) {
        if (r() > 0.85) y += 12;
        body.push(<rect key={i} x={36} y={y} width={180 + r() * 150} height={5} rx={2.5} fill={fg} opacity={0.4} />);
        y += 16;
      }
      if (content.preview === "pdf") body.push(<rect key="sign" x={36} y={y + 20} width={110} height={30} rx={4} fill="none" stroke={line} />);
    }
  }
  return (
    <svg className={small ? "ml-gen is-small" : "ml-gen"} viewBox={`0 0 ${w} ${h}`} preserveAspectRatio={small ? "xMidYMid slice" : "xMidYMid meet"} role="img" aria-label={content.title ?? t("common.preview")}>
      <rect x={0} y={0} width={w} height={h} fill="var(--ui-bg-control)" />
      {body}
      {!small && content.title && content.preview !== "photo" && (
        <text x={w - 140} y={h - 32} fontSize={11} fill={fg} fontFamily="var(--ui-font)">
          {content.title.slice(0, 22)}
        </text>
      )}
    </svg>
  );
}
