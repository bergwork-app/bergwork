// Karten in Teams-Nachrichten wie in Teams: Besprechung („Teilnehmen“, derselbe Baustein wie im Kalender),
// Link-Vorschau (Adresse, ohne fremde Seiten abzurufen) und Karten von Apps als lesbarer Text mit ihren Link-Knöpfen.

import type { ChatCard, ID } from "../../domain/types";
import { getState } from "../../store/store";
import { ExternalLink, Link2, Video } from "../../ui/icons";
// Karten aus Nachrichten anderer (Linkvorschau, Teams-Karten): fremder Inhalt, enge Liste (#297)
import { AppMark, openContentUrl } from "../m365/OpenIn";
import { t } from "../../i18n";

export function ChatCards({ cards, channelId, meetingOnly }: { cards?: ChatCard[]; channelId: ID; meetingOnly?: boolean }) {
  let list = (cards ?? []).filter((c) => !meetingOnly || c.kind === "meeting");
  // „Besprechung gestartet“ ohne eigenen Link: der des Besprechungschats
  if (meetingOnly && !list.length) {
    const join = getState().channels.find((c) => c.id === channelId)?.graph?.extra?.joinUrl;
    if (join) list = [{ kind: "meeting", url: join }];
  }
  if (!list.length) return null;
  return (
    <div className="cht-cards">
      {list.map((c, i) =>
        c.kind === "meeting" && c.url ? (
          <div key={i} className="cht-card is-meeting">
            <Video size={16} aria-hidden />
            <span className="cht-card-title">{t("teams.meeting")}</span>
            {/* immer mit Text (auch in der ruhigen Ansicht): Beitreten ist die Hauptaktion */}
            <button type="button" className="app-btn m365-open" onClick={() => openContentUrl(c.url!)}>
              <AppMark app="teams" />
              <span>{t("calendar.join")}</span>
            </button>
          </div>
        ) : c.kind === "link" && c.url ? (
          <button key={i} type="button" className="cht-card is-link" onClick={() => openContentUrl(c.url!)} data-tip={c.url}>
            <Link2 size={15} aria-hidden />
            <span className="cht-card-body">
              <span className="cht-card-title app-ellipsis">{c.title}</span>
              <span className="cht-card-text app-ellipsis">{c.text}</span>
            </span>
            <ExternalLink size={13} className="m365-out" aria-hidden />
          </button>
        ) : (
          <div key={i} className="cht-card is-app">
            <span className="cht-card-body">
              {c.title && <span className="cht-card-title">{c.title}</span>}
              {c.text && <span className="cht-card-text is-block">{c.text}</span>}
            </span>
            {(c.url || c.actions?.length) && (
              <span className="cht-card-actions">
                {c.url && !c.actions?.length && (
                  <button type="button" className="app-btn is-ghost" onClick={() => openContentUrl(c.url!)}>
                    {t("teams.openLink")}
                  </button>
                )}
                {c.actions?.map((a) => (
                  <button key={a.url} type="button" className="app-btn is-ghost" onClick={() => openContentUrl(a.url)}>
                    {a.title}
                  </button>
                ))}
              </span>
            )}
          </div>
        ),
      )}
    </div>
  );
}
