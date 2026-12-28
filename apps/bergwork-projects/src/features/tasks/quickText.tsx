// Schnelleingabe in Klartext am Desktop („<Titel> morgen @<Person> #<Projekt>“): derselbe Parser wie am Handy
// (domain/quick-task.ts). Erkanntes erscheint als Chip „aus Text ×“ unter dem Feld; angelegt wird erst beim Senden.

import { useMemo, useState, type ReactNode } from "react";
import type { ID, Project, State } from "../../domain/types";
import { parseQuickTask, type QuickParse } from "../../domain/quick-task";
import { CalendarDays, X } from "../../ui/icons";
import { Avatar, ProjectIcon } from "../../ui/primitives";
import { fmtDue } from "./pickers";
import { t } from "../../i18n";
import { openDialog, toast } from "../../store/ui";
import "../../i18n/mobil";

/**
 * Senden ohne Projekt (Enter, „Anlegen“): statt still nichts zu tun die Projektwahl öffnen – angelegt wird nach der Wahl;
 * gibt es noch kein Projekt, führt der Hinweis zum Anlegen eines Projekts.
 */
export function askProject(projects: readonly Project[], openPicker: () => void) {
  if (projects.length) return openPicker();
  toast(t("tasks.needsProject"), { label: t("common.newProject"), run: () => openDialog({ type: "new-project" }) });
}

/**
 * Text + Erkanntes + Projekt. `projects` leer = Projekt steht fest („#…“ bleibt Text). Von Hand gewähltes Projekt
 * geht vor „#…“ (wie am Handy die Chips vor dem Text).
 */
export function useQuickText(s: State, projects: readonly Project[], initialProject: ID | undefined) {
  const [text, setText] = useState("");
  const [ignored, setIgnored] = useState<ReadonlySet<string>>(new Set());
  const [pick, setPick] = useState<{ id: ID | undefined; manual: boolean }>({ id: initialProject, manual: false });
  const found = useMemo(() => parseQuickTask(text, s.people, ignored, new Date(), projects), [text, s.people, ignored, projects]);
  const parsed: QuickParse = pick.manual && found.project ? { ...found, project: undefined } : found;
  return {
    text,
    setText,
    parsed,
    projectId: found.project && !pick.manual ? found.project.id : pick.id,
    pickProject: (id: ID) => setPick({ id, manual: true }),
    drop: (token: string) => setIgnored((cur) => new Set(cur).add(token.toLowerCase())),
    reset: () => {
      setText("");
      setIgnored(new Set());
      setPick((p) => ({ ...p, manual: false }));
    },
  };
}

/** Aus dem Text erkannt: Fälligkeit, Zuständige (ersetzen die der Spalte) */
export interface QuickExtra {
  due?: string;
  assigneeIds?: ID[];
}

/** Was beim Senden gilt: Titel ohne Erkanntes, Fälligkeit, Person */
export function quickResult(parsed: QuickParse): QuickExtra & { title: string } {
  return { title: parsed.title, due: parsed.due?.key, assigneeIds: parsed.person ? [parsed.person.id] : undefined };
}

/** Chips „aus Text ×“ für Erkanntes (nichts erkannt: nichts) */
export function QuickChips({ s, parsed, onDrop }: { s: State; parsed: QuickParse; onDrop: (token: string) => void }) {
  const person = parsed.person ? s.people.find((p) => p.id === parsed.person!.id) : undefined;
  const proj = parsed.project ? s.projects.find((p) => p.id === parsed.project!.id) : undefined;
  if (!parsed.due && !person && !proj) return null;
  const chip = (key: string, token: string, icon: ReactNode, label: string) => (
    <span key={key} className="tk-tchip" data-kind={key}>
      {icon}
      <span className="app-ellipsis">{label}</span>
      <span className="tk-qchip-src">{t("mobil.fromText")}</span>
      <button
        type="button"
        className="tk-tchip-x"
        aria-label={t("mobil.dropRecognized", { label: token })}
        data-tip={t("mobil.dropRecognized", { label: token })}
        onMouseDown={(e) => e.preventDefault()}
        onClick={() => onDrop(token)}
      >
        <X size={12} />
      </button>
    </span>
  );
  return (
    <div className="tk-tchips">
      {parsed.due && chip("due", parsed.due.token, <CalendarDays size={13} />, fmtDue(parsed.due.key))}
      {person && chip("person", parsed.person!.token, <Avatar person={person} size={16} title={false} />, person.name)}
      {proj && chip("project", parsed.project!.token, <ProjectIcon project={proj} size={13} />, proj.number ? `${proj.number} ${proj.name}` : proj.name)}
    </div>
  );
}
