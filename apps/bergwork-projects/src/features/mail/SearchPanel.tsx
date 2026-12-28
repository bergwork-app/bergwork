// Erweiterte Suche wie in Outlook: Suchbereich, Von, An, Betreff, Wörter, Zeitraum, Kategorie, Anhänge/Ungelesen/Gekennzeichnet.
// Das Formular schreibt nur den Suchtext (von:, an:, …) – die Suche selbst liegt in domain/mail-search.

import { useState } from "react";
import { EMPTY_FORM, formToQuery, queryToForm, type SearchForm } from "../../domain/mail-search";
import { mailCategories } from "../../domain/mail-tools";
import { useAppState } from "../../store/store";
import { Btn, Checkbox, Segments } from "../../ui/primitives";
import { SelectMenu } from "../../ui/menu";
import { DateField } from "../tasks/datefields";
import { CategoryDot } from "./actions";
import { t } from "../../i18n";

export function SearchPanel(props: { query: string; all: boolean; folderLabel: string; onApply: (query: string, all: boolean) => void; onClose: () => void }) {
  const s = useAppState();
  const categories = mailCategories(s, s.mailboxes.map((m) => m.id));
  const [form, setForm] = useState<SearchForm>(() => {
    const f = queryToForm(props.query);
    const cat = categories.find((c) => c.displayName.toLowerCase() === f.category.toLowerCase());
    return { ...f, category: cat?.displayName ?? "" };
  });
  const [all, setAll] = useState(props.all);
  const set = (patch: Partial<SearchForm>) => setForm((f) => ({ ...f, ...patch }));
  const apply = () => {
    props.onApply(formToQuery(form), all);
    props.onClose();
  };
  const field = (label: string, key: "from" | "to" | "subject" | "words", autoFocus = false) => (
    <label className="ml-sp-row">
      <span className="ml-sp-label">{label}</span>
      <input className="app-input" value={form[key]} autoFocus={autoFocus} onChange={(e) => set({ [key]: e.target.value })} />
    </label>
  );
  return (
    <form
      className="ml-sp"
      onSubmit={(e) => {
        e.preventDefault();
        apply();
      }}
    >
      <div className="ml-sp-row">
        <span className="ml-sp-label">{t("mail.searchIn")}</span>
        <Segments
          label={t("mail.searchScope")}
          value={all ? "all" : "folder"}
          onChange={(v) => setAll(v === "all")}
          options={[
            { value: "all", label: t("mail.allFolders") },
            { value: "folder", label: props.folderLabel },
          ]}
        />
      </div>
      {field(t("common.from"), "from", true)}
      {field("An", "to")}
      {field(t("common.subject"), "subject")}
      {field(t("mail.contains"), "words")}
      <div className="ml-sp-row">
        <span className="ml-sp-label">{t("common.period")}</span>
        <span className="ml-sp-dates">
          <DateField clearable label={t("mail.fromDate")} placeholder={t("mail.any")} value={form.after || undefined} onChange={(k) => set({ after: k ?? "" })} />
          <span className="app-muted">{t("common.until")}</span>
          <DateField clearable label={t("mail.toDate")} placeholder={t("mail.any")} value={form.before || undefined} onChange={(k) => set({ before: k ?? "" })} />
        </span>
      </div>
      <div className="ml-sp-row">
        <span className="ml-sp-label">{t("mail.category")}</span>
        <SelectMenu label={t("mail.category")} value={form.category} options={[{ value: "", label: t("common.all") }, ...categories.map((c) => ({ value: c.displayName, label: c.displayName, icon: <CategoryDot name={c.displayName} /> }))]} onChange={(v) => set({ category: v })} />
      </div>
      <div className="ml-sp-checks">
        {(
          [
            ["hasAttachment", t("mail.hasAttachments")],
            ["unread", t("mail.unread")],
            ["flagged", t("mail.flagged")],
          ] as const
        ).map(([key, label]) => (
          <label key={key} className="ml-sp-check">
            <Checkbox checked={form[key]} onChange={(v) => set({ [key]: v })} label={label} />
            <span>{label}</span>
          </label>
        ))}
      </div>
      <div className="ml-sp-foot">
        <Btn variant="ghost" onClick={() => setForm(EMPTY_FORM)}>
          {t("common.reset")}
        </Btn>
        <span className="app-spacer" />
        <Btn variant="primary" type="submit">
          {t("common.search")}
        </Btn>
      </div>
    </form>
  );
}
