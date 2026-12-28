// „Benachrichtigen“ an Aufgabe, Mail, Termin … (#174, Rückmeldung 25.11.2026: die Person zum Benachrichtigen auswählen): Glocke,
// Klick öffnet die Kollegen (Projektteam zuerst, die übrigen darunter). Auswahl = ausdrücklicher Klick, erst dann geht
// etwas in die Ablage (graph/notice-share.ts). Ohne Projekt geht es nicht – der Knopf sagt das im Tooltip.

import { BellPlus } from "../../ui/icons";
import { IconBtn } from "../../ui/primitives";
import { useMenu } from "../../ui/menu";
import { getState } from "../../store/store";
import { noticeTarget } from "../../domain/notice-ref";
import type { ID, Notice } from "../../domain/types";
import { notifyEntries } from "./notifyEntries";
import { t } from "../../i18n";
import "../../i18n/benachrichtigen";

export function NotifyButton(props: { kind: Notice["kind"]; id: ID; small?: boolean }) {
  const menu = useMenu();
  const s = getState();
  const target = noticeTarget(s, props.kind, props.id);
  const pick = (el: HTMLElement) => {
    const st = getState();
    const now = noticeTarget(st, props.kind, props.id);
    if (!now) return;
    menu.openBelow(el, notifyEntries(st, props.kind, props.id), t("notices.notify"));
  };
  return (
    <>
      <IconBtn
        small={props.small}
        label={target ? t("notices.notify") : `${t("notices.notify")} – ${t("notices.needsProject")}`}
        icon={<BellPlus size={props.small ? 14 : 16} />}
        disabled={!target}
        expanded={menu.isOpen}
        onClick={(e) => pick(e.currentTarget)}
      />
      {menu.element}
    </>
  );
}
