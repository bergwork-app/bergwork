// Datei auf dem Desktop öffnen (Doppelklick, Enter im lokalen Projektordner). #314 (Windows-Prüfung 0.1.70): Kennt Windows
// die Endung nicht (.laz), zeigte es „Wählen Sie eine App aus“ statt der eigenen Vollansicht, die die Datei kann. Jetzt:
// ohne Standardprogramm und mit eigener Vorschau (preview/formats.ts) die Vollansicht, sonst wie bisher ans System.
// Zuordnung unbekannt (Linux/Mac, Windows antwortet nicht in der Zeitgrenze): wie bisher.
import type { FileNode } from "../../domain/types";
import { platform } from "../../platform";
import { appLog } from "../../platform/applog";
import { openLocal } from "../../platform/filesync";
import { extOfName, FALLBACK_ONLY, previewKindOf } from "../preview/formats";

interface Deps {
  /** Standardprogramm für die Endung? null = unbekannt */
  hasApp: (name: string) => Promise<boolean | null>;
  openLocal: (node: FileNode) => Promise<boolean>;
}
const live: Deps = { hasApp: (name) => platform.files?.hasApp?.(name) ?? Promise.resolve(null), openLocal };

/** Zeigt die eigene Vollansicht die Datei? */
const showsItself = (node: FileNode) => !!previewKindOf(node.name, node.mime) && !FALLBACK_ONLY.has(extOfName(node.name));

export async function openOnDesktop(node: FileNode, quickLook: (node: FileNode) => void, deps: Deps = live): Promise<void> {
  const started = performance.now();
  // nur ausdrücklich „kein Programm“ (Rust: Windows meldet keine Zuordnung) führt in die eigene Ansicht
  const own = showsItself(node) && (await deps.hasApp(node.name).catch(() => null)) === false;
  // je Doppelklick eine Zeile, ohne Namen und Pfad
  appLog("info", "oeffnen", `.${extOfName(node.name)}: ${own ? "eigene Ansicht" : "windows"} (${Math.round(performance.now() - started)} ms)`); // i18n-ignore (Protokoll)
  if (own) return quickLook(node);
  if (!(await deps.openLocal(node))) quickLook(node);
}
