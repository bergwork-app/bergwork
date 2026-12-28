// Archive als Inhaltsliste: ZIP (Anhänge, verschachtelt – ZIP-Dateien der Ablage haben ihre eigene Ansicht mit
// Entpacken in files/zip.tsx), TAR/TGZ/GZ (fflate). Ein Klick öffnet den Eintrag im selben Baustein.

import { useMemo, useState } from "react";
import { ChevronLeft } from "../../../ui/icons";
import { Btn, fmtSize } from "../../../ui/primitives";
import { t } from "../../../i18n";
import type { ViewProps } from "../FilePreview";
import { FilePreview } from "../FilePreview";
import { inWorker } from "../run";
import { remember } from "../cache";
import { bytesSource } from "../source";
import type { TarListing } from "../parse/tar";
import { FileIcon } from "../../files/previews";
import { Loading, useAsync, useFailOn } from "./common";

interface Entry {
  path: string;
  size: number;
  folder: boolean;
  open: () => Uint8Array;
}

async function listing(source: ViewProps["source"], kind: "zip" | "tar", signal: AbortSignal): Promise<Entry[] | null> {
  const bytes = await source.bytes();
  if (!bytes) return null;
  if (kind === "zip") {
    const [{ zipListing, zipExtract }] = await Promise.all([import("../../../domain/files-zip")]);
    return zipListing(bytes).map((e) => ({ path: e.path.replace(/\/$/, ""), size: e.size, folder: e.folder, open: () => zipExtract(bytes, [e.path])[0]?.data ?? new Uint8Array() }));
  }
  const l = await inWorker<TarListing>({ task: "tar", name: source.name }, bytes, signal);
  return l.entries.map((e) => ({ path: e.path, size: e.size, folder: e.folder, open: () => l.data.subarray(e.offset, e.offset + e.size) }));
}

export default function ArchiveView({ source, kind, full, fail }: ViewProps) {
  const r = useAsync(source.key, (signal) => remember(`archive|${source.key}`, () => listing(source, kind === "zip" ? "zip" : "tar", signal)));
  const [open, setOpen] = useState<Entry | null>(null);
  const files = useMemo(() => (r.state === "ok" && r.value ? r.value.filter((e) => !e.folder) : []), [r]);
  useFailOn(r.state === "error" || (r.state === "ok" && !r.value), fail);
  if (r.state !== "ok" || !r.value) return <Loading />;
  if (open) {
    const name = open.path.split("/").pop() ?? open.path;
    return (
      <div className="pv-stack pv-nested">
        <div className="pv-nested-bar">
          <Btn variant="ghost" icon={<ChevronLeft size={15} />} onClick={() => setOpen(null)}>
            {source.name}
          </Btn>
          <span className="app-ellipsis app-secondary">{open.path}</span>
        </div>
        <FilePreview source={bytesSource(name, open.open(), { parentKey: `${source.key}/${open.path}` })} full={full} />
      </div>
    );
  }
  return (
    <div className={`pv-archive${full ? " is-full" : ""}`}>
      <div className="pv-archive-list" role="list">
        {files.slice(0, 2000).map((e) => (
          <button key={e.path} type="button" role="listitem" className="app-row pv-archive-row" onClick={() => setOpen(e)}>
            <FileIcon node={{ kind: "file", name: e.path, mime: undefined }} />
            <span className="app-ellipsis">{e.path}</span>
            <span className="app-muted app-num">{fmtSize(e.size)}</span>
          </button>
        ))}
      </div>
    </div>
  );
}
