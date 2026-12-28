// „Projekt löschen…“ (#135): Ablauf nach dem Dialog (Kern: graph/project-delete.ts `runProjectDelete`) und Ergebnis als
// Hinweis. Keine Verbindung oder Ordner nicht löschbar: nichts gelöscht, Hinweis mit „Erneut versuchen“.
//
// Nur aus dem Dialog. Automationen, KI-Werkzeuge und die Schnittstelle haben keinen Weg hierher (features/api kennt
// kein Projekt-Löschen); Rust löscht Projektordner nur über `files_trash_project`, das nur dieser Ablauf aufruft.

import type { ID } from "../../domain/types";
import { applyExternal, getState, mutate } from "../../store/store";
import { openDialog, toast } from "../../store/ui";
import { behoben, grundAusFehler, grundAusStatus } from "../../platform/hinweise";
import { meldeUndZeige } from "../../ui/Hinweis";
import { getNav, navigate } from "../../store/nav";
import type { DeletePartKey, FolderInfo } from "../../domain/project-delete";
import { runProjectDelete, type DeleteOutcome } from "../../graph/project-delete";
import { graphSync } from "../../graph/boot";
import { nativeCommand } from "../../platform/session";
import { isNative } from "../../platform";
import { errorText, kurz } from "../../platform/applog";
import { t } from "../../i18n";
import "../../i18n/projekt-loeschen";
import "../../i18n/hinweise";

/** Projektordner auf der Platte (Netzlaufwerk/lokal): Rust prüft selbst, dass es genau eine Projektwurzel ist */
async function trashOnDisk(path: string, permanent: boolean): Promise<{ ok: true; purged: boolean } | { ok: false; reason: string }> {
  try {
    const r = await nativeCommand<{ purged: boolean }>("files_trash_project", { path, permanent });
    return { ok: true, purged: r.purged };
  } catch (error) {
    return { ok: false, reason: errorText(error) };
  }
}

export async function deleteProject(projectId: ID, chosen: ReadonlySet<DeletePartKey>, folder: FolderInfo | null, permanent: boolean, channelDelete = false): Promise<DeleteOutcome> {
  const sync = graphSync();
  const o = await runProjectDelete(
    {
      state: getState,
      transport: sync?.status().account ? sync.transport : null,
      apply: applyExternal,
      mutate: (label, fn) => mutate(label, fn),
      ...(isNative ? { trashOnDisk } : {}),
      channelDelete,
    },
    projectId,
    chosen,
    folder,
    permanent,
  );
  if (!o.stopped && getNav().projectId === projectId) navigate({ scope: "company", tab: "projects" });
  return o;
}

const partName = (k: DeletePartKey) => ({ folder: t("pdel.folderNone"), data: t("pdel.data"), plan: "Planner", outlook: "Outlook", channel: "Teams", notes: t("pdel.notes") })[k];

/**
 * Ergebnis zeigen. Nichts gelöscht → Hinweis (gemeinsamer Typ, platform/hinweise.ts) mit Grund, wer es beheben kann
 * und „Erneut versuchen“ (Dialog wieder). Teilweise → Hinweis ohne Wiederholen (das Projekt ist schon gelöst).
 */
export function reportOutcome(projectId: ID, name: string, o: DeleteOutcome, ort?: { webUrl?: string; pfad?: string }) {
  const key = `projekt-loeschen:${projectId}`;
  if (o.stopped) {
    const g = o.stopped.kind === "noAccount" ? { grund: "signin" as const, wer: "du" as const } : o.stopped.reason ? grundAusFehler(o.stopped.reason) : grundAusStatus(o.stopped.status);
    // Grund vom System als Satz (z. B. „Auf diesem Laufwerk gibt es keinen Papierkorb.“), sonst der allgemeine
    const warum = o.stopped.reason && g.grund === "unknown" ? o.stopped.reason : t(`hw.warum.${g.grund}` as "hw.warum.unknown");
    meldeUndZeige({
      key,
      bereich: "dateien",
      was: t("pdel.notDeleted", { name }),
      protokoll: t("pdel.notDeleted", { name: kurz(projectId) }),
      warum,
      wer: g.wer,
      ziel: { art: o.stopped.kind === "folder" ? "ordner" : "projekt", name, ...(ort?.webUrl ? { webUrl: ort.webUrl } : {}), ...(ort?.pfad ? { pfad: ort.pfad } : {}) },
      ...(getState().projects.some((p) => p.id === projectId) ? { erneut: () => openDialog({ type: "delete-project", projectId }) } : {}),
      detail: o.stopped.reason ?? (o.stopped.status !== undefined ? `HTTP ${o.stopped.status}` : o.stopped.kind),
    });
    return;
  }
  behoben(key);
  if (o.failed.length) {
    // i18n-ignore („warnung“ ist ein Schlüssel, kein Text)
    meldeUndZeige({ key: `${key}:teile`, bereich: "dateien", was: t("pdel.partly", { name, failed: o.failed.map(partName).join(", ") }), protokoll: t("pdel.partly", { name: kurz(projectId), failed: String(o.failed.length) }), wer: "du", ziel: { art: "projekt", name }, schwere: "warnung" });
    return;
  }
  const text = o.done.includes("folder") && !o.purged ? t("pdel.doneBin", { name }) : t("pdel.done", { name });
  toast(o.noRecord ? `${text} · ${t("pdel.hintNoNames")}` : text);
}
