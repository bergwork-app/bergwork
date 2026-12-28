// Zusätzliche Ordner unter „Meine Dateien“ (wie der Schnellzugriff im Explorer): Downloads, Desktop, Dokumente,
// Bilder oder ein beliebiger Ordner. Am Desktop zeigt die Wurzel auf den echten lokalen Ordner (Ordnerwahl über
// src/platform), im Web ist der Inhalt simuliert. Entfernen nimmt nur die Wurzel aus Bergwork – der Ordner bleibt.

import type { FileRoot, ID, State } from "./types";
import { demoProfile } from "../demo/profiles";
import { uid } from "./id";
import { t } from "../i18n";

export type FolderPreset = NonNullable<FileRoot["extra"]>["preset"];

export const PRESETS: { preset: Exclude<FolderPreset, "custom">; label: string }[] = [
  { preset: "downloads", get label() { return t("files.downloads"); } },
  { preset: "desktop", label: "Desktop" },
  { preset: "documents", get label() { return t("files.documents"); } },
  { preset: "pictures", get label() { return t("files.pictures"); } },
];

export function extraRoots(s: State, userId: ID = s.me): FileRoot[] {
  return s.fileRoots.filter((r) => r.extra && r.ownerId === userId).sort((a, b) => a.extra!.order - b.extra!.order);
}

export const isExtraRoot = (r: FileRoot | undefined) => !!r?.extra;

/** Schon hinzugefügt? (gleiche Vorlage bzw. gleicher Pfad) */
export function findExtraRoot(s: State, preset: FolderPreset, path?: string): FileRoot | undefined {
  return extraRoots(s).find((r) => (preset !== "custom" ? r.extra!.preset === preset : !!path && (r.location ?? "").toLowerCase() === path.toLowerCase()));
}

export interface ExtraRootInput {
  preset: FolderPreset;
  label?: string;
  /** Anzeige des Orts (lokaler Pfad bzw. „Dieser PC › Downloads“) */
  location?: string;
  /** Desktop: echter Ordner auf diesem Gerät */
  device?: { id: ID; path: string };
  /** Web: typischer Inhalt (simuliert) */
  simulate?: boolean;
  /** Ort aus der Systemabfrage (nicht selbst gewählt) */
  auto?: boolean;
}

/** Ordner hinzufügen; vorhandene Wurzel wird zurückgegeben statt doppelt angelegt */
export function addExtraRoot(s: State, input: ExtraRootInput, now = new Date()): ID {
  const existing = findExtraRoot(s, input.preset, input.device?.path ?? input.location);
  if (existing) return existing.id;
  const label = input.label ?? PRESETS.find((p) => p.preset === input.preset)?.label ?? t("common.folder");
  const id = uid("root:local");
  const order = Math.max(-1, ...extraRoots(s).map((r) => r.extra!.order)) + 1;
  s.fileRoots.push({
    id,
    kind: "personal",
    ownerId: s.me,
    label,
    location: input.location ?? input.device?.path ?? t("files.thisPc", { label }),
    localPaths: input.device ? { [input.device.id]: input.device.path } : undefined,
    extra: { order, preset: input.preset, ...(input.auto ? { auto: true as const } : {}) },
  });
  // Downloads ausdrücklich hinzugefügt: zählt wieder (domain/downloads.ts), falls es aus war; ohne bekannten Beginn
  // mit berg:work ab jetzt
  const own = input.preset === "downloads" ? s.personalSetup?.[s.me] : undefined;
  if (own) {
    const next = { ...(own.downloads ?? {}) };
    if (next.count === "off") delete next.count;
    if (!own.since && !own.completedAt && !next.from) next.from = now.toISOString();
    own.downloads = next;
  }
  if (input.simulate) seedFolder(s, id, input.preset, now);
  return id;
}

/** Aus Bergwork entfernen (der Ordner auf der Platte bleibt unangetastet) */
export function removeExtraRoot(s: State, rootId: ID) {
  const r = s.fileRoots.find((x) => x.id === rootId);
  if (!r?.extra) return;
  s.fileRoots = s.fileRoots.filter((x) => x.id !== rootId);
  s.files = s.files.filter((f) => f.rootId !== rootId);
  // Downloads entfernt: nicht mehr zählen und beim nächsten Start nicht wieder anlegen (Einstellungen schalten es an)
  const own = s.personalSetup?.[s.me];
  if (r.extra.preset === "downloads" && own) own.downloads = { ...(own.downloads ?? {}), count: "off" };
}

/** Reihenfolge ändern (−1 = nach oben, +1 = nach unten) */
export function moveExtraRoot(s: State, rootId: ID, dir: -1 | 1) {
  const list = extraRoots(s);
  const i = list.findIndex((r) => r.id === rootId);
  const j = i + dir;
  if (i < 0 || j < 0 || j >= list.length) return;
  const a = list[i]!.extra!;
  const b = list[j]!.extra!;
  [a.order, b.order] = [b.order, a.order];
}

export function renameExtraRoot(s: State, rootId: ID, label: string) {
  const r = s.fileRoots.find((x) => x.id === rootId);
  if (r?.extra && label.trim()) r.label = label.trim();
}

// ---------------------------------------------------------------- Simulierter Inhalt (Web-Vorschau)

function seedFolder(s: State, rootId: ID, preset: FolderPreset, now: Date) {
  // Inhalt passend zum Beispielmandanten (src/demo)
  for (const f of demoProfile(s.demoFlavor, s.demoLang).samples()[preset]) {
    const at = new Date(now.getTime() + f.days * 86_400_000).toISOString();
    s.files.push({ id: uid("f"), rootId, parentId: null, name: f.name, kind: "file", mime: f.mime, size: f.size, createdAt: at, modifiedAt: at, modifiedBy: s.me, content: f.content });
  }
}
