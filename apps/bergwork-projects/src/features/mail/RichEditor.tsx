// Mailtext mit Formatierung und eingebetteten Bildern (#177, wie Outlook): Einfügen aus der Zwischenablage (Bilder,
// Text mit Links/Formatierung aus Word/Outlook), Bilder hineinziehen oder per Datei. Im Editor zeigen Bilder ihre
// Vorschau-URL und tragen `data-cid`; nach außen (onChange) geht HTML mit `src="cid:…"` – der Entwurf hängt die Bilder
// als eingebettete Anhänge an (`Attachment.inline` + `contentId`, graph/exec.ts uploadAttachments).

import { forwardRef, useEffect, useImperativeHandle, useRef, type DragEvent } from "react";
import { sanitizeMailHtml } from "../../domain/mail-html";
import { fragmentOf, resolveLocalImages } from "../../domain/mail-paste";
import { useImageResize } from "./imageResize";

export interface RichEditorHandle {
  focus: () => void;
  /** Text an der Cursorstelle einfügen */
  insert: (text: string) => void;
  /** Bilder an der Cursorstelle einfügen (cid + Vorschau-URL) */
  insertImages: (images: { cid: string; url: string; name: string }[]) => void;
  /** Cursor ans Ende des eigenen Texts (über der Signatur, wie Outlook) */
  focusEnd: () => void;
}

export interface RichEditorProps {
  /** HTML beim Öffnen (cid:-Bilder) – danach führt der Editor selbst */
  initial: string;
  onChange: (html: string) => void;
  /** Vorschau-URL je cid (Bilder des Entwurfs); fehlt eine, bleibt das Bild leer, bis sie da ist */
  imageUrl: (cid: string) => Promise<string | undefined>;
  /** Bilddateien (Zwischenablage, Ziehen, data:-Bild aus eingefügtem HTML) → eingebettete Anhänge; liefert cid + URL */
  onImages: (files: File[]) => Promise<{ cid: string; url: string; name: string }[]>;
  /** andere hineingezogene Dateien → normale Anhänge */
  onFiles?: (files: File[]) => void;
  ariaLabel: string;
  placeholder?: string;
  className?: string;
  autoFocus?: boolean;
}

const CID = /^cid:/i;
const isImage = (f: File) => /^image\/(png|jpe?g|gif|webp|bmp)$/i.test(f.type);

/** Editor-DOM → HTML für die Mail (Vorschau-URLs zurück auf cid, Editor-Marken weg) */
export function serializeEditor(root: HTMLElement): string {
  const copy = root.cloneNode(true) as HTMLElement;
  for (const img of Array.from(copy.querySelectorAll("img"))) {
    const cid = img.getAttribute("data-cid");
    if (cid) {
      img.setAttribute("src", `cid:${cid}`);
      img.removeAttribute("data-cid");
    }
  }
  const html = copy.innerHTML;
  // nur ein leerer Absatz (gelöschter Text) zählt als leer
  return /^(\s|<br\s*\/?>|<p>(\s|<br\s*\/?>)*<\/p>|<div>(\s|<br\s*\/?>)*<\/div>)*$/i.test(html) ? "" : html;
}

export const RichEditor = forwardRef<RichEditorHandle, RichEditorProps>(function RichEditor(props, ref) {
  const el = useRef<HTMLDivElement>(null);
  const latest = useRef(props);
  latest.current = props;
  const emit = () => el.current && latest.current.onChange(serializeEditor(el.current));
  // Bildgröße ändern wie Outlook (#266): Rahmen mit Eckanfassern, Rechtsklick, + / −
  const resize = useImageResize(el, emit);

  // Beim Öffnen: HTML setzen, cid-Bilder auf ihre Vorschau-URL
  useEffect(() => {
    const root = el.current;
    if (!root) return;
    root.innerHTML = props.initial || "<p><br></p>";
    for (const img of Array.from(root.querySelectorAll("img"))) {
      const src = img.getAttribute("src") ?? "";
      if (!CID.test(src)) continue;
      const cid = src.replace(CID, "");
      img.setAttribute("data-cid", cid);
      img.removeAttribute("src");
      void latest.current.imageUrl(cid).then((url) => url && img.setAttribute("src", url));
    }
    if (props.autoFocus) placeCaretStart(root);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const insertHtml = (html: string) => {
    el.current?.focus();
    // execCommand hält Rückgängig (Strg+Z) im Editor intakt; Rückfall: Range
    if (!document.execCommand?.("insertHTML", false, html)) {
      const sel = window.getSelection();
      const range = sel?.rangeCount ? sel.getRangeAt(0) : null;
      if (!range || !el.current?.contains(range.commonAncestorContainer)) el.current?.insertAdjacentHTML("beforeend", html);
      else {
        range.deleteContents();
        const frag = range.createContextualFragment(html);
        const last = frag.lastChild;
        range.insertNode(frag);
        if (last) {
          range.setStartAfter(last);
          range.collapse(true);
          sel!.removeAllRanges();
          sel!.addRange(range);
        }
      }
    }
    emit();
  };

  const imagesHtml = (images: { cid: string; url: string; name: string }[]) =>
    images.map((i) => `<img src="${escAttr(i.url)}" data-cid="${escAttr(i.cid)}" alt="${escAttr(i.name)}">`).join("");

  const addImages = async (files: File[]) => {
    const images = await latest.current.onImages(files);
    if (images.length) insertHtml(imagesHtml(images));
  };

  /**
   * Eingefügtes HTML: bereinigt wie die Anzeige, eingebettete data:-Bilder werden eingebettete Anhänge. Outlook
   * klassisch/Word verweisen Bilder als lokale Datei – die kommen aus dem RTF-Teil der Zwischenablage (domain/mail-paste.ts).
   */
  const pasteHtml = async (raw: string, rtf = "") => {
    const local = resolveLocalImages(fragmentOf(raw), rtf);
    const clean = sanitizeMailHtml(local.html, { allowRemote: true, cidText: false }).html.replace(/<style\b[\s\S]*?<\/style\s*>/gi, "");
    const holder = document.createElement("div");
    holder.innerHTML = clean;
    const datas = Array.from(holder.querySelectorAll("img")).filter((i) => /^data:image\//i.test(i.getAttribute("src") ?? ""));
    if (datas.length) {
      const files = await Promise.all(datas.map((i, n) => dataUrlFile(i.getAttribute("src")!, `image${String(n + 1).padStart(3, "0")}`)));
      const images = await latest.current.onImages(files);
      datas.forEach((img, n) => {
        const got = images[n];
        if (!got) return img.remove();
        img.setAttribute("src", got.url);
        img.setAttribute("data-cid", got.cid);
      });
    }
    insertHtml(holder.innerHTML);
  };

  useImperativeHandle(ref, () => ({
    focus: () => el.current?.focus(),
    focusEnd: () => el.current && placeCaretEnd(el.current),
    insert: (text: string) => {
      el.current?.focus();
      if (!document.execCommand?.("insertText", false, text)) insertHtml(escHtml(text).replace(/\n/g, "<br>"));
      else emit();
    },
    insertImages: (images) => insertHtml(imagesHtml(images)),
  }));

  const onDrop = (e: DragEvent<HTMLDivElement>) => {
    const files = Array.from(e.dataTransfer?.files ?? []);
    if (!files.length) return;
    e.preventDefault();
    e.stopPropagation();
    // Cursor an die Ablegestelle (Chromium/WebKit)
    const range = (document as Document & { caretRangeFromPoint?: (x: number, y: number) => Range | null }).caretRangeFromPoint?.(e.clientX, e.clientY);
    if (range) {
      const sel = window.getSelection();
      sel?.removeAllRanges();
      sel?.addRange(range);
    }
    const images = files.filter(isImage);
    const others = files.filter((f) => !isImage(f));
    if (images.length) void addImages(images);
    if (others.length) latest.current.onFiles?.(others);
  };

  return (
    <>
      <div
        ref={el}
        className={`ml-rich${props.className ? ` ${props.className}` : ""}`}
        contentEditable
        suppressContentEditableWarning
        role="textbox"
        aria-multiline="true"
        aria-label={props.ariaLabel}
        data-placeholder={props.placeholder}
        spellCheck
        onInput={emit}
        onPaste={(e) => {
          const data = e.clipboardData;
          const files = Array.from(data?.files ?? []).filter(isImage);
          const html = data?.getData("text/html") ?? "";
          // Bild aus der Zwischenablage (Bildschirmfoto) – bei kopiertem HTML mit Bild gewinnt das HTML
          if (files.length && !html) {
            e.preventDefault();
            void addImages(files);
            return;
          }
          if (html) {
            e.preventDefault();
            void pasteHtml(html, data?.getData("text/rtf") ?? "");
          }
          // reiner Text: Standard des Browsers
        }}
        onDragOver={(e) => {
          if (Array.from(e.dataTransfer?.types ?? []).includes("Files")) {
            e.preventDefault();
            e.dataTransfer.dropEffect = "copy";
          }
        }}
        onDrop={onDrop}
        onKeyDown={(e) => {
          // Fett/Kursiv/Unterstrichen wie in Outlook (Strg+B/I/U)
          if ((e.ctrlKey || e.metaKey) && !e.shiftKey && ["b", "i", "u"].includes(e.key.toLowerCase())) {
            e.preventDefault();
            document.execCommand?.(e.key.toLowerCase() === "b" ? "bold" : e.key.toLowerCase() === "i" ? "italic" : "underline");
            emit();
          }
        }}
      />
      {resize}
    </>
  );
});

function placeCaretStart(root: HTMLElement) {
  root.focus();
  const range = document.createRange();
  range.setStart(root, 0);
  range.collapse(true);
  const sel = window.getSelection();
  sel?.removeAllRanges();
  sel?.addRange(range);
}

/** Ende des eigenen Texts: über dem Signaturblock (`#Signature`) hinter der letzten nicht leeren Zeile, sonst ganz unten */
function placeCaretEnd(root: HTMLElement) {
  root.focus();
  const range = document.createRange();
  const sig = Array.from(root.children).find((c) => c.id === "Signature");
  const own: Element[] = [];
  for (let c = sig?.previousElementSibling; c; c = c.previousElementSibling) own.unshift(c);
  const filled = own.filter((c) => c.textContent?.trim() || c.querySelector("img"));
  const target = sig ? (filled.at(-1) ?? own[0]) : root;
  if (sig && !target) {
    const line = document.createElement("div");
    line.appendChild(document.createElement("br"));
    root.insertBefore(line, sig);
    range.setStart(line, 0);
  } else range.selectNodeContents(target!);
  range.collapse(!!sig && !filled.length);
  const sel = window.getSelection();
  sel?.removeAllRanges();
  sel?.addRange(range);
}

const escHtml = (s: string) => s.replace(/[&<>]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;" })[c]!);
const escAttr = (s: string) => s.replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]!);

/** data:-URL → Datei (ohne fetch: die Inhaltsrichtlinie der App lässt data: nicht über connect-src) */
async function dataUrlFile(url: string, base: string): Promise<File> {
  const m = /^data:([^;,]+)(;base64)?,(.*)$/is.exec(url);
  const type = m?.[1] ?? "image/png";
  const raw = m?.[2] ? atob((m[3] ?? "").replace(/\s/g, "")) : decodeURIComponent(m?.[3] ?? "");
  const bytes = Uint8Array.from(raw, (c) => c.charCodeAt(0));
  const ext = type.split("/")[1]?.replace("jpeg", "jpg") ?? "png";
  return new File([bytes], `${base}.${ext}`, { type });
}
