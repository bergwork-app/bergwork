// Dialog „Neu aus Vorlage …“ (Rechtsklick im Dateien-Reiter): Vorlage wählen, Name, Platzhalter mit Werten sehen,
// optional zusätzlich als PDF, im aktuellen Ordner anlegen. Ohne Vorlagenordner: Ordner wählen (wer Vorlagen ändern darf).

import { meldeFehler } from "../../platform/hinweis-melden";
import { useEffect, useMemo, useState } from "react";
import { FileText, FolderCog } from "../../ui/icons";
import type { DialogProps } from "../registry";
import type { FileNode, ID, State } from "../../domain/types";
import { mutate, useAppState } from "../../store/store";
import { selectItem } from "../../store/nav";
import { toast } from "../../store/ui";
import { nodeById, rootById, rootLabel, type Target } from "../../domain/files";
import { companyFolderOptions, docTemplatesFor, documentName, setDocTemplatesFolder, sourceLabel, tokenValueFor, type DocTemplate } from "../../domain/doc-templates";
import { describeToken, displayPath, setTokenValue, type TokenInfo } from "../../domain/templates";
import { openDialog } from "../../store/ui";
import { hasRight } from "../../domain/onboarding";
import { Btn, Dialog, Empty } from "../../ui/primitives";
import { SelectMenu } from "../../ui/menu";
import { AppMark } from "../m365/OpenIn";
import { Toggle } from "../onboarding/fields";
import { createFromTemplate, pdfAvailable, templateTokens } from "./fromTemplate";
import { t as tr } from "../../i18n";
import "./fromTemplate.css";
import "../../i18n/ansichten";

type Request = { type: "doc-from-template"; target: Target; projectId: ID | null; templateId?: ID };

export default function FromTemplateDialog({ request, onClose }: DialogProps<Request>) {
  const s = useAppState();
  const { target, projectId } = request;
  const list = useMemo(() => docTemplatesFor(s, projectId), [s, projectId]);
  const [picked, setPicked] = useState<ID | null>(request.templateId ?? list[0]?.node.id ?? null);
  const template = list.find((d) => d.node.id === picked) ?? list[0];
  const [name, setName] = useState<string | null>(null);
  const [pdf, setPdf] = useState(false);
  const [busy, setBusy] = useState(false);
  const [tokens, setTokens] = useState<string[] | null>(null);
  const value = useMemo(() => tokenValueFor(s, projectId), [s, projectId]);
  const canPdf = pdfAvailable();
  const folder = target.parentId ? nodeById(s, target.parentId)?.name : rootLabel(s, rootById(s, target.rootId));

  useEffect(() => {
    setTokens(null);
    setName(null);
    if (!template) return;
    let live = true;
    templateTokens(template.node.id)
      .then((t) => live && setTokens(t))
      .catch(() => live && setTokens([]));
    return () => {
      live = false;
    };
  }, [template?.node.id]); // eslint-disable-line react-hooks/exhaustive-deps

  const fileName = name ?? (template ? documentName(s, template.node, projectId) : "");
  const missing = (tokens ?? []).filter((t) => value(t) === null);

  const create = async () => {
    if (!template || busy) return;
    setBusy(true);
    try {
      const r = await createFromTemplate({ templateId: template.node.id, target, projectId, name: fileName, pdf: pdf && canPdf });
      onClose();
      selectItem(r.fileId);
      toast(r.missing.length ? tr("docTemplates.createdMissing", { count: r.missing.length }) : tr("docTemplates.createdToast", { name: fileName }));
    } catch (err) {
      setBusy(false);
      meldeFehler(err, { key: "dateien:vorlage", bereich: "dateien", was: tr("docTemplates.failed"), laut: true });
    }
  };

  // Gruppen: Projektvorlage zuerst, dann Unternehmen (mit Unterordnern)
  const groups = useMemo(() => {
    const out = new Map<string, DocTemplate[]>();
    for (const d of list) {
      const key = sourceLabel(s, d, projectId);
      out.set(key, [...(out.get(key) ?? []), d]);
    }
    return [...out];
  }, [list, s, projectId]);

  return (
    <Dialog
      title={tr("docTemplates.title")}
      icon={<FileText size={18} />}
      onClose={onClose}
      width={760}
      className="dt-dialog"
      footer={
        list.length ? (
          <>
            <span className="app-muted dt-target app-ellipsis">{tr("docTemplates.into", { folder: folder ?? "" })}</span>
            <Btn variant="ghost" onClick={onClose}>
              {tr("common.cancel")}
            </Btn>
            <Btn variant="primary" disabled={!template || busy || !fileName.trim()} onClick={() => create()}>
              {busy ? tr("docTemplates.creating") : tr("docTemplates.create")}
            </Btn>
          </>
        ) : undefined
      }
    >
      {!list.length ? (
        <NoFolder s={s} />
      ) : (
        <div className="dt-body">
          <div className="dt-list" role="listbox" aria-label={tr("docTemplates.templates")}>
            {groups.map(([label, items]) => (
              <div key={label} className="dt-group">
                <div className="dt-group-head">{label}</div>
                {items.map((d) => (
                  <TemplateRow key={d.node.id} node={d.node} on={d.node.id === template?.node.id} onPick={() => setPicked(d.node.id)} onOpen={() => void create()} />
                ))}
              </div>
            ))}
          </div>
          <div className="dt-form">
            <label className="dt-field">
              <span className="dt-label">{tr("common.name")}</span>
              <input className="app-input" aria-label={tr("common.name")} value={fileName} onChange={(e) => setName(e.target.value)} onKeyDown={(e) => e.key === "Enter" && void create()} />
            </label>
            <div className="dt-tokens" aria-live="polite">
              <span className="dt-label">{tr("docTemplates.placeholders")}</span>
              {tokens === null ? (
                <span className="app-muted">…</span>
              ) : !tokens.length ? (
                <span className="app-muted">{tr("docTemplates.noPlaceholders")}</span>
              ) : (
                <div className="dt-token-list">
                  {tokens.map((t) => {
                    const v = value(t);
                    const info = describeToken(t, { project: s.projects.find((p) => p.id === projectId), state: s });
                    return (
                      <div key={t} className={`dt-token${v === null ? " is-missing" : ""}`}>
                        <code data-tip={info.label}>f{`{${displayPath(t)}}`}</code>
                        {v === null ? (
                          <MissingValue info={info} projectId={projectId} />
                        ) : (
                          <span className="app-ellipsis" data-tip={`${info.label} · ${originLabel(info)}`}>
                            {v.split("\n").join(", ")}
                          </span>
                        )}
                      </div>
                    );
                  })}
                </div>
              )}
              {missing.length > 0 && <span className="dt-hint">{tr("docTemplates.missingHint")}</span>}
            </div>
            {canPdf && (
              <label className="dt-pdf">
                <Toggle label={tr("docTemplates.alsoPdf")} on={pdf} onChange={setPdf} />
                <span>{tr("docTemplates.alsoPdf")}</span>
              </label>
            )}
          </div>
        </div>
      )}
    </Dialog>
  );
}

/** Woher ein Wert kommt (Tooltip im Dialog) */
function originLabel(info: TokenInfo): string {
  switch (info.origin.kind) {
    case "project":
      return tr("fill.sourceProject");
    case "variable":
      return tr("fill.sourceVariable");
    case "role":
      return tr("fill.sourceRole");
    case "me":
      return tr("fill.fromAccount");
    case "company":
      return tr("fill.fromCompany");
    case "today":
      return tr("fill.fromToday");
    default:
      return "";
  }
}

/** Lücke: gleich nachtragen (Projektnummer/-name, Variable) bzw. Weg zur Rolle zeigen */
function MissingValue({ info, projectId }: { info: TokenInfo; projectId: ID | null }) {
  const [text, setText] = useState("");
  const inline = projectId && (info.origin.kind === "variable" || (info.origin.kind === "project" && info.origin.field !== "title"));
  const save = () => {
    if (!projectId || !text.trim()) return;
    mutate(tr("fill.filledIn", { label: info.label }), (d) => void setTokenValue(d, projectId, info.origin, text));
    setText("");
  };
  if (inline)
    return (
      <span className="dt-fill">
        <input className="app-input" aria-label={tr("fill.fillIn", { label: info.label })} placeholder={tr("fill.missing", { label: info.label })} value={text} onChange={(e) => setText(e.target.value)} onKeyDown={(e) => e.key === "Enter" && (e.preventDefault(), e.stopPropagation(), save())} onBlur={save} />
      </span>
    );
  return (
    <span className="dt-fill">
      <span className="app-ellipsis">{info.status === "unknown" ? tr("fill.unknown") : tr("fill.missing", { label: info.label })}</span>
      {projectId && info.origin.kind === "role" && (
        <button type="button" className="dt-link" onClick={() => openDialog({ type: "project-settings", projectId, section: "roles" })}>
          {tr("fill.assignRole")}
        </button>
      )}
    </span>
  );
}

function TemplateRow({ node, on, onPick, onOpen }: { node: FileNode; on: boolean; onPick: () => void; onOpen: () => void }) {
  return (
    <button type="button" role="option" aria-selected={on} className={`dt-row${on ? " is-on" : ""}`} onClick={onPick} onDoubleClick={onOpen}>
      <AppMark app="word" />
      <span className="app-ellipsis">{node.name}</span>
    </button>
  );
}

/** Noch kein Vorlagenordner: wählen (wer Vorlagen ändern darf), sonst kurzer Hinweis */
function NoFolder({ s }: { s: State }) {
  const allowed = hasRight(s, "editTemplates");
  const options = companyFolderOptions(s);
  const current = s.setup?.docTemplatesFolder;
  return (
    <Empty
      icon={<FolderCog size={20} />}
      action={
        allowed && options.length ? (
          <SelectMenu
            className="ob-select"
            label={tr("docTemplates.folder")}
            value={current ?? ""}
            placeholder={tr("docTemplates.chooseFolder")}
            options={options}
            onChange={(v) => mutate(tr("docTemplates.folderChosen"), (d) => setDocTemplatesFolder(d, v))}
          />
        ) : undefined
      }
    >
      {current ? tr("docTemplates.emptyFolder", { folder: current.split("/").join(" › ") }) : allowed ? tr("docTemplates.noFolder") : tr("docTemplates.noFolderAsk")}
    </Empty>
  );
}
