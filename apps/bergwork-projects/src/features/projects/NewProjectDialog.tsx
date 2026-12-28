// Neues Projekt als geführter Ablauf: Quelle (Vorlage / vorhandener Ordner / leer) → Projekt → Ablage → Team →
// Verknüpfungen (Outlook, Teams, OneNote) → Mailanhänge → Eigenschaften und Rollen → Vorschau → anlegen.
// Jeder Schritt ist mit Vorgaben aus Vorlage bzw. Unternehmen vorbelegt; „Anlegen“ geht jederzeit.

import { projectTitle } from "../../domain/selectors";
import { bezeichnungProblem, nameFor, siblingNames } from "../../domain/naming";
import { moduleOn } from "../../domain/modules";
import { useMemo, useState } from "react";
import {
  CheckSquare, ChevronDown, ChevronRight, Cloud, Columns3, Contact2, Eye, FilePlus2, Folder, FolderInput, FolderTree as FolderTreeIcon, KeyRound, LayoutTemplate, Link2, Mail, MessageSquare,
  NotebookPen, Plus, RefreshCw, Trash2, Users, Variable as VariableIcon, Zap,
} from "../../ui/icons";
import type { DialogProps } from "../registry";
import type { ID, ProjectLinkOptions, State, StorageLocation, TaskColor, TemplateFolder, VariableType } from "../../domain/types";
import { getState, mutate, useAppState } from "../../store/store";
import { navigate } from "../../store/nav";
import { toast } from "../../store/ui";
import { folderTreeOf, formatValue, instantiate, validateNewProject, VARIABLE_TYPES, type ExtraVariable, type InstantiateInput } from "../../domain/templates";
import { hasRight } from "../../domain/onboarding";
import {
  childStorage, companySetup, currentDevice, detectFolders, ignoreFolder, isMobileDevice, linksFor, projectFolderName, storageUrl, syncLibrary, syncState,
} from "../../domain/workspace";
import { libraryForUrl, tenantLibraries } from "../../domain/onboarding-setup";
import { fmtDate } from "../../domain/dates";
import { Avatar, Btn, Checkbox, Dialog, FormRow, IconBtn, ProjectIcon, TASK_COLORS, projectColor, useMobile } from "../../ui/primitives";
import { SelectMenu } from "../../ui/menu";
import { IconPicker, usePopover } from "../../ui/popover";
import { Emoji, typeEmoji } from "../../ui/emoji";
import { DateField } from "../tasks/datefields";
import { StatusTag } from "../../ui/statusIcons";
import { LevelAutomations } from "../automations/LevelAutomationsLazy";
import type { AutomationOverride } from "../../domain/automations";
import { ExtLink, LinksEditor, NOTES_LABEL, Section, SetRow, SetupLayout, StorageText, Toggle, linksSummary, type NavItem } from "../onboarding/fields";
import { numbersKnown, suggestNumber } from "../../domain/numbering";
import { storageOfNode, subfoldersOf } from "../../domain/folder-projects";
import { descendantsOf, nodeById } from "../../domain/files";
import { suggestTemplate, type DetectedFolder } from "../../domain/workspace";
import "./projects.css";
import { t as tr } from "../../i18n";
import { currencyOf, currencySymbol } from "../../domain/regional";
import { attachMailToProject, firstContactRole, mailProjectSeed } from "../../domain/project-from-mail";
import { MailFrom } from "./MailFrom";
import "../../i18n/ansichten";

/** Beliebiger Ordner der Ablage als Ordnerquelle (wie ein Eintrag aus „Ordner ohne Projekt“, Inhalt bleibt im Ordner) */
function nodeFolder(s: State, nodeId: ID): { nodeId: ID; detected: DetectedFolder } | null {
  const node = nodeById(s, nodeId);
  const storage = node && storageOfNode(s, node);
  if (!node || !storage) return null;
  const folders = subfoldersOf(s, node.id);
  const files = descendantsOf(s, node.id).filter((f) => f.kind === "file" && !f.trashedAt).map((f) => ({ path: "", name: f.name, mime: f.mime ?? "", size: f.size ?? 0 }));
  return {
    nodeId,
    detected: {
      candidate: { id: `node:${nodeId}`, name: node.name, storage, modifiedAt: node.modifiedAt, modifiedBy: node.modifiedBy, folders, files },
      name: node.name,
      suggestedTemplateId: suggestTemplate(s, folders)?.templateId ?? null,
    },
  };
}

/** Farbe für ein neues Projekt: die bisher seltenste der Palette, damit die Projektliste bunt gemischt bleibt */
export function freshProjectColor(s: State): TaskColor {
  const used = new Map<TaskColor, number>();
  for (const p of s.projects) used.set(projectColor(p), (used.get(projectColor(p)) ?? 0) + 1);
  const palette = TASK_COLORS.map((c) => c.color).filter((c) => c !== "default" && c !== "grey");
  return palette.reduce((best, c) => ((used.get(c) ?? 0) < (used.get(best) ?? 0) ? c : best), palette[0]!);
}

/** Fehlertexte der Bezeichnung (markieren den Schritt „Projekt“) */
const BEZ_ERRORS = () => [tr("bez.badChars", { chars: "" }).replace(/\s*$/, ""), tr("bez.trailingDot"), tr("bez.reserved"), tr("bez.tooLong"), tr("bez.exists")];

type Source = "template" | "folder" | "empty";
type Step = "source" | "project" | "storage" | "team" | "links" | "attachments" | "details" | "preview";

export default function NewProjectDialog({ request, onClose }: DialogProps<{ type: "new-project"; templateId?: ID; folderId?: ID; nodeId?: ID; fromConversation?: ID }>) {
  const s = useAppState();
  // „Neues Projekt aus Mail“ (Ziehen auf die Projektleiste, Rechtsklick): was sich deterministisch aus der Mail ergibt
  const [mailSeed] = useState(() => (request.fromConversation ? mailProjectSeed(s, request.fromConversation) : null));
  const mobile = useMobile();
  const setup = companySetup(s);
  const active = s.templates.filter((t) => t.active);
  const detected = detectFolders(s);
  // „Als Projekt …“ auf einen beliebigen Ordner im Dateien-Reiter: wie ein gefundener Ordner vorbelegen
  const [fromNode] = useState(() => (request.nodeId ? nodeFolder(s, request.nodeId) : null));
  const initialFolder = detected.find((f) => f.candidate.id === request.folderId) ?? fromNode?.detected;

  const [source, setSource] = useState<Source>(initialFolder ? "folder" : request.templateId || active.length ? "template" : "empty");
  // vorhandener Ordner: keine Vorlage, solange niemand eine wählt (der Vorschlag steht nur daneben)
  const [templateId, setTemplateId] = useState<ID | null>(initialFolder ? null : request.templateId ?? active[0]?.id ?? null);
  const [folderId, setFolderId] = useState<ID | null>(initialFolder?.candidate.id ?? null);
  const [name, setName] = useState(initialFolder?.name ?? mailSeed?.name ?? "");
  // Nummer optional: Vorschlag nur bei eingeschaltetem Schema, nie aus dem Ordnernamen gelesen
  const [number, setNumber] = useState(() => suggestNumber(s, initialFolder ? null : request.templateId ?? active[0]?.id));
  // Nummer folgt dem Schema der gewählten Vorlage, bis jemand sie selbst ändert
  const [numberTouched, setNumberTouched] = useState(false);
  const [icon, setIcon] = useState<string | null>(null);
  const [iconColor, setIconColor] = useState<TaskColor | null>(null);
  const [freshColor] = useState(() => freshProjectColor(s));
  const [library, setLibrary] = useState<StorageLocation>(setup.projectsStorage);
  const [addTemplateFolders, setAddTemplateFolders] = useState(true);
  const [noFolder, setNoFolder] = useState(false);
  const [ownerId, setOwnerId] = useState<ID>(s.me);
  const [members, setMembers] = useState<ID[]>([]);
  const [links, setLinks] = useState<ProjectLinkOptions | null>(null);
  // Etappe 7: Automationen dieses Projekts (geerbt aus Unternehmen/Vorlage), Abweichungen bis zum Anlegen
  const [autoDraft, setAutoDraft] = useState<Record<ID, AutomationOverride>>({});
  const [values, setValues] = useState<Record<string, string>>({});
  // eigene Eigenschaften nur dieses Projekts (zusätzlich zur Vorlage); `id` nur für die Zeilen
  const [extra, setExtra] = useState<(ExtraVariable & { id: number })[]>([]);
  const editExtra = (id: number, patch: Partial<ExtraVariable>) => setExtra((xs) => xs.map((x) => (x.id === id ? { ...x, ...patch } : x)));
  const [roles, setRoles] = useState<Record<string, ID[]>>(() => {
    const role = mailSeed?.contactId ? firstContactRole(s, request.templateId ?? active[0]?.id ?? null) : undefined;
    return role ? { [role.key]: [mailSeed!.contactId!] } : {};
  });
  const [rolePeople, setRolePeople] = useState<Record<string, ID[]>>({});
  const [step, setStep] = useState<Step>(initialFolder ? "project" : "source");
  const [tried, setTried] = useState(false);
  const iconPop = usePopover();

  const effectiveTemplate = source === "empty" ? null : templateId;
  const template = s.templates.find((t) => t.id === effectiveTemplate);
  const candidate = source === "folder" ? s.folderCandidates?.find((c) => c.id === folderId) ?? fromNode?.detected.candidate : undefined;
  const nodeMode = !!fromNode && source === "folder" && folderId === fromNode.detected.candidate.id;
  const effLinks = links ?? linksFor(s, effectiveTemplate);
  // Ordner und alle Objekte heißen wie die Bezeichnung (domain/naming.ts)
  const named = { name: name || tr("common.newProject") };
  const storage = source === "folder" ? candidate?.storage : childStorage(library, projectFolderName(name));
  const allowed = hasRight(s, "createProjects");
  const look = { id: "new", icon: icon ?? template?.icon ?? "folder-kanban", iconColor: iconColor ?? template?.iconColor ?? freshColor };

  const input: InstantiateInput = {
    templateId: effectiveTemplate,
    name,
    number,
    icon: icon ?? undefined,
    ownerId,
    memberIds: members,
    variables: values,
    ...(extra.length ? { extraVariables: extra.map(({ label, type, value }) => ({ label, type, value })) } : {}),
    roleContacts: roles,
    rolePeople,
    storage: source === "folder" || noFolder ? undefined : storage,
    noFolder: source !== "folder" && noFolder,
    fromFolderId: source === "folder" && !nodeMode ? folderId ?? undefined : undefined,
    fromNodeId: nodeMode ? fromNode!.nodeId : undefined,
    addTemplateFolders,
    links: effLinks,
    ...(Object.keys(autoDraft).length ? { automationOverrides: autoDraft } : {}),
  };
  const errors = [...(source === "folder" && !candidate ? [tr("projects.chooseFolder")] : []), ...validateNewProject(s, input)];
  const nameProblem = source === "folder" ? null : bezeichnungProblem(name.trim() || tr("common.newProject"), siblingNames(s));

  // Vorschau: Projekt in einer Kopie anlegen, ohne den Zustand zu verändern
  const preview = useMemo(() => {
    const copy = structuredClone(getState());
    const id = instantiate(copy, input);
    const p = copy.projects.find((x) => x.id === id)!;
    return {
      folders: folderTreeOf(copy, `root:${id}`),
      tasks: copy.tasks.filter((t) => t.projectId === id),
      buckets: copy.buckets.filter((b) => b.projectId === id),
      drafts: copy.mails.filter((m) => m.isDraft && copy.conversations[m.conversationId] === id),
      mailboxes: p.outlookFolderIds.map((f) => copy.mailboxes.find((m) => f.startsWith(`${m.id}:`))?.address ?? f),
      variables: p.variables,
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [JSON.stringify(input), s]);

  const pickTemplate = (id: ID | null, src: Source = source) => {
    setTemplateId(id);
    setLinks(null);
    setAutoDraft({});
    if (!numberTouched) setNumber(suggestNumber(s, src === "empty" ? null : id));
  };
  const pickSource = (next: Source) => {
    setSource(next);
    if (!numberTouched && next !== "folder") setNumber(suggestNumber(s, next === "empty" ? null : templateId));
  };
  const suggested = suggestNumber(s, effectiveTemplate);
  const pickFolder = (id: ID) => {
    const f = [...(fromNode ? [fromNode.detected] : []), ...detected].find((x) => x.candidate.id === id);
    if (!f) return;
    setFolderId(id);
    setName(f.name);
  };

  const create = () => {
    setTried(true);
    if (errors.length || !allowed) return;
    let id = "";
    mutate(tr("common.projectCreated"), (d) => {
      id = instantiate(d, input);
      d.projects.find((p) => p.id === id)!.iconColor = look.iconColor;
      if (mailSeed) attachMailToProject(d, id, mailSeed);
    });
    onClose();
    navigate({ projectId: id, tab: mailSeed ? "mail" : "files", item: mailSeed ? mailSeed.conversationId : undefined });
    toast(tr("projects.created", { value: name.trim() || tr("common.newProject") }));
  };

  const inherited = template?.variables ?? [];
  const namedExtra = extra.filter((x) => x.label.trim());
  const detailLabels = [...(template?.variables ?? []).map((v) => tr("projects.missing", { label: v.label })), ...(template?.roles ?? []).map((r) => tr("projects.missing", { label: r.label }))];
  const missing = (keys: string[]) => (tried && errors.some((e) => keys.some((k) => e.startsWith(k))) ? ("open" as const) : undefined);
  const nav: NavItem<Step>[] = [
    { key: "source", label: tr("common.source"), icon: <FolderInput size={16} />, value: source === "folder" ? candidate?.name ?? tr("common.folder") : source === "template" ? template?.name ?? tr("projects.template") : tr("common.empty"), state: missing([tr("projects.chooseFolder")]) },
    { key: "project", label: tr("common.project"), icon: <ProjectIcon project={look} />, value: name || number, state: missing([tr("bez.missing"), ...BEZ_ERRORS(), tr("common.projectNumber")]) },
    { key: "storage", label: tr("common.storage"), icon: <Cloud size={16} />, value: noFolder && source !== "folder" ? tr("projects.later") : storage?.path.split("/").pop(), state: missing([tr("projects.folderBelongsTo")]) },
    { key: "team", label: tr("common.team"), icon: <Users size={16} />, value: ((n) => (n === 0 ? tr("projects.nobody") : n === 1 ? tr("projects.n1Person") : tr("projects.people", { count: n })))(new Set([ownerId, ...members].filter(Boolean)).size) },
    { key: "links", label: tr("common.links"), icon: <Link2 size={16} />, value: linksSummary(effLinks) },
    { key: "attachments", label: tr("shell.automations"), icon: <Zap size={16} /> },
    {
      key: "details",
      label: tr("projects.propertiesAndRoles"),
      icon: <VariableIcon size={16} />,
      value: inherited.length + namedExtra.length ? tr("projects.of", { count: inherited.filter((v) => values[v.key] ?? v.value).length + namedExtra.filter((x) => x.value).length, count2: inherited.length + namedExtra.length }) : undefined,
      state: missing(detailLabels),
    },
    { key: "preview", label: tr("common.preview"), icon: <Eye size={16} /> },
  ];
  const index = nav.findIndex((n) => n.key === step);
  const go = (k: Step) => setStep(k);

  return (
    <Dialog confirmDiscard
      title={tr("common.newProject")}
      onClose={onClose}
      width={980}
      className="ob-dialog np-flow"
      footer={
        <>
          <span className="np-error" style={{ flex: 1 }}>
            {!allowed ? tr("projects.creatingProjectsIsRestrictedIn") : tried && errors.length > 0 ? errors[0] : null}
          </span>
          {index > 0 && (
            <Btn variant="ghost" onClick={() => go(nav[index - 1]!.key)}>
              {tr("common.back")}
            </Btn>
          )}
          {index < nav.length - 1 && <Btn onClick={() => go(nav[index + 1]!.key)}>{tr("common.next")}</Btn>}
          <Btn variant="primary" disabled={!allowed} onClick={create}>
            {tr("common.createProject")}
          </Btn>
        </>
      }
    >
      <SetupLayout nav={nav} active={step} onSelect={go}>
        {step === "source" && (
          <>
            {mailSeed && <MailFrom s={s} seed={mailSeed} role={firstContactRole(s, effectiveTemplate)} />}
            <div className="ob-choices" role="radiogroup" aria-label={tr("common.source")}>
              <Choice on={source === "template"} icon={<LayoutTemplate size={18} className="app-fg-purple" />} title={tr("projects.template")} sub={tr("projects.templates", { count: active.length })} onClick={() => pickSource("template")} />
              <Choice on={source === "folder"} icon={<FolderInput size={18} className="app-fg-blue" />} title={tr("common.existingFolder")} sub={tr("projects.withoutProject", { count: detected.length })} onClick={() => pickSource("folder")} />
              <Choice on={source === "empty"} icon={<FilePlus2 size={18} className="app-fg-green" />} title={tr("common.empty")} sub={tr("projects.folderOnly")} onClick={() => pickSource("empty")} />
            </div>
            {source === "template" && (
              <Section title={tr("projects.template")}>
                <TemplatePicks s={s} value={templateId} onChange={pickTemplate} />
              </Section>
            )}
            {source === "folder" && (
              <>
                <Section title={tr("projects.folderInTheProjectStorage")}>
                  <div className="ob-list" role="radiogroup" aria-label={tr("common.folder")}>
                    {(fromNode ? [fromNode.detected, ...detected] : detected).map((f) => (
                      <div key={f.candidate.id} className="np-folder-row">
                        <button type="button" role="radio" aria-checked={folderId === f.candidate.id} className={`ob-pick${folderId === f.candidate.id ? " is-on" : ""}`} onClick={() => pickFolder(f.candidate.id)}>
                          <span className="ob-radio" />
                          <Folder size={16} className="app-fg-blue" />
                          <span className="ob-item-main">
                            <span>{f.candidate.name}</span>
                            <span className="ob-item-sub">
                              {fmtDate(f.candidate.modifiedAt, { year: true })} · {s.people.find((p) => p.id === f.candidate.modifiedBy)?.name} · {f.candidate.files.length} {tr("common.files")}
                            </span>
                          </span>
                          {f.suggestedTemplateId && <span className="app-tag is-purple" data-tip={tr("bez.templateSuggested")}>{tr("bez.fitsTemplate", { name: s.templates.find((t) => t.id === f.suggestedTemplateId)?.name ?? "" })}</span>}
                        </button>
                        {f !== fromNode?.detected && (
                          <Btn variant="ghost" onClick={() => mutate(tr("common.noProject"), (d) => ignoreFolder(d, f.candidate.id))}>
                            {tr("common.noProject")}
                          </Btn>
                        )}
                      </div>
                    ))}
                    {!detected.length && <span className="app-muted ob-item">{tr("projects.allFoldersInAreProjects", { site: setup.projectsStorage.site })}</span>}
                  </div>
                </Section>
                <Section title={tr("projects.applyTemplate")}>
                  <TemplatePicks s={s} value={templateId} onChange={pickTemplate} allowNone />
                </Section>
              </>
            )}
          </>
        )}

        {step === "project" && (
          <>
            <div className="np-title">
              <button type="button" className="np-icon-btn" aria-label={tr("common.iconAndColor")} data-tip={tr("common.iconAndColor")} aria-expanded={iconPop.isOpen} onClick={(e) => iconPop.open(e.currentTarget)}>
                <ProjectIcon project={look} size={28} />
              </button>
              {iconPop.render(() => <IconPicker colors={false} renderIcon={(name) => <Emoji name={typeEmoji(name)} size={18} />} icon={look.icon} color={look.iconColor} onIcon={setIcon} onColor={setIconColor} />, { label: tr("common.iconAndColor") })}
              <input
                className={`app-bare np-name${(tried || name) && nameProblem ? " is-invalid" : ""}`}
                data-autofocus
                placeholder={tr("bez.label")}
                aria-label={tr("bez.label")}
                value={name}
                readOnly={source === "folder"}
                onChange={(e) => setName(e.target.value)}
                onKeyDown={(e) => e.key === "Enter" && go("storage")}
              />
            </div>
            <div className={`np-name-hint${(tried || name) && nameProblem ? " is-error" : ""}`}>{(tried || name) && nameProblem ? nameProblem : source === "folder" ? tr("bez.fromFolder") : tr("bez.hint")}</div>
            <SetRow label={tr("common.projectNumber")} hint={suggested ? (numbersKnown(s) ? tr("projects.nextAvailable", { nextProjectNumber: suggested }) : tr("numbering.unsure", { number: suggested })) : tr("bez.numberOptional")}>
              <input
                className={`app-input${tried && errors.some((e) => e.startsWith(tr("common.projectNumber"))) ? " is-invalid" : ""}`}
                aria-label={tr("common.projectNumber")}
                placeholder={suggested ? undefined : tr("common.empty")}
                value={number}
                onChange={(e) => {
                  setNumber(e.target.value);
                  setNumberTouched(true);
                }}
              />
            </SetRow>
            {source !== "empty" && (
              <SetRow label={tr("projects.template")} hint={template ? `v${template.version}` : undefined}>
                <SelectMenu
                  className="ob-select"
                  label={tr("projects.template")}
                  value={templateId ?? ""}
                  options={[...active.map((t) => ({ value: t.id, label: t.name, icon: <ProjectIcon project={t} />, hint: `v${t.version}` })), { value: "", label: tr("common.none") }]}
                  onChange={(v) => pickTemplate(v || null)}
                />
              </SetRow>
            )}
          </>
        )}

        {step === "storage" && (
          <>
            <Section title={tr("projects.projectFolder")} actions={storage && source === "folder" ? <ExtLink app="sharepoint" href={storageUrl(storage)} quiet>{tr("common.openInSharepoint")}</ExtLink> : undefined}>
              {source === "folder" ? (
                <>
                  <SetRow icon={<Folder size={16} className="app-fg-blue" />} label={candidate ? <StorageText loc={candidate.storage} bare /> : tr("projects.noFolderChosen")} />
                  {template && (
                    <SetRow label={tr("projects.addTheTemplateSMissing")}>
                      <Toggle label={tr("projects.addTheTemplateSMissing")} on={addTemplateFolders} onChange={setAddTemplateFolders} />
                    </SetRow>
                  )}
                </>
              ) : (
                <>
                  <SetRow label={tr("projects.createOrLinkTheFolder")}>
                    <Toggle label={tr("projects.createOrLinkTheFolder")} on={noFolder} onChange={setNoFolder} />
                  </SetRow>
                  {!noFolder && (
                    <>
                      <SetRow label={tr("common.library")}>
                        <SelectMenu
                          className="ob-select"
                          label={tr("common.library")}
                          value={library.url}
                          options={tenantLibraries(s).map((l) => ({ value: l.url, label: `${l.site} › ${l.library}`, icon: <Cloud size={15} />, hint: l.url === setup.projectsStorage.url ? tr("common.mainStorage") : undefined }))}
                          // Hauptablage mit ihrem Unterordner (die Liste kennt nur Bibliotheken – sonst landete das Projekt in der Bibliothekswurzel, Audit Projekte P3)
                          onChange={(v) => setLibrary(libraryForUrl(s, v))}
                        />
                      </SetRow>
                      {storage && <SetRow icon={<Folder size={16} className="app-fg-blue" />} label={<StorageText loc={storage} bare />} />}
                    </>
                  )}
                </>
              )}
              <LocalLine s={s} storage={storage} mobile={mobile} />
            </Section>
            <Section title={tr("projects.folderStructure")}>
              <div className="np-tree-box">
                <FolderTree folders={preview.folders} />
              </div>
            </Section>
          </>
        )}

        {step === "team" && (
          <Section title={tr("common.team")}>
            <SetRow label={tr("common.projectLead")}>
              <SelectMenu
                className="ob-select"
                label={tr("common.projectLead")}
                value={ownerId}
                options={[{ value: "", label: tr("common.noProjectLead") }, ...s.people.map((p) => ({ value: p.id, label: p.name, icon: <Avatar person={p} size={18} title={false} /> }))]}
                onChange={(v) => {
                  setOwnerId(v);
                  setMembers((m) => m.filter((x) => x !== v));
                }}
              />
            </SetRow>
            <div className="ob-list">
              {s.people.map((p) => {
                const owner = p.id === ownerId;
                const on = owner || members.includes(p.id);
                return (
                  <div key={p.id} className="ob-item">
                    <Avatar person={p} size={28} title={false} />
                    <span className="ob-item-main">
                      <span>{p.name}</span>
                      <span className="ob-item-sub">{owner ? tr("common.projectLead") : p.title}</span>
                    </span>
                    <Toggle label={p.name} on={on} disabled={owner} tip={owner ? tr("projects.leadAlwaysMemberTip") : undefined} onChange={(v) => setMembers((m) => (v ? [...m, p.id] : m.filter((x) => x !== p.id)))} />
                  </div>
                );
              })}
            </div>
          </Section>
        )}

        {step === "links" && (
          <Section title={tr("common.links")} actions={links ? <Btn variant="ghost" onClick={() => setLinks(null)}>{tr("projects.default")}</Btn> : <span className="app-muted">{template?.links ? tr("common.fromTemplate") : tr("projects.companyDefault")}</span>}>
            <LinksEditor links={effLinks} teamName={s.company.teamName} onChange={setLinks} />
          </Section>
        )}

        {step === "attachments" && (
          <Section title={tr("shell.automations")}>
            <LevelAutomations s={s} level={{ kind: "new", templateId: effectiveTemplate ?? undefined }} draft={autoDraft} onDraft={setAutoDraft} />
          </Section>
        )}

        {step === "details" && (
          <>
            <Section title={tr("common.properties")}>
              {inherited.map((v) => (
                <FormRow key={v.key} label={v.label}>
                  <ValueField s={s} label={v.label} type={v.type} value={values[v.key] ?? v.value} onChange={(val) => setValues((x) => ({ ...x, [v.key]: val }))} />
                </FormRow>
              ))}
              {extra.map((x) => (
                <div key={x.id} className="np-var-row">
                  <input className="app-input" aria-label={tr("common.name")} value={x.label} placeholder={tr("projects.newProperty")} onChange={(e) => editExtra(x.id, { label: e.target.value })} />
                  <SelectMenu label={tr("common.type2")} value={x.type} options={VARIABLE_TYPES.map((o) => ({ value: o.type, label: o.label }))} onChange={(type) => editExtra(x.id, { type, value: "" })} />
                  <ValueField s={s} label={x.label || tr("projects.value")} type={x.type} value={x.value} onChange={(value) => editExtra(x.id, { value })} />
                  <IconBtn label={tr("common.remove")} icon={<Trash2 size={14} />} onClick={() => setExtra((xs) => xs.filter((y) => y.id !== x.id))} />
                </div>
              ))}
              <button type="button" className="app-btn is-ghost np-var-add" onClick={() => setExtra((xs) => [...xs, { id: Math.max(0, ...xs.map((y) => y.id)) + 1, label: "", type: "text", value: "" }])}>
                <Plus size={14} /> {tr("common.property")}
              </button>
            </Section>
            {template && template.roles.length > 0 && (
              <Section title={tr("common.roles")}>
                {template.roles.map((r) => (
                  <FormRow key={r.key} label={r.label}>
                    {r.kind === "person" ? (
                      <SelectMenu
                        label={r.label}
                        value={rolePeople[r.key]?.[0] ?? ""}
                        placeholder={tr("templates.choosePerson")}
                        options={[{ value: "", label: tr("projects.nobody") }, ...s.people.map((p) => ({ value: p.id, label: p.name, icon: <Avatar person={p} size={18} title={false} />, hint: p.title }))]}
                        onChange={(v) => setRolePeople((x) => ({ ...x, [r.key]: v ? [v] : [] }))}
                      />
                    ) : (
                    <SelectMenu
                      label={r.label}
                      value={roles[r.key]?.[0] ?? ""}
                      placeholder={tr("projects.chooseContact")}
                      options={[
                        { value: "", label: tr("projects.nobody") },
                        ...s.contacts
                          .filter((c) => c.status === "confirmed")
                          .sort((a, b) => a.name.localeCompare(b.name))
                          .map((c) => ({ value: c.id, label: c.name, icon: <Avatar person={c} size={18} title={false} />, hint: c.organization })),
                      ]}
                      onChange={(v) => setRoles((x) => ({ ...x, [r.key]: v ? [v] : [] }))}
                    />
                    )}
                  </FormRow>
                ))}
              </Section>
            )}
          </>
        )}

        {step === "preview" && (
          <>
            <div className="np-preview-title">
              <ProjectIcon project={look} size={24} />
              <span>{projectTitle(named, s)}</span>
            </div>
            <Section title={tr("projects.beingCreated")}>
              <SetRow icon={<Folder size={16} className="app-fg-blue" />} label={storage ? <StorageText loc={storage} bare /> : tr("projects.folderMissing")} hint={source === "folder" ? tr("projects.existingFolder") : tr("projects.newFolder")} />
              <SetRow icon={<Mail size={16} />} label={tr("common.outlookFolder")} hint={preview.mailboxes.length ? `${nameFor(s, "outlook", named)} · ${preview.mailboxes.join(", ")}` : tr("projects.none")} />
              {moduleOn(s, "chat") && <SetRow icon={<MessageSquare size={16} />} label={tr("common.teamsChannel")} hint={effLinks.channel ? `${s.company.teamName} › ${nameFor(s, "channel", named)}` : tr("projects.none")} />}
              {moduleOn(s, "notes") && <SetRow icon={<NotebookPen size={16} />} label="OneNote" hint={effLinks.notes === "none" ? NOTES_LABEL.none : `${NOTES_LABEL[effLinks.notes]} · ${nameFor(s, effLinks.notes === "section" ? "section" : "notebook", named)}`} />}
              <SetRow icon={<Users size={16} />} label={tr("common.team")} hint={[ownerId, ...members].map((id) => s.people.find((p) => p.id === id)?.name).join(", ")} />
            </Section>
            <PreviewSection icon={<FolderTreeIcon size={14} />} title={tr("common.folder")} count={countFolders(preview.folders)}>
              <FolderTree folders={preview.folders} />
            </PreviewSection>
            <PreviewSection icon={<Columns3 size={14} />} title={tr("projects.buckets")} count={preview.buckets.length}>
              <div className="np-buckets">
                {preview.buckets.map((b) => (
                  <StatusTag key={b.id} status={b} />
                ))}
              </div>
            </PreviewSection>
            <PreviewSection icon={<CheckSquare size={14} />} title={tr("common.tasks")} count={preview.tasks.length} open>
              <ul className="np-list">
                {preview.tasks.map((t) => (
                  <li key={t.id}>{t.title}</li>
                ))}
              </ul>
            </PreviewSection>
            <PreviewSection icon={<Mail size={14} />} title={tr("projects.emailDrafts")} count={preview.drafts.length} open>
              <ul className="np-list np-drafts">
                {preview.drafts.map((m) => (
                  <li key={m.id} className={m.subject.includes("f{") || m.body.includes("f{") ? "is-warn" : undefined}>
                    <span>{m.subject}</span>
                    <span className="app-muted">{m.to.map((a) => a.email).join(", ") || tr("projects.recipientMissing")}</span>
                  </li>
                ))}
              </ul>
            </PreviewSection>
            {preview.variables.length > 0 && (
              <PreviewSection icon={<VariableIcon size={14} />} title={tr("common.properties")} count={preview.variables.length}>
                <div className="np-buckets">
                  {preview.variables.map((v) => (
                    <span key={v.key} className="app-tag">
                      {v.label}: {formatValue(v, currencyOf(s)) || "—"}
                    </span>
                  ))}
                </div>
              </PreviewSection>
            )}
            {template && template.roles.length > 0 && (
              <PreviewSection icon={<Contact2 size={14} />} title={tr("common.roles")} count={template.roles.filter((r) => (r.kind === "person" ? rolePeople : roles)[r.key]?.length).length}>
                <div className="np-buckets">
                  {template.roles.map((r) => (
                    <span key={r.key} className="app-tag">
                      {r.label}: {(r.kind === "person" ? s.people.find((p) => p.id === rolePeople[r.key]?.[0]) : s.contacts.find((c) => c.id === roles[r.key]?.[0]))?.name ?? "—"}
                    </span>
                  ))}
                </div>
              </PreviewSection>
            )}
          </>
        )}
        {!allowed && (
          <div className="app-callout is-yellow" style={{ marginTop: 16 }}>
            <KeyRound size={16} />
            <span>{tr("projects.allowedToCreateProjects")} {s.people.filter((p) => hasRight(s, "createProjects", p.id)).map((p) => p.name).join(", ")}</span>
          </div>
        )}
      </SetupLayout>
    </Dialog>
  );
}

function Choice({ on, icon, title, sub, onClick }: { on: boolean; icon: JSX.Element; title: string; sub: string; onClick: () => void }) {
  return (
    <button type="button" role="radio" aria-checked={on} className={`ob-choice${on ? " is-on" : ""}`} onClick={onClick}>
      {icon}
      <span>{title}</span>
      <small>{sub}</small>
    </button>
  );
}

function TemplatePicks({ s, value, onChange, allowNone }: { s: State; value: ID | null; onChange: (id: ID | null) => void; allowNone?: boolean }) {
  const list = s.templates.filter((t) => t.active);
  return (
    <div className="ob-list" role="radiogroup" aria-label={tr("projects.template")}>
      {list.map((t) => (
        <button key={t.id} type="button" role="radio" aria-checked={value === t.id} className={`ob-pick${value === t.id ? " is-on" : ""}`} onClick={() => onChange(t.id)}>
          <span className="ob-radio" />
          <span className="np-pick-icon">
            <ProjectIcon project={t} size={18} />
          </span>
          <span className="ob-item-main">
            <span>{t.name}</span>
            <span className="ob-item-sub">{t.description}</span>
          </span>
          <span className="app-tag">v{t.version}</span>
        </button>
      ))}
      {allowNone && (
        <button type="button" role="radio" aria-checked={value === null} className={`ob-pick${value === null ? " is-on" : ""}`} onClick={() => onChange(null)}>
          <span className="ob-radio" />
          <span className="ob-item-main">
            <span>{tr("projects.noTemplate")}</span>
          </span>
        </button>
      )}
    </div>
  );
}

/** Lokaler Ordner auf diesem Gerät (Desktop: aus der OneDrive-Synchronisierung; mobil: online) */
function LocalLine({ s, storage, mobile }: { s: State; storage?: StorageLocation; mobile: boolean }) {
  const device = currentDevice(s, mobile);
  if (!device || !storage) return null;
  const state = syncState(device, storage);
  if (state === "online" || isMobileDevice(device)) return <SetRow label={device.name} hint={tr("projects.onlineOnly")}><span className="app-tag is-blue">{tr("common.online")}</span></SetRow>;
  const sync = device.syncs.find((x) => x.url === storage.url);
  const sep = device.platform === "windows" ? "\\" : "/";
  return (
    <SetRow label={tr("projects.on", { name: device.name })} hint={sync ? <span className="ob-path">{[sync.localPath, ...storage.path.split("/").filter(Boolean)].join(sep)}</span> : tr("common.notSynced")}>
      {state === "missing" && (
        <Btn icon={<RefreshCw size={14} />} onClick={() => mutate(tr("common.synced"), (d) => syncLibrary(d, device.id, storage))}>
          {tr("common.sync")}
        </Btn>
      )}
    </SetRow>
  );
}

function countFolders(folders: TemplateFolder[]): number {
  return folders.reduce((n, f) => n + 1 + countFolders(f.children), 0);
}

function PreviewSection({ icon, title, count, children, open: initial = false }: { icon: JSX.Element; title: string; count: number; children: React.ReactNode; open?: boolean }) {
  const [open, setOpen] = useState(initial);
  return (
    <section className="np-psec">
      <button type="button" className="np-phead" aria-expanded={open} onClick={() => setOpen(!open)}>
        {open ? <ChevronDown size={13} /> : <ChevronRight size={13} />}
        {icon}
        <span>{title}</span>
        <span className="app-count">{count}</span>
      </button>
      {open && <div className="np-pbody">{children}</div>}
    </section>
  );
}

export function FolderTree({ folders, depth = 0 }: { folders: TemplateFolder[]; depth?: number }) {
  return (
    <ul className="np-tree" style={{ paddingLeft: depth ? 14 : 0 }}>
      {folders.map((f) => (
        <li key={f.name}>
          <span>
            <Folder size={13} /> {f.name}
          </span>
          {f.children.length > 0 && <FolderTree folders={f.children} depth={depth + 1} />}
        </li>
      ))}
    </ul>
  );
}

/** Wert einer Eigenschaft nach Typ (wie in den Projekteinstellungen) */
function ValueField({ s, label, type, value, onChange }: { s: State; label: string; type: VariableType; value: string; onChange: (v: string) => void }) {
  if (type === "boolean") return <Checkbox checked={value === "true"} label={label} onChange={(on) => onChange(String(on))} />;
  if (type === "date") return <DateField clearable label={label} placeholder={tr("common.empty")} value={value || undefined} onChange={(k) => onChange(k ?? "")} />;
  return (
    <input
      className="app-input"
      aria-label={label}
      type={type === "number" || type === "money" ? "number" : "text"}
      value={value}
      placeholder={type === "money" ? currencySymbol(currencyOf(s)) : undefined}
      onChange={(e) => onChange(e.target.value)}
    />
  );
}
