// Rückfragen der Schnittstelle: „Claude Code möchte … – Erlauben?“ und die Freigabe eines neuen Clients.

import { useState } from "react";
import { Plug, ShieldAlert } from "../../ui/icons";
import { Btn, Checkbox, Dialog, Segments } from "../../ui/primitives";
import { nativeApi } from "../../platform/api";
import type { ApiScope, ConfirmPolicy } from "./ops";
import { useUIValue } from "../../store/ui";
import { dropPrompt, usePrompts, type Prompt } from "./prompts";
import "./api.css";
import { t } from "../../i18n";
import "../../i18n/api";
import "../../i18n/ansichten";

export const SCOPE_OPTIONS: { value: "read" | "write"; label: string }[] = [
  { value: "read", get label() { return t("api.read"); } },
  { value: "write", get label() { return t("api.readAndWrite"); } },
];

export const CONFIRM_OPTIONS: { value: ConfirmPolicy; label: string; tip: string }[] = [
  { value: "all", get label() { return t("api.everyChange"); }, get tip() { return t("api.confirmEveryChangeInThe"); } },
  { value: "delete", get label() { return t("api.deletionsOnly"); }, get tip() { return t("api.confirmDeletionsInTheApp"); } },
  { value: "none", get label() { return t("common.never"); }, get tip() { return t("api.neverAskScripts"); } },
];

export const scopesOf = (v: "read" | "write"): ApiScope[] => (v === "write" ? ["read", "write"] : ["read"]);

/** Diese Fenster kommen ungefragt nach vorn, während jemand tippt: der Fokus liegt auf dem Text, nicht auf dem ersten
 * Knopf – Enter und Leertaste lösen nichts aus und stellen nichts um (#388). */
const FOCUS_ON_TEXT = { tabIndex: -1, "data-autofocus": "" } as const;

export function ApiPrompts() {
  const prompts = usePrompts();
  const userAsked = useUIValue("dialog")?.type === "confirm";
  const first = prompts[0];
  if (!first) return null;
  // Eine offene Rückfrage des Nutzers hat Vorrang: die Frage eines Agenten wartet dahinter und geht nicht verloren
  if (first.kind === "agent") return userAsked ? null : <AgentPrompt key={first.key} prompt={first} />;
  return first.kind === "confirm" ? <ConfirmPrompt key={first.key} prompt={first} more={prompts.length - 1} /> : <PairPrompt key={first.key} prompt={first} />;
}

/** „Codex möchte berg:work Projects nutzen“ (`--mcp-install`, agent-requests.ts) */
function AgentPrompt({ prompt }: { prompt: Extract<Prompt, { kind: "agent" }> }) {
  return (
    <Dialog
      title={prompt.title}
      icon={<Plug size={18} />}
      onClose={() => prompt.resolve(false)}
      width={420}
      className="api-prompt"
      footer={
        <>
          <Btn variant="ghost" onClick={() => prompt.resolve(false)}>
            {t("api.agentDecline")}
          </Btn>
          <Btn variant="primary" onClick={() => prompt.resolve(true)}>
            {t("api.agentAllow")}
          </Btn>
        </>
      }
    >
      <ul className="api-prompt-items" {...FOCUS_ON_TEXT}>
        {prompt.items.map((x) => (
          <li key={x}>{x}</li>
        ))}
      </ul>
    </Dialog>
  );
}

function ConfirmPrompt({ prompt, more }: { prompt: Extract<Prompt, { kind: "confirm" }>; more: number }) {
  const { client, detail, destructive } = prompt.request;
  const [trust, setTrust] = useState(false);
  const answer = (ok: boolean) => {
    // still: Vertrauensstufe nicht gemerkt: die App fragt beim nächsten Mal erneut
    if (ok && trust) void nativeApi.updateClient(client.id, { confirm: destructive ? "none" : "delete" }).catch(() => undefined);
    prompt.resolve(ok);
  };
  return (
    <Dialog
      title={t("api.wantsToMakeAChange", { name: client.name })}
      icon={destructive ? <ShieldAlert size={18} /> : <Plug size={18} />}
      onClose={() => answer(false)}
      width={460}
      className="api-prompt"
      footer={
        <>
          {more > 0 && <span className="app-muted api-prompt-more">+{more} {t("common.more")}</span>}
          <Btn variant="ghost" onClick={() => answer(false)}>
            {t("api.decline")}
          </Btn>
          <Btn variant={destructive ? "danger" : "primary"} onClick={() => answer(true)}>
            {destructive ? t("api.allowDeletion") : t("api.allow")}
          </Btn>
        </>
      }
    >
      <p className="api-prompt-detail" {...FOCUS_ON_TEXT}>{detail}</p>
      <label className="api-prompt-trust">
        <Checkbox checked={trust} onChange={setTrust} label={destructive ? t("api.donTAskAgainFor") : t("api.onlyAskForDeletions")} />
        <span>{destructive ? t("api.donTAskAgainFor") : t("api.onlyAskForDeletions")}</span>
      </label>
    </Dialog>
  );
}

function PairPrompt({ prompt }: { prompt: Extract<Prompt, { kind: "pair" }> }) {
  const req = prompt.request;
  const [scope, setScope] = useState<"read" | "write">(req.scopes.includes("write") ? "write" : "read");
  const [confirm, setConfirm] = useState<ConfirmPolicy>("all");
  const answer = (approve: boolean) => {
    dropPrompt(prompt.key);
    void nativeApi.answerPairing(req.id, approve ? { approve, scopes: scopesOf(scope), confirm } : { approve });
  };
  return (
    <Dialog
      title={t("api.wantsAccess", { name: req.name })}
      icon={<Plug size={18} />}
      onClose={() => answer(false)}
      width={480}
      className="api-prompt"
      footer={
        <>
          <Btn variant="ghost" onClick={() => answer(false)}>
            {t("api.decline")}
          </Btn>
          <Btn variant="primary" onClick={() => answer(true)}>
            {t("api.allowAccess")}
          </Btn>
        </>
      }
    >
      <div className="api-prompt-rows" {...FOCUS_ON_TEXT}>
        <div className="api-prompt-row">
          <span>{t("common.allowed")}</span>
          <Segments label={t("common.scope")} value={scope} options={SCOPE_OPTIONS} onChange={setScope} />
        </div>
        {scope === "write" && (
          <div className="api-prompt-row">
            <span>{t("common.confirm")}</span>
            <Segments label={t("common.confirm")} value={confirm} options={CONFIRM_OPTIONS} onChange={setConfirm} />
          </div>
        )}
      </div>
    </Dialog>
  );
}
