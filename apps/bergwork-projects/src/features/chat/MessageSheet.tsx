// Nachricht lang drücken am Handy (Handy-Etappe 2, Teams mobil): Blatt von unten mit Reaktionsleiste oben und den
// Aktionen darunter (Antworten, Weiterleiten, Als Aufgabe, Text kopieren · Anheften, Ab hier ungelesen, Mehr ·
// Bearbeiten/Löschen bei eigenen). Ein Tipp auf eine Reaktion setzt sie und schließt das Blatt. Nachgeladen.

import { ActionSheet } from "@bergwork/schliff/touch/ActionSheet";
import { SmilePlus } from "../../ui/icons";
import { useAppState } from "../../store/store";
import { toActionItems } from "../../ui/menuSheet";
import type { MenuEntry } from "../../ui/menu";
import type { ChatMessage } from "../../domain/types";
import { t } from "../../i18n";
import "../../i18n/mobil";

/** Teams mobil: fünf häufige Reaktionen und „+“ für alle */
export const SHEET_REACTIONS = ["👍", "✅", "😄", "❤️", "🙏"];

export default function MessageSheet(props: {
  m: ChatMessage;
  me: string;
  entries: () => MenuEntry[];
  onReact: (emoji: string) => void;
  onMoreReactions: () => void;
  onClose: () => void;
}) {
  useAppState();
  const mine = new Set(props.m.reactions.filter((r) => r.userIds.includes(props.me)).map((r) => r.emoji));
  const head = (
    <div className="cht-rbar" role="toolbar" aria-label={t("chat.reaction")}>
      {SHEET_REACTIONS.map((e) => (
        <button
          key={e}
          type="button"
          className={`cht-rbar-btn${mine.has(e) ? " is-on" : ""}`}
          aria-label={t("mobil.react", { emoji: e })}
          aria-pressed={mine.has(e)}
          onClick={() => {
            props.onClose();
            props.onReact(e);
          }}
        >
          {e}
        </button>
      ))}
      <button
        type="button"
        className="cht-rbar-btn is-more"
        aria-label={t("mobil.moreReactions")}
        onClick={() => {
          props.onClose();
          props.onMoreReactions();
        }}
      >
        <SmilePlus size={24} />
      </button>
    </div>
  );
  return <ActionSheet title={t("common.message")} head={head} items={() => toActionItems(props.entries())} onClose={props.onClose} backLabel={t("common.back")} />;
}
