// Einstellungen → Verbindungen (nur Desktop-App): lokale Schnittstelle an/aus, Zugänge mit Token, Einrichtung für
// Claude Code / Codex / Claude Desktop zum Kopieren, Protokoll der letzten Aufrufe.

import { useCallback, useEffect, useMemo, useState } from "react";
import { nachladen } from "../../ui/nachladen";
import { Copy, KeyRound, Plug, Plus, Trash2 } from "../../ui/icons";
import { Btn, IconBtn, Segments, useBusy } from "../../ui/primitives";
import { SelectMenu } from "../../ui/menu";
import { confirmAction, toast } from "../../store/ui";
import { copyText } from "../../ui/clipboard";
import { fmtRelative } from "../../domain/dates";
import { nativeApi, type ApiLogEntry, type ApiStatus } from "../../platform/api";
import { Section, SetRow, Toggle } from "../onboarding/fields";
import { CONFIRM_OPTIONS, SCOPE_OPTIONS, scopesOf } from "./ApiPrompts";
import type { ApiClient, ConfirmPolicy } from "./ops";
import "./api.css";
import { t, useLang } from "../../i18n";
import { dateFormat } from "../../i18n/format";
import "../../i18n/api";
import { userError } from "../../ui/errors";
import "../../i18n/ansichten";

// „KI-Assistent verbinden“: gemeinsames Fenster der Designbasis, erst beim Klick geladen
const ConnectDialog = nachladen("assistent-verbinden", () => import("@bergwork/schliff/agents/ConnectDialog").then((m) => ({ default: m.ConnectDialog })));

/** Einrichtung der gängigen Clients (Token nur direkt nach dem Anlegen bekannt) */
export function clientSnippets(url: string, token: string, exe: string) {
  const mcp = `${url}/mcp`;
  return [
    { key: "claude-code", label: "Claude Code", text: `claude mcp add --transport http bergwork ${mcp} --header "Authorization: Bearer ${token}"` },
    { key: "codex", label: "Codex", text: `[mcp_servers.bergwork]\nurl = "${mcp}"\nhttp_headers = { Authorization = "Bearer ${token}" }` },
    {
      key: "claude-desktop",
      label: "Claude Desktop",
      text: JSON.stringify({ mcpServers: { bergwork: { command: exe || "bergwork-projects", args: ["--mcp-stdio"], env: { BERGWORK_TOKEN: token } } } }, null, 2),
    },
    { key: "curl", label: "curl", text: `curl -H "Authorization: Bearer ${token}" ${url}/api/v1/projects` },
  ];
}

const CONFIRM_SHORT: Record<ConfirmPolicy, string> = { get all() { return t("api.confirmEverything"); }, get delete() { return t("api.confirmDeletions"); }, get none() { return t("api.neverAsk"); } };

export function ConnectionsSettings() {
  const [status, setStatus] = useState<ApiStatus | null>(null);
  const [log, setLog] = useState<ApiLogEntry[]>([]);
  const [port, setPort] = useState("");
  const [form, setForm] = useState<{ name: string; scope: "read" | "write"; confirm: ConfirmPolicy } | null>(null);
  const [created, setCreated] = useState<{ client: ApiClient; token: string } | null>(null);
  const creating = useBusy();
  const [connecting, setConnecting] = useState(false);
  const lang = useLang();
  const connectHost = useMemo(() => ({
    list: () => nativeApi.agentTargets(),
    // Verbinden schaltet die Schnittstelle ein und legt einen Zugang an: danach Stand und Zugänge neu lesen
    connect: (a: string) => nativeApi.agentConnect(a).finally(() => refresh()),
    disconnect: (a: string) => nativeApi.agentDisconnect(a).finally(() => refresh()),
  }), []);

  const refresh = useCallback(() => {
    void nativeApi.status().then((s) => {
      setStatus(s);
      setPort(String(s.port));
    });
    void nativeApi.log().then(setLog);
  }, []);

  useEffect(() => {
    refresh();
    const offs = [nativeApi.onLog((e) => setLog((l) => [e, ...l].slice(0, 200))), nativeApi.onClients(refresh)];
    return () => offs.forEach((p) => void p.then((off) => off()));
  }, [refresh]);

  if (!status) return null;
  const fail = (e: unknown) => toast(userError(e, "api"));

  const configure = (patch: { enabled?: boolean; port?: number }) => void nativeApi.configure(patch).then((s) => (setStatus(s), setPort(String(s.port))), fail);
  const create = () => {
    if (!form?.name.trim()) return;
    return nativeApi.createClient(form.name.trim(), scopesOf(form.scope), form.scope === "write" ? form.confirm : "all").then((c) => {
      setCreated(c);
      setForm(null);
      refresh();
    }, fail);
  };
  const update = (id: string, patch: { scopes?: ApiClient["scopes"]; confirm?: ConfirmPolicy }) => void nativeApi.updateClient(id, patch).then(refresh, fail);
  const revoke = (c: ApiClient) =>
    confirmAction(t("api.revokeConnection", { name: c.name }), t("api.revoke"), () => void nativeApi.revokeClient(c.id).then(() => (created?.client.id === c.id && setCreated(null), refresh()), fail), { danger: true, body: t("api.theTokenWillStopWorking") });

  return (
    <>
      <Section title={t("api.interface")}>
        <SetRow label={t("api.assistant")}>
          <Btn onClick={() => setConnecting(true)}>{t("api.connectAssistant")}</Btn>
        </SetRow>
        {connecting && (
          <ConnectDialog locale={lang} host={connectHost} onClose={() => setConnecting(false)} onError={(m) => toast(userError(m, "api"))} />
        )}
        <SetRow icon={<Plug size={16} />} label={t("api.restAndMcpOnThis")} hint={status.error ?? (status.enabled ? t("api.apiV1Mcp", { url: status.url }) : t("api.off"))}>
          <Toggle label={t("api.interface")} on={status.enabled} onChange={(enabled) => configure({ enabled })} />
        </SetRow>
        <SetRow label={t("api.port")}>
          <input
            className="app-input api-port"
            aria-label={t("api.port")}
            inputMode="numeric"
            value={port}
            onChange={(e) => setPort(e.target.value.replace(/\D/g, ""))}
            onBlur={() => Number(port) !== status.port && configure({ port: Number(port) })}
            onKeyDown={(e) => e.key === "Enter" && Number(port) !== status.port && configure({ port: Number(port) })}
          />
        </SetRow>
      </Section>

      <Section
        title={t("api.connections")}
        actions={
          !form && (
            <Btn variant="ghost" icon={<Plus size={14} />} onClick={() => (setForm({ name: "", scope: "write", confirm: "all" }), setCreated(null))}>
              {t("api.newConnection")}
            </Btn>
          )
        }
      >
        {form && (
          <form
            className="api-new"
            onSubmit={(e) => {
              e.preventDefault();
              // Doppelklick/zweimal Enter legt keine zweite Verbindung an
              creating.run(create);
            }}
          >
            <input className="app-input" autoFocus data-autofocus aria-label={t("api.connectionName")} placeholder={t("api.nameEGClaudeCode")} value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} onKeyDown={(e) => e.key === "Escape" && (e.stopPropagation(), setForm(null))} />
            <div className="api-new-row">
              <Segments label={t("common.scope")} value={form.scope} options={SCOPE_OPTIONS} onChange={(scope) => setForm({ ...form, scope })} />
              {form.scope === "write" && <Segments label={t("common.confirm")} value={form.confirm} options={CONFIRM_OPTIONS} onChange={(confirm) => setForm({ ...form, confirm })} />}
            </div>
            <div className="api-new-row is-end">
              <Btn variant="ghost" onClick={() => setForm(null)}>
                {t("common.cancel")}
              </Btn>
              <Btn type="submit" variant="primary" disabled={!form.name.trim() || creating.on}>
                {t("common.create")}
              </Btn>
            </div>
          </form>
        )}

        {created && <NewToken created={created} status={status} onDone={() => setCreated(null)} />}

        {status.clients.length === 0 && !form && !created && <div className="api-empty">{t("api.noConnectionsYet")}</div>}
        <div className="api-clients">
          {status.clients.map((c) => (
            <div key={c.id} className="api-client">
              <KeyRound size={16} className="api-client-icon" />
              <span className="api-client-main">
                <span className="app-ellipsis">{c.name}</span>
                <span className="api-client-sub">{c.lastUsedAt ? t("api.last", { when: fmtRelative(c.lastUsedAt) }) : c.paired ? t("api.approvedNotUsedYet") : t("api.notUsedYet")}</span>
              </span>
              <SelectMenu<"read" | "write"> bare label={t("api.scope", { name: c.name })} value={c.scopes.includes("write") ? "write" : "read"} options={SCOPE_OPTIONS} onChange={(v) => update(c.id, { scopes: scopesOf(v) })} />
              {c.scopes.includes("write") && <SelectMenu<ConfirmPolicy> bare label={t("api.confirm", { name: c.name })} value={c.confirm} options={CONFIRM_OPTIONS.map((o) => ({ value: o.value, label: CONFIRM_SHORT[o.value] }))} onChange={(confirm) => update(c.id, { confirm })} />}
              <IconBtn small label={t("api.revoke")} icon={<Trash2 size={14} />} onClick={() => revoke(c)} />
            </div>
          ))}
        </div>
      </Section>

      <Section
        title={t("api.recentCalls")}
        actions={
          log.length > 0 && (
            <Btn variant="ghost" onClick={() => nativeApi.clearLog().then(() => setLog([]))}>
              {t("api.clear")}
            </Btn>
          )
        }
      >
        {log.length === 0 ? (
          <div className="api-empty">{t("api.noCallsYet")}</div>
        ) : (
          <div className="api-log" role="table" aria-label={t("api.recentCalls")}>
            {log.slice(0, 50).map((e, i) => (
              <div key={`${e.at}-${i}`} className="api-log-row" role="row">
                <span className="api-log-time" role="cell">
                  {dateFormat({ hour: "2-digit", minute: "2-digit", second: "2-digit" }).format(new Date(e.at))}
                </span>
                <span className="api-log-client app-ellipsis" role="cell">
                  {e.client}
                </span>
                <span className="api-log-target app-ellipsis" role="cell">
                  {e.target.startsWith("/") ? `${e.method} ${e.target}` : e.target}
                </span>
                <span className={`api-log-status${e.status >= 400 ? " is-error" : ""}`} role="cell">
                  {e.status}
                </span>
                <span className="api-log-ms" role="cell">
                  {e.ms} ms
                </span>
              </div>
            ))}
          </div>
        )}
      </Section>
    </>
  );
}

function NewToken({ created, status, onDone }: { created: { client: ApiClient; token: string }; status: ApiStatus; onDone: () => void }) {
  const snippets = clientSnippets(status.url, created.token, status.exe);
  const [tab, setTab] = useState(snippets[0]!.key);
  const snippet = snippets.find((s) => s.key === tab)!;
  return (
    <div className="api-token-box">
      <div className="api-token-line">
        <code className="api-token" aria-label={t("api.token")}>
          {created.token}
        </code>
        <IconBtn small label={t("api.copyToken")} icon={<Copy size={14} />} onClick={() => copyText(created.token, t("api.tokenCopied"))} />
      </div>
      <span className="api-token-hint">{t("api.onlyVisibleNow")}</span>
      <Segments label={t("api.client")} value={tab} options={snippets.map((s) => ({ value: s.key, label: s.label }))} onChange={setTab} />
      <div className="api-snippet">
        <pre>{snippet.text}</pre>
        <IconBtn small label={t("common.copy")} icon={<Copy size={14} />} onClick={() => copyText(snippet.text)} />
      </div>
      <div className="api-new-row is-end">
        <Btn variant="ghost" onClick={onDone}>
          {t("common.done")}
        </Btn>
      </div>
    </div>
  );
}
