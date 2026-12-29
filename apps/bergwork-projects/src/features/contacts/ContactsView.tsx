// Kontakte: Liste (Suche, Filter) | Kontaktseite (Notion) nur bei Auswahl.
// Persönlich = meine + Unternehmenskontakte, Unternehmen = Verzeichnis (Mitarbeiter + extern),
// Projekt = zugeordnete Kontakte mit Rollen.

import { SyncMark } from "../../shell/SyncMark";
import { EintragHinweis } from "../../ui/Hinweis";
import { useCallback, useDeferredValue, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import {
  ArrowDownLeft, ClipboardPaste, ArrowLeft, ArrowUpRight, Briefcase, Building2, CalendarPlus, Check, ChevronDown, Contact as ContactIcon, Download, FileText, FolderKanban, GitMerge, ListFilter, Lock, Mail, MailPlus, MapPin, MessageSquare, MoreHorizontal, Phone, Plus, Search, Settings2, Sparkles, Trash2, Upload, User, UserPlus, Users, Video, X,
} from "../../ui/icons";
import type { Contact, ID, Person, Project, State } from "../../domain/types";
import type { ViewProps } from "../registry";
import { getState, mutate, useAppState, undoThis } from "../../store/store";
import { openProjectPick } from "../../store/projectPick";
import { clipEntries, consumeCut, pasteNow, useAppClipboard, useClipTarget } from "../../ui/clipboard";
import { contactFromText, duplicateContact, pasteContacts } from "../../domain/clipboard";
import { describeContacts } from "./describe";
import { navigate, openItem, selectItem, usePaneGate, usePaneNav } from "../../store/nav";
import { confirmAction, openDialog, toast } from "../../store/ui";
import { myMailboxIds, projectContacts, projectTitle } from "../../domain/selectors";
import {
  assignToProject, confirmContact, contactReferences, copyToMine, createContact, deleteContact, dismissSuggestion, mailsWith, mergeCandidates, mergeContacts, removeFromProject, rolesOf, setContactRole, updateContact, visibleContacts,
} from "../../domain/contacts";
import { addEvent } from "../../domain/calendar";
import { createChat } from "../../domain/chat";
import { at, fmtDate, fmtRelative, workday } from "../../domain/dates";
import { Lesestand, Avatar, Btn, Dialog, Empty, IconBtn, PopupHead, InlineText, ProjectIcon, ProjectTag, Segments, Tag, useMobile } from "../../ui/primitives";
import { Divider, Pane, Panes, usePaneSize } from "../../ui/panes";
import { MenuButton, type MenuEntry } from "../../ui/menu";
import { useTouchMenu } from "../mail/touchMenu";
import { requestCompose } from "../mail/outbox";
import { downloadAttachment } from "../mail/attachments";
import { useWidth } from "../mail/useWidth";
import { importVCards, personAsContact, toVCard, vCardFile } from "../../domain/vcard";
import { outlookContact, outlookPeople, teamsCall } from "../../domain/m365";
import { openAppLink, openInEntry } from "../m365/OpenIn";
import { ContactTasks } from "../tasks/externals";
import "./contacts.css";
import { startDrag, useDropZone } from "../../ui/dnd";
import { contactsLabel, toContacts } from "../dnd/targets";
import { sendToMenu } from "../dnd/targets";
import { t as tr } from "../../i18n";
import { kbd } from "../../i18n/keys";
import { localize, roleToken } from "../../domain/templates";
import { Windowed } from "../../ui/windowed";
import { focusIfStill, whenDrawn } from "../../ui/whenDrawn";
import { mergeRefs, useRememberedScroll } from "../../ui/remember";
import { useListJump } from "../../ui/scrollJump";
import { inShell, overlayOpen } from "../../ui/keys";
import { DetailBack } from "../../ui/detail";
import "../../i18n/ansichten";
import { clickSelect, hasMods, keySelect, modsOf, only, prune, typeAhead, useSelection } from "../../ui/selection";
import { LocLinks, hasLink } from "../locate/LocLinks";

/** Notizen: Links klickbar außerhalb der Bearbeitung (#240) */
const linkText = (v: string) => (hasLink(v) ? <LocLinks text={v} /> : null);

/** Sortierung nach Namen (ein Collator statt localeCompare je Vergleich) */
const byName = new Intl.Collator("de");

type Filter = "all" | "suggested" | "mine" | "company" | "people" | "external";

const FILTER_TEXT: Record<Filter, string> = { get all() { return tr("common.all"); }, get suggested() { return tr("common.suggestions"); }, get mine() { return tr("common.mine"); }, get company() { return tr("common.company"); }, get people() { return tr("common.employees"); }, get external() { return tr("common.external"); } };

/** Eintrag der Liste: Kontakt oder Mitarbeiter */
type Entry = { kind: "contact"; c: Contact } | { kind: "person"; p: Person };
const entryId = (e: Entry) => (e.kind === "contact" ? e.c.id : e.p.id);
const entryName = (e: Entry) => (e.kind === "contact" ? e.c.name : e.p.name);

export default function ContactsView({ scope, projectId, item }: ViewProps) {
  // Auswahl und Reiter dieser Seite (Hauptansicht bzw. Tab rechts) – auch aus Effekten und beim Ablegen (store/nav.ts)
  const { navigate, selectItem, openItem } = usePaneNav();
  // Tastenkürzel nur in der Seite mit Fokus (Hauptansicht bzw. Tab rechts, store/nav.ts)
  const paneHasFocus = usePaneGate();
  // Mail auf die Kontaktliste: Absender als Kontakt; .vcf-Dateien: Visitenkarten importieren
  // Pos1/Ende wählen hier den ersten/letzten Kontakt (Tastenbehandlung der Liste)
  const toTop = useListJump({ keys: false });
  const listZone = useDropZone<HTMLDivElement>({
    resolve: (_t, p) => {
      const label = contactsLabel(p);
      return label ? { key: "contacts", label, effect: "copy", run: (q) => toContacts(q) } : null;
    },
  });
  const s = useAppState();
  const mobile = useMobile();
  const [query, setQuery] = useState("");
  const [searchOpen, setSearchOpen] = useState(false);
  const [filter, setFilter] = useState<Filter>("all");
  const [adding, setAdding] = useState<{ roleKey?: string } | null>(null);
  const [listW, setListW, resetListW] = usePaneSize(projectId ? "contacts-list-project" : "contacts-list", 380, 260, 640);
  const menu = useTouchMenu();
  const [viewRef, viewW] = useWidth<HTMLDivElement>();
  const project = s.projects.find((p) => p.id === projectId);

  const entries = useMemo((): Entry[] => {
    if (project) return projectContacts(s, project.id).map((c) => ({ kind: "contact" as const, c }));
    const contacts = visibleContacts(s, scope).map((c) => ({ kind: "contact" as const, c }));
    const people = scope === "company" ? s.people.map((p) => ({ kind: "person" as const, p })) : [];
    return [...people, ...contacts];
  }, [s, scope, project]);

  // Suchfeld sofort zeichnen, Liste danach filtern (Tausende Kontakte)
  const deferredQuery = useDeferredValue(query);
  const filtered = useMemo(() => {
    const q = deferredQuery.trim().toLowerCase();
    return entries
      .filter((e) => {
        if (e.kind === "person") {
          if (filter === "suggested" || filter === "external" || filter === "mine") return false;
        } else {
          if (filter === "suggested" && e.c.status !== "suggested") return false;
          if (filter === "mine" && e.c.ownerId !== s.me) return false;
          if (filter === "company" && e.c.ownerId) return false;
          if (filter === "people") return false;
        }
        if (!q) return true;
        const hay = e.kind === "person" ? `${e.p.name} ${e.p.title} ${e.p.email} ${e.p.phone ?? ""}` : `${e.c.name} ${e.c.organization ?? ""} ${e.c.jobTitle ?? ""} ${e.c.emails.join(" ")} ${e.c.phones.join(" ")} ${e.c.address ?? ""}`;
        return hay.toLowerCase().includes(q);
      })
      .sort((a, b) => byName.compare(entryName(a), entryName(b)));
  }, [entries, deferredQuery, filter, s.me]);

  const clip = useAppClipboard();
  const cutIds = new Set(clip?.mode === "cut" && clip.kind === "contact" ? clip.ids : []);
  const suggestions = entries.filter((e) => e.kind === "contact" && e.c.status === "suggested").length;
  const selected = entries.find((e) => entryId(e) === item) ?? (item ? toEntry(s, item) : undefined);

  const filters: { value: Filter; label: ReactNode }[] =
    scope === "company" && !project
      ? [
          { value: "all", label: tr("common.all") },
          { value: "people", label: tr("common.employees") },
          { value: "external", label: tr("common.external") },
          { value: "suggested", label: <>{tr("common.suggestions")}{suggestions ? <span className="app-count">{suggestions}</span> : null}</> },
        ]
      : project
        ? [
            { value: "all", label: tr("common.all") },
            { value: "suggested", label: <>{tr("common.suggestions")}{suggestions ? <span className="app-count">{suggestions}</span> : null}</> },
          ]
        : [
            { value: "all", label: tr("common.all") },
            { value: "suggested", label: <>{tr("common.suggestions")}{suggestions ? <span className="app-count">{suggestions}</span> : null}</> },
            { value: "mine", label: tr("common.mine") },
            { value: "company", label: tr("common.company") },
          ];

  // Strg C (Text/Visitenkarte), Strg X/V (Projektzuordnung umhängen), Strg D, Entf; fremder Text/vCard → Kontakt
  useClipTarget({
    kinds: ["contact"],
    selection: () => (multi.ref.current.ids.length > 1 ? { kind: "contact", ids: multi.ref.current.ids } : selected ? { kind: "contact", ids: [entryId(selected)] } : null),
    describe: (_k, ids) => describeContacts(getState(), ids),
    from: () => projectId,
    paste: (own, ext) => {
      const st = getState();
      let out: ID[] = [];
      if (own?.kind === "contact") {
        const ids = own.ids.filter((id) => st.contacts.some((c) => c.id === id));
        if (!ids.length) return false;
        mutate(project ? tr("contacts.contactAssigned") : tr("contacts.contactPasted"), (d) => {
          out = pasteContacts(d, ids, project?.id ?? null, own.mode, own.from ?? null);
        });
        if (own.mode === "cut") consumeCut();
      } else if (!own && ext.text.trim()) {
        const owner = scope === "personal" && !project ? st.me : undefined;
        const text = ext.text;
        const vcard = /BEGIN:VCARD/i.test(text);
        if (!vcard && !/@/.test(text)) return false;
        mutate(tr("contacts.contactFromClipboard"), (d) => {
          if (vcard) {
            const r = importVCards(d, text, { ownerId: owner, projectId: project?.id });
            out = [...r.created, ...r.updated];
          } else {
            const id = contactFromText(d, text, { ownerId: owner, projectId: project?.id });
            out = id ? [id] : [];
          }
        });
      } else return false;
      if (!out.length) {
        toast(tr("common.nothingPasted"));
        return true;
      }
      setQuery("");
      setFilter("all");
      selectItem(out[0]!);
      toast(project ? tr("contacts.pastedInto", { name: project.name }) : tr("contacts.contactPasted"), { label: tr("common.undo"), run: undoThis() });
      return true;
    },
    duplicate: (_k, ids) => {
      let created: ID | undefined;
      mutate(tr("contacts.contactDuplicated"), (d) => {
        created = duplicateContact(d, ids[0]!);
      });
      if (!created) return false;
      selectItem(created);
      toast(tr("contacts.contactDuplicated"), { label: tr("common.undo"), run: undoThis() });
      return true;
    },
  });
  // Entf löscht den geöffneten Kontakt (mit Rückfrage, wie im Menü)
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (!paneHasFocus()) return;
      const t = e.target as HTMLElement;
      if (e.key !== "Delete" || e.ctrlKey || e.metaKey || t.closest("input, textarea, select, [contenteditable='true']") || overlayOpen() || inShell(e)) return;
      if (selected?.kind !== "contact") return;
      e.preventDefault();
      remove(getState(), selected.c);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [selected]);

  // ↑/↓/Pos1/Ende in der Liste wählen wie in Outlook (Fokus in der Liste oder nirgends); der Fokus folgt der Zeile
  const listEl = useRef<HTMLDivElement | null>(null);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (!paneHasFocus()) return;
      if (!["ArrowDown", "ArrowUp", "Home", "End"].includes(e.key) || e.ctrlKey || e.metaKey || e.altKey || e.defaultPrevented) return;
      const t = e.target as HTMLElement;
      if (overlayOpen() || inShell(e) || (t !== document.body && !listEl.current?.contains(t))) return;
      // Projekt: Reihenfolge wie gezeichnet (Rollen, weitere, Team); sonst die gefilterte Liste (nur ein Ausschnitt im DOM)
      const ids = visibleIds();
      if (!ids.length) return;
      // Umschalt+Pfeile erweitern die Auswahl (Outlook), ohne zu öffnen
      if (e.shiftKey) {
        const cur = multi.ref.current;
        const next = keySelect(cur.cursor ? cur : { ids: item ? [item] : [], anchor: item ?? null, cursor: item ?? null }, ids, e);
        if (!next) return;
        e.preventDefault();
        multi.set(next);
        if (next.cursor) listEl.current?.querySelector<HTMLElement>(`[role=option][data-clip-id="${CSS.escape(next.cursor)}"]`)?.focus({ preventScroll: false });
        return;
      }
      if (multi.ref.current.ids.length) multi.set(only(null));
      const i = item ? ids.indexOf(item) : -1;
      const next = e.key === "Home" ? 0 : e.key === "End" ? ids.length - 1 : i < 0 ? 0 : Math.max(0, Math.min(ids.length - 1, i + (e.key === "ArrowDown" ? 1 : -1)));
      e.preventDefault();
      const id = ids[next]!;
      if (id !== item) selectItem(id);
      // sofort, wenn die Zeile schon gezeichnet ist; sonst (Pos1/Ende, gefenstert) warten, bis sie es ist (ui/whenDrawn.ts)
      const list = listEl.current;
      // i18n-ignore (Protokoll, nicht für Nutzer)
      whenDrawn(list, `[role=option][data-clip-id="${CSS.escape(id)}"]`, (row) => focusIfStill(list, row, { preventScroll: false }), { area: "kontakte", what: "Kontakt nach Pfeil/Pos1/Ende" });
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [filtered, item, project]); // eslint-disable-line react-hooks/exhaustive-deps
  const setList = useCallback(
    (el: HTMLDivElement | null) => {
      listEl.current = el;
      listZone(el);
    },
    [listZone],
  );

  const newContact = (roleKey?: string) => {
    let id: ID = "";
    mutate(tr("common.contactCreated"), (d) => {
      id = createContact(d, { name: tr("contacts.newContact"), ownerId: scope === "personal" && !project ? s.me : undefined, projectId: project?.id, roleKey });
    });
    setQuery("");
    setFilter("all");
    selectItem(id);
  };

  const addEntries = (): MenuEntry[] => [
    { label: tr("contacts.fromContacts"), icon: <Users size={16} />, opens: true, onSelect: () => setAdding({}) },
    { label: tr("contacts.newContact"), icon: <UserPlus size={16} />, onSelect: () => newContact() },
  ];

  const listCards = () => filtered.map((e) => toVCard(e.kind === "contact" ? e.c : personAsContact(s, e.p)));
  // Mehrfachauswahl (ui/selection.ts): Klick öffnet wie bisher, Strg/Umschalt wählen; Menü und Ziehen nehmen alle
  const multi = useSelection();
  const visibleIds = () =>
    project ? Array.from(listEl.current?.querySelectorAll<HTMLElement>("[role=option][data-clip-id]") ?? [], (el) => el.dataset.clipId!) : filtered.map(entryId);
  const picks = multi.sel.ids;
  useEffect(() => multi.set((cur) => prune(cur, filtered.map(entryId).concat(project ? visibleIds() : []))), [filtered]); // eslint-disable-line react-hooks/exhaustive-deps
  const onRowClick = (ev: React.MouseEvent, id: ID) => {
    const m = modsOf(ev);
    if (mobile || !hasMods(m)) {
      multi.set({ ids: [], anchor: id, cursor: id });
      return openItem(id);
    }
    ev.preventDefault();
    multi.set((cur) => clickSelect(cur.ids.length || !item ? cur : { ids: [item], anchor: item, cursor: item }, id, visibleIds(), m));
  };
  const pickedEntries = (ids: ID[]) => ids.map((id) => entries.find((e) => entryId(e) === id)).filter((e): e is Entry => !!e);
  const dragOf = (id: ID, title: string) => {
    const group = picks.length > 1 && picks.includes(id) ? pickedEntries(picks) : null;
    return { kind: "contact" as const, items: group ? group.map((e) => ({ kind: "contact" as const, id: entryId(e), title: entryName(e) })) : [{ kind: "contact" as const, id, title }] };
  };
  const manyMenu = (ids: ID[]): MenuEntry[] => {
    const list = pickedEntries(ids);
    const addresses = list
      .map((e) => (e.kind === "contact" ? (e.c.emails[0] ? { name: e.c.name, email: e.c.emails[0] } : null) : e.p.id !== s.me ? { name: e.p.name, email: e.p.email } : null))
      .filter((a): a is { name: string; email: string } => !!a);
    const deletable = list.flatMap((e) => (e.kind === "contact" ? [e.c] : []));
    return [
      { label: tr("common.writeEmail"), icon: <Mail size={16} />, disabled: !addresses.length, onSelect: () => requestMailTo(addresses, project?.id) },
      "divider",
      ...clipEntries("contact", ids, { cut: !!project }),
      sendToMenu({ kind: "contact", items: list.map((e) => ({ kind: "contact" as const, id: entryId(e), title: entryName(e) })) }),
      deletable.length > 0 && "divider",
      deletable.length > 0 && {
        label: tr("common.delete"),
        icon: <Trash2 size={16} />,
        danger: true,
        shortcut: kbd("Del"),
        onSelect: () =>
          confirmAction(tr("contacts.delete", { name: deletable.length === 1 ? deletable[0]!.name : String(deletable.length) }), tr("common.delete"), () => {
            mutate(tr("contacts.contactDeleted"), (d) => deletable.forEach((c) => deleteContact(d, c.id)));
            multi.set(only(null));
            selectItem(null);
            toast(tr("contacts.contactDeleted"), { label: tr("common.undo"), run: undoThis() });
          }, { danger: true }),
      },
    ].filter(Boolean) as MenuEntry[];
  };
  const rowMenu = (ev: React.MouseEvent, id: ID, single: () => MenuEntry[]) => {
    if (picks.length > 1 && picks.includes(id)) return menu.openAt(ev, manyMenu(picks));
    if (picks.length) multi.set(only(null));
    menu.openAt(ev, single());
  };
  // Tippen springt zum Namen (Fokus in der Liste)
  const jump = useMemo(() => typeAhead<Entry>((x) => entryName(x)), []);
  // Strg A / Esc in der Liste
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (!paneHasFocus()) return;
      const t = e.target as HTMLElement;
      if (t.closest("input, textarea, select, [contenteditable='true']") || overlayOpen() || inShell(e)) return;
      if (t !== document.body && !listEl.current?.contains(t)) return;
      if (listEl.current?.contains(t)) {
        const hit = jump(e, visibleIds().map((id) => entries.find((x) => entryId(x) === id)).filter((x): x is Entry => !!x));
        if (hit) {
          e.preventDefault();
          const id = entryId(hit);
          openItem(id);
          const list = listEl.current;
          // i18n-ignore (Protokoll, nicht für Nutzer)
          whenDrawn(list, `[role=option][data-clip-id="${CSS.escape(id)}"]`, (row) => focusIfStill(list, row), { area: "kontakte", what: "Kontakt nach Tippen-Sprung" });
          return;
        }
      }
      if (!((e.key.toLowerCase() === "a" && (e.ctrlKey || e.metaKey) && !e.shiftKey) || (e.key === "Escape" && multi.ref.current.ids.length))) return;
      const next = keySelect(multi.ref.current, visibleIds(), e);
      if (!next) return;
      e.preventDefault();
      e.stopPropagation();
      multi.set(next);
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  });

  const listAddresses = () =>
    filtered
      .map((e) => (e.kind === "contact" ? (e.c.emails[0] ? { name: e.c.name, email: e.c.emails[0] } : null) : e.p.id !== s.me ? { name: e.p.name, email: e.p.email } : null))
      .filter((a): a is { name: string; email: string } => !!a);
  const importFile = () => {
    const input = document.createElement("input");
    input.type = "file";
    input.accept = ".vcf,text/vcard,text/x-vcard";
    input.multiple = true;
    input.onchange = async () => {
      // vCards aus Outlook (2.1) sind oft windows-1252: Kodierung erkennen statt UTF-8 zu erzwingen
      const { blobText } = await import("../../domain/text-encoding");
      const texts = await Promise.all(Array.from(input.files ?? []).map(blobText));
      let r = { created: [] as ID[], updated: [] as ID[] };
      mutate(tr("common.contactsImported"), (d) => {
        r = importVCards(d, texts.join("\r\n"), { ownerId: scope === "personal" && !project ? s.me : undefined, projectId: project?.id });
      });
      if (!r.created.length && !r.updated.length) return toast(tr("contacts.noContactsInTheFile"));
      toast(tr("contacts.newUpdated", { count: r.created.length, count2: r.updated.length }));
      if (r.created[0]) selectItem(r.created[0]);
    };
    input.click();
  };
  const moreEntries = (): MenuEntry[] => [
    { label: project ? tr("contacts.emailAllProjectContacts") : tr("contacts.emailEveryoneInTheList"), icon: <MailPlus size={16} />, disabled: !listAddresses().length, onSelect: () => requestMailTo(listAddresses(), project?.id) },
    "divider",
    { label: tr("contacts.importVcard"), icon: <Upload size={16} />, opens: true, onSelect: importFile },
    { label: tr("contacts.exportListAsVcard"), icon: <Download size={16} />, disabled: !filtered.length, onSelect: () => downloadAttachment(vCardFile(project ? tr("contacts.contacts", { project: projectTitle(project, s) }) : tr("common.contacts"), listCards())) },
    "divider",
    openInEntry("outlook", outlookPeople(), tr("contacts.contactListsInOutlook")),
  ];

  // Leerraum der Kontaktliste (Outlook): Neu, Einfügen, Import/Export
  const onListMenu = (e: React.MouseEvent) => {
    if ((e.target as HTMLElement).closest(".ct-row, button, input")) return;
    const c = clip;
    menu.openAt(e, [
      ...(project ? addEntries() : [{ label: tr("contacts.newContact"), icon: <UserPlus size={16} />, onSelect: () => newContact() } as MenuEntry]),
      c?.kind === "contact" ? { label: tr("common.paste", { label: c.label }), icon: <ClipboardPaste size={16} />, shortcut: kbd("Mod V"), onSelect: () => pasteNow() } : null,
      "divider",
      ...moreEntries(),
    ], tr("common.contacts"));
  };

  const filterMenu = (): MenuEntry[] => filters.map((f) => ({ label: FILTER_TEXT[f.value], hint: f.value === "suggested" && suggestions ? String(suggestions) : undefined, checked: filter === f.value, onSelect: () => setFilter(f.value) }));

  // Wenig Platz (schmales Fenster, offene Projekteigenschaften): Filter als Menü, Suche als Lupe; Kontaktseite allein mit Zurück
  const tight = mobile || viewW < 640;
  const stacked = !mobile && !!selected && viewW < 260 + 380;
  const searchField = (
    <label className="app-search ct-search">
      <Search size={14} />
      <input
        value={query}
        onChange={(e) => setQuery(e.target.value)}
        placeholder={tr("common.search")}
        aria-label={tr("contacts.searchContacts")}
        autoFocus={tight}
        onKeyDown={(e) => {
          if (e.key !== "Escape") return;
          if (tight && !query) setSearchOpen(false);
          setQuery("");
        }}
      />
      {query && <IconBtn small label={tr("common.clearSearch")} icon={<X size={12} />} onClick={() => setQuery("")} />}
    </label>
  );

  const addButton = project ? (
    <Btn variant="primary" icon={<UserPlus size={15} />} onClick={(e) => menu.openBelow(e.currentTarget, addEntries(), tr("contacts.addContact"))}>
      {tight ? tr("common.add") : tr("contacts.addContact")}
    </Btn>
  ) : (
    <Btn variant="primary" icon={<Plus size={15} />} onClick={() => newContact()}>
      {tr("common.new")}
    </Btn>
  );

  const toolbar = tight ? (
    searchOpen || (!mobile && query) ? (
      <div className="app-toolbar ct-toolbar is-search">
        {searchField}
        <Btn variant="ghost" onClick={() => (setSearchOpen(false), setQuery(""))}>
          {tr("common.done")}
        </Btn>
      </div>
    ) : (
      <div className="app-toolbar ct-toolbar">
        <MenuButton label={tr("common.filter")} className="app-btn is-ghost ct-filter-btn" entries={filterMenu}>
          <ListFilter size={15} />
          <span className="app-ellipsis">{FILTER_TEXT[filter]}</span>
          <ChevronDown size={14} />
        </MenuButton>
        <span className="app-spacer" />
        <IconBtn label={tr("common.search")} icon={<Search size={16} />} on={!!query} onClick={() => setSearchOpen(true)} />
        <MenuButton label={tr("common.moreActions")} entries={moreEntries}>
          <MoreHorizontal size={16} />
        </MenuButton>
        {addButton}
      </div>
    )
  ) : (
    <div className="app-toolbar ct-toolbar">
      <Segments label={tr("common.filter")} value={filter} options={filters} onChange={setFilter} />
      <span className="app-spacer" />
      {searchField}
      <MenuButton label={tr("common.moreActions")} entries={moreEntries}>
        <MoreHorizontal size={16} />
      </MenuButton>
      {addButton}
    </div>
  );

  const row = (e: Entry, extra?: ReactNode) => {
    const id = entryId(e);
    const on = id === item;
    if (e.kind === "person")
      return (
        <div key={id} role="option" aria-selected={on} tabIndex={on ? 0 : -1} data-clip-kind="contact" data-clip-id={id} className={`ct-row${on || picks.includes(id) ? " is-selected" : ""}`} onClick={(ev) => onRowClick(ev, id)} onPointerDown={(ev) => startDrag(ev, () => dragOf(id, e.p.name))} onContextMenu={(ev) => rowMenu(ev, id, () => personMenu(s, e.p))}>
          <Avatar person={e.p} size={32} title={false} />
          <div className="ct-row-main">
            <span className="ct-row-name">
              <span className="app-ellipsis">{e.p.name}</span>
            </span>
            <span className="ct-row-sub app-ellipsis">{e.p.title}</span>
          </div>
          <Tag tip={s.company.name}>
            <Building2 size={12} /> {tr("common.team")}
          </Tag>
        </div>
      );
    const c = e.c;
    // Projekte des Kontakts (außerhalb der Projektansicht): erstes als farbiger Tag, Rest als Zahl
    const cps = project ? [] : s.projects.filter((p) => !p.archived && (c.projectIds.includes(p.id) || p.roles.some((r) => r.contactIds.includes(c.id))));
    return (
      <div key={id} role="option" aria-selected={on} tabIndex={on ? 0 : -1} data-clip-kind="contact" data-clip-id={id} data-cut={cutIds.has(id) || undefined} className={`ct-row${on || picks.includes(id) ? " is-selected" : ""}`} onClick={(ev) => onRowClick(ev, id)} onPointerDown={(ev) => startDrag(ev, () => dragOf(id, c.name))} onContextMenu={(ev) => rowMenu(ev, id, () => contactMenu(s, c, project))}>
        <Avatar person={{ name: c.name }} size={32} title={false} />
        <div className="ct-row-main">
          <span className="ct-row-name">
            <span className="app-ellipsis">{c.name}</span>
            {c.ownerId && <Lock size={11} className="app-muted" aria-label={tr("contacts.personalContact")} />}
            <SyncMark collection="contacts" id={c.id} />
            <EintragHinweis id={c.id} graph={c.graph} />
          </span>
          <span className="ct-row-sub app-ellipsis">{[c.jobTitle, c.organization].filter(Boolean).join(" · ") || c.emails[0] || "—"}</span>
        </div>
        {extra}
        {cps[0] && (
          <span className="ct-row-projects">
            <ProjectTag project={cps[0]} tip={cps.map((p) => p.name).join(", ")} />
            {cps.length > 1 && <span className="app-tag ct-more-tag">+{cps.length - 1}</span>}
          </span>
        )}
        {c.status === "suggested" && (
          <Tag color="purple" tip={tr("contacts.suggestedFromEmail")}>
            <Sparkles size={12} /> {tr("contacts.suggestion")}
          </Tag>
        )}
        <IconBtn
          small
          className="ct-row-more"
          label={tr("common.actions")}
          icon={<MoreHorizontal size={14} />}
          onClick={(ev) => {
            ev.stopPropagation();
            menu.openBelow(ev.currentTarget, contactMenu(s, c, project));
          }}
        />
      </div>
    );
  };

  // Projekt: Rollen zuerst, dann weitere Kontakte, dann Team
  const projectList = project && (
    <div className="ct-list" role="listbox" aria-label={tr("common.contacts")} ref={setList} tabIndex={item ? -1 : 0} onContextMenu={onListMenu}>
      <div className="app-group-head">{tr("common.roles")}</div>
      {project.roles.filter((r) => r.kind !== "person").map((r) => {
        const c = s.contacts.find((x) => x.id === r.contactIds[0]);
        const show = !query || (c && filtered.some((e) => entryId(e) === c.id));
        if (!show) return null;
        return (
          <div key={r.key} className="ct-role">
            <span className="ct-role-label app-ellipsis" data-tip={localize(roleToken(r.key, "name"))}>
              {r.label}
              {r.required && !c && <span className="ct-required">*</span>}
            </span>
            {c ? (
              row({ kind: "contact", c })
            ) : (
              <button type="button" className="ct-role-empty" onClick={() => setAdding({ roleKey: r.key })}>
                <Plus size={14} /> {tr("contacts.fill")}
              </button>
            )}
          </div>
        );
      })}
      <button type="button" className="ct-manage-roles" onClick={() => openDialog({ type: "project-settings", projectId: project.id, section: "roles" })}>
        <Settings2 size={13} /> {tr("contacts.manageRoles")}
      </button>
      {(() => {
        const roleIds = new Set(project.roles.flatMap((r) => r.contactIds.slice(0, 1)));
        const others = filtered.filter((e) => !roleIds.has(entryId(e)));
        return (
          <>
            <div className="app-group-head">{tr("contacts.otherContacts")}</div>
            {others.map((e) => row(e))}
            {!others.length && <div className="ct-hint">{tr("contacts.noOtherContacts")}</div>}
          </>
        );
      })()}
      <div className="app-group-head">{tr("common.team")}</div>
      {project.memberIds
        .map((id) => s.people.find((p) => p.id === id))
        .filter((p): p is Person => !!p && (!query || p.name.toLowerCase().includes(query.toLowerCase())))
        .map((p) => row({ kind: "person", p }))}
    </div>
  );

  // Liste alphabetisch gruppiert
  const plainList = !project && (
    <div className="ct-list" role="listbox" aria-label={tr("common.contacts")} ref={mergeRefs(setList, toTop.ref)} tabIndex={item ? -1 : 0} onContextMenu={onListMenu}>
      {/* Tausende Kontakte: nur der sichtbare Ausschnitt */}
      <Windowed count={filtered.length} estimate={50} reveal={item ? filtered.findIndex((e) => entryId(e) === item) : undefined} render={(i) => {
        const e = filtered[i]!;
        const letter = entryName(e).replace(/^(Dr\.|Prof\.)\s*/, "").charAt(0).toUpperCase();
        const prev = i > 0 ? entryName(filtered[i - 1]!).replace(/^(Dr\.|Prof\.)\s*/, "").charAt(0).toUpperCase() : "";
        return (
          <div key={entryId(e)}>
            {letter !== prev && <div className="app-group-head">{letter}</div>}
            {row(e)}
          </div>
        );
      }} />
      {!filtered.length && (
        <Empty laden={scope === "company" ? "sharedContacts" : "contacts"} icon={<User size={22} />} action={filter !== "all" || query ? <Btn variant="ghost" onClick={() => (setFilter("all"), setQuery(""))}>{tr("common.resetFilters")}</Btn> : undefined}>
          {filter === "suggested" ? tr("contacts.noOpenSuggestions") : tr("common.noContacts")}
        </Empty>
      )}
      {toTop.button}
    </div>
  );

  const detail = selected ? (
    selected.kind === "person" ? (
      <PersonPage s={s} p={selected.p} single={mobile || stacked} onClose={() => selectItem(null)} />
    ) : (
      <ContactPage s={s} c={selected.c} project={project} single={mobile || stacked} onClose={() => selectItem(null)} />
    )
  ) : null;

  const picker = adding && project && (
    <AddContactDialog
      s={s}
      project={project}
      roleKey={adding.roleKey}
      onClose={() => setAdding(null)}
      onNew={() => {
        setAdding(null);
        newContact(adding.roleKey);
      }}
    />
  );

  if (mobile || stacked)
    return (
      <div className={`ct-view${mobile ? " is-mobile" : " is-stacked"}`} ref={viewRef}>
        {detail ?? (
          <>
            {toolbar}
            {projectList || plainList}
          </>
        )}
        {picker}
        {menu.element}
      </div>
    );

  return (
    <div className="ct-view" ref={viewRef}>
      {toolbar}
      <Panes>
        <Pane width={detail ? Math.max(260, Math.min(listW, viewW - 420)) : undefined} label={tr("common.contacts")}>
          {projectList || plainList}
        </Pane>
        {detail && (
          <>
            <Divider label={tr("common.listWidth")} value={listW} min={260} max={640} onChange={setListW} onReset={resetListW} />
            <Pane label={tr("common.contact")} className="ct-detail-pane">
              {detail}
            </Pane>
          </>
        )}
      </Panes>
      {picker}
      {menu.element}
    </div>
  );
}

function toEntry(s: State, id: ID): Entry | undefined {
  const c = s.contacts.find((x) => x.id === id);
  if (c) return { kind: "contact", c };
  const p = s.people.find((x) => x.id === id);
  return p ? { kind: "person", p } : undefined;
}

// ---------------------------------------------------------------- Aktionen

function writeMail(name: string, email: string, projectId?: ID | null) {
  requestCompose({ to: [{ name, email }], projectId: projectId ?? null });
  navigate({ tab: "mail", item: null });
}

function scheduleMeeting(s: State, name: string, email: string | undefined, projectId: ID | undefined, personId?: ID) {
  const day = workday(1);
  let id: ID = "";
  mutate(tr("common.eventCreated"), (d) => {
    id = addEvent(d, {
      title: tr("common.meetingWith", { name }),
      start: at(day, "10:00"),
      end: at(day, "11:00"),
      attendeeIds: personId ? [s.me, personId] : [s.me],
      external: email && !personId ? [{ name, email }] : [],
      projectId,
      online: true,
      response: "accepted",
    });
  });
  toast(tr("contacts.eventCreatedFor1000", { date: fmtDate(at(day, "10:00"), { weekday: true }) }), { label: tr("common.open2"), run: () => navigate({ tab: "calendar", item: id }) });
}

function callEntries(phones: string[]): MenuEntry[] {
  return phones.map((p) => ({ label: p, icon: <Phone size={16} />, onSelect: () => openAppLink(`tel:${p.replace(/[^\d+]/g, "")}`) }));
}

function contactMenu(s: State, c: Contact, project: Project | undefined): MenuEntry[] {
  return [
    c.emails[0] && { label: tr("common.writeEmail"), icon: <Mail size={16} />, onSelect: () => writeMail(c.name, c.emails[0]!, project?.id) },
    c.phones.length > 0 && { label: tr("common.call"), icon: <Phone size={16} />, items: callEntries(c.phones) },
    { label: tr("contacts.scheduleMeeting"), icon: <CalendarPlus size={16} />, onSelect: () => scheduleMeeting(s, c.name, c.emails[0], project?.id ?? c.projectIds[0]) },
    "divider",
    { label: tr("contacts.sendAsVcard"), icon: <ContactIcon size={16} />, onSelect: () => sendCard(c.name, toVCard(c), project?.id) },
    { label: tr("contacts.downloadVcard"), icon: <Download size={16} />, onSelect: () => downloadAttachment(vCardFile(c.name, [toVCard(c)])) },
    openInEntry("outlook", outlookContact(c.id)),
    sendToMenu({ kind: "contact", items: [{ kind: "contact", id: c.id, title: c.name }] }, { exclude: ["contacts"] }),
    "divider",
    ...clipEntries("contact", [c.id], { cut: !!project, paste: !!project }),
    "divider",
    c.status === "suggested" && { label: tr("contacts.confirmSuggestion"), icon: <Check size={16} />, onSelect: () => mutate(tr("contacts.contactConfirmed"), (d) => confirmContact(d, c.id)) },
    c.status === "suggested" && { label: tr("contacts.dismissSuggestion"), icon: <X size={16} />, onSelect: () => dismiss(c) },
    project && { label: tr("contacts.removeFromProject"), icon: <X size={16} />, onSelect: () => mutate(tr("contacts.removedFromProject"), (d) => removeFromProject(d, c.id, project.id)) },
    { label: tr("common.delete"), icon: <Trash2 size={16} />, danger: true, shortcut: kbd("Del"), onSelect: () => remove(s, c) },
  ].filter(Boolean) as MenuEntry[];
}

function personMenu(s: State, p: Person): MenuEntry[] {
  return [
    !!p.email && { label: tr("common.writeEmail"), icon: <Mail size={16} />, onSelect: () => writeMail(p.name, p.email) },
    p.id !== s.me && { label: tr("common.chat"), icon: <MessageSquare size={16} />, onSelect: () => openChat(p.id) },
    p.phone && { label: tr("common.call"), icon: <Phone size={16} />, items: callEntries([p.phone]) },
    p.id !== s.me && { label: tr("common.callInTeams"), icon: <Video size={16} />, onSelect: () => openAppLink(teamsCall([p.email])) },
    p.id !== s.me && { label: tr("contacts.scheduleMeeting"), icon: <CalendarPlus size={16} />, onSelect: () => scheduleMeeting(s, p.name, p.email, undefined, p.id) },
    "divider",
    ...clipEntries("contact", [p.id], { cut: false, duplicate: false }),
    { label: tr("contacts.sendAsVcard"), icon: <ContactIcon size={16} />, onSelect: () => sendCard(p.name, toVCard(personAsContact(s, p))) },
    { label: tr("contacts.downloadVcard"), icon: <Download size={16} />, onSelect: () => downloadAttachment(vCardFile(p.name, [toVCard(personAsContact(s, p))])) },
    sendToMenu({ kind: "contact", items: [{ kind: "contact", id: p.id, title: p.name }] }, { exclude: ["contacts"] }),
  ].filter(Boolean) as MenuEntry[];
}

/** Kontakt als .vcf an eine neue Mail hängen */
function sendCard(name: string, card: string, projectId?: ID) {
  requestCompose({ subject: tr("contacts.contact", { name }), attachments: [vCardFile(name, [card])], projectId: projectId ?? null });
  navigate({ tab: "mail", item: null });
}

function requestMailTo(to: { name: string; email: string }[], projectId?: ID) {
  requestCompose({ to, projectId: projectId ?? null });
  navigate({ tab: "mail", item: null });
}

function openChat(personId: ID) {
  let id: ID = "";
  mutate(tr("contacts.chatOpened"), (d) => {
    id = createChat(d, [personId]);
  });
  navigate({ scope: "personal", tab: "chat", item: id });
}

function dismiss(c: Contact) {
  mutate(tr("contacts.suggestionDismissed"), (d) => dismissSuggestion(d, c.id));
  selectItem(null);
  toast(tr("contacts.dismissed", { name: c.name }), { label: tr("common.undo"), run: undoThis() });
}

function remove(s: State, c: Contact) {
  // Projektkontakt eines Kollegen: gehört ihm, löschen kann nur er (in seinem Outlook)
  if (c.fromProject) return;
  const refs = contactReferences(s, c.id).filter((r) => r.roleKey);
  const body = refs.length
    ? tr("contacts.rolesBecomeVacant", { join: refs.map((r) => `${r.roleLabel} (${s.projects.find((p) => p.id === r.projectId)?.name})`).join(", ") })
    : undefined;
  confirmAction(tr("contacts.delete", { name: c.name }), tr("common.delete"), () => {
    mutate(tr("contacts.contactDeleted"), (d) => deleteContact(d, c.id));
    selectItem(null);
    toast(tr("contacts.contactDeleted"), { label: tr("common.undo"), run: undoThis() });
  }, { danger: true, body });
}

// ---------------------------------------------------------------- Kontaktseite

function Prop({ icon, label, children }: { icon: ReactNode; label: string; children: ReactNode }) {
  return (
    <>
      <span className="app-prop-label">
        {icon}
        {label}
      </span>
      <div className="app-prop-value ct-prop-value">{children}</div>
    </>
  );
}

/** Liste von Werten (Mailadressen, Telefonnummern), inline bearbeitbar */
function MultiValue({ values, onChange, placeholder, label, href }: { values: string[]; onChange: (v: string[]) => void; placeholder: string; label: string; href?: (v: string) => string }) {
  const [adding, setAdding] = useState(false);
  return (
    <div className="ct-multi">
      {values.map((v, i) => (
        <div key={`${v}-${i}`} className="ct-multi-row">
          <InlineText ariaLabel={label} value={v} onChange={(nv) => onChange(nv.trim() ? values.map((x, j) => (j === i ? nv.trim() : x)) : values.filter((_, j) => j !== i))} />
          {href && (
            <a className="app-icon-btn is-small" href={href(v)} aria-label={tr("common.open3", { label })} data-tip={label} onClick={(e) => e.stopPropagation()}>
              <ArrowUpRight size={13} />
            </a>
          )}
          {i === values.length - 1 && !adding && <IconBtn small label={tr("contacts.add", { label })} icon={<Plus size={13} />} onClick={() => setAdding(true)} />}
        </div>
      ))}
      {(adding || !values.length) && (
        <InlineText
          autoFocus={adding}
          ariaLabel={label}
          value=""
          placeholder={placeholder}
          onChange={(nv) => {
            if (nv.trim()) onChange([...values, nv.trim()]);
            setAdding(false);
          }}
        />
      )}
    </div>
  );
}

function ContactPage({ s, c, project, single, onClose }: { s: State; c: Contact; project?: Project; single: boolean; onClose: () => void }) {
  const bodyScroll = useRememberedScroll(`contact:${c.id}`);
  const mobile = useMobile();
  const menu = useTouchMenu();
  // Neuer Kontakt: Namen gleich zum Überschreiben markieren
  useEffect(() => {
    if (c.name !== tr("contacts.newContact")) return;
    const input = document.querySelector<HTMLInputElement>(".ct-title input");
    input?.focus();
    input?.select();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [c.id]);
  const set = (patch: Parameters<typeof updateContact>[2], label = tr("contacts.contactEdited")) => mutate(label, (d) => updateContact(d, c.id, patch));
  // persönlicher Projektkontakt eines Kollegen (projekt-team.json): nur lesen; bearbeitet wird er im Outlook des Besitzers
  const shared = !!c.fromProject;
  const sharedProject = shared ? s.projects.find((p) => p.id === c.fromProject) : undefined;
  const toMine = () => {
    let id: ID | undefined;
    mutate(tr("contacts.toMine"), (d) => void (id = copyToMine(d, c.id)));
    if (id) toast(tr("contacts.copiedToMine"), { label: tr("common.open2"), run: () => selectItem(id!) });
  };
  const ro = (v: string | undefined) => <span className={v ? "app-secondary ct-ro" : "app-muted ct-ro"}>{v || tr("common.empty")}</span>;
  const mails = mailsWith(s, c.emails, myMailboxIds(s));
  const candidates = mergeCandidates(s, c.id);
  const projects = s.projects.filter((p) => c.projectIds.includes(p.id) || p.roles.some((r) => r.contactIds.includes(c.id)));
  const mergeEntries = (): MenuEntry[] => {
    const others = s.contacts.filter((x) => x.id !== c.id && !candidates.includes(x)).sort((a, b) => a.name.localeCompare(b.name, "de"));
    const entry = (o: Contact): MenuEntry => ({
      label: o.name,
      // Menüs sind höchstens 280 px breit: Organisation nur bei Dublettenvorschlägen
      hint: candidates.includes(o) ? o.organization : undefined,
      onSelect: () => {
        mutate(tr("contacts.contactsMerged"), (d) => mergeContacts(d, o.id, c.id));
        selectItem(o.id);
        toast(tr("contacts.mergedWith", { name: o.name }), { label: tr("common.undo"), run: undoThis() });
      },
    });
    return [...candidates.map(entry), candidates.length && others.length ? "divider" : null, ...(candidates.length ? [{ label: tr("contacts.allContacts"), items: others.map(entry) }] : others.map(entry))];
  };
  const roleMenu = (p: Project): MenuEntry[] => [
    ...p.roles.map((r) => ({
      label: r.label,
      checked: r.contactIds.includes(c.id),
      onSelect: () => mutate(tr("contacts.roleSet"), (d) => setContactRole(d, p.id, c.id, r.contactIds.includes(c.id) ? "" : r.key)),
    })),
    "divider",
    { label: tr("contacts.noRole"), checked: !rolesOf(s, p.id, c.id).length, onSelect: () => mutate(tr("common.roleRemoved"), (d) => setContactRole(d, p.id, c.id, "")) },
    { label: tr("contacts.manageRoles"), icon: <Settings2 size={16} />, opens: true, onSelect: () => openDialog({ type: "project-settings", projectId: p.id, section: "roles" }) },
  ];
  // gemeinsame Projektwahl (ui/projectPick.tsx); danach am Desktop gleich die Rolle im Projekt
  const pickProject = (el: HTMLElement) =>
    openProjectPick({
      title: tr("common.assignProject"),
      subtitle: c.name,
      exclude: projects.map((p) => p.id),
      onPick: (id) => {
        mutate(tr("common.projectAssigned"), (d) => assignToProject(d, c.id, id));
        const p = getState().projects.find((x) => x.id === id);
        if (p?.roles.length && !mobile) setTimeout(() => menu.openBelow(el, roleMenu(p), p.name));
      },
    });

  return (
    <div className="app-peek ct-page">
      <PopupHead
        className="app-peek-head"
        back={single && <DetailBack icon={<ArrowLeft size={18} />} onBack={onClose} />}
        actions={
          <>
            {c.emails[0] && <IconBtn label={tr("common.writeEmail")} icon={<Mail size={16} />} onClick={() => writeMail(c.name, c.emails[0]!, project?.id)} />}
            <IconBtn label={tr("common.call")} icon={<Phone size={16} />} disabled={!c.phones.length} onClick={(e) => (c.phones.length === 1 ? openAppLink(`tel:${c.phones[0]!.replace(/[^\d+]/g, "")}`) : menu.openBelow(e.currentTarget, callEntries(c.phones), tr("common.call")))} />
            <IconBtn label={tr("contacts.scheduleMeeting")} icon={<CalendarPlus size={16} />} onClick={() => scheduleMeeting(s, c.name, c.emails[0], project?.id ?? c.projectIds[0])} />
            <IconBtn
              label={tr("common.moreActions")}
              icon={<MoreHorizontal size={16} />}
              onClick={(e) =>
                menu.openBelow(e.currentTarget, [
                  shared ? { label: tr("contacts.toMine"), icon: <Plus size={16} />, onSelect: toMine } : { label: tr("contacts.mergeWith"), icon: <GitMerge size={16} />, items: mergeEntries() },
                  "divider",
                  { label: tr("contacts.sendAsVcard"), icon: <ContactIcon size={16} />, onSelect: () => sendCard(c.name, toVCard(c), project?.id) },
                  { label: tr("contacts.downloadVcard"), icon: <Download size={16} />, onSelect: () => downloadAttachment(vCardFile(c.name, [toVCard(c)])) },
                  shared ? null : openInEntry("outlook", outlookContact(c.id)),
                  shared ? null : "divider",
                  project && !shared ? { label: tr("contacts.removeFromProject"), icon: <X size={16} />, onSelect: () => mutate(tr("contacts.removedFromProject"), (d) => removeFromProject(d, c.id, project.id)) } : null,
                  shared ? null : { label: tr("common.delete"), icon: <Trash2 size={16} />, danger: true, shortcut: kbd("Del"), onSelect: () => remove(s, c) },
                ])
              }
            />
          </>
        }
        close={single ? undefined : { onClick: onClose }}
      />
      <div className="app-peek-body" ref={bodyScroll}>
        <Avatar person={{ name: c.name }} size={56} title={false} />
        <h1 className="app-peek-title ct-title">
          {shared ? c.name : <InlineText ariaLabel="Name" value={c.name} onChange={(v) => v.trim() && set({ name: v.trim() }, tr("contacts.contactRenamed"))} />}
        </h1>

        {c.status === "suggested" && (
          <div className="app-callout is-purple ct-banner">
            <Sparkles size={16} className="app-fg-purple" />
            <span className="ct-banner-text">{tr("contacts.suggestedFromEmail")}{c.organization ? ` · ${c.organization}` : ""}</span>
            <Btn variant="primary" icon={<Check size={14} />} onClick={() => mutate(tr("contacts.contactConfirmed"), (d) => confirmContact(d, c.id))}>
              {tr("common.confirm")}
            </Btn>
            <Btn icon={<GitMerge size={14} />} onClick={(e) => menu.openBelow(e.currentTarget, mergeEntries(), tr("contacts.merge"))}>
              {candidates[0] ? tr("contacts.with", { split: candidates[0].name.split(" ")[0] }) : tr("contacts.merge")}
            </Btn>
            <Btn variant="ghost" onClick={() => dismiss(c)}>
              {tr("common.discard")}
            </Btn>
          </div>
        )}

        <div className="app-props ct-props">
          <Prop icon={<Building2 size={15} />} label={tr("contacts.organization")}>
            {shared ? ro(c.organization) : <InlineText ariaLabel={tr("contacts.organization")} value={c.organization ?? ""} placeholder={tr("common.empty")} onChange={(v) => set({ organization: v.trim() || undefined })} />}
          </Prop>
          <Prop icon={<Briefcase size={15} />} label={tr("common.position")}>
            {shared ? ro(c.jobTitle) : <InlineText ariaLabel="Position" value={c.jobTitle ?? ""} placeholder={tr("common.empty")} onChange={(v) => set({ jobTitle: v.trim() || undefined })} />}
          </Prop>
          <Prop icon={<Mail size={15} />} label="Mail">
            {shared ? ro(c.emails.join("\n")) : <MultiValue label="Mail" values={c.emails} placeholder={tr("common.empty")} onChange={(emails) => set({ emails })} />}
          </Prop>
          <Prop icon={<Phone size={15} />} label={tr("common.phone")}>
            {shared ? ro(c.phones.join("\n")) : <MultiValue label={tr("common.phone")} values={c.phones} placeholder={tr("common.empty")} onChange={(phones) => set({ phones })} href={(v) => `tel:${v.replace(/[^\d+]/g, "")}`} />}
          </Prop>
          <Prop icon={<MapPin size={15} />} label={tr("common.address")}>
            {shared ? ro(c.address) : <InlineText multiline ariaLabel={tr("common.address")} value={c.address ?? ""} placeholder={tr("common.empty")} onChange={(v) => set({ address: v.trim() || undefined })} />}
          </Prop>
          <Prop icon={<Lock size={15} />} label={tr("contacts.visibleTo")}>
            {shared ? (
              <span className="ct-shared">
                <span className="app-secondary">{tr("contacts.sharedFrom", { project: sharedProject ? projectTitle(sharedProject, s) : "" })}</span>
                <Btn variant="ghost" icon={<Plus size={13} />} onClick={toMine}>
                  {tr("contacts.toMine")}
                </Btn>
              </span>
            ) : (
            <Segments
              label={tr("contacts.visibility")}
              value={c.ownerId ? "me" : "company"}
              options={[
                { value: "me", label: tr("contacts.onlyMe") },
                { value: "company", label: tr("common.company") },
              ]}
              onChange={(v) => set({ ownerId: v === "me" ? s.me : undefined }, tr("contacts.visibilityChanged"))}
            />
            )}
          </Prop>
          <Prop icon={<FileText size={15} />} label={tr("common.notes")}>
            <InlineText multiline renderText={linkText} ariaLabel={tr("common.notes")} value={c.notes ?? ""} placeholder={tr("common.empty")} onChange={(v) => set({ notes: v.trim() || undefined })} />
          </Prop>
          <Prop icon={<Sparkles size={15} />} label={tr("common.source2")}>
            <span className="app-secondary">
              {c.source === "mail" ? tr("files.fromEmail") : c.source === "directory" ? tr("contacts.directory") : tr("contacts.manual")} · {fmtDate(c.createdAt, { year: true })}
            </span>
          </Prop>
        </div>

        <section className="ct-section">
          <div className="ct-section-head">
            <h2>{tr("common.projects")}</h2>
            <IconBtn small label={tr("common.assignProject")} icon={<Plus size={14} />} onClick={(e) => pickProject(e.currentTarget)} />
          </div>
          {projects.map((p) => {
            const roles = rolesOf(s, p.id, c.id);
            return (
              <div key={p.id} className="app-row ct-project-row">
                <span className="ct-project-icon">
                  <ProjectIcon project={p} size={15} />
                </span>
                <button type="button" className="ct-link app-ellipsis" onClick={() => navigate({ projectId: p.id, tab: "contacts", item: c.id })}>
                  {p.name}
                </button>
                <button type="button" className={`app-tag ct-role-pill${roles.length ? "" : " is-outline"}`} onClick={(e) => menu.openBelow(e.currentTarget, roleMenu(p), tr("common.role"))}>
                  {roles.length ? roles.map((r) => r.label).join(", ") : tr("contacts.chooseRole")}
                </button>
                <IconBtn small label={tr("contacts.removeFromProject")} icon={<X size={13} />} onClick={() => mutate(tr("contacts.removedFromProject"), (d) => removeFromProject(d, c.id, p.id))} />
              </div>
            );
          })}
          {!projects.length && (
            <button type="button" className="ct-empty-row" onClick={(e) => pickProject(e.currentTarget)}>
              <FolderKanban size={14} /> {tr("common.assignProject")}
            </button>
          )}
        </section>

        <ContactTasks s={s} contactId={c.id} />

        <section className="ct-section">
          <div className="ct-section-head">
            <h2>{tr("contacts.recentEmails")}</h2>
          </div>
          {mails.map((m) => {
            const pid = s.conversations[m.conversationId];
            const shared = s.mailboxes.find((b) => b.id === m.mailboxId)?.kind === "shared";
            return (
              <button
                key={m.id}
                type="button"
                className="app-row ct-mail-row"
                onClick={() => (pid ? navigate({ projectId: pid, tab: "mail", item: m.conversationId }) : navigate({ scope: shared ? "company" : "personal", tab: "mail", item: m.conversationId }))}
              >
                <span className="app-muted">{m.direction === "in" ? <ArrowDownLeft size={14} /> : <ArrowUpRight size={14} />}</span>
                <span className="app-ellipsis">{m.subject}</span>
                <span className="app-muted app-num ct-mail-date">{fmtRelative(m.date)}</span>
              </button>
            );
          })}
          {!mails.length && <div className="ct-hint"><Lesestand bereich="mail">{tr("contacts.noEmailsYet")}</Lesestand></div>}
        </section>
      </div>
      {menu.element}
    </div>
  );
}

function PersonPage({ s, p, single, onClose }: { s: State; p: Person; single: boolean; onClose: () => void }) {
  const bodyScroll = useRememberedScroll(`contact-person:${p.id}`);
  const mobile = useMobile();
  const menu = useTouchMenu();
  const projects = s.projects.filter((x) => !x.archived && x.memberIds.includes(p.id));
  const mails = mailsWith(s, [p.email], myMailboxIds(s), 6);
  return (
    <div className="app-peek ct-page">
      <PopupHead
        className="app-peek-head"
        back={single && <DetailBack icon={<ArrowLeft size={18} />} onBack={onClose} />}
        actions={
          <>
            <IconBtn label={tr("common.writeEmail")} icon={<Mail size={16} />} onClick={() => writeMail(p.name, p.email)} />
            {p.id !== s.me && <IconBtn label={tr("common.chat")} icon={<MessageSquare size={16} />} onClick={() => openChat(p.id)} />}
            <IconBtn label={tr("common.call")} icon={<Phone size={16} />} disabled={!p.phone} onClick={() => p.phone && openAppLink(`tel:${p.phone.replace(/[^\d+]/g, "")}`)} />
            {p.id !== s.me && <IconBtn label={tr("contacts.scheduleMeeting")} icon={<CalendarPlus size={16} />} onClick={() => scheduleMeeting(s, p.name, p.email, undefined, p.id)} />}
            <IconBtn label={tr("common.moreActions")} icon={<MoreHorizontal size={16} />} onClick={(e) => menu.openBelow(e.currentTarget, personMenu(s, p))} />
          </>
        }
        close={single ? undefined : { onClick: onClose }}
      />
      <div className="app-peek-body" ref={bodyScroll}>
        <Avatar person={p} size={56} title={false} />
        <h1 className="app-peek-title">{p.name}</h1>
        <div className="app-props ct-props">
          <Prop icon={<Briefcase size={15} />} label={tr("common.position")}>
            {p.title}
          </Prop>
          <Prop icon={<Building2 size={15} />} label={tr("contacts.organization")}>
            {s.company.name}
          </Prop>
          <Prop icon={<Mail size={15} />} label="Mail">
            <a className="ct-link" href={`mailto:${p.email}`} onClick={(e) => (e.preventDefault(), writeMail(p.name, p.email))}>
              {p.email}
            </a>
          </Prop>
          <Prop icon={<Phone size={15} />} label={tr("common.phone")}>
            {p.phone ? <a className="ct-link" href={`tel:${p.phone.replace(/[^\d+]/g, "")}`}>{p.phone}</a> : <span className="app-muted">{tr("common.empty")}</span>}
          </Prop>
        </div>
        <section className="ct-section">
          <div className="ct-section-head">
            <h2>{tr("common.projects")}</h2>
          </div>
          {projects.map((x) => (
            <button key={x.id} type="button" className="app-row ct-mail-row" onClick={() => navigate({ projectId: x.id, tab: "contacts" })}>
              <ProjectIcon project={x} size={15} />
              <span className="app-ellipsis">{x.name}</span>
              <span className="app-muted ct-mail-date">{x.ownerId === p.id ? tr("common.projectLead") : tr("common.member")}</span>
            </button>
          ))}
          {!projects.length && <div className="ct-hint"><Lesestand bereich="projectsDrive">{tr("common.noProjects")}</Lesestand></div>}
        </section>
        <section className="ct-section">
          <div className="ct-section-head">
            <h2>{tr("contacts.recentEmails")}</h2>
          </div>
          {mails.map((m) => (
            <button key={m.id} type="button" className="app-row ct-mail-row" onClick={() => navigate({ scope: "personal", tab: "mail", item: m.conversationId })}>
              <span className="app-muted">{m.direction === "in" ? <ArrowDownLeft size={14} /> : <ArrowUpRight size={14} />}</span>
              <span className="app-ellipsis">{m.subject}</span>
              <span className="app-muted app-num ct-mail-date">{fmtRelative(m.date)}</span>
            </button>
          ))}
          {!mails.length && <div className="ct-hint"><Lesestand bereich="mail">{tr("contacts.noEmailsYet")}</Lesestand></div>}
        </section>
      </div>
      {menu.element}
    </div>
  );
}

// ---------------------------------------------------------------- Kontakt zum Projekt hinzufügen

function AddContactDialog(props: { s: State; project: Project; roleKey?: string; onClose: () => void; onNew: () => void }) {
  const { s, project } = props;
  const [q, setQ] = useState("");
  const [role, setRole] = useState(props.roleKey ?? "");
  const existing = new Set(projectContacts(s, project.id).map((c) => c.id));
  const list = visibleContacts(s, "personal")
    .filter((c) => (!existing.has(c.id) || role) && `${c.name} ${c.organization ?? ""} ${c.emails.join(" ")}`.toLowerCase().includes(q.trim().toLowerCase()))
    .sort((a, b) => Number(existing.has(a.id)) - Number(existing.has(b.id)) || a.name.localeCompare(b.name, "de"));
  const pick = (c: Contact) => {
    mutate(role ? tr("contacts.roleFilled") : tr("contacts.contactAssigned"), (d) => assignToProject(d, c.id, project.id, role || undefined));
    toast(`${c.name} → ${project.name}${role ? ` · ${project.roles.find((r) => r.key === role)?.label}` : ""}`);
    props.onClose();
    selectItem(c.id);
  };
  return (
    <Dialog confirmDiscard
      title={role ? tr("contacts.fill2", { value: project.roles.find((r) => r.key === role)?.label ?? tr("common.role") }) : tr("contacts.addContact")}
      onClose={props.onClose}
      width={520}
      footer={
        <>
          <Btn variant="ghost" icon={<UserPlus size={15} />} onClick={props.onNew}>
            {tr("contacts.newContact")}
          </Btn>
          <span style={{ flex: 1 }} />
          <Btn onClick={props.onClose}>{tr("common.cancel")}</Btn>
        </>
      }
    >
      <div className="ct-add-head">
        <label className="app-search ct-add-search">
          <Search size={14} />
          <input autoFocus value={q} onChange={(e) => setQ(e.target.value)} placeholder={tr("contacts.nameCompanyOrEmail")} aria-label={tr("common.searchContacts")} />
        </label>
        <MenuButton
          label={tr("common.role")}
          tip={tr("contacts.roleInProject")}
          className="app-btn ct-role-select"
          entries={() => [{ label: tr("contacts.noRole"), checked: !role, onSelect: () => setRole("") }, "divider", ...project.roles.map((r) => ({ label: r.label, checked: role === r.key, onSelect: () => setRole(r.key) }))]}
        >
          <span className="app-ellipsis">{project.roles.find((r) => r.key === role)?.label ?? tr("contacts.noRole")}</span>
          <ChevronDown size={14} />
        </MenuButton>
      </div>
      <div className="ct-add-list" role="listbox">
        {list.map((c) => (
          <button key={c.id} type="button" role="option" aria-selected={false} className="app-row ct-add-row" onClick={() => pick(c)}>
            <Avatar person={{ name: c.name }} size={26} title={false} />
            <span className="ct-row-main">
              <span className="app-ellipsis">{c.name}</span>
              <span className="ct-row-sub app-ellipsis">{[c.organization, c.emails[0]].filter(Boolean).join(" · ")}</span>
            </span>
            {existing.has(c.id) && <span className="app-tag is-quiet">{tr("contacts.inProject")}</span>}
            {c.status === "suggested" && <span className="ct-suggest-badge">{tr("contacts.suggestion")}</span>}
          </button>
        ))}
        {!list.length && <Empty laden="contacts">{tr("contacts.noMatchingContacts")}</Empty>}
      </div>
    </Dialog>
  );
}
