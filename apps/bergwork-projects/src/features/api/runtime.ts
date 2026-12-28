// Laufzeit der lokalen Schnittstelle in der Desktop-App: nimmt weitergereichte Anfragen (Ereignis `api-request`)
// an, führt sie mit den Domänenfunktionen aus (`mutate` wie die Oberfläche) und antwortet über `api_respond`.
// Bestätigungen und Freigaben erscheinen als Dialog in der App (ApiPrompts).

import { createElement } from "react";
import { createRoot } from "react-dom/client";
import { getState, mutate, undoThis } from "../../store/store";
import { toast } from "../../store/ui";
import { listen } from "@tauri-apps/api/event";
import { appLog, errorText } from "../../platform/applog";
import type { AgentRequest } from "./agent-requests";
import { platform } from "../../platform";
import { apiAvailable, nativeApi, type ApiForward, type ApiReply } from "../../platform/api";
import type { OpContext } from "./ops";
import { handleRest, json } from "./rest";
import { handleMcp } from "./mcp";
import { askAgent, askConfirm, closePairing, showPairing } from "./prompts";
import { ApiPrompts } from "./ApiPrompts";
import { t } from "../../i18n";
import "../../i18n/api";
import { graphSync } from "../../graph/boot";
import { tauriAufruf } from "../../platform/seite";

export const invokeNative = <T>(cmd: string, args: Record<string, unknown>): Promise<T> => {
  const api = tauriAufruf();
  return api ? api.invoke<T>(cmd, args) : Promise.reject(new Error("web"));
};

/** Kontext einer Anfrage: echter Store, echte Plattform */
export function appContext(client: OpContext["client"]): OpContext {
  return {
    client,
    state: getState,
    mutate: (label, fn) => mutate(label, fn),
    confirm: askConfirm,
    changed: (label) => toast(`${client.name}: ${label}`, { label: t("common.undo"), run: undoThis() }),
    files: platform.files,
    now: () => new Date(),
    granted: () => graphSync()?.status().account?.scopes ?? null,
    version: platform.info.version,
    // Fehlerbericht: Rust schwärzt Übersicht und app.log wie das Protokoll-ZIP (diagzip.rs)
    reportParts: (summary, lines) => invokeNative("app_report_parts", { summary, lines }),
  };
}

export async function handle(req: ApiForward): Promise<ApiReply> {
  const ctx = appContext(req.client);
  const http = { method: req.method, path: req.path, query: req.query, headers: req.headers, body: req.body };
  try {
    return req.kind === "mcp" ? await handleMcp(ctx, http, platform.info.version) : await handleRest(ctx, http, platform.info.version);
  } catch (error) {
    return json(500, { error: error instanceof Error ? error.message : String(error) });
  }
}

let started = false;

/** Einmal beim Start der Desktop-App (session.ts) */
export async function startApiBridge(): Promise<void> {
  if (started || !apiAvailable()) return;
  started = true;
  const host = document.createElement("div");
  host.id = "api-prompts";
  document.body.appendChild(host);
  createRoot(host).render(createElement(ApiPrompts));
  await nativeApi.onRequest((req) => {
    void handle(req).then((reply) => nativeApi.respond(req.id, reply));
  });
  await nativeApi.onPair((req) => showPairing(req));
  await nativeApi.onPairClosed((id) => closePairing(id));
  await nativeApi.attach(true);
  void checkAssistants();
  // `bergwork-projects --mcp-install/--mcp-uninstall` eines Agenten (src-tauri/src/api/requests.rs, agent-requests.ts)
  void listen("agent-requests", () => void answerAgentRequests());
  void answerAgentRequests();
}

let writing: Promise<unknown> = Promise.resolve();
/** Ein- und Austragen nacheinander (gemeinsame Aufzeichnung agent-connections.json) */
const inTurn = <T>(job: () => Promise<T>): Promise<T> => {
  const next = writing.then(job, job);
  writing = next.catch(() => undefined);
  return next;
};

/**
 * Offene Anfragen beantworten, jede für sich: eine unbeantwortete Rückfrage hält weder das Trennen noch spätere
 * Anfragen auf; mehrere Rückfragen reiht prompts.ts.
 */
async function answerAgentRequests(): Promise<void> {
  const { answer } = await import("./agent-requests");
  const list = await invokeNative<AgentRequest[]>("agent_requests_take", {}).catch((error) => (appLog("error", "ki-verbinden", errorText(error)), []));
  for (const request of list) {
    void answer(request, {
      targets: () => nativeApi.agentTargets(),
      apiEnabled: () => nativeApi.status().then((s) => s.enabled),
      connect: (a) => inTurn(() => nativeApi.agentConnect(a)),
      disconnect: (a) => inTurn(() => nativeApi.agentDisconnect(a)),
      confirm: askAgent,
      notice: (text) => toast(text),
      log: (text) => appLog("info", "ki-verbinden", text),
      done: (id, code, results) => invokeNative("agent_request_done", { id, code, results }),
    }).catch((error) => appLog("error", "ki-verbinden", errorText(error)));
  }
}

/**
 * Verbundene KI-Assistenten, die eine alte Programmdatei starten (verschobene AppImage, anderer Installationsort):
 * ein Hinweis mit „Neu verbinden“ (Rückmeldung 21.12.). Still, wenn es nichts zu sagen gibt.
 */
async function checkAssistants(): Promise<void> {
  try {
    const list = await nativeApi.agentTargets();
    for (const target of list.filter((x) => x.connectedHere && x.state.kind === "on" && !x.state.current)) {
      toast(t("api.staleAssistant", { name: target.label }), { label: t("api.reconnect"), run: () => void nativeApi.agentConnect(target.assistant).catch(() => undefined) });
    }
  } catch {
    /* ohne Einstellungsordner (mobil) oder ältere Rust-Seite: kein Hinweis */
  }
}
