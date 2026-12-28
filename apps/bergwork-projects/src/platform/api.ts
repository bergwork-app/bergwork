// Lokale Schnittstelle der Desktop-App (src-tauri/src/api): Befehle und Ereignisse. Web und Mobil haben keine.

import { invoke, isTauri } from "@tauri-apps/api/core";
import { listen, type UnlistenFn } from "@tauri-apps/api/event";
import type { ApiClient, ApiScope, ConfirmPolicy } from "../features/api/ops";

export interface ApiStatus {
  enabled: boolean;
  port: number;
  running: boolean;
  url: string;
  error?: string;
  clients: ApiClient[];
  attached: boolean;
  /** Programmdatei (stdio-Brücke `--mcp-stdio`) */
  exe: string;
}

export interface ApiLogEntry {
  at: string;
  clientId?: string;
  client: string;
  method: string;
  target: string;
  status: number;
  ms: number;
}

/** Vom Server weitergereichte Anfrage */
export interface ApiForward {
  id: number;
  kind: "rest" | "mcp";
  method: string;
  path: string;
  query: string;
  headers: Record<string, string>;
  body: string;
  client: ApiClient;
}

export interface ApiReply {
  status: number;
  contentType?: string;
  body: string;
}

export interface PairRequest {
  id: number;
  name: string;
  scopes: ApiScope[];
}

export interface PairAnswer {
  approve: boolean;
  scopes?: ApiScope[];
  confirm?: ConfirmPolicy;
  name?: string;
}

export const apiAvailable = () => isTauri();

import type { ConnectTarget } from "@bergwork/schliff/agents/ConnectDialog";

export const nativeApi = {
  status: () => invoke<ApiStatus>("api_status"),
  configure: (patch: { enabled?: boolean; port?: number }) => invoke<ApiStatus>("api_configure", { enabled: patch.enabled ?? null, port: patch.port ?? null }),
  attach: (on: boolean) => invoke<void>("api_attach", { on }),
  createClient: (name: string, scopes: ApiScope[], confirm: ConfirmPolicy) => invoke<{ client: ApiClient; token: string }>("api_client_create", { name, scopes, confirm }),
  updateClient: (id: string, patch: { name?: string; scopes?: ApiScope[]; confirm?: ConfirmPolicy }) => invoke<ApiClient>("api_client_update", { id, name: patch.name ?? null, scopes: patch.scopes ?? null, confirm: patch.confirm ?? null }),
  revokeClient: (id: string) => invoke<void>("api_client_revoke", { id }),
  log: () => invoke<ApiLogEntry[]>("api_log"),
  clearLog: () => invoke<void>("api_log_clear"),
  respond: (id: number, reply: ApiReply) => invoke<boolean>("api_respond", { id, reply }),
  answerPairing: (id: number, answer: PairAnswer) => invoke<boolean>("api_pair_answer", { id, answer }),
  // „KI-Assistent verbinden“ (src-tauri/src/api/connect.rs, crates/agent-connect)
  agentTargets: () => invoke<ConnectTarget[]>("agent_targets"),
  agentConnect: (assistant: string) => invoke<ConnectTarget[]>("agent_connect", { assistant }),
  agentDisconnect: (assistant: string) => invoke<ConnectTarget[]>("agent_disconnect", { assistant }),
  onRequest: (fn: (r: ApiForward) => void): Promise<UnlistenFn> => listen<ApiForward>("api-request", (e) => fn(e.payload)),
  onPair: (fn: (r: PairRequest) => void): Promise<UnlistenFn> => listen<PairRequest>("api-pair", (e) => fn(e.payload)),
  onPairClosed: (fn: (id: number) => void): Promise<UnlistenFn> => listen<{ id: number }>("api-pair-closed", (e) => fn(e.payload.id)),
  onLog: (fn: (entry: ApiLogEntry) => void): Promise<UnlistenFn> => listen<ApiLogEntry>("api-log", (e) => fn(e.payload)),
  onClients: (fn: () => void): Promise<UnlistenFn> => listen("api-clients", () => fn()),
};
