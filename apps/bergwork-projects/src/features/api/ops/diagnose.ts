// Schnittstelle › Fehlerbericht (`bug_report`): derselbe Bericht wie „Fehlerbericht erstellen…“ in der App – Version,
// Commit, Plattform, Zustandsübersicht ohne Inhalte (platform/diagnostics.ts) und die letzten Zeilen aus app.log,
// geschwärzt auf demselben Weg wie das Protokoll-ZIP (src-tauri/src/diagzip.rs, Befehl `app_report_parts`). Daraus
// macht packages/ui-bergwork/schliff/agents/report.ts Issue-Text und Link aufs Issue-Formular des Repos.
// Nur lesen: Es wird nichts gespeichert, gesendet oder gepostet (Außenwirkung) – der Mensch öffnet den Link selbst.

import { bugReport, platformFrom, type BugReportInput } from "@bergwork/schliff/agents/report";
import { diagnosticsSummary } from "../../../platform/diagnostics";
import { int, obj, str } from "../schema";
import { P, defineOp, type OpContext } from "../core";
import { t as tr } from "../../../i18n";

const tag = () => tr("ops.tag.diagnose");

/** Was die Desktop-App (Rust) beisteuert; fehlt in der Web-Vorschau und in Tests */
export interface ReportParts {
  version: string;
  os: string;
  arch: string;
  /** Übersicht nach diagzip::redact */
  summary: string;
  /** letzte Zeilen aus app.log nach diagzip::redact */
  logs: string[];
}

declare const __BERGWORK_COMMIT__: string | undefined;
const commit = () => (typeof __BERGWORK_COMMIT__ === "string" ? __BERGWORK_COMMIT__ : "");

type ReportSource = Pick<OpContext, "state" | "now" | "version" | "reportParts">;

/** Zustandsübersicht ohne Kennungen des Mandanten (Issue ist öffentlich) und ohne Browserzeile (steht in Plattform) */
export function publicSummary(ctx: Pick<OpContext, "state" | "now">): Record<string, unknown> {
  const out = diagnosticsSummary({ state: ctx.state() }, ctx.now());
  delete out.browser;
  const m365 = out.microsoft365 as Record<string, unknown> | undefined;
  if (m365) delete m365.mandant;
  return out;
}

export const DIAGNOSE_OPS = [
  defineOp<{ summary?: string; steps?: string; logLines?: number }>({
    name: "bug_report",
    permission: "diagnostics.read",
    scope: "read",
    method: "GET",
    path: "/diagnostics/bug-report",
    get tag() { return tag(); },
    idempotent: true,
    input: obj({ summary: str(P("bugSummary")), steps: str(P("bugSteps")), logLines: int(P("bugLogLines"), { minimum: 0, maximum: 200 }) }),
    run: async (ctx, a) => {
      const report = bugReport({ ...(await reportInput(ctx, a.logLines ?? 60)), summary: a.summary, steps: a.steps });
      return { ...report, sent: false, next: tr("ops.p.bugNext") };
    },
  }),
];

/** Alles für den Bericht außer der Beschreibung – Schnittstelle (`bug_report`) und Dialog (Kontomenü) gleich */
export async function reportInput(ctx: ReportSource, logLines = 60): Promise<Omit<BugReportInput, "summary" | "steps">> {
  const summary = JSON.stringify(publicSummary(ctx));
  const native = ctx.reportParts ? await ctx.reportParts(summary, logLines).catch(() => null) : null;
  let extra: Record<string, unknown>;
  try {
    extra = JSON.parse(native?.summary ?? summary) as Record<string, unknown>;
  } catch {
    extra = JSON.parse(summary) as Record<string, unknown>;
  }
  const userAgent = typeof navigator === "undefined" ? "" : navigator.userAgent;
  return {
    product: "Projects",
    version: native?.version || ctx.version || "",
    commit: commit(),
    platform: native ? `${native.os} ${native.arch}` : platformFrom(userAgent, false),
    surface: native ? "desktop" : "web",
    extra,
    // Ohne Desktop-App keine Protokollzeilen: geschwärzt wird nur auf dem Weg des Protokoll-ZIPs
    logs: native?.logs ?? [],
    // Protokollzeiten stehen in UTC („…Z“); der Bericht nennt den Versatz zur Ortszeit (#374)
    utcOffsetMin: -ctx.now().getTimezoneOffset(),
  };
}
