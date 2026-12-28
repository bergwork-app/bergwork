// Für Fortgeschrittene: die Bergwork-Datei selbst öffnen („projekt.json öffnen“ im Rechtsklick der Projekteigenschaften,
// Rückmeldung 24.11.2026, interne Notiz dateien-von-hand). Desktop mit Sync-Ordner: im Standardeditor, sonst in
// Microsoft 365 im Browser. Kommt das Fenster wieder nach vorn, liest die App die Datei gleich neu und prüft sie
// (graph/doc-file.ts: Unlesbares wird nie überschrieben, Ungültiges gemeldet).

import type { ID, State } from "../../domain/types";
import { currentDevice, localPathOf } from "../../domain/workspace";
import type { MenuEntry } from "../../ui/menu";
import { t } from "../../i18n";

export type DocTarget = { kind: "project"; projectId: ID; file: string } | { kind: "app"; key: "setup" | "personal" | "time"; file: string };

/** Nach dem Bearbeiten (Fenster wieder vorn): neu lesen; OneDrive braucht für den Upload ein paar Sekunden */
function recheckWhenBack() {
  const go = () => void import("../../graph/boot").then((m) => m.graphSync()?.recheckDocs());
  const back = () => {
    window.removeEventListener("focus", back);
    go();
    setTimeout(go, 15_000);
    setTimeout(go, 60_000);
  };
  window.addEventListener("focus", back);
}

async function webUrlOf(s: State, target: DocTarget): Promise<string | undefined> {
  if (target.kind === "app") return s.graph?.docs?.[target.key]?.webUrl;
  const p = s.projects.find((x) => x.id === target.projectId);
  const driveId = p?.graph?.extra?.driveId;
  const folderId = p?.graph?.extra?.folderId;
  if (!driveId || !folderId) return undefined;
  const sync = (await import("../../graph/boot")).graphSync();
  const res = await sync?.transport.request<{ webUrl?: string }>({ method: "GET", path: `/drives/${driveId}/items/${folderId}:/.bergwork/${target.file}?$select=webUrl` });
  return res && res.status === 200 ? res.body.webUrl : undefined;
}

export async function openDocFile(s: State, target: DocTarget, mobile: boolean): Promise<void> {
  if (target.kind === "project") {
    const device = currentDevice(s, mobile);
    const local = device ? localPathOf(s, `root:${target.projectId}`, device.id) : null;
    if (local) {
      const sep = local.path.includes("\\") ? "\\" : "/";
      const { openDownloaded } = await import("../../platform/filesync");
      const opened = await openDownloaded(`${local.path}${sep}.bergwork${sep}${target.file}`).then(
        () => true,
        () => false,
      );
      if (opened) return recheckWhenBack();
    }
  }
  const url = await webUrlOf(s, target).catch(() => undefined);
  if (!url) {
    const { toast } = await import("../../store/ui");
    return void toast(t("hw.datei.notThere", { file: target.file }));
  }
  // erst hier nachladen: OpenIn liegt im App-Chunk, dieser Baustein bleibt so ohne statische Bindung daran
  (await import("./OpenIn")).openAppLink(url);
  recheckWhenBack();
}

/** Menüeintrag „<datei> öffnen“ */
export const openDocEntry = (s: State, target: DocTarget, mobile: boolean): MenuEntry => ({ label: t("hw.datei.open", { file: target.file }), hint: "↗", onSelect: () => void openDocFile(s, target, mobile) });
