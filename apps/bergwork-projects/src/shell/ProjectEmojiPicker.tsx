// Emoji eines Projekts wählen wie in Notion (Rückmeldung 18.12.2026: selbst wählen können): oben die
// Projektarten mit dem Vorschlag der eigenen Art, darunter alle OpenMoji nach Gruppen, Suche über alle. „Vorschlag
// nehmen“ entfernt die eigene Wahl; das Projekt zeigt dann wieder das Emoji seiner Art.

import { useEffect, useMemo, useState } from "react";
import type { Project } from "../domain/types";
import { mutate } from "../store/store";
import { t } from "../i18n";
import "../i18n/ansichten";
import { Emoji, emojiLabel, loadEmojiSet, projectEmoji, TYPE_EMOJI_LIST, typeEmoji, type EmojiSet } from "../ui/emoji";
import { Search } from "../ui/icons";

const MAX_HITS = 240;

export function ProjectEmojiPicker({ project, onDone }: { project: Pick<Project, "id" | "icon" | "emoji">; onDone?: () => void }) {
  const [set, setSet] = useState<EmojiSet | null>(null);
  const [failed, setFailed] = useState(false);
  const [q, setQ] = useState("");
  const [group, setGroup] = useState("types");
  const current = projectEmoji(project);
  const suggestion = typeEmoji(project.icon);

  useEffect(() => {
    let live = true;
    loadEmojiSet().then((s) => live && setSet(s), () => live && setFailed(true));
    return () => void (live = false);
  }, []);

  // außenwirkung: schreibt projekt.json (Microsoft 365, ganzes Team) – nur bei ausdrücklicher Wahl, nie beim Anzeigen
  const choose = (name: string | undefined) => {
    mutate(t("emoji.changed"), (d) => {
      const p = d.projects.find((x) => x.id === project.id);
      if (!p) return;
      if (name) p.emoji = name;
      else delete p.emoji;
    });
    onDone?.();
  };

  const items = useMemo(() => {
    const needle = q.trim().toLowerCase().replace(/\s+/g, "-");
    if (needle) {
      const all = [...TYPE_EMOJI_LIST, ...(set?.groups.flatMap((g) => g.items.map(([n]) => n)) ?? [])];
      return [...new Set(all)].filter((n) => n.includes(needle)).slice(0, MAX_HITS);
    }
    if (group === "types") return [suggestion, ...TYPE_EMOJI_LIST.filter((n) => n !== suggestion)];
    return set?.groups.find((g) => g.id === group)?.items.map(([n]) => n) ?? [];
  }, [q, group, set, suggestion]);

  const groups = [{ id: "types", label: t("emoji.types"), icon: suggestion }, ...(set?.groups ?? []).map((g) => ({ id: g.id, label: t(`emoji.group.${g.id}` as "emoji.group.smileys"), icon: g.icon }))];

  return (
    <div className="emoji-picker">
      <div className="emoji-picker-head">
        <label className="icon-picker-search emoji-picker-search">
          <Search size={14} />
          <input autoFocus value={q} placeholder={t("emoji.search")} aria-label={t("emoji.search")} onChange={(e) => setQ(e.target.value)} />
        </label>
        {project.emoji ? (
          <button type="button" className="app-btn is-ghost emoji-picker-reset" onClick={() => choose(undefined)}>
            <Emoji name={suggestion} size={16} />
            {t("emoji.useSuggestion")}
          </button>
        ) : null}
      </div>
      {!q && (
        <div className="emoji-picker-groups" role="tablist" aria-label={t("emoji.change")}>
          {groups.map((g) => (
            <button key={g.id} type="button" role="tab" aria-selected={group === g.id} aria-label={g.label} data-tip={g.label} className={group === g.id ? "is-on" : undefined} onClick={() => setGroup(g.id)}>
              <Emoji name={g.icon} size={18} />
            </button>
          ))}
        </div>
      )}
      <div className="emoji-picker-grid" role="listbox" aria-label={t("emoji.change")} data-roving="grid">
        {items.map((name) => (
          <button key={name} type="button" role="option" aria-selected={name === current} aria-label={emojiLabel(name)} data-tip={emojiLabel(name)} className={name === current ? "is-on" : undefined} onClick={() => choose(name)}>
            <Emoji name={name} size={22} />
          </button>
        ))}
        {!items.length && <span className="icon-picker-empty">{failed && group !== "types" ? t("emoji.failed") : t("emoji.none")}</span>}
      </div>
    </div>
  );
}
