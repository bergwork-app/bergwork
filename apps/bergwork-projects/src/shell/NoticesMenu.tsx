// Benachrichtigungen oben rechts (#174/#184, Rückmeldung 25.11.2026: beim Empfänger zeigt oben eine Zahl die offenen
// Benachrichtigungen, ein Klick führt zum Termin, zur Aufgabe usw.):
// Glocke mit Zahl, Liste neueste zuerst. Klick auf eine Zeile führt zum Objekt, der Eintrag bleibt (#278); das ! wird beim Überfahren
// zum Haken „Zur Kenntnis genommen“ (Florian ~10:05) – nimmt nur die Benachrichtigung weg, nie die offene Arbeit.
// Nachgeladen kurz nach dem Start (shell/TitleBar.tsx), rechnet über features/notices/live.ts.

import { useEffect, useSyncExternalStore } from "react";
import { Bell, CalendarDays, CheckCheck, CheckSquare, FileText, Mail, MessageSquare, StickyNote, User } from "../ui/icons";
import { usePopover } from "../ui/popover";
import { useNoticeCount } from "./noticeBadge";
import { NoticeFlag } from "./NoticeFlag";
import { logBellDrawn } from "./bellLog";
import { NoticeEmoji } from "../ui/statusEmoji";
import { ack, currentFeed, onFeed, openEntry } from "../features/notices/live";
import type { FeedEntry } from "../domain/notices";
import { getState } from "../store/store";
import { fmtRelative } from "../domain/dates";
import { t } from "../i18n";
import "../i18n/benachrichtigen";
import "./notices.css";

const ICON = { task: CheckSquare, mail: Mail, event: CalendarDays, file: FileText, note: StickyNote, chat: MessageSquare, contact: User, project: FileText } as const;

const useFeed = () => useSyncExternalStore(onFeed, currentFeed);

/** Erste Zeile: wer bzw. was; zweite: Titel; dritte: Projekt · Zeit */
function lines(e: FeedEntry): { head: string; title: string; meta: string } {
  const s = getState();
  const project = e.projectId ? s.projects.find((p) => p.id === e.projectId)?.name : undefined;
  const when = fmtRelative(e.at);
  const meta = [project, when].filter(Boolean).join(" · ");
  const person = e.from ? s.people.find((p) => p.id === e.from)?.name : undefined;
  if (e.kind === "ping") return { head: t("notices.fromKind", { name: person ?? "", kind: t(`notices.kind.${e.what}` as "notices.kind.task") }), title: e.state === "gone" ? t("notices.gone") : e.title, meta };
  if (e.kind === "mail") return { head: e.fromName ?? t("notices.newMail"), title: e.title, meta };
  if (e.kind === "unsure" || e.kind === "unsent") return { head: t(e.kind === "unsure" ? "notices.unsure" : "mail.notSent"), title: e.title, meta };
  return { head: `${e.title} · ${t("notices.newMessages", { count: e.count ?? 1 })}`, title: [person, e.preview].filter(Boolean).join(": "), meta };
}

function Row({ e, onOpen }: { e: FeedEntry; onOpen: () => void }) {
  const Icon = ICON[e.what] ?? Bell;
  const l = lines(e);
  return (
    <li className={`bell-row${e.state === "gone" ? " is-gone" : ""}`}>
      <Icon size={16} className="bell-icon" aria-hidden />
      <button type="button" className="bell-main" onClick={() => (onOpen(), void openEntry(e))} disabled={e.state === "gone"}>
        <span className="bell-head app-ellipsis">{l.head}</span>
        {l.title && <span className="bell-title">{l.title}</span>}
        <span className="bell-meta app-ellipsis">{l.meta}</span>
      </button>
      {/* dasselbe ! wie an Projekt, Reiter und Zeile: Haken beim Überfahren (#285) */}
      <NoticeFlag className="bell-ack" onAck={() => ack([e])} />
    </li>
  );
}

function Panel({ close }: { close: () => void }) {
  const feed = useFeed();
  return (
    <div className="bell-panel">
      <div className="bell-headline">
        <span>{t("notices.title")}</span>
        {feed.length > 0 && (
          <button type="button" className="app-btn is-ghost bell-ackall" onClick={() => ack(feed)}>
            <CheckCheck size={14} aria-hidden />
            {t("notices.ackAll")}
          </button>
        )}
      </div>
      {feed.length ? (
        <ul className="bell-list">
          {feed.map((e) => (
            <Row key={e.key} e={e} onOpen={close} />
          ))}
        </ul>
      ) : (
        <p className="bell-empty">{t("notices.empty")}</p>
      )}
    </div>
  );
}

export function NoticesButton() {
  const count = useNoticeCount();
  const pop = usePopover();
  // Protokoll (#267): Zahl an der Glocke wie gezeichnet, 2 s danach (wie `[projektleiste] gezeichnet`)
  useEffect(() => {
    const timer = setTimeout(() => logBellDrawn(count), 2000);
    return () => clearTimeout(timer);
  }, [count]);
  return (
    <>
      <button
        type="button"
        className={`titlebar-notices${count ? " has-count" : ""}`}
        data-count-card={count ? "bell" : undefined}
        data-count-n={count || undefined}
        aria-label={count ? `${t("notices.title")}: ${count}` : t("notices.title")}
        aria-haspopup="dialog"
        aria-expanded={pop.isOpen}
        data-tip={t("notices.title")}
        onClick={(e) => (pop.isOpen ? pop.close() : pop.open(e.currentTarget))}
      >
        <NoticeEmoji size={18} />
        {count > 0 && <span className="bell-count app-num">{count > 99 ? "99+" : count}</span>}
      </button>
      {pop.render((close) => <Panel close={close} />, { label: t("notices.title"), className: "bell-popover", align: "end" })}
    </>
  );
}
