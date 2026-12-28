// Windows: berg:work als Standard-App, Explorer-Rechtsklick, Windows-Kontextmenü (#248; Rust: src-tauri/src/shellopen.rs,
// shellmenu.rs, explorer.rs). EIN Modul (ein Chunk): jede weitere Datei kostet im Startpfad einen Eintrag in Vites
// Abhängigkeitstabelle (scripts/bundle-budget.mjs). Nachgeladen von App.tsx (Aufrufe abholen) und der Dateien-/Mail-Ansicht.
//
// - Schnittstelle zu Rust (`shellApi`), Desktop; Windows-Teile nur unter Windows
// - Aufrufe abholen und ausführen: mailto → neue Mail, .ics/webcal → Termin-Karte, .vcf → Kontakt-Karte, Pfad → Ordner
//   in der Ablage bzw. unter „Dieser PC“ oder im Projekt (Ebene für Ebene von der Platte, nichts geraten)
// - Explorer-Eintrag „Im Projekt öffnen“ nur auf Klick; danach beim Start mit den Projektordnern aktuell
// Protokoll ohne Pfade und Adressen.

import { invoke } from "@tauri-apps/api/core";
import { nachladen } from "../../ui/nachladen";
import { listen } from "@tauri-apps/api/event";
import type { ID } from "../../domain/types";
import type { ShellApi, ShellOpen } from "../../platform/types";
import { isNative, isOwnWindow, platform } from "../../platform";
import { appLog } from "../../platform/applog";
import { localRootMap, scanLevel } from "../../platform/filesync";
import { getState } from "../../store/store";
import { navigate } from "../../store/nav";
import { openDialog, toast } from "../../store/ui";
import { parseMailto, webcalToHttps } from "../../domain/mailto";
import { decodeText, fromBase64 } from "../../domain/text-encoding";
import { t } from "../../i18n";
import "../../i18n/laufwerke";

// ---------------------------------------------------------------- Schnittstelle

let api: ShellApi | undefined | null = null;

export function shellApi(): ShellApi | undefined {
  if (api !== null) return api;
  if (!isNative || platform.info.mobile) return (api = undefined);
  const base: ShellApi = {
    take: () => invoke<ShellOpen[]>("shell_open_take"),
    on: (listener) => listen("shell-open", () => listener()),
    read: (path) => invoke<string>("shell_open_read", { path }),
  };
  if (platform.info.platform === "win32") {
    base.menu = (paths) => invoke<void>("shell_menu", { paths });
    base.projectVerb = (roots, label) => invoke<boolean>("explorer_project_verb", { roots, label });
    base.projectVerbOn = () => invoke<boolean>("explorer_project_verb_on");
    base.defaultApps = () => invoke<void>("default_apps_open");
  }
  return (api = base);
}

// ---------------------------------------------------------------- Pfade

const normSlash = (p: string) => p.replace(/\\/g, "/").replace(/\/+$/, "");

/** Wurzeln (Ablagen, Laufwerke), in denen der Pfad liegt, die längste zuerst */
export function rootsOfPath(path: string): { rootId: ID; rel: string }[] {
  const p = normSlash(path);
  const low = p.toLowerCase();
  const out: { rootId: ID; rel: string; len: number }[] = [];
  for (const [rootId, base] of localRootMap()) {
    const b = normSlash(base);
    const bl = b.toLowerCase();
    if (low === bl || low.startsWith(`${bl}/`)) out.push({ rootId, rel: p.slice(b.length).replace(/^\/+/, ""), len: b.length });
  }
  return out.sort((a, b) => b.len - a.len).map(({ rootId, rel }) => ({ rootId, rel }));
}

/** Ordner für Ordner einlesen bis `rel`; Knoten des Ziels bzw. des tiefsten gefundenen */
export async function listAlong(rootId: ID, rel: string): Promise<{ id: ID | null; missing: string[] }> {
  const parts = rel.split("/").filter(Boolean);
  let parent: ID | null = null;
  let cur = "";
  for (let i = 0; i < parts.length; i += 1) {
    await scanLevel(rootId, cur);
    const low = parts[i]!.toLowerCase();
    const hit = getState().files.find((f) => f.rootId === rootId && f.parentId === parent && !f.trashedAt && f.name.toLowerCase() === low);
    if (!hit) return { id: parent, missing: parts.slice(i) };
    parent = hit.id;
    cur = cur ? `${cur}/${parts[i]}` : parts[i]!;
  }
  return { id: parent, missing: [] };
}

/** Ordner der Projektablagen auf diesem Gerät (Explorer-Eintrag „Im Projekt öffnen“) */
export function projectRootPaths(): string[] {
  const s = getState();
  return [...localRootMap()].filter(([id]) => !!s.fileRoots.find((r) => r.id === id)?.projectId).map(([, path]) => path);
}

// ---------------------------------------------------------------- Aufrufe ausführen

const baseName = (p: string) => p.split(/[\\/]/).filter(Boolean).pop() ?? p;

/** Ordner bzw. Datei in berg:work zeigen: `open` in der Ablage bzw. unter „Dieser PC“, `project` im Projekt */
export async function revealPath(path: string, mode: "open" | "project"): Promise<boolean> {
  const s = getState();
  const candidates = rootsOfPath(path).filter(({ rootId }) => {
    const r = s.fileRoots.find((x) => x.id === rootId);
    return mode === "project" ? !!r?.projectId : !!r && !r.projectId;
  });
  for (const { rootId, rel } of candidates) {
    const root = getState().fileRoots.find((x) => x.id === rootId);
    if (!root) continue;
    const { id, missing } = await listAlong(rootId, rel);
    // der Ort liegt im Bereich einer inneren Ablage (Projektordner in der Unternehmensablage): dort weiter
    if (missing.length && !id && rel) continue;
    const item = id ?? rootId;
    if (root.projectId) navigate({ projectId: root.projectId, tab: "files", item });
    else navigate({ scope: root.kind === "company" ? "company" : "personal", projectId: null, tab: "files", item });
    return true;
  }
  if (mode === "project") {
    // Ordner → Projekt über die bekannten Projektordner (domain/locate), nichts geraten
    const { goToLocation } = await import("../locate/goTo");
    const r = await goToLocation(path, { outside: "quiet" });
    if (r === "project") return true;
    toast(t("shell.notInProject", { name: baseName(path) }));
    return false;
  }
  toast(t("shell.notFound", { name: baseName(path) }));
  return false;
}

/** Dialog „Termin/Kontakt“ erst hier anmelden (nicht im Startpfad, scripts/bundle-budget.mjs; nicht über MailView: der
 * Kalender- und Kontaktteil gehört nicht in die Mail-Startansicht, #264) */
async function showFile(kind: "ics" | "vcf", name: string, text: string) {
  const { DIALOGS } = await import("../registry");
  DIALOGS["shell-file"] ??= nachladen("dialog:shell-file", () => import("../mail/AttachmentCards").then((m) => ({ default: m.ShellFileDialog })), { beiFehler: "werfen" }) as unknown as (typeof DIALOGS)[string];
  openDialog({ type: "shell-file", kind, name, text });
}

/** Einen Aufruf ausführen */
export async function handleShellOpen(item: ShellOpen): Promise<void> {
  const shell = shellApi();
  if (item.kind === "url") {
    const mail = parseMailto(item.url);
    if (mail) {
      appLog("info", "shell", "mailto"); // i18n-ignore (Protokoll)
      const { requestCompose } = await import("../mail/outbox");
      requestCompose({ to: mail.to, cc: mail.cc, bcc: mail.bcc, subject: mail.subject, ...(mail.body ? { body: mail.body, signature: true } : {}) });
      navigate({ scope: "personal", projectId: null, tab: "mail", item: null });
      return;
    }
    const https = webcalToHttps(item.url);
    if (https && platform.net) {
      appLog("info", "shell", "webcal"); // i18n-ignore (Protokoll)
      try {
        const res = await platform.net.fetch({ url: https, method: "GET" });
        if (res.status >= 400) throw new Error(`HTTP ${res.status}`); // i18n-ignore (Protokoll)
        // Bytes mit Kodierungserkennung (domain/text-encoding.ts), nicht fest UTF-8
        const text = res.base64 ? decodeText(fromBase64(res.body)).text : res.body;
        await showFile("ics", baseName(https.split("?")[0]!), text);
      } catch (e) {
        appLog("warn", "shell", `webcal failed: ${e instanceof Error ? e.message.slice(0, 40) : "?"}`); // i18n-ignore (Protokoll)
        toast(t("shell.calendarFailed"));
      }
    }
    return;
  }
  if (item.kind === "file") {
    const ext = item.path.split(".").pop()?.toLowerCase();
    appLog("info", "shell", `file ${ext}`); // i18n-ignore (Protokoll)
    if ((ext === "ics" || ext === "vcf") && shell) {
      try {
        await showFile(ext, baseName(item.path), await shell.read(item.path));
      } catch {
        toast(t("shell.readFailed", { name: baseName(item.path) }));
      }
      return;
    }
    // .eml/.msg: im Ordner zeigen, die Vorschau liest sie (features/files/previews)
    await revealPath(item.path, "open");
    return;
  }
  appLog("info", "shell", item.kind); // i18n-ignore (Protokoll)
  await revealPath(item.path, item.kind === "project" ? "project" : "open");
}

// ---------------------------------------------------------------- Abholen (App.tsx)

export function installShellOpen(): void {
  const shell = shellApi();
  if (!shell || isOwnWindow) return;
  // still: ohne Befehl (mobil) gibt es keine Aufrufe
  const drain = () =>
    void shell.take().then(
      (list) => {
        if (list.length) list.forEach((x) => void handleShellOpen(x));
      },
      () => undefined,
    );
  drain();
  void shell.on(drain).catch(() => undefined);
  // Eintrag „Im Projekt öffnen“ (falls eingeschaltet) mit den Projektordnern aktuell halten
  setTimeout(() => void refreshExplorerVerb(), 5000);
}

// ---------------------------------------------------------------- Explorer „Im Projekt öffnen“

let on: boolean | null = null;
const set = (v: boolean) => {
  on = v;
};

/** Stand lesen; ist der Eintrag an, mit den Projektordnern dieses PCs neu schreiben */
export async function refreshExplorerVerb(): Promise<void> {
  const shell = shellApi();
  if (!shell?.projectVerbOn || !shell.projectVerb) return;
  const now = await shell.projectVerbOn().catch(() => false);
  set(now);
  if (!now) return;
  const roots = projectRootPaths();
  // still: ohne bekannte Ordner (noch nicht abgeglichen) bleibt der alte Stand
  if (roots.length) await shell.projectVerb(roots, t("shell.openInProject")).catch(() => undefined);
}

/** Ein- bzw. ausschalten (Klick) */
export async function toggleExplorerVerb(): Promise<void> {
  const shell = shellApi();
  if (!shell?.projectVerb) return;
  const roots = on ? [] : projectRootPaths();
  if (!on && !roots.length) return void toast(t("shell.projectVerbNone"));
  try {
    const now = await shell.projectVerb(roots, t("shell.openInProject"));
    set(now);
    toast(now ? t("shell.projectVerbOn") : t("shell.projectVerbOff"));
  } catch (e) {
    appLog("warn", "shell", `project verb: ${e instanceof Error ? e.message.slice(0, 60) : "?"}`); // i18n-ignore (Protokoll)
  }
}

/** Steht „Im Projekt öffnen“ gerade im Explorer-Rechtsklick? (Menü „Dieser PC“) */
export async function explorerVerbOn(): Promise<boolean> {
  const shell = shellApi();
  set(shell?.projectVerbOn ? await shell.projectVerbOn().catch(() => false) : false);
  return on === true;
}
