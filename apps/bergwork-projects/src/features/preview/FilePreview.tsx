// Ein Vorschau-Baustein für Dateien, Mail-Anhänge, Teams-Anlagen und Archiv-Einträge (Punkt 41). Reihenfolge je Datei:
//   eigene Darstellung → Vorschaubild in der Datei → Windows-Vorschaubild → Microsoft 365 → Symbol + „Öffnen mit“;
// die Microsoft-Ansicht (Office Online u. a.) auf Klick. Woher die Vorschau stammt, steht darunter und lässt sich
// umschalten (Rückmeldung 20.11.: wo die App etwas ableitet, Herkunft zeigen und wählen lassen); die Wahl gilt je Endung.
// Darstellungen werden erst beim Öffnen nachgeladen (./views), fremde Dateien im Worker gelesen (./worker.ts).

import { Component, useEffect, useMemo, useState, type ComponentType, type ReactNode } from "react";
import { nachladen } from "../../ui/nachladen";
import { Cloud, Download, ExternalLink } from "../../ui/icons";
import { platform } from "../../platform";
import { Btn, PopupHead, Segments } from "../../ui/primitives";
import { t } from "../../i18n";
import "../../i18n/vorschau";
import { FileIcon } from "../files/previews";
import { previewKindOf, extOfName, FALLBACK_ONLY, MAX_BYTES, NATIVE_KINDS, type PreviewKind } from "./formats";
import { bytesSource, headOf, type PreviewSource } from "./source";
import type { Guess } from "./guess";
import { ONLINE_READ_MAX, graphContent, hasGraph } from "./graph";
import { Loading } from "../../ui/Loading";
import "./preview.css";
import { deviceText, setDeviceText } from "../../ui/remember";

export interface ViewProps {
  source: PreviewSource;
  kind: PreviewKind;
  full?: boolean;
  /** Darstellung scheitert (Datei nicht lesbar, Art doch anders): weiter mit der nächsten Stufe */
  fail: (why?: string) => void;
}

type ViewModule = { default: ComponentType<ViewProps> };

/** Darstellung je Art – jede eine eigene, nachgeladene Datei */
const VIEWS: Record<PreviewKind, () => Promise<ViewModule>> = {
  image: () => import("./views/ImageView"),
  tiff: () => import("./views/TiffView"),
  pdf: () => import("./views/PdfView"),
  video: () => import("./views/MediaView"),
  audio: () => import("./views/MediaView"),
  text: () => import("./views/TextView"),
  markdown: () => import("./views/TextView"),
  csv: () => import("./views/TextView"),
  docx: () => import("./views/DocxView"),
  sheet: () => import("./views/SheetView"),
  mailfile: () => import("./views/MailFileView"),
  ics: () => import("./views/CardView"),
  vcf: () => import("./views/CardView"),
  zip: () => import("./views/ArchiveView"),
  tar: () => import("./views/ArchiveView"),
  font: () => import("./views/FontView"),
  epub: () => import("./views/EmbeddedView"),
  dxf: () => import("./views/VectorView"),
  dwg: () => import("./views/VectorView"),
  geojson: () => import("./views/VectorView"),
  kml: () => import("./views/VectorView"),
  gpx: () => import("./views/VectorView"),
  shape: () => import("./views/VectorView"),
  survey: () => import("./views/VectorView"),
  geotiff: () => import("./views/TiffView"),
  pointcloud: () => import("./views/PointCloudView"),
  embedded: () => import("./views/EmbeddedView"),
};
/** Vorschaubild einer Rückfallstufe (Datei, Windows, Microsoft 365) */
const vorschau = { platzhalter: <Loading kind="block" className="pv-loading" />, beiFehler: "werfen" } as const;
const StageImage = nachladen("vorschau-bild", () => import("./views/EmbeddedView").then((m) => ({ default: m.StageImage })), vorschau);
const lazyViews = new Map<PreviewKind, ComponentType<ViewProps>>();
function viewOf(kind: PreviewKind) {
  let v = lazyViews.get(kind);
  if (!v) lazyViews.set(kind, (v = nachladen(`vorschau:${kind}`, VIEWS[kind], vorschau)));
  return v;
}

/** Endungen mit Vorschaubild in der Datei (PowerPoint, OpenDocument, iWork, DWG, RAW, PSD, EPS, SketchUp); Word/Excel zeigt die eigene Darstellung, Rückfall Windows/Microsoft 365 */
const EMBEDDED_EXTS = new Set(
  "pptx pptm ppsx potx odt ods odp odg pages numbers key dwg psd psb eps skp cr2 cr3 nef nrw arw srf sr2 dng raf orf rw2 pef srw x3f 3fr erf kdc mrw raw rwl iiq".split(" "),
);

export type Stage = "own" | "embedded" | "windows" | "m365" | "none";
const ORDER: Stage[] = ["own", "embedded", "windows", "m365", "none"];

const prefKey = (ext: string) => `bw.vorschau.${ext}`;
const readPref = (ext: string): Stage | null => (deviceText(prefKey(ext)) as Stage | null) ?? null;
function writePref(ext: string, stage: Stage | null) {
  setDeviceText(prefKey(ext), stage ?? null);
}

const isWindows = () => platform.info.platform === "win32" && !!platform.files?.preview;

/** Welche Stufen für diese Quelle in Frage kommen (Reihenfolge = Vorrang) */
export function stagesFor(src: PreviewSource, kind: PreviewKind | null, env = { graph: hasGraph(), windows: isWindows(), native: !!platform.files?.preview }): Stage[] {
  const ext = extOfName(src.name);
  const size = src.size ?? 0;
  const out: Stage[] = [];
  if (kind) {
    const max = MAX_BYTES[kind];
    const fits = !max || size <= max || kind === "text" || kind === "csv";
    if (src.onlineOnly) {
      // nur online: kleine Dateien über Microsoft 365 lesen (ohne Herunterladen), alles andere als Microsoft-Bild
      if (env.graph && src.webUrl && size <= ONLINE_READ_MAX && !NATIVE_KINDS.has(kind) && !["video", "audio", "embedded"].includes(kind)) out.push("own");
      // Punktwolken (#366): Rust braucht die Datei auf der Platte – Platzhalter holen lassen bzw. über Microsoft 365 in
      // den Zwischenspeicher laden (views/PointCloudView.tsx: bis 100 MB von selbst, darüber auf Knopfdruck)
      else if (kind === "pointcloud" && env.native && (src.cloudPath || (env.graph && src.webUrl))) out.push("own");
    } else if (NATIVE_KINDS.has(kind)) {
      // Punktwolken und DWG liest Rust (Desktop); im Browser bleibt das Vorschaubild
      if (env.native && fits) out.push("own");
    } else if (fits) out.push("own");
  }
  if (!src.onlineOnly && EMBEDDED_EXTS.has(ext) && kind !== "embedded") out.push("embedded");
  if (env.windows && !src.onlineOnly) out.push("windows");
  if (env.graph && src.webUrl) out.push("m365");
  out.push("none");
  return [...new Set(out)].sort((a, b) => ORDER.indexOf(a) - ORDER.indexOf(b));
}

export function FilePreview({ source: given, full, actions }: { source: PreviewSource; full?: boolean; actions?: ReactNode }) {
  const [downloaded, setDownloaded] = useState<PreviewSource | null>(null);
  const base = downloaded ?? given;
  // Nur online und klein: Inhalt über Microsoft 365 lesen, ohne dass OneDrive die Datei ablegt
  const source = useMemo<PreviewSource>(() => (base.onlineOnly && base.webUrl ? { ...base, bytes: () => graphContent(base.webUrl!) } : base), [base]);
  const ext = extOfName(source.name);
  const known = previewKindOf(source.name, source.mime);
  // unbekannte Endung (.dat, .out, .001 …): am Inhalt raten (#182), sichtbar und umschaltbar
  const guessable = !known && !source.onlineOnly && !FALLBACK_ONLY.has(ext) && !EMBEDDED_EXTS.has(ext);
  const [guess, setGuess] = useState<{ key: string; value: Guess | null } | null>(null);
  const [as, setAs] = useState<PreviewKind | null>(null);
  useEffect(() => {
    setAs(null);
    if (!guessable) return;
    let alive = true;
    void import("./guess").then(async (g) => {
      // still: nicht lesbar = nichts geraten, Rückfallkette
      const head = await headOf(source, g.GUESS_BYTES).catch(() => null);
      if (alive) setGuess({ key: source.key, value: head ? g.guessKind(head) : null });
    });
    return () => void (alive = false);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [source.key, guessable]);
  const guessed = guessable && guess?.key === source.key ? guess.value : null;
  const guessing = guessable && guess?.key !== source.key;
  const kind = known ?? (guessed ? (as && guessed.options.includes(as) ? as : guessed.kind) : null);
  const stages = useMemo(() => stagesFor(source, kind), [source, kind]);
  const [failed, setFailed] = useState<Stage[]>([]);
  const [choice, setChoice] = useState<Stage | null>(() => readPref(ext));
  const [live, setLive] = useState(false);
  useEffect(() => {
    setFailed([]);
    setLive(false);
    setChoice(readPref(ext));
  }, [source.key, ext]);
  useEffect(() => setDownloaded(null), [given.key]);
  const open = stages.filter((s) => !failed.includes(s));
  const stage: Stage = choice && open.includes(choice) && choice !== "none" ? choice : open[0] ?? "none";
  const fail = (s: Stage) => setFailed((f) => (f.includes(s) ? f : [...f, s]));
  const pick = (s: Stage) => {
    setChoice(s);
    writePref(ext, s === open[0] ? null : s);
  };
  const choices = open.filter((s) => s !== "none");

  let body: ReactNode;
  if (guessing) body = <div className="pv-loading" />;
  else if (live && source.webUrl) body = <LiveView webUrl={source.webUrl} name={source.name} onClose={() => setLive(false)} />;
  else if (stage === "own" && kind) {
    const View = viewOf(kind);
    body = (
      <Boundary key={`${source.key}:own`} onError={() => fail("own")}>
        <View source={source} kind={kind} full={full} fail={() => fail("own")} />
      </Boundary>
    );
  } else if (stage === "embedded" || stage === "windows" || stage === "m365") {
    body = (
      <Boundary key={`${source.key}:${stage}`} onError={() => fail(stage)}>
        <StageImage source={source} stage={stage} full={full} fail={() => fail(stage)} />
      </Boundary>
    );
  } else body = <NoPreview source={source} onDownloaded={setDownloaded} actions={actions} />;

  return (
    <div className={`pv${full ? " is-full" : ""}`} data-stage={stage} data-kind={kind ?? ""}>
      <div className="pv-body">{body}</div>
      {(choices.length > 1 || (stage !== "own" && stage !== "none") || (hasGraph() && source.webUrl) || (guessed && stage === "own")) && !live && (
        <div className="pv-origin">
          {guessed && stage === "own" && <GuessedAs guess={guessed} value={kind!} onChange={setAs} />}
          <span className="app-muted">{t("vorschau.origin")}</span>
          {choices.length > 1 ? (
            <Segments label={t("vorschau.origin")} value={stage} onChange={pick} options={choices.map((s) => ({ value: s, label: t(`vorschau.stage.${s}` as "vorschau.stage.own"), tip: t(`vorschau.stageTip.${s}` as "vorschau.stageTip.own") }))} />
          ) : (
            <span className="app-secondary pv-origin-one" data-tip={stage !== "none" ? t(`vorschau.stageTip.${stage}` as "vorschau.stageTip.own") : undefined}>
              {stage !== "none" ? t(`vorschau.stage.${stage}` as "vorschau.stage.own") : ""}
            </span>
          )}
          <span className="app-spacer" />
          {hasGraph() && source.webUrl && (
            <Btn variant="ghost" icon={<ExternalLink size={14} />} onClick={() => setLive(true)} tip={t("vorschau.liveTip")}>
              {t("vorschau.live")}
            </Btn>
          )}
        </div>
      )}
    </div>
  );
}

/** Am Inhalt geratenes Format: „Erkannt: XML“ bzw. Umschalter Text | Tabelle | Punkte */
function GuessedAs({ guess, value, onChange }: { guess: Guess; value: PreviewKind; onChange: (k: PreviewKind) => void }) {
  const label = (k: PreviewKind) => (k === "text" && guess.format ? guess.format : t(`vorschau.as.${k}` as "vorschau.as.text"));
  return (
    <>
      <span className="app-muted" data-tip={t("vorschau.guessedTip")}>
        {t("vorschau.guessed")}
      </span>
      {guess.options.length > 1 ? (
        <Segments label={t("vorschau.guessed")} value={value} onChange={onChange} options={guess.options.map((k) => ({ value: k, label: label(k) }))} />
      ) : (
        <span className="app-secondary pv-origin-one">{label(value)}</span>
      )}
      <span className="pv-origin-gap" />
    </>
  );
}

/** Keine Vorschau: Symbol, Art, Größe; bei „nur online“ Herunterladen auf ausdrücklichen Wunsch */
function NoPreview({ source, onDownloaded, actions }: { source: PreviewSource; onDownloaded: (s: PreviewSource) => void; actions?: ReactNode }) {
  const [busy, setBusy] = useState(false);
  const node = source.node;
  const download = async () => {
    if (!node) return;
    setBusy(true);
    const { downloadLocal } = await import("../../platform/filesync");
    // still: sichtbar: Toast „konnte nicht herunterladen“ direkt darunter
    const blob = await downloadLocal(node).catch(() => undefined);
    setBusy(false);
    if (!blob) {
      const { toast } = await import("../../store/ui");
      return toast(t("common.couldnTDownload", { name: source.name }));
    }
    onDownloaded({ ...bytesSource(source.name, new Uint8Array(await blob.arrayBuffer()), { mime: source.mime, parentKey: source.key }), webUrl: source.webUrl, node, origin: source.origin });
  };
  return (
    <div className="fx-noprev pv-none">
      <FileIcon node={{ kind: "file", name: source.name, mime: source.mime }} size={44} />
      <span className="app-muted" data-tip={source.onlineOnly ? t("vorschau.onlineOnlyTip") : undefined}>
        {source.onlineOnly && <Cloud size={13} aria-hidden />} {source.onlineOnly ? t("vorschau.onlineOnly") : t("vorschau.noPreview", { ext: extOfName(source.name).toUpperCase() || "?" })}
      </span>
      {source.onlineOnly && node && (
        <Btn variant="ghost" icon={<Download size={15} />} disabled={busy} onClick={() => void download()}>
          {busy ? t("files.downloading") : t("common.download")}
        </Btn>
      )}
      {actions}
    </div>
  );
}

/** Microsoft-Ansicht (Office Online u. a.) im abgeschotteten Rahmen; Adresse kurzlebig, nie weitergeben */
function LiveView({ webUrl, name, onClose }: { webUrl: string; name: string; onClose: () => void }) {
  const [url, setUrl] = useState<string | null | undefined>(undefined);
  useEffect(() => {
    let alive = true;
    void import("./graph").then((g) => g.graphPreviewUrl(webUrl)).then((u) => alive && setUrl(u)).catch(() => alive && setUrl(null));
    return () => {
      alive = false;
    };
  }, [webUrl]);
  return (
    <div className="pv-live">
      <PopupHead className="pv-live-bar" close={{ small: true, onClick: onClose }} />
      {url === undefined ? <Loading kind="block" className="pv-loading" /> : url ? <iframe className="pv-live-frame" src={url} title={name} referrerPolicy="no-referrer" sandbox="allow-scripts allow-same-origin allow-popups allow-forms" /> : <div className="fx-noprev">{t("vorschau.liveFailed")}</div>}
    </div>
  );
}

/** Fehler in einer Darstellung (fremde Datei, Bibliothek) führen zur nächsten Stufe statt zum leeren Bereich */
class Boundary extends Component<{ onError: () => void; children: ReactNode }, { broken: boolean }> {
  state = { broken: false };
  static getDerivedStateFromError() {
    return { broken: true };
  }
  componentDidCatch(error: unknown) {
    void import("../../platform/applog").then(({ appLog }) => appLog("warn", "preview", String((error as Error)?.message ?? error))); // i18n-ignore (Protokoll)
    this.props.onError();
  }
  render() {
    return this.state.broken ? <div className="pv-loading" /> : this.props.children;
  }
}
