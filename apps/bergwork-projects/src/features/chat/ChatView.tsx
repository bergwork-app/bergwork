// Chat (Teams): Projekt = Kanal im Firmenteam; Persönlich und Unternehmen zeigen wie Microsoft Teams „Chats“ und
// „Teams und Kanäle“ (alle Teams des Kontos mit allen Kanälen, Firmenteam mit Herkunft und Wahl).
// Liste | Verlauf | Thread (angedockt), mobil eine Spalte mit Zurück.

import { SyncMark } from "../../shell/SyncMark";
import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { Bell, BellOff, ChevronDown, Eye, EyeOff, Link2, Lock, MessageSquare, MessageSquarePlus, MoreHorizontal, Pencil, Plus, Search, Video, X } from "../../ui/icons";
import type { ChatChannel, ChatMessage, ID, State } from "../../domain/types";
import type { ViewProps } from "../registry";
import { mutate, useAppState } from "../../store/store";
import { openItem, selectItem, usePaneGate, usePaneNav } from "../../store/nav";
import { toast } from "../../store/ui";
import { channelByName, channelTitle, createChat, isMeetingChat, lastActivity, myChats, projectChannel, projectChannelSource, renameChat, setProjectChannel, teamGroups, type TeamGroup } from "../../domain/chat";
import { projectTitle } from "../../domain/selectors";
import { openDialog } from "../../store/ui";
import { firstReadPending, useProjectCheck } from "../m365/useProjectCheck";
import { splitRefs } from "../../domain/chat-refs";
import { linkLabels } from "../../domain/chat-links";
import { fmtRelative } from "../../domain/dates";
import { teamsChannelSettings, teamsConversation } from "../../domain/m365";
import { createProjectChannel } from "../../domain/workspace";
import { Lesestand, Btn, Empty, IconBtn, useMobile } from "../../ui/primitives";
import { Divider, Pane, Panes, usePaneSize } from "../../ui/panes";
import { Windowed } from "../../ui/windowed";
import { mergeRefs, useRemembered, useRememberedScroll } from "../../ui/remember";
import { accountPrefs } from "../../domain/account-prefs";
import { useListJump } from "../../ui/scrollJump";
import { type MenuEntry } from "../../ui/menu";
import { useTouchMenu } from "../mail/touchMenu";
import { useWidth } from "../mail/useWidth";
import { openInEntry } from "../m365/OpenIn";
import { Conversation, ThreadPane } from "./Conversation";
import { ChannelIcon, NewChatDialog, RenameDialog } from "./parts";
import { highlight } from "./Message";
import { closedSections, drafts, markRead, markUnreadFrom, muted, reads, setMuted, unreadByChannel, type Unread } from "./local";
import { arrangeChannels, myProjectIds } from "./listFilter";
import "./badge";
import { CompanyTeamLine, TeamsAccessNotice } from "./TeamPicker";
import "../files/files.css";
import "./chat.css";
import { t } from "../../i18n";
import { useNoticeRefs } from "../../shell/noticeBadge";
import { NoticeDot } from "../../shell/NoticeFlag";
import { flaggedIds } from "../../domain/notice-flags";
import { useBackLayer } from "@bergwork/schliff/touch/backStack";
import { prerequisites } from "../../domain/voraussetzungen";
import { PrereqList } from "../voraussetzungen/Prereqs";

export default function ChatView({ scope, projectId, item }: ViewProps) {
  // Auswahl und Reiter dieser Seite (Hauptansicht bzw. Tab rechts) – auch aus Effekten und beim Ablegen (store/nav.ts)
  const { selectItem, openItem } = usePaneNav();
  // Tastenkürzel nur in der Seite mit Fokus (Hauptansicht bzw. Tab rechts, store/nav.ts)
  const paneHasFocus = usePaneGate();
  const s = useAppState();
  const mobile = useMobile();
  const read = reads.use();
  const [listW, setListW, resetListW] = usePaneSize("chat-list", 300, 220, 460);
  const [threadW, setThreadW, resetThreadW] = usePaneSize("chat-thread", 400, 300, 640);
  const [thread, setThread] = useState<ID | null>(null);
  const [newChat, setNewChat] = useState(false);
  const [viewRef, viewW] = useWidth<HTMLDivElement>();

  // Auswahl: Kanal/Chat-ID oder Nachrichten-ID (Deep-Link)
  const itemMsg = item ? s.chat.find((m) => m.id === item) : undefined;
  const fixed = projectId ? projectChannel(s, projectId) : undefined;
  // wie Teams in beiden Bereichen: meine Chats, dann alle Teams des Kontos mit allen Kanälen
  const allChats = useMemo(() => (projectId ? [] : myChats(s)), [s, projectId]);
  const allGroups = useMemo(() => (projectId ? [] : teamGroups(s)), [s, projectId]);

  // Liste: „Ungelesen“ / „Meine Projekte“, Ungelesene oben (Nice-to-have M5). Filter gelten je Gerät wie alle Filter
  // (Wahrheitsquellen #6: wer am Handy „nur ungelesene“ wählte, sah am PC Chats nicht); der frühere Kontowert (≤ 0.1.20)
  // gilt, bis dieses Gerät selbst wählt
  const [onlyUnread, setOnlyUnread] = useRemembered<boolean>("chat-list:unread", accountPrefs().get("chat.list.unread") === true);
  const [onlyMine, setOnlyMine] = useRemembered<boolean>("chat-list:mine", accountPrefs().get("chat.list.mine") === true);
  const mutedMap = muted.use();
  const unread = useMemo(() => (projectId ? new Map<ID, Unread>() : unreadByChannel(s, read)), [s, read, projectId]);
  const mineIds = useMemo(() => (onlyMine && !projectId ? myProjectIds(s) : null), [s, onlyMine, projectId]);
  // beim Öffnen ungelesen: bleibt an seinem Platz (springt nicht weg, sobald es gelesen ist)
  const opened = useRef<{ id: ID | null; isNew: boolean }>({ id: null, isNew: false });
  let stuck = opened.current.isNew ? opened.current.id : null;
  const isNew = (id: ID) => !mutedMap[id] && (unread.get(id)?.count ?? 0) > 0;
  const arrange = (list: ChatChannel[], keep: ID | null) => arrangeChannels(list, { isNew, onlyUnread, mine: mineIds, keep, stuck });
  const arranged = (keep: ID | null) => {
    const groups = allGroups.map((g) => ({ ...g, channels: arrange(g.channels, keep) }));
    const chats = arrange(allChats, keep);
    return { chats, groups, listed: [...chats, ...groups.flatMap((g) => g.channels)] };
  };
  const picked = fixed?.id ?? itemMsg?.channelId ?? (item && s.channels.some((c) => c.id === item) ? item : null);
  const selectedId = picked ?? (mobile ? null : [...arranged(null).listed].sort((a, b) => lastActivity(s, b.id).localeCompare(lastActivity(s, a.id)))[0]?.id ?? null);
  if (opened.current.id !== selectedId) opened.current = { id: selectedId, isNew: !!selectedId && isNew(selectedId) };
  stuck = opened.current.isNew ? selectedId : null;
  const { chats, groups, listed } = arranged(selectedId);
  const channels = groups.flatMap((g) => g.channels);
  const channel = s.channels.find((c) => c.id === selectedId);

  // Teams bei Bedarf (#216): der offene Chat bzw. Kanal wird beim Öffnen gelesen (und beim Sichtbarwerden des Fensters,
  // nach dem eigenen Senden – graph/sync.ts `readConversation`); Microsoft erlaubt kein Abfragen im Takt
  const openGraphId = channel?.graph?.id;
  const [gelesen, setGelesen] = useState<ID | null>(null);
  useEffect(() => {
    setGelesen(null);
    if (!selectedId || !openGraphId) return;
    let alive = true;
    const sync = import("../../graph/boot").then((m) => m.graphSync());
    // still: Fehler der Teams-Anfrage meldet der Abgleich. Nur der aktuelle Chat beendet seine Anzeige.
    void sync.then((g) => (alive ? g?.openConversation?.(selectedId) : undefined)).catch(() => undefined).finally(() => {
      if (alive) setGelesen(selectedId);
    });
    return () => {
      alive = false;
      void sync.then((g) => g?.openConversation?.(null)).catch(() => undefined);
    };
  }, [selectedId, openGraphId]);

  useEffect(() => {
    if (itemMsg) setThread(itemMsg.parentId ?? (s.chat.some((m) => m.parentId === itemMsg.id) ? itemMsg.id : null));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [item]);

  const pick = (id: ID) => {
    setThread(null);
    openItem(id);
  };
  // Handy: offener Thread ist eine Ebene über der Unterhaltung (Zurück schließt ihn)
  useBackLayer(mobile && !!thread, () => setThread(null));

  // Alt ↑/↓ wechselt den Chat (wie Slack/Teams)
  useEffect(() => {
    if (projectId) return;
    const onKey = (e: KeyboardEvent) => {
      if (!paneHasFocus()) return;
      if (!e.altKey || (e.key !== "ArrowUp" && e.key !== "ArrowDown")) return;
      const i = listed.findIndex((c) => c.id === selectedId);
      const next = listed[Math.max(0, Math.min(listed.length - 1, i + (e.key === "ArrowUp" ? -1 : 1)))];
      if (!next || next.id === selectedId) return;
      e.preventDefault();
      pick(next.id);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  });

  const filters = { unread: onlyUnread, mine: onlyMine, setUnread: setOnlyUnread, setMine: setOnlyMine, projectChannels: allGroups.some((g) => g.channels.some((c) => c.kind === "channel" && !!c.projectId)) };
  const listPane = !projectId && <ChannelList s={s} chats={chats} groups={groups} channels={channels} selectedId={selectedId} unread={unread} filters={filters} onPick={pick} onNewChat={() => setNewChat(true)} />;

  // Wenig Platz (schmales Fenster, offene Projekteigenschaften): Liste, Verlauf und Thread stehen einzeln mit Zurück
  const narrowList = !mobile && !!listPane && viewW < listW + 380;
  const narrowThread = !mobile && viewW < (narrowList || !listPane ? 0 : listW) + threadW + 420;
  const notInTeam = projectId && !channel ? prerequisites(s).filter((p) => p.kind === "notInTeam") : [];
  // Projekt ohne bekannten Kanal: erst in Microsoft 365 nachsehen (Kanalliste, projekt.json), dann anbieten – sonst stand
  // „Kanal anlegen“ neben dem Kanal, den ein Kollege gerade angelegt hatte (Rückmeldung 24.11.2026)
  const checking = useProjectCheck(projectId && !fixed ? projectId : null) || (!!projectId && !fixed && firstReadPending(s));
  // nur über den gleichen Namen bzw. die Beschreibung gefunden: als Vorschlag mit Herkunft, wählbar
  const derived = !!projectId && !!fixed && projectChannelSource(s, projectId) === "name";
  // Ordner-Projekt: ein passender Kanal wird nie still zugeordnet (Rückmeldung 20.11.2026), nur vorgeschlagen
  const project = projectId ? s.projects.find((x) => x.id === projectId) : undefined;
  const suggested = project && !fixed && project.graph?.extra?.channelId !== "none" ? channelByName(s, projectTitle(project, s)) : undefined;
  const conv = channel && <Conversation key={`${accountPrefs().owner}:${channel.id}`} s={s} channel={channel} liest={!!openGraphId && gelesen !== selectedId} inProject={!!projectId} highlight={itemMsg?.id} threadOpen={thread} onThread={setThread} onBack={projectId ? undefined : () => selectItem(null)} showBack={mobile || narrowList} />;
  const conversation = channel ? (
    derived && projectId ? (
      <div className="cht-with-hint">
        <div className="cht-derived">
          <span>
            {channel.name} · {t("chat.sameName")}
          </span>
          <Btn variant="ghost" onClick={() => mutate(t("chat.channelLinked"), (d) => setProjectChannel(d, projectId, channel.id))}>
            {t("chat.confirmChannel")}
          </Btn>
          <Btn variant="ghost" onClick={() => openDialog({ type: "project-settings", projectId, section: "links" })}>
            {t("chat.change")}
          </Btn>
        </div>
        {conv}
      </div>
    ) : (
      conv
    )
  ) : projectId && checking ? (
    // noch nicht nachgesehen: kein „Kanal anlegen“, bevor feststeht, dass es keinen gibt
    <Empty laden="channels" icon={<span className="app-btn-spin" aria-hidden />}>{t("common.checking")}</Empty>
  ) : projectId && suggested?.graph ? (
    // passender Kanal (gleicher Name bzw. „Projekt …“): zuordnen statt einen zweiten anzulegen
    <Empty
      icon={<MessageSquare size={22} />}
      action={
        <span className="cht-suggest-actions">
          <Btn onClick={() => mutate(t("chat.channelLinked"), (d) => setProjectChannel(d, projectId, suggested.id))}>{t("chat.linkChannel")}</Btn>
          <Btn variant="ghost" onClick={() => openDialog({ type: "project-settings", projectId, section: "links" })}>
            {t("chat.change")}
          </Btn>
        </span>
      }
    >
      {suggested.name} · {t("chat.sameName")}
    </Empty>
  ) : projectId && notInTeam.length ? (
    // nicht im Firmenteam: Kanäle des Teams sind gesperrt – Aufnahme anfragen statt „Kanal anlegen“ (scheiterte mit 403)
    <Empty laden="channels" icon={<MessageSquare size={22} />} action={<PrereqList list={notInTeam} />}>{t("chat.noTeamsChannel")}</Empty>
  ) : projectId ? (
    // Projekt ohne Teams-Kanal: knapp anbieten statt Leerfläche
    <Empty
      laden="channels"
      icon={<MessageSquare size={22} />}
      action={
        <Btn icon={<Plus size={14} />} onClick={() => mutate(t("chat.teamsChannelCreated"), (d) => void createProjectChannel(d, projectId))}>
          {t("common.createChannel")}
        </Btn>
      }
    >
      {t("chat.noTeamsChannel")}
    </Empty>
  ) : (
    !mobile && <Empty icon={<MessageSquare size={22} />}>{t("chat.selectAChat")}</Empty>
  );

  const stacked = mobile || narrowThread;
  const threadPane = channel && thread && s.chat.some((m) => m.id === thread) && <ThreadPane key={`${accountPrefs().owner}:${thread}`} s={s} channel={channel} rootId={thread} onClose={() => setThread(null)} onBack={stacked ? () => setThread(null) : undefined} />;

  const dialog = newChat && (
    <NewChatDialog
      s={s}
      onClose={() => setNewChat(false)}
      onCreate={(ids, name) => {
        let id: ID = "";
        mutate(t("chat.chatCreated2"), (d) => {
          id = createChat(d, ids, name);
        });
        setNewChat(false);
        pick(id);
      }}
    />
  );

  if (mobile)
    return (
      <div className="cht-view is-mobile">
        {threadPane || (channel || projectId ? conversation : listPane)}
        {dialog}
      </div>
    );

  if (narrowList || (threadPane && narrowThread))
    return (
      <div className="cht-view is-stacked" ref={viewRef}>
        {(threadPane && narrowThread ? threadPane : null) || (channel && (selectedId === item || itemMsg || fixed) ? conversation : listPane || conversation)}
        {dialog}
      </div>
    );

  return (
    <div className="cht-view" ref={viewRef}>
      <Panes>
        {listPane && (
          <>
            <Pane width={listW} label={t("chat.chats")} className="cht-list-pane">
              {listPane}
            </Pane>
            <Divider label={t("common.listWidth")} value={listW} min={220} max={460} onChange={setListW} onReset={resetListW} />
          </>
        )}
        <Pane label={t("common.history")}>{conversation}</Pane>
        {threadPane && (
          <>
            <Divider side="end" label={t("chat.threadWidth")} value={threadW} min={300} max={640} onChange={setThreadW} onReset={resetThreadW} />
            <Pane width={threadW} label={t("chat.thread")} className="cht-thread-pane">
              {threadPane}
            </Pane>
          </>
        )}
      </Panes>
      {dialog}
    </div>
  );
}

// ---------------------------------------------------------------- Liste

interface ListFilters {
  unread: boolean;
  mine: boolean;
  setUnread: (on: boolean) => void;
  setMine: (on: boolean) => void;
  /** gibt es Projektkanäle? (sonst kein „Meine Projekte“) */
  projectChannels: boolean;
}

function ChannelList(props: { s: State; chats: ChatChannel[]; groups: TeamGroup[]; channels: ChatChannel[]; selectedId: ID | null; unread: Map<ID, Unread>; filters: ListFilters; onPick: (id: ID) => void; onNewChat: () => void }) {
  const { s } = props;
  const [query, setQuery] = useState("");
  // Auf-/Zuklappen und Scrollstelle bleiben gemerkt (Rückmeldung 20.11.2026), je Gerät
  const closed = closedSections.use();
  const setClosed = (fn: (x: Record<string, boolean>) => Record<string, boolean>) => closedSections.set(fn(closedSections.get()));
  const listScroll = useRememberedScroll("chat:list");
  const toTop = useListJump();
  const [rename, setRename] = useState<ChatChannel | null>(null);
  const menu = useTouchMenu();
  const mutedMap = muted.use();
  const draftMap = drafts.use();
  const { unread, filters } = props;
  const filtered = filters.unread || filters.mine;
  // letzte Nachricht je Kanal in einem Durchlauf
  const last = useMemo(() => {
    const out = new Map<ID, ChatMessage>();
    for (const m of s.chat) if (!m.deleted && !m.parentId && (out.get(m.channelId)?.at ?? "") < m.at) out.set(m.channelId, m);
    return out;
  }, [s.chat]);

  const q = query.trim().toLowerCase();
  const access = s.graph?.chatAccess;
  const all = [...props.chats, ...props.channels];
  const hits = useMemo(() => {
    if (q.length < 2) return [];
    const ids = new Set([...props.chats, ...props.channels].map((c) => c.id));
    return s.chat
      .filter((m) => ids.has(m.channelId) && !m.deleted && m.text.toLowerCase().includes(q))
      .sort((a, b) => b.at.localeCompare(a.at))
      .slice(0, 40);
  }, [q, s.chat, props.chats, props.channels]);
  const match = (c: ChatChannel) => !q || channelTitle(s, c).toLowerCase().includes(q);

  const rowMenu = (c: ChatChannel): MenuEntry[] => {
    const u = unread.get(c.id);
    const lastOther = s.chat.filter((m) => m.channelId === c.id && m.authorId !== s.me && !m.deleted && !m.parentId).sort((a, b) => b.at.localeCompare(a.at))[0];
    return [
      u?.count ? { label: t("common.markAsRead"), icon: <Eye size={16} />, onSelect: () => markRead(c.id, new Date().toISOString()) } : lastOther && { label: t("common.markAsUnread"), icon: <EyeOff size={16} />, onSelect: () => markUnreadFrom(c.id, lastOther.at) },
      { label: mutedMap[c.id] ? t("chat.unmute") : t("chat.mute"), icon: mutedMap[c.id] ? <Bell size={16} /> : <BellOff size={16} />, onSelect: () => setMuted(c.id, !mutedMap[c.id]) },
      c.kind === "chat" && c.memberIds.length > 2 && { label: t("common.rename"), icon: <Pencil size={16} />, opens: true, onSelect: () => setRename(c) },
      { label: t("common.copyLink"), icon: <Link2 size={16} />, onSelect: () => void navigator.clipboard?.writeText(teamsConversation(s, c)).then(() => toast(t("common.linkCopied")), () => toast(t("common.clipboardNotAvailable"))) },
      "divider",
      openInEntry("teams", teamsChannelSettings(s, c), c.kind === "channel" ? t("chat.manageChannelInTeams") : t("chat.chatSettingsInTeams")),
      openInEntry("teams", teamsConversation(s, c)),
    ];
  };

  const section = (key: string, label: string, list: ChatChannel[], extra?: { empty?: ReactNode; nested?: boolean }) => {
    const shown = list.filter(match);
    if ((q || filtered) && !shown.length) return null;
    const open = !closed[key] || !!q;
    const unreadSum = shown.reduce((n, c) => n + (mutedMap[c.id] ? 0 : (unread.get(c.id)?.count ?? 0)), 0);
    return (
      <div className={`cht-section${extra?.nested ? " is-team" : ""}`} key={key}>
        <button type="button" className="cht-section-head" aria-expanded={open} onClick={() => setClosed((x) => ({ ...x, [key]: !x[key] }))}>
          <ChevronDown size={13} className="cht-section-chev" />
          <span className="app-ellipsis">{label}</span>
          {!open && unreadSum > 0 && <span className="app-count" data-tip={t("badge.unread", { count: unreadSum })}>{unreadSum}</span>}
        </button>
        {open && !q && !shown.length && extra?.empty}
        {/* Unternehmen: ein Kanal je Projekt (Hunderte) – nur der sichtbare Ausschnitt */}
        {open && (
          <Windowed
            count={shown.length}
            estimate={54}
            render={(i) => {
              const c = shown[i]!;
              return (
                <ChannelRow
                  key={c.id}
                  s={s}
                  c={c}
                  on={c.id === props.selectedId}
                  unread={unread.get(c.id)}
                  muted={!!mutedMap[c.id]}
                  last={last.get(c.id)}
                  draft={c.id !== props.selectedId ? draftMap[c.id]?.text : undefined}
                  onClick={() => props.onPick(c.id)}
                  onMenu={(e, el) => (el ? menu.openBelow(el, rowMenu(c), channelTitle(s, c)) : menu.openAt(e, rowMenu(c), channelTitle(s, c)))}
                />
              );
            }}
          />
        )}
      </div>
    );
  };

  return (
    <div className="cht-list">
      <div className="app-toolbar cht-list-bar">
        <label className="app-search cht-list-search">
          <Search size={14} />
          <input value={query} onChange={(e) => setQuery(e.target.value)} placeholder={t("chat.chatsAndMessages")} aria-label={t("chat.searchChats")} onKeyDown={(e) => e.key === "Escape" && setQuery("")} />
          {query && <IconBtn small label={t("common.clearSearch")} icon={<X size={12} />} onClick={() => setQuery("")} />}
        </label>
        {access?.chats !== false && <IconBtn label={t("chat.newChat")} icon={<MessageSquarePlus size={16} />} onClick={props.onNewChat} />}
      </div>
      <div className="cht-list-filters" role="group" aria-label={t("common.filter")}>
        <button type="button" className={`cht-ftoggle${filters.unread ? " is-on" : ""}`} aria-pressed={filters.unread} onClick={() => filters.setUnread(!filters.unread)}>
          {t("mail.unread")}
        </button>
        {(filters.projectChannels || filters.mine) && (
          <button type="button" className={`cht-ftoggle${filters.mine ? " is-on" : ""}`} aria-pressed={filters.mine} onClick={() => filters.setMine(!filters.mine)}>
            {t("shell.myProjects")}
          </button>
        )}
      </div>
      <div className="cht-list-body" role="listbox" aria-label={t("chat.chats")} ref={mergeRefs(listScroll, toTop.ref)}>
        {/* Reihenfolge wie Teams: Chats, dann Teams und Kanäle */}
        {section("chats", t("teams.chats"), props.chats, { empty: !q && !filtered && <TeamsAccessNotice s={s} part="chats" onNewChat={props.onNewChat} /> })}
        {(!filtered || props.channels.length > 0) && (
          <div className="cht-section">
            <div className="cht-section-head is-static">
              <span>{t("teams.teamsAndChannels")}</span>
            </div>
            {!q && !filtered && <CompanyTeamLine s={s} groups={props.groups} />}
            {!q && !props.groups.length && <TeamsAccessNotice s={s} part="teams" />}
            {!q && props.groups.length > 0 && access?.channelMessages === false && <TeamsAccessNotice s={s} part="messages" />}
            {props.groups.map((g) => section(`team:${g.id}`, g.name || t("common.team"), g.channels, { nested: true }))}
          </div>
        )}
        {hits.length > 0 && (
          <div className="cht-section">
            <div className="cht-section-head is-static">
              <span>{t("common.messages")}</span>
              <span className="app-count">{hits.length}</span>
            </div>
            {hits.map((m) => {
              const c = s.channels.find((x) => x.id === m.channelId)!;
              return (
                <button key={m.id} type="button" className="cht-hit-row" onClick={() => selectItem(m.id)}>
                  <ChannelIcon s={s} c={c} size={24} />
                  <span className="cht-row-main">
                    <span className="cht-row-line">
                      <span className="cht-row-title app-ellipsis">{channelTitle(s, c)}</span>
                      <span className="cht-row-time app-num">{fmtRelative(m.at)}</span>
                    </span>
                    <span className="cht-hit-text">
                      <span className="cht-hit-author">{m.authorId === s.me ? t("chat.you3") : s.people.find((p) => p.id === m.authorId)?.name.split(" ")[0]}: </span>
                      {highlight(snippet(m.text, q), q)}
                    </span>
                  </span>
                </button>
              );
            })}
          </div>
        )}
        {q && !hits.length && !all.some(match) && <div className="cht-list-empty"><Lesestand>{t("common.noResults")}</Lesestand></div>}
        {!q && filtered && !all.length && <div className="cht-list-empty"><Lesestand>{filters.unread ? t("chat.nothingUnread") : t("common.noResults")}</Lesestand></div>}
        {toTop.button}
      </div>
      {rename && (
        <RenameDialog
          initial={rename.name}
          onClose={() => setRename(null)}
          onSave={(name) => {
            mutate(t("chat.chatRenamed"), (d) => renameChat(d, rename.id, name));
            setRename(null);
          }}
        />
      )}
      {menu.element}
    </div>
  );
}

function snippet(text: string, q: string) {
  const flat = linkLabels(splitRefs(text).text).replace(/\s+/g, " ");
  const i = flat.toLowerCase().indexOf(q);
  return i > 40 ? `… ${flat.slice(i - 30)}` : flat;
}

function ChannelRow(props: { s: State; c: ChatChannel; on: boolean; unread?: Unread; muted: boolean; last?: ChatMessage; draft?: string; onClick: () => void; onMenu: (e: React.MouseEvent, el?: HTMLElement) => void }) {
  const { s, c, last } = props;
  const count = props.unread?.count ?? 0;
  const strong = count > 0 && !props.muted;
  const author = last && (last.authorId === s.me ? t("chat.you3") : s.people.find((p) => p.id === last.authorId)?.name.split(" ")[0]);
  const split = last ? splitRefs(last.text) : null;
  const preview = split ? linkLabels(split.text) || (split.cards.length ? t("common.reference") : last!.attachments?.length ? `📎 ${last!.attachments[0]!.name}` : "") : "";
  const mention = !!props.unread?.mentions && !props.muted;
  // Projektkanal: das zugeordnete Projekt (Symbol zeigt es, Tooltip nennt es); Besprechung/privat wie Teams markiert
  const project = c.kind === "channel" && c.projectId ? s.projects.find((p) => p.id === c.projectId) : undefined;
  const meeting = isMeetingChat(c);
  // ! an der Unterhaltung, zu der eine offene Benachrichtigung führt (#262); bleibt bis zum Haken (#278)
  const notice = flaggedIds(useNoticeRefs(), "chat").has(c.id);
  const priv = c.kind === "channel" && !!c.graph?.extra?.membership;
  return (
    <div className={`cht-row${props.on ? " is-selected" : ""}${strong ? " is-unread" : ""}${props.muted ? " is-muted" : ""}`} onContextMenu={(e) => props.onMenu(e)} data-tip={project ? t("teams.projectOf", { project: project.name }) : undefined}>
      <button type="button" role="option" aria-selected={props.on} className="cht-row-btn" onClick={props.onClick}>
        <ChannelIcon s={s} c={c} size={32} />
        <span className="cht-row-main">
          <span className="cht-row-line">
            <span className="cht-row-title app-ellipsis">{channelTitle(s, c)}</span>
            <SyncMark collection="channels" id={c.id} />
            {meeting && <Video size={12} className="cht-row-muted" aria-label={t("teams.meeting")} />}
            {priv && <Lock size={12} className="cht-row-muted" aria-label={t("teams.private")} />}
            {props.muted && <BellOff size={12} className="cht-row-muted" aria-label={t("chat.muted")} />}
            {notice && <NoticeDot kind="chat" id={c.id} className="cht-row-notice" />}
            {last && <span className="cht-row-time app-num">{fmtRelative(last.at)}</span>}
          </span>
          <span className="cht-row-line">
            <span className="cht-row-preview app-ellipsis">
              {props.draft?.trim() ? (
                <>
                  <span className="cht-row-draft">{t("chat.draft")} </span>
                  {props.draft}
                </>
              ) : last ? (
                author ? `${author}: ${preview}` : preview
              ) : (
                <Lesestand ohneAktion bereich={c.kind === "chat" ? "chats" : "channels"}>{t("chat.noMessagesYet")}</Lesestand>
              )}
            </span>
            {count > 0 && <span className={`app-count${strong && (c.kind === "chat" || mention) ? " is-strong" : ""}`} data-tip={mention ? t("badge.mentioned", { count }) : t("badge.unread", { count })}>{mention ? `@${count > 1 ? ` ${count}` : ""}` : count}</span>}
          </span>
        </span>
      </button>
      <IconBtn small className="cht-row-more" label={t("common.moreActions")} icon={<MoreHorizontal size={15} />} onClick={(e) => props.onMenu(e, e.currentTarget)} />
    </div>
  );
}
