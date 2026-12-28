// Menü als Aktionsblatt (Handy-Etappe 1): Ein Menüinhalt, zwei Formen – mit der Maus das Kontextmenü wie bisher,
// mit dem Finger dieses Blatt (ui/menu.tsx wählt nach Zeigertyp). Nachgeladen, nicht im Startpfad.
// Am Handy ohne Tastenkürzel und ohne Kopieren/Ausschneiden/Einfügen der App-Zwischenablage (Rückmeldung 21.11.:
// zwischen Reitern wird nicht gezogen, dafür „Projekt zuordnen …“, „Verschieben nach …“, „Senden an …“).

import { ActionSheet, type ActionItem } from "@bergwork/schliff/touch/ActionSheet";
import { useAppState } from "../store/store";
import type { MenuEntries, MenuEntry } from "./menu";
import { t } from "../i18n";

const ELLIPSIS = /\s*(…|\.\.\.)$/;

/** Einträge der App-Zwischenablage erkennt man an ihrem Kürzel (Strg C / X / V, wie `kbd("Mod C")` in i18n/keys) */
const clipboardKeys = () => new Set(["C", "X", "V"].flatMap((k) => [`${t("keys.mod")} ${k}`, `⌘ ${k}`]));

export function toActionItems(entries: MenuEntry[], clip = clipboardKeys()): ActionItem[] {
  const out: ActionItem[] = [];
  for (const e of entries) {
    if (!e) continue;
    if (e === "divider") {
      out.push("divider");
      continue;
    }
    if (e.shortcut && clip.has(e.shortcut)) continue;
    const items = e.items ? toActionItems(e.items, clip) : undefined;
    if (items && !items.some((x) => x !== "divider")) continue;
    out.push({
      label: e.label.replace(ELLIPSIS, ""),
      opens: e.opens || ELLIPSIS.test(e.label),
      icon: e.icon,
      onSelect: e.onSelect,
      disabled: e.disabled,
      disabledReason: e.disabledReason,
      danger: e.danger,
      checked: e.checked,
      keepOpen: e.keepOpen,
      hint: e.hint,
      // Mail-Zeichen beim Zuweisen (#362): am Handy gibt es keinen Tooltip, das Zeichen steht trotzdem da
      mark: e.mark,
      description: e.note,
      items,
    });
  }
  return out;
}

export default function MenuSheet(props: { label: string; entries: MenuEntries; onClose: () => void }) {
  // Einträge-Funktionen laufen bei jeder Zustandsänderung neu (Haken bei Mehrfachauswahl)
  useAppState();
  const read = () => toActionItems(typeof props.entries === "function" ? props.entries() : props.entries);
  return <ActionSheet title={props.label} items={read} onClose={props.onClose} backLabel={t("common.back")} />;
}
