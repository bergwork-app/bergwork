// Leser je Art für den Vorschau-Worker (und ohne Worker in den Tests). Jede Art lädt ihren Leser erst bei Bedarf.

import { decodeText as decodeBytes } from "../../domain/text-encoding";

export type WorkerTask =
  | { task: "embedded"; ext: string }
  | { task: "dxf"; label?: string }
  | { task: "geojson" }
  | { task: "shape"; dbf?: Uint8Array | null; prj?: string | null; cpg?: string | null }
  | { task: "sheet" }
  | { task: "msg" }
  | { task: "eml" }
  | { task: "tiff"; page?: number }
  | { task: "survey"; ext: string }
  | { task: "tar"; name: string };

export interface WorkerRequest {
  id: number;
  job: WorkerTask;
  bytes: Uint8Array;
}

/** Text mit derselben Kodierungserkennung wie beim Bearbeiten (UTF-8, UTF-16, BOM, Windows-1252 – ältere DXF, Listen) */
export const decodeText = (bytes: Uint8Array): string => decodeBytes(bytes).text;

export async function runJob(job: WorkerTask, bytes: Uint8Array): Promise<unknown> {
  switch (job.task) {
    case "embedded":
      return (await import("./embedded")).embeddedImage(job.ext, bytes);
    case "dxf":
      return (await import("./parse/dxf")).dxfModel(decodeText(bytes), job.label);
    case "geojson":
      return (await import("./parse/geo")).geoModel(JSON.parse(decodeText(bytes)), "GeoJSON");
    case "shape":
      return (await import("./parse/geo")).shapeModel(bytes, job);
    case "sheet":
      return (await import("./parse/sheet")).sheetData(bytes);
    case "msg":
      return (await import("./parse/mailfile")).msgData(bytes);
    case "eml":
      return (await import("./parse/mailfile")).emlData(bytes);
    case "tiff":
      return (await import("./parse/raster")).tiffData(bytes, job.page);
    case "survey":
      return (await import("./parse/survey")).surveyModel(decodeText(bytes), job.ext);
    case "tar":
      return (await import("./parse/tar")).tarListing(bytes, job.name);
  }
}

