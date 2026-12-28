// Formatleiste (KONZEPT 6, „formatierungsoptionen … ausbauen“): wirkt auf das Editor-Element des RichEditor aus Spur N
// über die Befehle des Browsers (execCommand) – der Editor selbst bleibt unverändert, `input` führt sein HTML nach.
// Sichtbar: Fett, Kursiv, Unterstrichen, Aufzählung, Nummerierung, Link, Bild. Unter „Aa“: Schriftgröße, Schriftfarbe,
// Hervorheben, Durchgestrichen, Einzug, Ausrichtung, Zitat, Tabelle, Trennlinie, Formatierung entfernen.
// Kürzel wie Outlook/Word: Strg+B/I/U (Editor), Strg+K Link, Strg+Umschalt+L Aufzählung.

import { useEffect, useRef, useState } from "react";
import { AlignCenter, AlignLeft, AlignRight, Bold, ChevronDown, Highlighter, ImagePlus, IndentDecrease, IndentIncrease, Italic, Link, List, ListOrdered, Minus, Palette, RemoveFormatting, Strikethrough, Table, TextQuote, Type, Underline } from "../../../ui/icons";
import { useMenu, type MenuEntry } from "../../../ui/menu";
import { kbd } from "../../../i18n/keys";
import { t } from "../../../i18n";
import "../../../i18n/verlauf";
import "./formatleiste.css";

/** Schriftfarben wie die Standardfarben in Outlook (gehen so an den Empfänger) */
const COLORS: { label: () => string; value: string | null }[] = [
  { label: () => t("verlauf.colorNone"), value: null },
  { label: () => t("ui.red"), value: "#C00000" },
  { label: () => t("ui.orange"), value: "#ED7D31" },
  { label: () => t("ui.green"), value: "#00B050" },
  { label: () => t("ui.blue"), value: "#0070C0" },
  { label: () => t("ui.purple"), value: "#7030A0" },
  { label: () => t("ui.gray"), value: "#7F7F7F" },
];
const HIGHLIGHT = "#FFFF00";

type Cmd = (el: HTMLElement) => void;

/** Auswahl im Editor merken (Menüs nehmen den Fokus) und vor dem Befehl wiederherstellen */
function useSavedRange(editor: () => HTMLElement | null) {
  const range = useRef<Range | null>(null);
  const save = () => {
    const el = editor();
    const sel = window.getSelection();
    if (el && sel?.rangeCount && el.contains(sel.getRangeAt(0).commonAncestorContainer)) range.current = sel.getRangeAt(0).cloneRange();
  };
  const restore = (el: HTMLElement) => {
    el.focus({ preventScroll: true });
    const r = range.current;
    if (!r || !el.contains(r.commonAncestorContainer)) return;
    const sel = window.getSelection();
    sel?.removeAllRanges();
    sel?.addRange(r);
  };
  return { save, restore };
}

const exec = (name: string, value?: string) => document.execCommand?.(name, false, value);
const withCss = (fn: () => void) => {
  exec("styleWithCSS", "true");
  fn();
  exec("styleWithCSS", "false");
};

/** `onImage` fehlt: kein eigener Bild-Knopf (der Composer hat „Bild einfügen“ unten); `top`: Leiste über dem Text */
export function Formatleiste(props: { editor: () => HTMLElement | null; onImage?: () => void; compact?: boolean; top?: boolean; trailing?: React.ReactNode }) {
  const { save, restore } = useSavedRange(props.editor);
  const menu = useMenu();
  const [link, setLink] = useState<{ url: string } | null>(null);
  const linkInput = useRef<HTMLInputElement>(null);

  const run = (cmd: Cmd) => {
    const el = props.editor();
    if (!el) return;
    restore(el);
    cmd(el);
    // Editor führt sein HTML über `input` nach (execCommand löst es aus); sonst von Hand
    el.dispatchEvent(new Event("input", { bubbles: true }));
  };

  const cmds = {
    bold: () => run(() => exec("bold")),
    italic: () => run(() => exec("italic")),
    underline: () => run(() => exec("underline")),
    bullets: () => run(() => exec("insertUnorderedList")),
    numbers: () => run(() => exec("insertOrderedList")),
    link: () => {
      save();
      const sel = window.getSelection();
      const a = sel?.anchorNode?.parentElement?.closest("a");
      setLink({ url: a?.getAttribute("href") ?? "https://" });
    },
  };

  const applyLink = (url: string) => {
    setLink(null);
    const clean = url.trim();
    if (!clean || clean === "https://") return;
    const href = /^(https?:|mailto:|tel:)/i.test(clean) ? clean : /@/.test(clean) && !clean.includes("/") ? `mailto:${clean}` : `https://${clean}`;
    run(() => {
      const sel = window.getSelection();
      if (sel && sel.isCollapsed) exec("insertHTML", `<a href="${href.replace(/"/g, "&quot;")}">${href.replace(/^mailto:/, "").replace(/[&<>]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;" })[c]!)}</a>`);
      else exec("createLink", href);
    });
  };

  useEffect(() => {
    if (link) requestAnimationFrame(() => linkInput.current?.select());
  }, [link]);

  // Kürzel am Editor: Strg+K Link, Strg+Umschalt+L Aufzählung (Strg+B/I/U macht der Editor selbst)
  useEffect(() => {
    const el = props.editor();
    if (!el) return;
    const onKey = (e: KeyboardEvent) => {
      if (!(e.ctrlKey || e.metaKey) || e.altKey) return;
      const key = e.key.toLowerCase();
      if (key === "k" && !e.shiftKey) {
        e.preventDefault();
        cmds.link();
      } else if (key === "l" && e.shiftKey) {
        e.preventDefault();
        save();
        cmds.bullets();
      }
    };
    el.addEventListener("keydown", onKey);
    return () => el.removeEventListener("keydown", onKey);
  });

  const more = (): MenuEntry[] => [
    {
      label: t("verlauf.size"),
      icon: <Type size={16} />,
      items: [
        { label: t("verlauf.sizeSmall"), onSelect: () => run(() => withCss(() => exec("fontSize", "2"))) },
        { label: t("verlauf.sizeNormal"), onSelect: () => run(() => withCss(() => exec("fontSize", "3"))) },
        { label: t("verlauf.sizeLarge"), onSelect: () => run(() => withCss(() => exec("fontSize", "5"))) },
      ],
    },
    {
      label: t("verlauf.color"),
      icon: <Palette size={16} />,
      items: COLORS.map((c) => ({
        label: c.label(),
        icon: <span className="vl-swatch" style={c.value ? { background: c.value } : undefined} aria-hidden />,
        onSelect: () => run(() => withCss(() => (c.value ? exec("foreColor", c.value) : exec("removeFormat")))),
      })),
    },
    { label: t("verlauf.highlight"), icon: <Highlighter size={16} />, onSelect: () => run(() => withCss(() => exec("hiliteColor", HIGHLIGHT))) },
    { label: t("verlauf.strike"), icon: <Strikethrough size={16} />, onSelect: () => run(() => exec("strikeThrough")) },
    "divider",
    { label: t("verlauf.indent"), icon: <IndentIncrease size={16} />, onSelect: () => run(() => exec("indent")) },
    { label: t("verlauf.outdent"), icon: <IndentDecrease size={16} />, onSelect: () => run(() => exec("outdent")) },
    {
      label: t("verlauf.align"),
      icon: <AlignLeft size={16} />,
      items: [
        { label: t("verlauf.alignLeft"), icon: <AlignLeft size={16} />, onSelect: () => run(() => exec("justifyLeft")) },
        { label: t("verlauf.alignCenter"), icon: <AlignCenter size={16} />, onSelect: () => run(() => exec("justifyCenter")) },
        { label: t("verlauf.alignRight"), icon: <AlignRight size={16} />, onSelect: () => run(() => exec("justifyRight")) },
      ],
    },
    "divider",
    { label: t("verlauf.quote"), icon: <TextQuote size={16} />, onSelect: () => run(() => exec("formatBlock", "blockquote")) },
    { label: t("verlauf.table"), icon: <Table size={16} />, onSelect: () => run(() => exec("insertHTML", TABLE)) },
    { label: t("verlauf.rule"), icon: <Minus size={16} />, onSelect: () => run(() => exec("insertHorizontalRule")) },
    "divider",
    { label: t("verlauf.clear"), icon: <RemoveFormatting size={16} />, onSelect: () => run(() => (exec("removeFormat"), exec("unlink"))) },
  ];

  const btn = (label: string, icon: JSX.Element, onRun: () => void, shortcut?: string) => (
    <button
      type="button"
      className="vl-fmt-btn"
      aria-label={label}
      data-tip={shortcut ? `${label}  ${shortcut}` : label}
      // Auswahl im Editor bleibt stehen (kein Fokuswechsel beim Drücken)
      onPointerDown={(e) => (save(), e.preventDefault())}
      onClick={onRun}
    >
      {icon}
    </button>
  );

  return (
    <div className={`vl-fmt${props.compact ? " is-compact" : ""}${props.top ? " is-top" : ""}`} role="toolbar" aria-label={t("verlauf.formatMore")}>
      <div className="vl-fmt-scroll">
        {btn(t("verlauf.bold"), <Bold size={16} />, cmds.bold, kbd("Mod B"))}
        {btn(t("verlauf.italic"), <Italic size={16} />, cmds.italic, kbd("Mod I"))}
        {btn(t("verlauf.underline"), <Underline size={16} />, cmds.underline, kbd("Mod U"))}
        <span className="vl-fmt-sep" aria-hidden />
        {btn(t("verlauf.bullets"), <List size={16} />, cmds.bullets, kbd("Mod Shift L"))}
        {btn(t("verlauf.numbers"), <ListOrdered size={16} />, cmds.numbers)}
        {btn(t("verlauf.link"), <Link size={16} />, cmds.link, kbd("Mod K"))}
        {props.onImage && btn(t("verlauf.image"), <ImagePlus size={16} />, () => props.onImage?.())}
        <button
          type="button"
          className="vl-fmt-btn vl-fmt-more"
          aria-label={t("verlauf.formatMore")}
          aria-haspopup="menu"
          data-tip={t("verlauf.formatMore")}
          onPointerDown={(e) => (save(), e.preventDefault())}
          onClick={(e) => menu.openBelow(e.currentTarget, more, t("verlauf.formatMore"))}
        >
          <span className="vl-fmt-aa" aria-hidden>
            {"Aa" /* i18n-ignore (Symbol) */}
          </span>
          <ChevronDown size={13} aria-hidden />
        </button>
      </div>
      {props.trailing}
      {link && (
        <form
          className="app-popover vl-link-pop"
          onSubmit={(e) => {
            e.preventDefault();
            applyLink(linkInput.current?.value ?? "");
          }}
          onKeyDown={(e) => {
            if (e.key === "Escape") {
              e.stopPropagation();
              setLink(null);
              const el = props.editor();
              if (el) restore(el);
            }
          }}
        >
          <input ref={linkInput} className="app-input" defaultValue={link.url} aria-label={t("verlauf.linkAsk")} onBlur={() => setTimeout(() => setLink(null), 150)} />
          <button type="submit" className="app-btn is-primary">
            {t("verlauf.insertLink")}
          </button>
        </form>
      )}
      {menu.element}
    </div>
  );
}

const TABLE = `<table style="border-collapse:collapse;width:100%"><tbody>${"<tr>" + '<td style="border:1px solid #BFBFBF;padding:4px 6px"><br></td>'.repeat(3) + "</tr>"}${"<tr>" + '<td style="border:1px solid #BFBFBF;padding:4px 6px"><br></td>'.repeat(3) + "</tr>"}</tbody></table><p><br></p>`;
