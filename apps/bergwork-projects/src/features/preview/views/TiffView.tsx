// TIFF-Fotos und mehrseitige Scans (utif2) sowie GeoTIFF/Höhenmodelle (geotiff.js, Höhenfarben + Steckbrief) im Worker.

import { useState } from "react";
import { ChevronLeft, ChevronRight } from "../../../ui/icons";
import { IconBtn } from "../../../ui/primitives";
import { t } from "../../../i18n";
import type { ViewProps } from "../FilePreview";
import { inWorker } from "../run";
import { remember } from "../cache";
import type { RasterData } from "../parse/raster";
import { InfoList, Loading, RgbaCanvas, fmtNum, useAsync, useFailOn } from "./common";
import "../../../i18n/vorschau";

export default function TiffView({ source, full, fail }: ViewProps) {
  const [page, setPage] = useState(0);
  const r = useAsync(`${source.key}:${page}`, (signal) =>
    remember(`tiff|${source.key}|${page}`, async () => {
      const bytes = await source.bytes();
      if (!bytes) return null;
      return inWorker<RasterData>({ task: "tiff", page }, bytes, signal);
    }),
  );
  useFailOn(r.state === "error" || (r.state === "ok" && !r.value), fail);
  if (r.state !== "ok" || !r.value) return <Loading />;
  const d = r.value;
  const geo = d.geo;
  return (
    <div className="pv-stack">
      <RgbaCanvas rgba={d.rgba} width={d.width} height={d.height} full={full} label={source.name} />
      {d.pages > 1 && (
        <div className="pv-pager">
          <IconBtn small label={t("common.previous")} icon={<ChevronLeft size={14} />} disabled={page === 0} onClick={() => setPage(page - 1)} />
          <span className="app-muted app-num">{t("vorschau.page", { page: page + 1, pages: d.pages })}</span>
          <IconBtn small label={t("common.next2")} icon={<ChevronRight size={14} />} disabled={page >= d.pages - 1} onClick={() => setPage(page + 1)} />
        </div>
      )}
      {geo && (
        <InfoList
          rows={[
            ["size", `${fmtNum(d.fullWidth)} × ${fmtNum(d.fullHeight)} px`],
            ["bands", `${geo.bands} (${geo.type})`],
            ...(geo.epsg ? [["crs", `EPSG:${geo.epsg}`] as [string, string]] : []),
            ...(geo.min !== undefined && geo.max !== undefined ? [["range", `${fmtNum(geo.min, 2)} … ${fmtNum(geo.max, 2)}`] as [string, string]] : []),
            ...(geo.bbox ? [["extent", geo.bbox.map((v) => fmtNum(v, Math.abs(v) > 1000 ? 1 : 5)).join(", ")] as [string, string]] : []),
          ]}
        />
      )}
    </div>
  );
}
