// Natives Drag & Drop innerhalb des Mail-Reiters (Konversation → Mailordner). Drag-Bild, globaler Zustand
// (`data-dragging`), Ziele in anderen Reitern und Dateien aus dem Betriebssystem: gemeinsames `src/ui/dnd.ts`.
// Ziele zählen dragenter/dragleave (kein Flackern beim Überqueren von Kindelementen).

import { useCallback, useEffect, useRef, useState, type DragEvent } from "react";
import { endNative } from "../../ui/dnd";
import type { ID } from "../../domain/types";
import "./drag.css";

/** Konversationen (IDs zeilenweise) */
export const CONVERSATION_MIME = "application/x-bergwork-conversation";
/** Dateien/Ordner aus dem Dateien-Reiter (JSON-Liste von IDs) */
export const FILES_MIME = "application/x-bergwork-files";

export type DragKind = "mail" | "files" | "os";

export function conversationsOf(dt: DataTransfer): ID[] {
  return (dt.getData(CONVERSATION_MIME) || "").split("\n").filter(Boolean);
}
export function fileIdsOf(dt: DataTransfer): ID[] {
  try {
    return JSON.parse(dt.getData(FILES_MIME) || "[]") as ID[];
  } catch {
    return [];
  }
}

/** Was gerade gezogen wird – in dragover sind nur die Typen lesbar, nicht die Daten */
export function dragKind(dt: DataTransfer | null): DragKind | null {
  if (!dt) return null;
  const types = Array.from(dt.types ?? []);
  if (types.includes(CONVERSATION_MIME)) return "mail";
  if (types.includes(FILES_MIME)) return "files";
  if (types.includes("Files")) return "os";
  return null;
}

// ---------------------------------------------------------------- Ziele

export interface DropSpec {
  accepts: (kind: DragKind, e: DragEvent) => boolean;
  /** Anzeige des Cursors; Standard: Verschieben (Strg/Alt = Kopieren bei Dateien) */
  effect?: (kind: DragKind, e: DragEvent) => "move" | "copy" | "link";
  onDrop: (e: DragEvent, kind: DragKind) => void;
}

/**
 * Viele Ziele in einer Liste (Ordner, Projekte): `bind(key, spec)` liefert die Handler, `over` das Ziel unter dem
 * Zeiger, `flash` kurz nach dem Ablegen (Bestätigung). Zähler je Ziel verhindern Flackern über Kindelementen.
 */
export function useDropTargets() {
  const [over, setOver] = useState<string | null>(null);
  const [flash, setFlash] = useState<string | null>(null);
  const depth = useRef(new Map<string, number>());
  const timer = useRef<number>();

  useEffect(() => {
    const reset = () => {
      depth.current.clear();
      setOver(null);
    };
    window.addEventListener("dragend", reset);
    window.addEventListener("drop", reset);
    return () => {
      window.removeEventListener("dragend", reset);
      window.removeEventListener("drop", reset);
      clearTimeout(timer.current);
    };
  }, []);

  const confirm = useCallback((key: string) => {
    setFlash(key);
    clearTimeout(timer.current);
    timer.current = window.setTimeout(() => setFlash(null), 900);
  }, []);

  const bind = (key: string, spec: DropSpec) => {
    const kindOf = (e: DragEvent) => {
      const k = dragKind(e.dataTransfer);
      return k && spec.accepts(k, e) ? k : null;
    };
    return {
      onDragEnter: (e: DragEvent) => {
        if (!kindOf(e)) return;
        e.preventDefault();
        depth.current.set(key, (depth.current.get(key) ?? 0) + 1);
        setOver(key);
      },
      onDragOver: (e: DragEvent) => {
        const k = kindOf(e);
        if (!k) return;
        e.preventDefault();
        e.dataTransfer.dropEffect = spec.effect?.(k, e) ?? (k === "os" ? "copy" : k === "files" && (e.ctrlKey || e.altKey) ? "copy" : "move");
        // falls dragenter verpasst wurde (z. B. Start innerhalb des Ziels)
        if (!depth.current.get(key)) {
          depth.current.set(key, 1);
          setOver(key);
        }
      },
      onDragLeave: (e: DragEvent) => {
        if (!kindOf(e)) return;
        const n = Math.max(0, (depth.current.get(key) ?? 0) - 1);
        depth.current.set(key, n);
        if (!n) setOver((cur) => (cur === key ? null : cur));
      },
      onDrop: (e: DragEvent) => {
        const k = kindOf(e);
        depth.current.clear();
        setOver(null);
        if (!k) return;
        e.preventDefault();
        endNative();
        spec.onDrop(e, k);
      },
    };
  };

  return { over, flash, bind, confirm };
}
