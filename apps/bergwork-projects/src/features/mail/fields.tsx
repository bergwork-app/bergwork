// Eingabefelder des Composers: Empfänger als Chips mit Kontakt-Autovervollständigung und
// Text mit f{}-Autovervollständigung (Projektvariablen und Rollen).

import { forwardRef, useImperativeHandle, useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent, type ReactNode } from "react";
import { Building2, Contact2, History, User } from "../../ui/icons";
import type { Address, ID, State } from "../../domain/types";
import { addressBook, isEmail, type DraftInput } from "../../domain/mail-actions";
import { emptyFieldSuggestions, searchAddresses } from "../../domain/recipients";
import { addressName, formatAddressList, looksLikeAddressList, parseAddressList, safeAddress } from "../../domain/address-list";
import { useDropZone } from "../../ui/dnd";
import { useMenu } from "../../ui/menu";
import { addressesOf, addressMenu, copyAddresses, draggedFrom, endAddressDrag, startAddressDrag } from "./addressActions";
import "./shared.css";
import { t as tr } from "../../i18n";

// ---------------------------------------------------------------- Vorschlagsliste

function Suggest<T>(props: { items: T[]; index: number; onPick: (item: T) => void; onHover: (i: number) => void; render: (item: T) => ReactNode; label: string; className?: string }) {
  if (!props.items.length) return null;
  return (
    <div className={`ml-suggest${props.className ? ` ${props.className}` : ""}`} role="listbox" aria-label={props.label} onMouseDown={(e) => e.preventDefault()}>
      {props.items.map((item, i) => (
        <button key={i} type="button" role="option" aria-selected={i === props.index} className={`ml-suggest-item${i === props.index ? " is-on" : ""}`} onMouseMove={() => props.onHover(i)} onClick={() => props.onPick(item)}>
          {props.render(item)}
        </button>
      ))}
    </div>
  );
}

// ---------------------------------------------------------------- Empfänger

interface RecipientHandle {
  commit: () => Address[];
  focus: () => void;
}

/** React übernimmt onChange erst nach dem Tastendruck. Gesendet wird derselbe Stand, der zu Chips wird. */
export function useRecipientFields() {
  const to = useRef<RecipientHandle>(null);
  const cc = useRef<RecipientHandle>(null);
  const bcc = useRef<RecipientHandle>(null);
  const commit = (draft: DraftInput): DraftInput => {
    const next = { ...draft, to: to.current?.commit() ?? draft.to, cc: cc.current?.commit() ?? draft.cc, bcc: bcc.current?.commit() ?? draft.bcc };
    const field = (["to", "cc", "bcc"] as const).find((key) => next[key].some((a) => !isEmail(a.email)));
    if (field) ({ to, cc, bcc })[field].current?.focus();
    return next;
  };
  return { to, cc, bcc, commit };
}

export function RecipientField(props: {
  fieldRef?: React.Ref<RecipientHandle>;
  label: string;
  value: Address[];
  onChange: (v: Address[]) => void;
  s: State;
  projectId: ID | null;
  autoFocus?: boolean;
  trailing?: ReactNode;
  /** leeres Feld: Projektrollen, Team, zuletzt Angeschriebene vorschlagen (An-Feld) */
  suggestEmpty?: boolean;
}) {
  const [text, setText] = useState("");
  const [focus, setFocus] = useState(false);
  const [index, setIndex] = useState(0);
  /** Esc hat die Vorschläge geschlossen (Outlook: Text bleibt stehen); Weitertippen zeigt sie wieder */
  const [hidden, setHidden] = useState(false);
  const input = useRef<HTMLInputElement>(null);
  // Chips als Objekte wie in Outlook (#301): anklicken wählt (Umschalt/Strg mehrere), Strg C/X, Entf, Rechtsklick, Ziehen
  const [picked, setPicked] = useState<string[]>([]);
  const anchor = useRef<string | null>(null);
  const chipEls = useRef(new Map<string, HTMLElement>());
  const field = useRef(Symbol(props.label)).current;
  const value = useRef(props.value);
  value.current = props.value;
  const menu = useMenu();
  const key = (a: Address) => a.email.toLowerCase();
  const pickedList = () => value.current.filter((a) => picked.includes(key(a)));
  const remove = (emails: readonly string[]) => {
    const gone = new Set(emails.map((e) => e.toLowerCase()));
    props.onChange(value.current.filter((a) => !gone.has(key(a))));
    setPicked((p) => p.filter((k) => !gone.has(k)));
  };
  const pick = (a: Address, mods: { shift: boolean; toggle: boolean }) => {
    const k = key(a);
    if (mods.shift && anchor.current) {
      const keys = props.value.map(key);
      const [i, j] = [keys.indexOf(anchor.current), keys.indexOf(k)].sort((x, y) => x - y);
      setPicked(i < 0 ? [k] : keys.slice(i, j + 1));
      return;
    }
    anchor.current = k;
    setPicked((p) => (mods.toggle ? (p.includes(k) ? p.filter((x) => x !== k) : [...p, k]) : [k]));
  };
  const onChipKey = (e: KeyboardEvent<HTMLElement>, a: Address) => {
    const list = picked.includes(key(a)) ? pickedList() : [a];
    const mod = (e.ctrlKey || e.metaKey) && !e.altKey && !e.shiftKey;
    if (mod && (e.key.toLowerCase() === "c" || e.key.toLowerCase() === "x")) {
      e.preventDefault();
      e.stopPropagation();
      copyAddresses(list);
      if (e.key.toLowerCase() === "x") {
        remove(list.map((x) => x.email));
        input.current?.focus();
      }
    } else if (e.key === "Delete" || e.key === "Backspace") {
      e.preventDefault();
      remove(list.map((x) => x.email));
      input.current?.focus();
    } else if (e.key === "Escape" && picked.length) {
      e.stopPropagation();
      setPicked([]);
    }
  };
  const drop = useDropZone<HTMLDivElement>({
    resolve: (_t, p) =>
      p.kind === "address" && draggedFrom()?.field !== field
        ? {
            key: `rcpt:${props.label}`,
            label: tr("dnd.moveTo", { name: props.label }),
            effect: "move",
            run: (q) => {
              const from = draggedFrom();
              const have = new Set(value.current.map(key));
              const fresh = addressesOf(q).filter((a) => !have.has(key(a)));
              if (fresh.length) props.onChange([...value.current, ...named(fresh)]);
              // aus einem anderen Empfängerfeld: dort wegnehmen (Strg beim Ablegen: kopieren)
              if (from && !q.copy) from.remove(addressesOf(q).map((a) => a.email));
            },
          }
        : null,
  });
  const empty = !text.trim();
  const suggestions = useMemo(() => {
    if (!focus || hidden) return [];
    const skip = props.value.map((a) => a.email);
    if (!empty) return searchAddresses(props.s, props.projectId, text, skip);
    return props.suggestEmpty && !props.value.length ? emptyFieldSuggestions(props.s, props.projectId, skip) : [];
  }, [focus, hidden, empty, text, props.s, props.projectId, props.value, props.suggestEmpty]);
  // Eine vollständige Adresse bleibt wörtlich erhalten. Nur Pfeiltasten oder Klick wählen einen Ersatz.
  const firstIndex = empty || isEmail(text) ? -1 : 0;
  const add = (a: Address) => {
    if (!props.value.some((x) => x.email.toLowerCase() === a.email.toLowerCase())) props.onChange([...props.value, safeAddress(a)]);
    setText("");
    setIndex(-1);
  };
  /** Nur Adresse ohne Namen: Namen aus Kontakten/Team ergänzen */
  const named = (list: Address[]): Address[] => {
    if (!list.some((a) => a.name === a.email)) return list.map(safeAddress);
    const book = addressBook(props.s, props.projectId);
    return list.map((a) => (a.name === a.email ? { ...a, name: book.find((b) => b.email.toLowerCase() === a.email.toLowerCase())?.name ?? a.name } : a)).map(safeAddress);
  };
  const commitText = () => {
    if (empty) return props.value;
    const fresh = named(parseAddressList(text, props.value.map(key)));
    const next = [...props.value, ...fresh];
    if (fresh.length) props.onChange(next);
    setText("");
    setIndex(-1);
    return next;
  };
  useImperativeHandle(props.fieldRef, () => ({ commit: commitText, focus: () => input.current?.focus() }));
  const onKey = (e: KeyboardEvent<HTMLInputElement>) => {
    if (e.key === "Enter" && (e.ctrlKey || e.metaKey)) return;
    if (e.key === "ArrowDown" && suggestions.length) {
      e.preventDefault();
      setIndex((i) => Math.min(suggestions.length - 1, i + 1));
    } else if (e.key === "ArrowUp" && suggestions.length) {
      e.preventDefault();
      setIndex((i) => Math.max(firstIndex, i - 1));
    } else if (e.key === "Enter" || e.key === "Tab" || e.key === "," || e.key === ";") {
      if (suggestions[index] && e.key !== "," && e.key !== ";" && !(empty && e.key === "Tab")) {
        e.preventDefault();
        add(suggestions[index]!);
      } else if (!empty) {
        e.preventDefault();
        commitText();
      }
    } else if (e.key === "Backspace" && !text && props.value.length) {
      props.onChange(props.value.slice(0, -1));
    } else if (e.key === "Escape" && suggestions.length) {
      // erst nur die Vorschlagsliste schließen, der getippte Text bleibt (eine Ebene je Esc)
      e.stopPropagation();
      setHidden(true);
    } else if (e.key === "Escape" && text) {
      e.stopPropagation();
      setText("");
    }
  };
  return (
    <div className="ml-field" ref={drop} onClick={() => input.current?.focus()}>
      <span className="ml-field-label">{props.label}</span>
      <div
        className="ml-chips"
        // Text über Chips markiert und Strg C: die Adressen, nicht nur die Namen
        onCopy={(e) => {
          const sel = getSelection();
          if (!sel || sel.isCollapsed || e.target === input.current) return;
          const hit = props.value.filter((a) => {
            const el = chipEls.current.get(key(a));
            return !!el && sel.containsNode(el, true);
          });
          if (!hit.length) return;
          e.preventDefault();
          e.clipboardData.setData("text/plain", formatAddressList(hit));
        }}
      >
        {props.value.map((a) => (
          <span
            key={a.email}
            ref={(el) => void (el ? chipEls.current.set(key(a), el) : chipEls.current.delete(key(a)))}
            className={`ml-chip${isEmail(a.email) ? "" : " is-invalid"}${picked.includes(key(a)) ? " is-picked" : ""}`}
            data-tip={a.email}
            data-address={a.email}
            tabIndex={0}
            draggable
            onClick={(e) => {
              e.stopPropagation();
              pick(a, { shift: e.shiftKey, toggle: e.ctrlKey || e.metaKey });
              e.currentTarget.focus();
            }}
            onKeyDown={(e) => onChipKey(e, a)}
            onBlur={(e) => {
              // Auswahl gilt, solange ein Chip dieses Felds den Fokus hat (Menü ausgenommen)
              const next = e.relatedTarget as HTMLElement | null;
              if (!next?.closest?.(".ml-chip") && !menu.isOpen) setPicked([]);
            }}
            onContextMenu={(e) => {
              e.preventDefault();
              e.stopPropagation();
              const list = picked.includes(key(a)) ? pickedList() : [a];
              if (!picked.includes(key(a))) pick(a, { shift: false, toggle: false });
              menu.openAt(e, addressMenu(list), addressName(a));
            }}
            onDragStart={(e) => startAddressDrag(e, picked.includes(key(a)) ? pickedList() : [a], { field, remove })}
            onDragEnd={endAddressDrag}
          >
            <span className="app-ellipsis">{addressName(a)}</span>
            <button
              type="button"
              aria-label={tr("mail.remove", { value: addressName(a) })} data-tip={tr("mail.remove", { value: addressName(a) })}
              onClick={(e) => {
                e.stopPropagation();
                props.onChange(props.value.filter((x) => x !== a));
              }}
            >
              ×
            </button>
          </span>
        ))}
        {menu.element}
        <span className="ml-chip-input">
          <input
            ref={input}
            value={text}
            autoFocus={props.autoFocus}
            aria-label={props.label}
            onChange={(e) => {
              setText(e.target.value);
              setIndex(e.target.value.trim() && !isEmail(e.target.value) ? 0 : -1);
              setHidden(false);
            }}
            onFocus={() => {
              setFocus(true);
              setIndex(firstIndex);
            }}
            onBlur={() => {
              commitText();
              setFocus(false);
            }}
            onKeyDown={onKey}
            onPaste={(e) => {
              // Listen aus Outlook/Excel: „Roth, Daniel <…>; …“ richtig zerlegen, Doppelte weg
              const t = e.clipboardData.getData("text");
              if (looksLikeAddressList(t)) {
                e.preventDefault();
                props.onChange([...props.value, ...named(parseAddressList(t, props.value.map((a) => a.email)))]);
                // Wie jedes Einfügen: Markiertes wird ersetzt, sonst ginge die Mail auch an die alte Eingabe
                const { selectionStart, selectionEnd } = e.currentTarget;
                const rest = text.slice(0, selectionStart ?? text.length) + text.slice(selectionEnd ?? text.length);
                setText(rest);
                setIndex(rest.trim() && !isEmail(rest) ? 0 : -1);
              }
            }}
          />
          <Suggest
            className="is-field"
            label={tr("common.suggestions")}
            items={suggestions}
            index={index}
            onHover={(i) => { if (!isEmail(text)) setIndex(i); }}
            onPick={add}
            render={(a) => (
              <>
                <span className="ml-suggest-icon">{a.kind === "person" ? <User size={14} /> : a.kind === "mailbox" ? <Building2 size={14} /> : a.kind === "recent" ? <History size={14} /> : <Contact2 size={14} />}</span>
                <span className="app-ellipsis">{addressName(a)}</span>
                <span className="app-muted app-ellipsis">{a.email}</span>
                {a.hint && <span className="app-tag is-quiet ml-suggest-hint">{a.hint}</span>}
              </>
            )}
          />
        </span>
      </div>
      {props.trailing}
    </div>
  );
}

// ---------------------------------------------------------------- f{}-Text

export interface TokenPath {
  path: string;
  label: string;
  value: string;
}

export interface TokenTextHandle {
  insert: (text: string) => void;
  focus: () => void;
  /** aktuelle Auswahl [Anfang, Ende] (für Einfügen mit Marke) */
  selection: () => [number, number];
  /** Cursor setzen (nach Einfügen eines Werts) */
  setCaret: (at: number) => void;
}

/** Markierte Stelle im Text: aus einem Platzhalter eingesetzter Wert bzw. Lücke (Platzhalter ohne Wert) */
export interface TextMark {
  start: number;
  end: number;
  kind: "filled" | "gap";
}

/** Hintergrund hinter dem Textfeld mit denselben Zeilenumbrüchen: färbt eingesetzte Werte und Lücken */
function MarkLayer({ text, marks, field, multiline }: { text: string; marks: TextMark[]; field: React.RefObject<HTMLTextAreaElement & HTMLInputElement>; multiline?: boolean }) {
  const back = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const el = field.current;
    const b = back.current;
    if (!el || !b) return;
    const copy = () => {
      const cs = getComputedStyle(el);
      for (const k of ["fontFamily", "fontSize", "fontWeight", "fontStyle", "lineHeight", "letterSpacing", "wordSpacing", "textIndent", "tabSize", "paddingTop", "paddingRight", "paddingBottom", "paddingLeft", "borderTopWidth", "borderRightWidth", "borderBottomWidth", "borderLeftWidth", "boxSizing", "textAlign"] as const)
        (b.style as unknown as Record<string, string>)[k] = cs[k];
      b.style.top = `${el.offsetTop}px`;
      b.style.left = `${el.offsetLeft}px`;
      b.style.width = `${el.offsetWidth}px`;
      b.style.height = `${el.offsetHeight}px`;
      b.scrollTop = el.scrollTop;
      b.scrollLeft = el.scrollLeft;
    };
    copy();
    const sync = () => {
      b.scrollTop = el.scrollTop;
      b.scrollLeft = el.scrollLeft;
    };
    const ro = new ResizeObserver(copy);
    ro.observe(el);
    el.addEventListener("scroll", sync);
    el.addEventListener("input", sync);
    return () => {
      ro.disconnect();
      el.removeEventListener("scroll", sync);
      el.removeEventListener("input", sync);
    };
  }, [field]);
  const parts: ReactNode[] = [];
  let at = 0;
  for (const m of [...marks].sort((a, b) => a.start - b.start)) {
    if (m.start < at || m.end > text.length) continue;
    if (m.start > at) parts.push(text.slice(at, m.start));
    parts.push(
      <mark key={`${m.start}-${m.end}`} className={`ml-mark is-${m.kind}`}>
        {text.slice(m.start, m.end)}
      </mark>,
    );
    at = m.end;
  }
  parts.push(text.slice(at), "\u200b");
  return (
    <div ref={back} className={`ml-mark-layer${multiline ? " is-multiline" : ""}`} aria-hidden>
      {parts}
    </div>
  );
}

/** Textfeld/Textbereich mit f{}-Autovervollständigung (nur wenn `paths` übergeben) */
export const TokenText = forwardRef<TokenTextHandle, {
  value: string;
  onChange: (v: string) => void;
  paths?: TokenPath[];
  multiline?: boolean;
  placeholder?: string;
  className?: string;
  ariaLabel: string;
  onKeyDown?: (e: KeyboardEvent<HTMLTextAreaElement | HTMLInputElement>) => void;
  autoFocus?: boolean;
  /** eingesetzte Werte und Lücken farbig hinterlegen */
  marks?: TextMark[];
  /** Cursorstelle nach Klick/Tastendruck (Herkunft eines Werts zeigen) */
  onCaret?: (at: number | null) => void;
  /** Platzhalter aus der Vervollständigung gewählt: selbst einsetzen (Wert statt f{…}), liefert die Cursorstelle */
  onPickToken?: (start: number, end: number, path: string) => number;
}>(function TokenText(props, ref) {
  const el = useRef<HTMLTextAreaElement & HTMLInputElement>(null);
  const [token, setToken] = useState<{ start: number; query: string } | null>(null);
  const [index, setIndex] = useState(0);
  const matches = useMemo(() => {
    if (!token || !props.paths) return [];
    const q = token.query.toLowerCase();
    return props.paths.filter((p) => p.path.toLowerCase().includes(q) || p.label.toLowerCase().includes(q)).slice(0, 8);
  }, [token, props.paths]);

  const tokenAt = (node: HTMLInputElement | HTMLTextAreaElement | null) => {
    if (!node || !props.paths) return null;
    const before = node.value.slice(0, node.selectionStart ?? 0);
    const m = before.match(/f\{([\w.]*)$/);
    return m ? { start: before.length - m[0].length, query: m[1]! } : null;
  };
  const detect = () => {
    setToken(tokenAt(el.current));
    setIndex(0);
  };
  const replaceToken = (path: string) => {
    const node = el.current;
    if (!node || !token) return;
    const caret = node.selectionStart ?? node.value.length;
    let after = node.value.slice(caret);
    const closing = after.startsWith("}") ? 1 : 0;
    if (closing) after = after.slice(1);
    if (props.onPickToken) {
      const at = props.onPickToken(token.start, caret + closing, path);
      setToken(null);
      requestAnimationFrame(() => {
        node.focus();
        node.setSelectionRange(at, at);
      });
      return;
    }
    const insert = `f{${path}}`;
    const next = node.value.slice(0, token.start) + insert + after;
    props.onChange(next);
    setToken(null);
    requestAnimationFrame(() => {
      node.focus();
      node.setSelectionRange(token.start + insert.length, token.start + insert.length);
    });
  };
  useImperativeHandle(ref, () => ({
    focus: () => el.current?.focus(),
    selection: () => {
      const node = el.current;
      const len = node?.value.length ?? props.value.length;
      return [node?.selectionStart ?? len, node?.selectionEnd ?? len];
    },
    setCaret: (at: number) =>
      requestAnimationFrame(() => {
        el.current?.focus();
        el.current?.setSelectionRange(at, at);
      }),
    insert: (text: string) => {
      const node = el.current;
      if (!node) return props.onChange(props.value + text);
      const start = node.selectionStart ?? node.value.length;
      const end = node.selectionEnd ?? start;
      props.onChange(node.value.slice(0, start) + text + node.value.slice(end));
      requestAnimationFrame(() => {
        node.focus();
        node.setSelectionRange(start + text.length, start + text.length);
      });
    },
  }));
  const common = {
    ref: el,
    value: props.value,
    placeholder: props.placeholder,
    "aria-label": props.ariaLabel,
    autoFocus: props.autoFocus,
    className: props.className,
    onChange: (e: { target: HTMLInputElement | HTMLTextAreaElement }) => {
      props.onChange(e.target.value);
      setToken(tokenAt(e.target));
      setIndex(0);
    },
    onClick: () => {
      // Klick in einen fertigen Platzhalter (Lücke): Herkunft zeigen statt Vorschlagsliste
      const node = el.current;
      const rest = node ? node.value.slice(node.selectionStart ?? 0) : "";
      if (/^[\w.]*\}/.test(rest)) setToken(null);
      else detect();
      props.onCaret?.(node?.selectionStart ?? null);
    },
    onKeyUp: (e: KeyboardEvent<HTMLTextAreaElement & HTMLInputElement>) => {
      if (["ArrowLeft", "ArrowRight", "ArrowUp", "ArrowDown", "Home", "End"].includes(e.key)) props.onCaret?.(el.current?.selectionStart ?? null);
    },
    onBlur: () => setTimeout(() => setToken(null), 120),
    onKeyDown: (e: KeyboardEvent<HTMLTextAreaElement & HTMLInputElement>) => {
      if (matches.length && tokenAt(el.current)) {
        if (e.key === "ArrowDown") {
          e.preventDefault();
          return setIndex((i) => Math.min(matches.length - 1, i + 1));
        }
        if (e.key === "ArrowUp") {
          e.preventDefault();
          return setIndex((i) => Math.max(0, i - 1));
        }
        if ((e.key === "Enter" || e.key === "Tab") && !e.ctrlKey && !e.metaKey) {
          e.preventDefault();
          return replaceToken(matches[index]!.path);
        }
        if (e.key === "Escape") {
          e.stopPropagation();
          return setToken(null);
        }
      }
      props.onKeyDown?.(e);
    },
  };
  return (
    <div className={`ml-token${props.multiline ? " is-multiline" : ""}${props.marks?.length ? " has-marks" : ""}`}>
      {props.marks && props.marks.length > 0 && <MarkLayer text={props.value} marks={props.marks} field={el} multiline={props.multiline} />}
      {props.multiline ? <textarea {...common} /> : <input {...common} />}
      <Suggest
        label={tr("common.placeholder")}
        items={matches}
        index={index}
        onHover={setIndex}
        onPick={(p) => replaceToken(p.path)}
        render={(p) => (
          <>
            <code className="ml-suggest-code">f{"{"}{p.path}{"}"}</code>
            <span className="app-muted app-ellipsis">{p.value || p.label}</span>
          </>
        )}
      />
    </div>
  );
});
