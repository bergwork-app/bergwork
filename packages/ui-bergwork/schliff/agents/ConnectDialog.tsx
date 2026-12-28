// „KI-Assistent verbinden“ für die berg:work-Apps: je installiertem Assistenten (Claude Code, Codex, Claude Desktop,
// VS Code) eine Zeile mit Datei, aufklappbar genau dem Eintrag, der geschrieben wird, und Verbinden / Trennen.
// Kein Erklärtext (Rückmeldung 21.12.). Das Schreiben macht die App (Rust, crates/agent-connect) über `host`.

import { useEffect, useState } from "react";
import { Modal, copyText } from "../dialog/Modal";
import { CONNECT_TEXT } from "./connectText";
import "./agents.css";

export type ConnectLocale = "de" | "en";

export interface ConnectTarget {
  assistant: string;
  label: string;
  file?: string | null;
  method?: { kind: "cli" | "json" | "toml"; program?: string } | null;
  state: { kind: "missing" } | { kind: "off" } | { kind: "on"; current: boolean } | { kind: "manual"; reason: string };
  entry: string;
  connectedHere: boolean;
  backup?: string | null;
}

export interface ConnectHost {
  list(): Promise<ConnectTarget[]>;
  connect(assistant: string): Promise<ConnectTarget[]>;
  disconnect(assistant: string): Promise<ConnectTarget[]>;
}

export { CONNECT_TEXT } from "./connectText";

/** Verbindungen, die auf eine alte Programmdatei zeigen (z. B. verschobene AppImage): Hinweis beim Start */
export const staleTargets = (list: readonly ConnectTarget[]) => list.filter((t) => t.connectedHere && t.state.kind === "on" && !t.state.current);

export function ConnectDialog(props: { locale: ConnectLocale; host: ConnectHost; onClose: () => void; onError?: (message: string) => void }) {
  const t = CONNECT_TEXT[props.locale];
  const [list, setList] = useState<ConnectTarget[] | null>(null);
  const [busy, setBusy] = useState("");
  const [copied, setCopied] = useState("");
  const { host, onError } = props;
  useEffect(() => {
    let live = true;
    void host.list().then((l) => live && setList(l), (e: unknown) => onError?.(String(e)));
    return () => {
      live = false;
    };
  }, [host, onError]);

  const run = (assistant: string, action: "connect" | "disconnect") => {
    if (busy) return;
    setBusy(assistant);
    void host[action](assistant).then(setList, (e: unknown) => onError?.(String(e))).finally(() => setBusy(""));
  };

  const found = (list ?? []).filter((x) => x.state.kind !== "missing");
  const stateLine = (x: ConnectTarget) => {
    if (x.state.kind === "on") return !x.state.current ? t.stale : x.connectedHere ? t.connected : t.other;
    if (x.state.kind === "manual") return `${t.manual}: ${x.state.reason}`;
    return x.file ?? "";
  };

  return (
    <Modal title={t.title} closeLabel={t.close} onClose={props.onClose} className="bw-agents-window" wide>
      <div className="bw-agents">
        {list && !found.length ? <p className="bw-agents-note">{t.none}</p> : null}
        <ul className="bw-agents-list">
          {found.map((x) => {
            const on = x.state.kind === "on";
            const stale = x.state.kind === "on" && !x.state.current;
            const manual = x.state.kind === "manual";
            return (
              <li key={x.assistant} className="bw-agents-item" data-assistant={x.assistant}>
                <span className="bw-agents-name">{x.label}</span>
                <span className={`bw-agents-state${on && !stale ? " is-on" : ""}`} title={x.file ?? undefined}>{stateLine(x)}</span>
                <span className="bw-agents-actions">
                  {manual ? (
                    <button type="button" className="bw-modal-btn" onClick={() => void copyText(x.entry).then((ok) => ok && setCopied(x.assistant))}>
                      {copied === x.assistant ? t.copied : t.copy}
                    </button>
                  ) : on ? (
                    <>
                      {stale ? <button type="button" className="bw-modal-btn is-primary" disabled={!!busy} onClick={() => run(x.assistant, "connect")}>{t.reconnect}</button> : null}
                      <button type="button" className="bw-modal-btn" disabled={!!busy} onClick={() => run(x.assistant, "disconnect")}>{t.disconnect}</button>
                    </>
                  ) : (
                    <button type="button" className="bw-modal-btn is-primary" disabled={!!busy} onClick={() => run(x.assistant, "connect")}>{t.connect}</button>
                  )}
                </span>
                <details className="bw-agents-details bw-agents-written">
                  <summary>{t.written}</summary>
                  <pre className="bw-modal-preview">{`${x.method?.kind === "cli" ? "" : `${x.file ?? ""}\n\n`}${x.entry}${x.backup ? `\n\n${t.backup}: ${x.backup}` : ""}`}</pre>
                </details>
              </li>
            );
          })}
        </ul>
      </div>
    </Modal>
  );
}
