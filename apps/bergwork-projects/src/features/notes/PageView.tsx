// OneNote-Seite als ruhige, Notion-artige Vorschau (nur lesen). Aufklapper lassen sich zum Lesen öffnen,
// ohne die Seite zu verändern.
// #290 (Rückmeldung 30.11.2026: Notizen sind unfertig, Bilder fehlen): alles, was OneNote auf der Seite
// zeigt – Bilder (mit Anmeldung geladen, Platz in Originalgröße vorab, Klick = Vorschau), Tabellen, verschachtelte
// Listen, Kennzeichnungen, Auszeichnung (fett, Farben, Größen, Hervorhebung), Links, eingebettete Dateien, Freihand,
// frei gesetzte Blöcke (nebeneinander, wenn sie in OneNote nebeneinander stehen).

import { useEffect, useLayoutEffect, useMemo, useRef, useState, type CSSProperties, type ReactNode } from "react";
import { AlertTriangle, BookOpen, Check, ChevronRight, Download, Globe, HelpCircle, ImageOff, KeyRound, Lightbulb, MapPin, PenLine, Phone, Star, Tag, User } from "../../ui/icons";
import type { Block, NotePage, State, TextRun } from "../../domain/types";
import { EintragHinweis } from "../../ui/Hinweis";
import { listNumber } from "../../domain/notes";
import { Btn, Dialog, IconBtn } from "../../ui/primitives";
import { Loading } from "../../ui/Loading";
import { GeneratedArt, useBlobUrl } from "../files/previews";
import { AppMark } from "../m365/OpenIn";
import { PageIcon } from "./meta";
import { LocLink, LocLinks } from "../locate/LocLinks";
import { AttachmentChip, AttachmentIcon } from "../mail/attachment-chip";
import { FilePreview } from "../preview/FilePreview";
import type { PreviewSource } from "../preview/source";
import { mediaOf } from "../../graph/onenote-html";
import { loadPageMedia, noteResource, useNoteImage } from "./noteMedia";
import { filesync } from "../../platform/filesync-here";
import { startTransfer } from "../../platform/transfers";
import { t } from "../../i18n";
import { dateFormat } from "../../i18n/format";
import "../../i18n/ansichten";

/** Abgleich noch nicht bereit: so bald erneut lesen (ms) */
const PENDING_RETRY_MS = 1500;

/** Bild bzw. Datei in der Vorschau */
type Shown = { src: string; name: string; mime?: string };

export function PageView({ s, page, onEdit, paused = false }: { s: State; page: NotePage; onEdit: () => void; paused?: boolean }) {
  // beim Öffnen den aktuellen Inhalt aus OneNote holen (graph/note-refresh.ts); nachgeladen, nicht im Startpfad
  // währenddessen dezent zeigen, dass nachgesehen wird (#307, Rückmeldung: zeigen, dass gerade nachgesehen wird)
  // gleich ab dem ersten Bild (sonst zeigte das erste Bild vor dem Effekt kurz „leere Seite“, #312)
  const [reading, setReading] = useState(() => !!page.graph?.id);
  // neuer Inhalt gelesen: das Lesen endet erst, wenn er hier angekommen ist (sonst ein Bild lang „leere Seite“, #312)
  const awaitBlocks = useRef(false);
  // Lesen fehlgeschlagen (429, offline, ohne Abgleich): keine leere Seite, sondern „Nicht geladen“ (#312)
  const [failed, setFailed] = useState(false);
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    if (!page.graph?.id) return;
    let live = true;
    let timer: ReturnType<typeof setTimeout> | undefined;
    setReading(true);
    setFailed(false);
    const read = () =>
      void Promise.all([import("../../graph/note-refresh"), import("../../graph/boot")])
        .then(([r, b]) => r.refreshOpenPage(b.graphSync()?.transport, page))
        .then((result) => {
          if (!live) return;
          // Abgleich noch nicht bereit (App-Start): Skelett bleibt, gleich erneut (wie die Liste, useNotesRead)
          if (result === "pending") return void (timer = setTimeout(read, PENDING_RETRY_MS));
          if (result === "changed") return void (awaitBlocks.current = true);
          setFailed(result === "failed");
          setReading(false);
        })
        .catch(() => {
          if (!live) return;
          setFailed(true);
          setReading(false);
        });
    read();
    return () => {
      live = false;
      clearTimeout(timer);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [page.id, page.graph?.id, attempt]);
  // nach der OneNote-Pause einmal von selbst neu lesen, solange die Seite leer ist (erneut 429: Schutzschalter, #312);
  // vor dem Zeichnen, sonst stünde ein Bild lang „Nicht geladen“ da
  const pauseSeen = useRef(false);
  const autoRead = useRef(false);
  useLayoutEffect(() => {
    if (paused) return void (pauseSeen.current = true);
    if (!failed || !pauseSeen.current || autoRead.current || page.blocks.length) return;
    autoRead.current = true;
    setFailed(false);
    setReading(true);
    setAttempt((n) => n + 1);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [paused, failed]);
  useEffect(() => {
    if (!awaitBlocks.current) return;
    awaitBlocks.current = false;
    setReading(false);
  }, [page.blocks]);
  // Bilder der Seite laden (Text steht sofort) und das Ergebnis einmal je Stand protokollieren
  const media = useMemo(() => mediaOf(page.blocks), [page.blocks]);
  const mediaKey = media.images.map((b) => b.img!.src).join("|");
  useEffect(() => {
    if (!media.images.length && !media.files.length) return;
    void loadPageMedia(page.graph?.id ?? page.id, media.images.map((b) => b.img!), media.files.length);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [page.id, mediaKey, media.files.length]);
  const [shown, setShown] = useState<Shown | null>(null);
  const by = s.people.find((p) => p.id === page.updatedBy)?.name;
  const editedAt = new Date(page.updatedAt);
  const edited = Number.isNaN(editedAt.getTime()) ? "" : dateFormat({ day: "numeric", month: "long", year: "numeric", hour: "2-digit", minute: "2-digit" }).format(editedAt);
  // Dateiname eines Bilds (Vorschau, Herunterladen): Seitentitel, bei mehreren mit Nummer
  const imageName = (src: string, mime?: string) => {
    const i = media.images.findIndex((b) => b.img!.src === src);
    const base = (page.title || t("notes.image")).replace(/[\\/:*?"<>|]+/g, " ").trim();
    return `${base}${media.images.length > 1 ? ` ${i + 1}` : ""}.${extOf(mime)}`;
  };
  const env: Env = { show: setShown, openOneNote: onEdit, imageName };
  const wide = useMemo(() => wideOf(page.blocks), [page.blocks]);
  return (
    <article className={`nt-page${wide ? " is-wide" : ""}`} style={wide ? { width: `min(${wide}px, 100%)` } : undefined}>
      {page.icon && (
        <div className="nt-icon-big">
          <PageIcon icon={page.icon} size={44} />
        </div>
      )}
      <h1 className={`nt-title${page.title ? "" : " app-muted"}`}>
        {page.title || t("common.untitledPage")}
        <EintragHinweis id={page.id} graph={page.graph} />
      </h1>
      <div className="nt-meta app-muted">
        {edited}
        {by && ` · ${by}`}
        {reading && <span className="app-btn-spin nt-reading" role="status" aria-label={t("notes.reading")} />}
      </div>
      {page.blocks.length ? (
        <div className="nt-blocks">
          <PageBody blocks={page.blocks} env={env} />
        </div>
      ) : reading ? (
        // Inhalt wird zum ersten Mal gelesen (#312): ruhiger Ladezustand statt „leere Seite“
        <div className="nt-blocks nt-loading" role="status" aria-label={t("notes.reading")}>
          <Loading kind="lines" lines={5} />
        </div>
      ) : failed ? (
        paused ? (
          <div className="nt-unread is-waiting app-muted" role="status">
            {t("notes.waitingForOnenote")}
          </div>
        ) : (
          <div className="nt-unread is-failed">
            <span className="app-muted">{t("notes.notLoaded")}</span>
            <Btn variant="ghost" onClick={() => setAttempt((n) => n + 1)}>
              {t("notes.tryAgain")}
            </Btn>
          </div>
        )
      ) : (
        <div className="nt-blank">
          <Btn icon={<AppMark app="onenote" />} onClick={onEdit}>
            {t("notes.writeInOnenote")}
          </Btn>
        </div>
      )}
      {shown && <MediaDialog shown={shown} onClose={() => setShown(null)} />}
    </article>
  );
}

/** Lesespalte (Text) und Seitenrand: breite Bilder, Tabellen und nebeneinanderstehende Blöcke bekommen mehr Platz */
const TEXT_W = 616;
const PAGE_PAD = 144;
const MAX_W = 1120;

/** Breite der Seite, wenn Inhalt breiter ist als die Lesespalte (wie OneNote: das Bild bestimmt die Breite); sonst 0 */
function wideOf(blocks: Block[]): number {
  let need = 0;
  const walk = (bs: Block[]) => {
    for (const b of bs) {
      if (b.img?.w) need = Math.max(need, b.img.w);
      if (b.ink) need = Math.max(need, b.ink.w);
      if (b.table?.widths) need = Math.max(need, b.table.widths.reduce((x, y) => x + y, 0));
      if (b.children) walk(b.children);
    }
  };
  walk(blocks);
  // nebeneinander (gleiche Oberkante): zusammen
  const boxes = blocks.filter((b) => b.type === "box" && b.pos);
  for (const b of boxes) {
    const row = boxes.filter((x) => Math.abs(x.pos!.y - b.pos!.y) < SAME_ROW_PX);
    if (row.length > 1) need = Math.max(need, row.reduce((n, x) => n + (x.pos!.w ?? 320), 0) + 24 * (row.length - 1));
  }
  return need > TEXT_W ? Math.min(MAX_W, need + PAGE_PAD) : 0;
}

interface Env {
  show: (m: Shown) => void;
  openOneNote: () => void;
  imageName: (src: string, mime?: string) => string;
}

// ---------------------------------------------------------------- frei gesetzte Blöcke

/** Kästen mit fast gleicher Oberkante, die sich waagrecht nicht überschneiden, stehen nebeneinander */
const SAME_ROW_PX = 48;

function PageBody({ blocks, env }: { blocks: Block[]; env: Env }) {
  if (!blocks.some((b) => b.type === "box")) return <Blocks blocks={blocks} env={env} />;
  const rows: Block[][] = [];
  for (const b of blocks) {
    const row = rows[rows.length - 1];
    const first = row?.[0];
    const side =
      b.type === "box" &&
      first?.type === "box" &&
      b.pos &&
      first.pos &&
      Math.abs(b.pos.y - first.pos.y) < SAME_ROW_PX &&
      row!.every((x) => x.pos && (x.pos.x + (x.pos.w ?? 0) <= b.pos!.x || b.pos!.x + (b.pos!.w ?? 0) <= x.pos.x));
    if (side) row!.push(b);
    else rows.push([b]);
  }
  return (
    <>
      {rows.map((row) =>
        row.length === 1 ? (
          <BoxView key={row[0]!.id} block={row[0]!} env={env} />
        ) : (
          <div key={row[0]!.id} className="nt-boxes" style={{ gridTemplateColumns: row.map((b) => `minmax(0, ${Math.round(b.pos?.w ?? 320)}fr)`).join(" ") }}>
            {row.map((b) => (
              <BoxView key={b.id} block={b} env={env} />
            ))}
          </div>
        ),
      )}
    </>
  );
}

function BoxView({ block, env }: { block: Block; env: Env }) {
  if (block.type !== "box") return <BlockView block={block} n={0} env={env} />;
  return (
    <div className="nt-box">
      <Blocks blocks={block.children ?? []} env={env} />
    </div>
  );
}

function Blocks({ blocks, env }: { blocks: Block[]; env: Env }) {
  return (
    <>
      {blocks.map((b, i) => (
        <BlockView key={b.id} block={b} n={b.type === "number" && !b.num ? listNumber(blocks, i) : 0} env={env} />
      ))}
    </>
  );
}

// ---------------------------------------------------------------- Text

/** Größe relativ zur OneNote-Grundschrift (11 pt) */
const BASE_PT = 11;

function RunView({ r }: { r: TextRun }) {
  const style: CSSProperties & Record<string, string | number> = {};
  const cls = ["nt-run"];
  if (r.b) style.fontWeight = 600;
  if (r.i) style.fontStyle = "italic";
  const deco = [r.u && "underline", r.s && "line-through"].filter(Boolean).join(" ");
  if (deco) style.textDecoration = deco;
  if (r.color) {
    style["--nt-c"] = r.color;
    cls.push("has-c");
  }
  if (r.bg) {
    style["--nt-hl"] = r.bg;
    cls.push("has-hl");
  }
  if (r.size) style.fontSize = `${Math.min(2.4, Math.max(0.7, r.size / BASE_PT)).toFixed(3)}em`;
  let inner: ReactNode = r.href ? <LocLink target={r.href}>{r.text}</LocLink> : <LocLinks text={r.text} />;
  if (r.sup) inner = <sup>{inner}</sup>;
  if (r.sub) inner = <sub>{inner}</sub>;
  return cls.length > 1 || Object.keys(style).length ? (
    <span className={cls.join(" ")} style={style}>
      {inner}
    </span>
  ) : (
    <>{inner}</>
  );
}

function Text({ block }: { block: Block }) {
  if (!block.runs?.length) return <LocLinks text={block.text} />;
  return (
    <>
      {block.runs.map((r, i) => (
        <RunView key={i} r={r} />
      ))}
    </>
  );
}

// ---------------------------------------------------------------- Kennzeichnungen

const TAGS: Record<string, { icon: typeof Star; color: string; label: () => string }> = {
  important: { icon: Star, color: "yellow", label: () => t("notes.tag.important") },
  question: { icon: HelpCircle, color: "purple", label: () => t("notes.tag.question") },
  critical: { icon: AlertTriangle, color: "red", label: () => t("notes.tag.critical") },
  idea: { icon: Lightbulb, color: "yellow", label: () => t("notes.tag.idea") },
  contact: { icon: User, color: "blue", label: () => t("notes.tag.contact") },
  address: { icon: MapPin, color: "blue", label: () => t("notes.tag.address") },
  "phone-number": { icon: Phone, color: "blue", label: () => t("notes.tag.phone") },
  "web-site-to-visit": { icon: Globe, color: "blue", label: () => t("notes.tag.website") },
  password: { icon: KeyRound, color: "grey", label: () => t("notes.tag.password") },
  definition: { icon: BookOpen, color: "green", label: () => t("notes.tag.definition") },
};
/** OneNote-Kennzeichnungen, die den Absatz hervorheben statt ein Zeichen zu setzen */
const HIGHLIGHT_TAGS = new Set(["highlight", "remember-for-later"]);

function Tags({ block }: { block: Block }) {
  const tags = (block.tags ?? []).filter((x) => !HIGHLIGHT_TAGS.has(x));
  if (!tags.length) return null;
  return (
    <>
      {tags.map((name) => {
        const def = TAGS[name];
        const Icon = def?.icon ?? Tag;
        const label = def ? def.label() : t("notes.tag.other");
        return (
          <span key={name} className="nt-tag" role="img" aria-label={label} data-tip={label} style={{ color: `var(--tc-${def?.color ?? "grey"})` }}>
            <Icon size={14} strokeWidth={2} />
          </span>
        );
      })}
    </>
  );
}

const lineStyle = (b: Block): CSSProperties | undefined => {
  const st: CSSProperties & Record<string, string | number> = {};
  if (b.indent) st["--nt-in"] = b.indent;
  if (b.align) st.textAlign = b.align;
  return Object.keys(st).length ? st : undefined;
};
const lineClass = (b: Block, base: string) => `${base}${b.indent ? " has-in" : ""}${b.tags?.some((x) => HIGHLIGHT_TAGS.has(x)) ? " is-hl" : ""}`;

const BULLETS = ["•", "◦", "▪"];

// ---------------------------------------------------------------- Blöcke

function BlockView({ block, n, env }: { block: Block; n: number; env: Env }) {
  const [open, setOpen] = useState(!!block.open);
  const url = useBlobUrl(block.image?.type === "blob" ? block.image.key : undefined);
  const line = (mark: ReactNode, extra = "") => (
    <div className={lineClass(block, `nt-b nt-li${extra}`)} style={lineStyle(block)}>
      {mark}
      <Tags block={block} />
      <span className="nt-li-text">
        <Text block={block} />
      </span>
    </div>
  );
  switch (block.type) {
    case "h1":
      return (
        <h2 className={lineClass(block, "nt-b nt-h1")} style={lineStyle(block)}>
          <Tags block={block} />
          <Text block={block} />
        </h2>
      );
    case "h2":
      return (
        <h3 className={lineClass(block, "nt-b nt-h2")} style={lineStyle(block)}>
          <Tags block={block} />
          <Text block={block} />
        </h3>
      );
    case "h3":
      return (
        <h4 className={lineClass(block, "nt-b nt-h3")} style={lineStyle(block)}>
          <Tags block={block} />
          <Text block={block} />
        </h4>
      );
    case "todo":
      return line(
        <span className={`nt-check${block.checked ? " is-on" : ""}`} role="img" aria-label={block.checked ? t("common.done3") : t("common.open4")}>
          {block.checked && <Check size={12} strokeWidth={3} />}
        </span>,
        block.checked ? " is-done" : "",
      );
    case "bullet":
      return line(<span className="nt-mark">{BULLETS[(block.indent ?? 0) % BULLETS.length]}</span>);
    case "number":
      return line(<span className="nt-mark is-number">{block.num ?? `${n}.`}</span>);
    case "toggle":
      return (
        <div className="nt-b">
          <button type="button" className={`nt-li nt-toggle${open ? " is-open" : ""}`} aria-expanded={open} onClick={() => setOpen((v) => !v)}>
            <span className="nt-mark">
              <ChevronRight size={14} />
            </span>
            <span className="nt-li-text">
              <Text block={block} />
            </span>
          </button>
          {open && !!block.children?.length && (
            <div className="nt-children">
              <Blocks blocks={block.children} env={env} />
            </div>
          )}
        </div>
      );
    case "callout":
      return (
        <div className="nt-b nt-callout">
          <span aria-hidden>💡</span>
          <span>
            <Text block={block} />
          </span>
        </div>
      );
    case "quote":
      return (
        <blockquote className="nt-b nt-quote">
          <Text block={block} />
        </blockquote>
      );
    case "code":
      return <pre className="nt-b nt-code">{block.text}</pre>;
    case "divider":
      return <hr className="nt-hr" />;
    case "image":
      if (block.img) return <NoteFigure block={block} env={env} />;
      return (
        <figure className="nt-b nt-figure">
          {block.image?.type === "generated" ? <GeneratedArt content={block.image} /> : url ? <img src={url} alt={block.text} /> : null}
          {block.image && block.text && <figcaption className="app-muted">{block.text}</figcaption>}
        </figure>
      );
    case "file":
      return block.file ? <NoteFileChip block={block} env={env} /> : null;
    case "table":
      return block.table ? <NoteTableView block={block} env={env} /> : null;
    case "ink":
      return <InkView block={block} env={env} />;
    case "box":
      return <BoxView block={block} env={env} />;
    default:
      return block.text ? (
        <p className={lineClass(block, "nt-b nt-p")} style={lineStyle(block)}>
          <Tags block={block} />
          <Text block={block} />
        </p>
      ) : (
        <div className="nt-b nt-gap" />
      );
  }
}

// ---------------------------------------------------------------- Bilder

const extOf = (mime?: string) => (mime?.split("/")[1] ?? "png").replace("jpeg", "jpg").replace(/\+.*$/, "");

function NoteFigure({ block, env }: { block: Block; env: Env }) {
  const img = block.img!;
  const st = useNoteImage(img);
  const w = img.w && img.w > 0 ? img.w : undefined;
  const h = img.h && img.h > 0 ? img.h : undefined;
  // Platz in Originalgröße schon vor dem Laden: nichts springt
  const box: CSSProperties = { width: w ? `min(${Math.round(w)}px, 100%)` : "100%", aspectRatio: w && h ? `${w} / ${h}` : undefined };
  const label = block.text || t("notes.image");
  const open = () => env.show({ src: img.full ?? img.src, name: env.imageName(img.src, img.mime), mime: img.mime });
  return (
    <figure className="nt-b nt-figure" style={lineStyle(block)}>
      <div className={`nt-img${st.url ? " is-loaded" : ""}${w && h ? "" : " is-free"}`} style={box}>
        {st.url ? (
          <button type="button" className="nt-img-btn" onClick={open} aria-label={label} data-tip={t("common.preview")}>
            <img src={st.url} alt={block.text} draggable={false} />
          </button>
        ) : st.error ? (
          <div className="nt-img-fail" data-tip={t("notes.imageNotLoaded")}>
            <ImageOff size={20} aria-label={t("notes.imageNotLoaded")} />
            {st.error !== "src" && (
              <Btn variant="ghost" onClick={st.retry}>
                {t("notes.reload")}
              </Btn>
            )}
          </div>
        ) : (
          <Loading kind="block" className="nt-img-wait" />
        )}
      </div>
    </figure>
  );
}

// ---------------------------------------------------------------- Dateien

function NoteFileChip({ block, env }: { block: Block; env: Env }) {
  const f = block.file!;
  const name = f.name || t("notes.file");
  return (
    <div className="nt-b nt-file" style={lineStyle(block)}>
      <AttachmentChip
        att={{ id: block.id, name, mime: f.mime ?? "", size: Number.NaN }}
        onOpen={() => env.show({ src: f.src, name, mime: f.mime })}
        extra={<IconBtn small label={t("common.download")} icon={<Download size={14} />} onClick={() => void download({ src: f.src, name, mime: f.mime })} />}
      />
    </div>
  );
}

async function download(m: Shown) {
  const handle = startTransfer({ name: m.name, kind: "download" });
  const blob = await noteResource(m.src, m.mime);
  if (!blob) {
    handle.fail(new Error(t("notes.imageNotLoaded")));
    return;
  }
  await (await filesync()).saveDownload(blob, m.name, handle);
}

function MediaDialog({ shown, onClose }: { shown: Shown; onClose: () => void }) {
  const source = useMemo<PreviewSource>(
    () => ({
      key: `onenote:${shown.src}`,
      name: shown.name,
      mime: shown.mime,
      origin: "attachment",
      bytes: async () => {
        const blob = await noteResource(shown.src, shown.mime);
        return blob ? new Uint8Array(await blob.arrayBuffer()) : null;
      },
    }),
    [shown],
  );
  return (
    <Dialog
      title={shown.name}
      icon={<AttachmentIcon name={shown.name} mime={shown.mime} />}
      onClose={onClose}
      width={960}
      className="ml-preview-dialog"
      footer={
        <Btn icon={<Download size={15} />} onClick={() => void download(shown)}>
          {t("common.download")}
        </Btn>
      }
    >
      <div className="ml-preview">
        <FilePreview full source={source} />
      </div>
    </Dialog>
  );
}

// ---------------------------------------------------------------- Tabellen

function NoteTableView({ block, env }: { block: Block; env: Env }) {
  const tb = block.table!;
  const total = tb.widths?.reduce((a, b) => a + b, 0);
  return (
    <div className="nt-b nt-table-wrap" style={lineStyle(block)}>
      <table className={`nt-table${tb.borders ? " has-borders" : ""}`} style={total ? { width: `${Math.round(total)}px` } : undefined}>
        {tb.widths && (
          <colgroup>
            {tb.widths.map((w, i) => (
              <col key={i} style={{ width: `${Math.round(w)}px` }} />
            ))}
          </colgroup>
        )}
        <tbody>
          {tb.rows.map((row, r) => (
            <tr key={r}>
              {row.map((c, i) => (
                <td key={i} colSpan={c.colspan} rowSpan={c.rowspan} className={c.bg ? "has-bg" : undefined} style={c.bg ? ({ "--nt-cell": c.bg } as CSSProperties) : undefined}>
                  <Blocks blocks={c.blocks} env={env} />
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

// ---------------------------------------------------------------- Freihand

/** fast schwarze Tinte folgt der Schriftfarbe (Dunkelmodus) */
const inkColor = (c?: string) => (!c || /^#[0-2][0-9a-f][0-2][0-9a-f][0-2][0-9a-f]$/i.test(c) ? "currentColor" : c);

function InkView({ block, env }: { block: Block; env: Env }) {
  const ink = block.ink;
  if (!ink?.strokes.length)
    return (
      <div className="nt-b nt-ink-empty">
        <PenLine size={18} aria-hidden />
        <span>{t("notes.drawing")}</span>
        <Btn variant="ghost" icon={<AppMark app="onenote" />} onClick={env.openOneNote}>
          {t("notes.openInOnenote")}
        </Btn>
      </div>
    );
  return (
    <figure className="nt-b nt-ink" style={{ width: `min(${ink.w}px, 100%)` }}>
      <svg viewBox={`0 0 ${ink.w} ${ink.h}`} role="img" aria-label={t("notes.drawing")}>
        {ink.strokes.map((s, i) => (
          <path key={i} d={s.d} fill="none" stroke={inkColor(s.color)} strokeWidth={s.width ?? 1.5} strokeLinecap="round" strokeLinejoin="round" />
        ))}
      </svg>
    </figure>
  );
}
