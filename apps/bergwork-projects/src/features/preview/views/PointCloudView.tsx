// Punktwolken (LAS, LAZ, E57, PLY, PTS, PTX, XYZ): Steckbrief und Draufsicht aus Rust (src-tauri/src/preview/points.rs),
// das nie die ganze Datei liest; auf der Platte gemerkt je Datei und Stand. 3D gehört in den Viewer (Rückmeldung 20.11.:
// Steckbrief + Draufsicht + Öffnen angenommen). Cache-Name mit #311: neue Draufsicht (Raster statt Streifen) ersetzt
// die alten gemerkten Bilder.
// Nur online (#366): Karte mit „Draufsicht laden“ und Größe; bis 100 MB lädt sie beim Auswählen von selbst
// (../punktwolke-holen.ts), mit Fortschritt und Abbrechen, bei Fehler „Erneut versuchen“.

import { useEffect, useRef, useState } from "react";
import { Cloud, Download, ExternalLink } from "../../../ui/icons";
import { Btn, fmtSize } from "../../../ui/primitives";
import { platform } from "../../../platform";
import { t } from "../../../i18n";
import type { PointCloudInfo } from "../../../platform/types";
import type { ViewProps } from "../FilePreview";
import type { PreviewSource } from "../source";
import { FileIcon } from "../../files/previews";
import { onDisk } from "../cache";
import { InfoList, Loading, fmtNum, useAsync, useFailOn } from "./common";
import "../../../i18n/vorschau";

const CLASS: Record<number, string> = { 0: "0", 1: "1", 2: "2", 3: "3", 4: "4", 5: "5", 6: "6", 7: "7", 9: "9", 17: "17", 18: "18" };
const NS = "points-311";

export default function PointCloudView(props: ViewProps) {
  return props.source.onlineOnly ? <OnlinePointCloud {...props} /> : <LocalPointCloud {...props} />;
}

function LocalPointCloud({ source, full, fail, fetched }: ViewProps & { fetched?: { path: string; hydrate: boolean } }) {
  const r = useAsync(source.key, async () => {
    const api = platform.files?.preview;
    if (!api) return null;
    const json = await onDisk<string>(NS, source.key, async () => {
      let path = fetched?.path ?? source.localPath;
      if (!path) {
        const bytes = await source.bytes();
        if (!bytes) return null;
        path = await api.tempFile(source.name, bytes);
      }
      return JSON.stringify(await api.pointCloud(path, 1024, fetched?.hydrate));
    });
    return json ? (JSON.parse(json) as PointCloudInfo) : null;
  });
  useFailOn(r.state === "error" || (r.state === "ok" && !r.value), fail);
  if (r.state !== "ok" || !r.value) return <Loading />;
  return <Steckbrief info={r.value} source={source} full={full} />;
}

type Phase = { at: "idle" } | { at: "loading"; done: number; total: number } | { at: "failed" } | { at: "done"; path: string; hydrate: boolean };

/** Nur online: schon gemerkte Draufsicht sofort, sonst Karte „Draufsicht laden“ (bis zur Schwelle von selbst) */
function OnlinePointCloud(props: ViewProps) {
  const { source, full } = props;
  // gemerkte Draufsicht (früher schon geladen): ohne neuen Download zeigen
  const known = useAsync(`${source.key}:known`, () => onDisk<string>(NS, source.key, async () => null));
  const [phase, setPhase] = useState<Phase>({ at: "idle" });
  const job = useRef<AbortController | null>(null);
  const [mod, setMod] = useState<typeof import("../punktwolke-holen") | null>(null);
  useEffect(() => {
    let alive = true;
    void import("../punktwolke-holen").then((m) => alive && setMod(m));
    return () => {
      alive = false;
    };
  }, []);
  const start = () => {
    if (!mod || job.current) return;
    const ctrl = new AbortController();
    job.current = ctrl;
    setPhase({ at: "loading", done: 0, total: source.size ?? 0 });
    void mod
      .fetchPointCloud(source, (done, total) => !ctrl.signal.aborted && setPhase({ at: "loading", done, total }), ctrl.signal)
      .then((f) => !ctrl.signal.aborted && setPhase({ at: "done", ...f }))
      .catch((e) => !ctrl.signal.aborted && setPhase(e instanceof mod.FetchCanceled ? { at: "idle" } : { at: "failed" }))
      .finally(() => {
        if (job.current === ctrl) job.current = null;
      });
  };
  const cancel = () => {
    job.current?.abort();
    job.current = null;
    setPhase({ at: "idle" });
  };
  // Auswahl gewechselt bzw. Vorschau zu: laufenden Download abbrechen (Abgebrochenes setzt beim nächsten Mal fort)
  useEffect(() => () => job.current?.abort(), []);
  const cachedInfo = known.state === "ok" && known.value ? (JSON.parse(known.value) as PointCloudInfo) : null;
  const way = mod?.fetchWay(source) ?? null;
  // bis zur Schwelle von selbst, einmal je Auswahl
  const auto = useRef(false);
  useEffect(() => {
    if (auto.current || !mod || known.state !== "ok" || cachedInfo || !way || !mod.autoFetch(source)) return;
    auto.current = true;
    start();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [mod, known.state, cachedInfo, way]);
  useFailOn(!!mod && known.state === "ok" && !cachedInfo && !way, props.fail);

  if (cachedInfo) return <Steckbrief info={cachedInfo} source={source} full={full} />;
  if (phase.at === "done") return <LocalPointCloud {...props} fetched={phase} />;
  if (known.state === "loading" || !mod) return <Loading />;
  return <FetchCard source={source} phase={phase} onStart={start} onCancel={cancel} />;
}

function FetchCard({ source, phase, onStart, onCancel }: { source: PreviewSource; phase: Phase; onStart: () => void; onCancel: () => void }) {
  const size = source.size ? fmtSize(source.size) : "";
  return (
    <div className="fx-noprev pv-none pv-fetch" data-phase={phase.at}>
      <FileIcon node={{ kind: "file", name: source.name, mime: source.mime }} size={44} />
      <span className="app-muted">
        <Cloud size={13} aria-hidden /> {t("vorschau.onlineOnly")}
      </span>
      {phase.at === "loading" ? (
        <>
          <div className="pv-fetch-bar" role="progressbar" aria-label={t("vorschau.fetching")} aria-valuemin={0} aria-valuemax={phase.total || 1} aria-valuenow={phase.done}>
            <span style={{ width: `${phase.total ? Math.min(100, (phase.done / phase.total) * 100) : 0}%` }} />
          </div>
          <span className="app-secondary pv-fetch-count">{t("vorschau.fetchedOf", { done: fmtSize(phase.done), total: fmtSize(phase.total) })}</span>
          <Btn variant="ghost" onClick={onCancel}>
            {t("common.cancel")}
          </Btn>
        </>
      ) : phase.at === "failed" ? (
        <>
          <span className="app-secondary">{t("vorschau.fetchFailed")}</span>
          <Btn variant="ghost" icon={<Download size={15} />} onClick={onStart}>
            {t("vorschau.fetchRetry")}
          </Btn>
        </>
      ) : (
        <Btn variant="ghost" icon={<Download size={15} />} onClick={onStart}>
          {t("vorschau.fetch")} <span className="app-muted pv-fetch-size">{size}</span>
        </Btn>
      )}
    </div>
  );
}

function Steckbrief({ info: p, source, full }: { info: PointCloudInfo; source: PreviewSource; full?: boolean }) {
  const b = p.bounds;
  const rows: [string, string][] = [
    ["format", [p.format, p.version].filter(Boolean).join(" ")],
    ["points", `${p.estimated ? "≈ " : ""}${fmtNum(p.points)}`],
  ];
  if (p.scans) rows.push(["scans", fmtNum(p.scans)]);
  if (b) {
    rows.push(["extentXY", `${fmtNum(b[3] - b[0], 1)} × ${fmtNum(b[4] - b[1], 1)} m`]);
    rows.push(["heights", `${fmtNum(b[2], 2)} … ${fmtNum(b[5], 2)}`]);
  }
  if (p.crs) rows.push(["crs", p.crs]);
  if (p.attributes.length) rows.push(["attributes", p.attributes.join(", ")]);
  if (p.classes.length > 1) rows.push(["classes", p.classes.map(([c, n]) => `${CLASS[c] ? t(`vorschau.lasClass.${CLASS[c]}` as "vorschau.lasClass.2") : t("vorschau.lasClass.x", { c })} ${fmtNum((n / Math.max(1, p.sampled)) * 100, 0)} %`).join(", ")]);
  const node = source.node;
  return (
    <div className={`pv-stack pv-points${full ? " is-full" : ""}`}>
      {p.png ? <img className={`pv-img pv-topview${full ? " is-full" : ""}`} src={`data:image/png;base64,${p.png}`} alt={t("vorschau.topView")} draggable={false} data-tip={t(p.partial ? "vorschau.samplePartial" : "vorschau.sampleInfo", { count: fmtNum(p.sampled) })} /> : null}
      <InfoList rows={rows} />
      {node && platform.caps.localFiles && (!source.onlineOnly || source.cloudPath) && (
        <div>
          <Btn variant="ghost" icon={<ExternalLink size={14} />} onClick={() => void import("../../../platform/filesync").then((m) => m.openLocal(node))}>
            {t("vorschau.openInProgram")}
          </Btn>
        </div>
      )}
    </div>
  );
}
