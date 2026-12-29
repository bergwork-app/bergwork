// Protokoll-ZIP (Kontomenü „Protokoll als ZIP speichern …“ und Fehlerseite): die Oberfläche liefert eine Übersicht des
// Zustands, die Rust-Seite (src-tauri/src/diagzip.rs) packt sie mit app.log, auth.log und den Berechtigungen in eine
// Datei unter „Downloads“ und zeigt sie im Explorer.
// Übersicht nur aus Anzahlen, Arten, Zeitpunkten und Fehlerständen – keine Namen, Betreffzeilen, Adressen, Pfade
// oder Inhalte (die Rust-Seite entfernt Mailadressen/Tokens zusätzlich).

import { mailDiagnostics } from "./mail-diagnostics";
import type { State } from "../domain/types";
import type { GraphSyncStatus } from "../graph/sync";
import type { QueuedOp } from "../graph/queue";
import { appLog, errorText, scrub } from "./applog";
import { anfragenExport } from "../graph/anfragen";
import { tauriAufruf } from "./seite";

const internals = () => tauriAufruf();

/** Anzahl je Wert (z. B. Arten) */
function tally<T>(items: readonly T[], key: (item: T) => string | undefined): Record<string, number> {
  const out: Record<string, number> = {};
  for (const item of items) {
    const k = key(item) ?? "?";
    out[k] = (out[k] ?? 0) + 1;
  }
  return out;
}

const COUNTED = ["people", "projects", "buckets", "tasks", "fileRoots", "files", "mailboxes", "mailFolders", "mails", "channels", "chat", "events", "work", "activities", "contacts", "notebooks", "sections", "pages", "templates", "sync"] as const;

/** Anzahl je Store-Bereich (nur Längen, billig; Warnzeile zum Heap in platform/applog.ts) */
export function storeCounts(s: State | null | undefined): Record<string, number> {
  if (!s) return {};
  return Object.fromEntries(COUNTED.map((k) => [k, Array.isArray(s[k]) ? (s[k] as unknown[]).length : 0]));
}

export interface DiagnosticsInput {
  state: State | null;
  mode?: string;
  status?: GraphSyncStatus | null;
  queue?: readonly QueuedOp[];
  update?: { current?: string; channel?: string; phase?: string } | null;
  /** Ort der Fehlerseite, falls von dort */
  fault?: string;
}

/** Zustandsübersicht ohne Inhalte (Teil des Protokoll-ZIPs) */
export function diagnosticsSummary(input: DiagnosticsInput, now = new Date()): Record<string, unknown> {
  const s = input.state;
  const out: Record<string, unknown> = { erstellt: now.toISOString(), modus: input.mode ?? "?", update: input.update ?? null };
  if (input.fault) out.fehlerseite = scrub(input.fault);
  if (typeof navigator !== "undefined") out.browser = navigator.userAgent;
  if (s) {
    out.projektmails = mailDiagnostics(s);
    out.angemeldet = s.signedIn;
    out.anzahl = storeCounts(s);
    out.postfaecher = tally(s.mailboxes ?? [], (m) => m.kind);
    out.projekte = { status: tally(s.projects ?? [], (p) => (p.archived ? "archived" : "active")), mitNummer: (s.projects ?? []).filter((p) => p.number).length };
    out.ordnerOhneProjekt = s.folderCandidates?.length ?? 0;
    // lokale Einträge, die auf der Platte fehlen und ihre ID für die Rückkehr behalten (#333)
    out.fehlendGemerkt = s.filesMissing?.length ?? 0;
    out.ablagen = tally(s.fileRoots ?? [], (r) => `${r.kind}${r.location || r.graph ? "" : ":leer"}`);
    out.zuordnungInM365 = Object.fromEntries((["mails", "events", "tasks", "files", "projects"] as const).map((k) => [k, (s[k] as { graph?: unknown }[]).filter((x) => x.graph).length]));
    const setup = s.setup;
    if (setup) {
      const storage = setup.projectsStorage as unknown as Record<string, unknown> | undefined;
      out.einrichtung = {
        abgeschlossen: !!setup.completedAt,
        hauptablage: storage ? { art: storage.kind, mitPfad: !!storage.path, mitAdresse: !!storage.url, mitDriveId: !!storage.driveId, mitItemId: !!storage.itemId } : null,
        nummernschema: setup.numberScheme ?? "(Standard)",
        projektebenen: setup.projectDepth ?? 0,
        module: setup.modules ?? null,
        firmenpostfach: !!s.company?.sharedMailboxId,
      };
    }
    out.persoenlicheEinrichtungen = Object.keys(s.personalSetup ?? {}).length;
    out.geraete = s.devices?.length ?? 0;
    const g = s.graph;
    if (g) {
      out.microsoft365 = {
        mandant: g.account?.tenantId ?? null,
        letzterAbgleich: g.lastSync ?? null,
        offen: g.pending,
        fehler: g.error ? scrub(g.error) : null,
        verfuegbar: g.available ?? null,
        teams: g.joinedTeams?.length ?? 0,
        teamsMitAblage: g.joinedTeams?.filter((x) => x.driveUrl).length ?? 0,
        dateien: Object.keys(g.docs ?? {}),
      };
    }
    out.abgleichsprotokoll = tally((s.sync ?? []).slice(-200), (e) => e.direction);
  }
  const st = input.status;
  if (st) out.abgleich = { laeuft: st.syncing, offen: st.pending, letzter: st.lastSync ?? null, fehler: st.error ? scrub(st.error) : null, eingeschraenkt: st.limited, faehigkeiten: st.capabilities ?? null };
  if (input.queue) {
    out.warteschlange = {
      gesamt: input.queue.length,
      arten: tally(input.queue, (o) => o.kind),
      mitFehler: input.queue.filter((o) => o.error).length,
      fehler: [...new Set(input.queue.map((o) => o.error).filter((e): e is string => !!e))].slice(0, 20).map(scrub),
      maxVersuche: Math.max(0, ...input.queue.map((o) => o.attempts)),
      unklar: input.queue.filter((o) => o.unknown).length,
    };
  }
  return out;
}

/** Übersicht aus dem laufenden Programm; scheitert etwas (Fehlerseite, kaputter Zustand), steht der Grund darin */
export async function currentDiagnostics(fault?: string, update?: DiagnosticsInput["update"]): Promise<Record<string, unknown>> {
  try {
    const store = await import("../store/store");
    const { graphSync } = await import("../graph/boot");
    const sync = graphSync();
    return diagnosticsSummary({ state: store.getState(), mode: store.getMode(), status: sync?.status() ?? null, queue: sync?.queue.ops ?? [], update, fault });
  } catch (error) {
    return { erstellt: new Date().toISOString(), fehlerseite: fault ?? null, uebersichtFehlt: scrub(errorText(error)) };
  }
}

/** Protokoll-ZIP speichern. Android öffnet den Teilen-Dialog und liefert die Aktionen zur Meldung. */
export async function saveLogBundle(fault?: string, update?: DiagnosticsInput["update"]): Promise<{ path?: string; error?: string; open?: (share: boolean) => Promise<void> }> {
  const api = internals();
  if (!api) return { error: "web" };
  const summary = await currentDiagnostics(fault, update);
  try {
    // Anfrage-Last an Microsoft 365 (#329): Zähler und letzte Anfragen, nur Schablonen und Kennungen
    let requests: string | null = null;
    try {
      requests = JSON.stringify(anfragenExport(), null, 1);
    } catch (error) {
      requests = JSON.stringify({ fehlt: scrub(errorText(error)) });
    }
    // Versatz der Ortszeit (#374): Dateiname und „Erstellt“ in Ortszeit, Protokollzeilen bleiben UTC mit Hinweis
    const tzOffsetMin = -new Date().getTimezoneOffset();
    const path = await api.invoke<string>("app_log_bundle", { summary: JSON.stringify(summary, null, 2), requests, tzOffsetMin });
    if (path.startsWith("bw-download:")) {
      const open = (share: boolean) => api.invoke<void>("downloads_open", { path, reveal: share });
      // außenwirkung: Der Nutzer wählt im Systemdialog, ob und mit wem er das fertige ZIP teilt.
      void open(true).catch(() => appLog("warn", "download", "ACTION_SEND"));
      return { path: `Downloads/${path.split("/").pop()}`, open };
    }
    return { path };
  } catch (error) {
    // i18n-ignore (Protokoll, nicht für Nutzer)
    appLog("error", "protokoll", `ZIP: ${errorText(error)}`);
    return { error: String(error) };
  }
}
