// Anmeldung, austauschbar:
// - tauriAuth: Befehle der Rust-Schicht (src-tauri/src/auth) – Auth-Code + PKCE im System-Browser,
//   Loopback-Redirect auf dem Desktop, Deep-Link mobil, Refresh-Token im Schlüsselbund des Betriebssystems.
// - mockAuth: Mock-Graph-Server (mock-graph/), für Web-Vorschau mit Mock und Tests.

import { sameAccount, type AccountId } from "./konto";
import type { GraphAccountInfo, GraphAuthConfig, GraphAuthProvider, KeyValueStore } from "./types";
import { t } from "../i18n";
import { tauriAufruf } from "../platform/seite";

/**
 * Zugriffstoken nur für das Konto, für das die Anfrage angelegt wurde (#439). Die Anmeldung wechselt das Konto, bevor die
 * Oberfläche davon erfährt. Danach nachsehen genügt: src-tauri/src/auth setzt erst das Konto, dann dessen Token.
 */
export async function tokenFuer(auth: Pick<GraphAuthProvider, "token" | "account">, konto: AccountId | undefined, force: boolean): Promise<string> {
  const token = await auth.token(force);
  if (!konto) return token;
  const jetzt = await auth.account();
  if (!jetzt || !sameAccount(konto, jetzt)) throw new Error("no_account");
  return token;
}

type Invoke = <T>(cmd: string, args?: Record<string, unknown>) => Promise<T>;

/** `invoke` aus der Tauri-Laufzeit (ohne Abhängigkeit von @tauri-apps/api) */
export function tauriInvoke(): Invoke | null {
  const internals = tauriAufruf();
  return internals?.invoke ? (cmd, args) => internals.invoke!(cmd, args) : null;
}

/** Tauri-Befehle der Rust-Schicht; Namen siehe src-tauri/src/auth/commands.rs */
export const AUTH_COMMANDS = {
  getConfig: "graph_auth_get_config",
  setConfig: "graph_auth_set_config",
  login: "graph_auth_login",
  logout: "graph_auth_logout",
  account: "graph_auth_account",
  token: "graph_auth_token",
  adminConsentUrl: "graph_auth_admin_consent_url",
  adminConsent: "graph_auth_admin_consent",
  pending: "graph_auth_pending",
  checkConsent: "graph_auth_check_consent",
  refreshScopes: "graph_auth_refresh_scopes",
  consentSelf: "graph_auth_consent_self",
  tenantOf: "graph_auth_tenant_of",
  accountHint: "graph_auth_account_hint",
  cancel: "graph_auth_cancel",
  decideSwitch: "graph_auth_decide_switch",
} as const;

export function tauriAuth(invoke: Invoke | null = tauriInvoke()): GraphAuthProvider {
  if (!invoke) throw new Error(t("sync.tauriRuntimeMissing"));
  return {
    kind: "tauri",
    getConfig: () => invoke<GraphAuthConfig>(AUTH_COMMANDS.getConfig),
    setConfig: (patch) => invoke<GraphAuthConfig>(AUTH_COMMANDS.setConfig, { patch }),
    login: (hint) => invoke<GraphAccountInfo>(AUTH_COMMANDS.login, { hint: hint ?? null }),
    logout: () => invoke<void>(AUTH_COMMANDS.logout),
    account: () => invoke<GraphAccountInfo | null>(AUTH_COMMANDS.account),
    token: (forceRefresh = false) => invoke<string>(AUTH_COMMANDS.token, { forceRefresh }),
    adminConsentUrl: (tenant) => invoke<string>(AUTH_COMMANDS.adminConsentUrl, { tenant: tenant ?? null }),
    adminConsent: (tenant) => invoke(AUTH_COMMANDS.adminConsent, { tenant: tenant ?? null }),
    pending: () => invoke<GraphAccountInfo | null>(AUTH_COMMANDS.pending),
    checkConsent: () => invoke<GraphAccountInfo | null>(AUTH_COMMANDS.checkConsent),
    refreshScopes: () => invoke<GraphAccountInfo | null>(AUTH_COMMANDS.refreshScopes),
    consentSelf: (hint) => invoke<GraphAccountInfo>(AUTH_COMMANDS.consentSelf, { hint: hint ?? null }),
    tenantOf: (email) => invoke<string | null>(AUTH_COMMANDS.tenantOf, { email }),
    accountHint: () => invoke<string | null>(AUTH_COMMANDS.accountHint),
    cancel: () => invoke<void>(AUTH_COMMANDS.cancel),
    decideSwitch: (keepNew) => invoke<GraphAccountInfo | null>(AUTH_COMMANDS.decideSwitch, { keepNew }),
  };
}

/**
 * Anmeldung am Mock-Graph-Server: `POST <mock>/mock/login {user}` liefert Token und Konto.
 * `user` = E-Mail eines Mitarbeiters aus den Mock-Daten (Standard: erster Benutzer).
 *
 * Wie die Rust-Schicht (src-tauri/src/auth/mod.rs `Auth::login`): Hat ein Arbeitskonto nur das Konto erteilt
 * (Mock `--no-consent --nur-konto`), wartet die Anmeldung auf die IT (`pending`, `admin_consent_required: …`); ist die
 * Person Administrator, stimmt sie gleich für die ganze Firma zu (`/adminconsent`, ein Schritt). `checkConsent` prüft
 * still, `consentSelf` ist „Ich bin Administrator – für die ganze Firma zustimmen“.
 */
export function mockAuth(mockUrl: string, user?: string): GraphAuthProvider {
  const base = mockUrl.replace(/\/$/, "");
  let session: { token: string; account: GraphAccountInfo } | null = null;
  /** Konto vor der Anmeldung eines anderen (Kontowechsel-Rückfrage, wie die Rust-Schicht) */
  let previous: { token: string; account: GraphAccountInfo } | null = null;
  /** wartende Anmeldung (nur das Konto erteilt) */
  let waiting: GraphAccountInfo | null = null;
  let config: GraphAuthConfig = { clientId: "00000000-0000-0000-0000-00000000b3e6", tenantId: "mock-tenant", authorityHost: base, graphBaseUrl: `${base}/v1.0` };
  const ask = async () => {
    const res = await fetch(`${base}/mock/login`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ user }) });
    if (!res.ok) throw new Error(t("sync.mockSignin", { status: res.status }));
    return (await res.json()) as { access_token: string; account: GraphAccountInfo };
  };
  /** mehr als das Konto erteilt (persönliche Konten stimmen selbst zu) */
  const granted = (a: GraphAccountInfo) => a.tenantId === "9188040d-6c67-4c5b-b112-36a304b66dad" || a.scopes.some((x) => x.toLowerCase() !== "user.read");
  const adopt = (body: { access_token: string; account: GraphAccountInfo }) => {
    if (session && session.account.userId !== body.account.userId) previous = session;
    session = { token: body.access_token, account: body.account };
    waiting = null;
    return body.account;
  };
  const consentUrl = (tenant?: string) => `${base}/${tenant ?? config.tenantId}/v2.0/adminconsent?${new URLSearchParams({ client_id: config.clientId, scope: "https://graph.microsoft.com/.default", redirect_uri: "http://localhost" })}`;
  const orgConsent = async (tenant?: string) => {
    const res = await fetch(consentUrl(tenant), { redirect: "manual" }).catch(() => null);
    return !!res && (res.status === 302 || res.type === "opaqueredirect" || res.ok);
  };
  const login = async () => {
    let body = await ask();
    if (granted(body.account)) return adopt(body);
    waiting = body.account;
    if ((body.account.directoryRoles ?? []).includes("62e90394-69f5-4237-9190-012177145e10") && (await orgConsent(body.account.tenantId))) {
      body = await ask();
      if (granted(body.account)) return adopt(body);
    }
    // i18n-ignore (Fehlertext wie aus src-tauri/src/auth: die Oberfläche erkennt das Präfix, domain/consent.ts)
    throw new Error(`admin_consent_required: Freigabe fehlt für ${body.account.email} (Mandant ${body.account.tenantId}) – invalid_grant: AADSTS65001`);
  };
  return {
    kind: "mock",
    getConfig: async () => config,
    setConfig: async (patch) => (config = { ...config, ...patch }),
    login,
    logout: async () => {
      session = null;
      previous = null;
      waiting = null;
    },
    decideSwitch: async (keepNew) => {
      if (!keepNew && previous) session = previous;
      previous = null;
      return session?.account ?? null;
    },
    account: async () => session?.account ?? null,
    token: async (forceRefresh = false) => {
      // wartet die Anmeldung auf die IT, meldet nur die IT-Seite an (`checkConsent`) – wie die Rust-Schicht ohne Konto
      // i18n-ignore (Fehlertext wie aus src-tauri/src/auth)
      if (!session && waiting) throw new Error("interaction_required: Anmeldung wartet auf die Freigabe der IT");
      if (!session || forceRefresh) await login();
      return session!.token;
    },
    adminConsentUrl: async (tenant) => consentUrl(tenant),
    adminConsent: async (tenant) => ({ ok: await orgConsent(tenant) }),
    // Mock: neu anmelden liefert die aktuell erteilten Berechtigungen
    refreshScopes: async () => (session ? login() : null),
    pending: async () => waiting,
    checkConsent: async () => {
      if (!waiting) return null;
      const body = await ask();
      return granted(body.account) ? adopt(body) : null;
    },
    consentSelf: async () => {
      if (!(await orgConsent(waiting?.tenantId))) throw new Error("admin_consent_required: consent_declined: access_denied: error_subcode=cancel");
      const body = await ask();
      // i18n-ignore (Fehlertext wie aus src-tauri/src/auth)
      if (!granted(body.account)) throw new Error("admin_consent_required: Microsoft verlangt die Freigabe durch die IT");
      return adopt(body);
    },
  };
}

/** Delta-Links und Warteschlange im localStorage der Webview (bleibt in Tauri im App-Datenordner) */
export function localStorageKv(prefix = "bergwork-graph:"): KeyValueStore {
  const mem = new Map<string, string>();
  const ls = typeof localStorage !== "undefined" ? localStorage : null;
  return {
    async get<T>(key: string) {
      const raw = ls ? ls.getItem(prefix + key) : mem.get(key) ?? null;
      return raw ? (JSON.parse(raw) as T) : null;
    },
    async set(key, value) {
      if (value === null || value === undefined) {
        ls ? ls.removeItem(prefix + key) : mem.delete(key);
        return;
      }
      const raw = JSON.stringify(value);
      ls ? ls.setItem(prefix + key, raw) : mem.set(key, raw);
    },
  };
}

export function memoryKv(): KeyValueStore {
  const mem = new Map<string, unknown>();
  return {
    async get<T>(key: string) {
      return (mem.has(key) ? structuredClone(mem.get(key)) : null) as T | null;
    },
    async set(key, value) {
      if (value === null || value === undefined) mem.delete(key);
      else mem.set(key, structuredClone(value));
    },
  };
}
