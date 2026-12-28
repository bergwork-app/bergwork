// Ein Agent verbindet berg:work Projects selbst: `bergwork-projects --mcp-install [codex|…]` legt eine Anfrage ab und
// weckt die App (src-tauri/src/api/requests.rs). Hier wird sie beantwortet – Installieren nur nach „Erlauben“ im
// Dialog (Titel und drei kurze Zeilen, Dateiname statt Pfad, kein Erklärtext; Rückmeldung 21.12.), dann dasselbe wie der
// Knopf „KI-Assistent verbinden“ (agent_connect: Schnittstelle an, Zugang, Schlüsselbund, Eintrag). Trennen ohne
// Rückfrage, mit Hinweis und Protokollzeile. Rückgabecodes wie in crates/agent-connect/src/cli.rs.

import type { ConnectTarget } from "@bergwork/schliff/agents/ConnectDialog";
import { t } from "../../i18n";
import "../../i18n/api";

export const CODE = { ok: 0, error: 1, declined: 3, missing: 4 } as const;

export interface AgentRequest {
  id: string;
  action: "install" | "uninstall";
  /** `null`: alle installierten */
  assistants: string[] | null;
}

export interface RequestDeps {
  targets(): Promise<ConnectTarget[]>;
  apiEnabled(): Promise<boolean>;
  connect(assistant: string): Promise<unknown>;
  disconnect(assistant: string): Promise<unknown>;
  /** Rückfrage in der App; true = „Erlauben“ */
  confirm(title: string, items: string[]): Promise<boolean>;
  notice(text: string): void;
  log(text: string): void;
  done(id: string, code: number, results: { id: string; label: string; code: number; message: string }[]): Promise<unknown>;
}

const worst = (codes: number[]) => (codes.length === 0 ? CODE.missing : ([CODE.error, CODE.missing, CODE.declined] as number[]).find((c) => codes.includes(c)) ?? CODE.ok);
const baseName = (file?: string | null) => (file ?? "").split(/[\\/]/).pop() ?? "";

/** Eine Anfrage beantworten (Vertrag in agent-requests.test.ts) */
export async function answer(request: AgentRequest, deps: RequestDeps): Promise<number> {
  const targets = await deps.targets();
  const chosen = request.assistants ?? targets.filter((x) => x.state.kind !== "missing").map((x) => x.assistant);
  const results: { id: string; label: string; code: number; message: string }[] = [];
  const installed: ConnectTarget[] = [];
  for (const id of chosen) {
    const target = targets.find((x) => x.assistant === id);
    if (!target || target.state.kind === "missing") results.push({ id, label: target?.label ?? id, code: CODE.missing, message: `${target?.label ?? id} is not installed` }); // i18n-ignore (Ausgabe für den Agenten, nicht Oberfläche)
    else installed.push(target);
  }
  if (request.action === "uninstall") {
    for (const target of installed) {
      if (target.state.kind !== "on") {
        // nichts von uns da: Trennen ist schon erledigt
        results.push({ id: target.assistant, label: target.label, code: CODE.ok, message: `${target.label} was not connected` }); // i18n-ignore (Ausgabe für den Agenten, nicht Oberfläche)
        continue;
      }
      try {
        await deps.disconnect(target.assistant);
        results.push({ id: target.assistant, label: target.label, code: CODE.ok, message: `${target.label} disconnected` }); // i18n-ignore (Ausgabe für den Agenten, nicht Oberfläche) // i18n-ignore (Ausgabe für den Agenten, nicht Oberfläche)
        deps.notice(t("api.agentDisconnected", { name: target.label }));
        deps.log(`${target.label} getrennt (Anfrage eines Agenten)`); // i18n-ignore (Protokoll)
      } catch (error) {
        results.push({ id: target.assistant, label: target.label, code: CODE.error, message: `${target.label}: ${String(error)}` });
      }
    }
  } else if (installed.length) {
    const names = installed.map((x) => x.label).join(", ");
    const items = [
      ...((await deps.apiEnabled()) ? [] : [t("api.agentItemInterface")]),
      t("api.agentItemAccess"),
      ...installed.map((x) => t("api.agentItemEntry", { file: x.method?.kind === "cli" ? "claude mcp" : baseName(x.file) })),
    ];
    const allowed = await deps.confirm(installed.length > 1 ? t("api.agentsWant", { names }) : t("api.agentWants", { name: names }), items);
    for (const target of installed) {
      if (!allowed) {
        results.push({ id: target.assistant, label: target.label, code: CODE.declined, message: `${target.label}: declined in berg:work Projects` }); // i18n-ignore (Ausgabe für den Agenten, nicht Oberfläche)
        continue;
      }
      try {
        await deps.connect(target.assistant);
        results.push({ id: target.assistant, label: target.label, code: CODE.ok, message: `${target.label} connected` }); // i18n-ignore (Ausgabe für den Agenten, nicht Oberfläche)
        deps.log(`${target.label} verbunden (Anfrage eines Agenten)`); // i18n-ignore (Protokoll)
      } catch (error) {
        results.push({ id: target.assistant, label: target.label, code: CODE.error, message: `${target.label}: ${String(error)}` });
      }
    }
  }
  const code = worst(results.map((r) => r.code));
  await deps.done(request.id, code, results);
  return code;
}
