// Tastaturhilfe (Strg /): alle Kürzel an einer Stelle, nach Bereich gruppiert. Stimmt mit docs/INTERAKTION.md überein.

import { useEffect, useState } from "react";
import { Keyboard } from "../ui/icons";
import { Dialog } from "../ui/primitives";
import { t } from "../i18n";
import { kbd } from "../i18n/keys";
import { canOpenWindows, isOwnWindow } from "../platform/fenster";

const groups = (): { title: string; keys: [string, string][] }[] => {
  const mod = kbd("Mod");
  return [
  {
    title: t("shell.everywhere"),
    keys: [
      [`${mod} K`, t("shell.searchAndCommands")],
      [`${mod} Z`, t("common.undo")],
      [`${mod} Y`, t("common.repeat")],
      [`${mod} /`, t("shell.thisHelp")],
      ["Esc", t("shell.closeClearSelection")],
      // eigenes Fenster (nur Desktop): Strg W schließt es
      ...(isOwnWindow && canOpenWindows() ? ([[`${mod} W`, t("fenster.shortcutClose")]] as [string, string][]) : []),
    ],
  },
  // Tabs rechts neben der Hauptansicht (store/tabs.ts); eigene Fenster haben keine Tabs
  ...(isOwnWindow
    ? []
    : [
        {
          title: t("tabs.shortcutGroup"),
          keys: [
            [`${mod} T`, t("tabs.open")],
            [`${mod} W`, t("tabs.close")],
            [kbd("Mod Shift T"), t("tabs.shortcutReopen")],
            [`${mod} Tab`, t("tabs.shortcutNext")],
            [`${mod} 1 … 9`, t("tabs.shortcutNth")],
            ["F6", t("tabs.shortcutSide")],
            [kbd("Mod Alt B"), t("tabs.shortcutToggle")],
            [`${mod} Enter`, t("tabs.shortcutPalette")],
          ] as [string, string][],
        },
      ]),
  {
    title: t("common.edit"),
    keys: [
      [`${mod} C`, t("shell.copyAsAnItemIn")],
      [`${mod} X`, t("shell.cutMovesWhenPasting")],
      [`${mod} V`, t("shell.pasteAlsoIntoAnotherProject")],
      [`${mod} D`, t("common.duplicate")],
      [kbd("Del"), t("shell.deleteWithUndo")],
      [kbd("Alt + Drag"), t("shell.copyEventInsteadOfMoving")],
    ],
  },
  {
    title: t("common.projects"),
    keys: [
      ["F2", t("common.rename")],
      ["Alt ↑ / ↓", t("sidebar.movePinned")],
    ],
  },
  {
    title: t("shell.popupTaskEventTemplate"),
    keys: [
      ["← / →", t("shell.previousNextInTheList")],
      ["Esc", t("common.close")],
    ],
  },
  {
    title: t("shell.mail"),
    keys: [
      ["↑ / ↓ · J / K", t("shell.previousNextConversation")],
      ["R", t("common.reply")],
      [kbd("Shift R"), t("mail.replyAll")],
      ["F", t("common.forward")],
      ["E", t("common.archive2")],
      [kbd("Del"), t("common.delete")],
      [`${mod} P`, t("mail.print")],
      [t("shell.xVInTheProject", { mod }), t("shell.assignConversationToTheProject")],
    ],
  },
  {
    title: t("common.calendar"),
    keys: [
      ["T", t("common.today")],
      ["D / W / M / A", t("shell.dayWeekMonthAgenda")],
      ["← / →", t("shell.backForward")],
      [`${mod} V`, t("shell.pasteAtTheTimeUnder")],
    ],
  },
  {
    title: t("common.files"),
    keys: [
      [kbd("Click"), t("common.select")],
      [kbd("DoubleClick · Enter"), t("shell.openFolderGoInFile")],
      [kbd("Space"), t("files.quickLook")],
      [t("shell.f2SlowSecondClickOn"), t("common.rename")],
      [kbd(`Mod / Shift + Click`), t("mail.multipleSelection")],
      [`${mod} A`, t("common.selectAll")],
      [kbd("Mod Shift N"), t("common.newFolder")],
      ["Alt ← / → / ↑", t("shell.backForwardParentFolder")],
      ["Alt Enter", t("common.properties")],
      ["Alt P", t("files.previewPane")],
      [kbd("Shift Del"), t("common.deletePermanently")],
    ],
  },
];
};

export function ShortcutHelp() {
  const [open, setOpen] = useState(false);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      // Strg / – auf deutscher Tastatur ist „/“ Umschalt 7
      if ((e.ctrlKey || e.metaKey) && (e.key === "/" || e.code === "Slash" || e.code === "NumpadDivide" || (e.shiftKey && e.key === "7"))) {
        e.preventDefault();
        setOpen((o) => !o);
      }
    };
    const onOpen = () => setOpen(true);
    window.addEventListener("keydown", onKey);
    window.addEventListener("bergwork:shortcuts", onOpen);
    return () => {
      window.removeEventListener("keydown", onKey);
      window.removeEventListener("bergwork:shortcuts", onOpen);
    };
  }, []);
  if (!open) return null;
  return (
    <Dialog title={t("shell.keyboardShortcuts")} icon={<Keyboard size={18} />} width={640} className="shortcut-help" onClose={() => setOpen(false)}>
      {groups().map((g) => (
        <section key={g.title} className="shortcut-group">
          <h3>{g.title}</h3>
          <dl>
            {g.keys.map(([k, v]) => (
              <div key={k + v} className="shortcut-row">
                <dt>
                  {k.split(/\s+·\s+/).map((part, i) => (
                    <kbd key={i}>{part}</kbd>
                  ))}
                </dt>
                <dd>{v}</dd>
              </div>
            ))}
          </dl>
        </section>
      ))}
    </Dialog>
  );
}

/** Hilfe öffnen (Befehlspalette, Menüs) */
export const openShortcutHelp = () => window.dispatchEvent(new Event("bergwork:shortcuts"));
