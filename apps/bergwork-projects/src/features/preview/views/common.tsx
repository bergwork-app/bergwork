// Gemeinsame Teile der Darstellungen: Laden mit Abbruch, Steckbrief, Bild aus Bytes/RGBA.

import { useEffect, useRef, useState, type ReactNode } from "react";
import { t } from "../../../i18n";
import { Aborted } from "../run";
import { Loading as AppLoading } from "../../../ui/Loading";
import { fmtNumber } from "../../../i18n/format";
import { decodeText as decodeBytes } from "../../../domain/text-encoding";
import "../../../i18n/vorschau";

export type Async<T> = { state: "loading" } | { state: "ok"; value: T } | { state: "error"; error: string };

/** Lädt bei jedem neuen `key`; bricht das Vorige ab (Auswahl gewechselt) */
export function useAsync<T>(key: string, load: (signal: AbortSignal) => Promise<T>): Async<T> {
  const [state, setState] = useState<{ key: string; value: Async<T> }>({ key: "", value: { state: "loading" } });
  useEffect(() => {
    const ctl = new AbortController();
    setState({ key, value: { state: "loading" } });
    load(ctl.signal).then(
      (value) => !ctl.signal.aborted && setState({ key, value: { state: "ok", value } }),
      (error) => !ctl.signal.aborted && !(error instanceof Aborted) && setState({ key, value: { state: "error", error: String((error as Error)?.message ?? error) } }),
    );
    return () => ctl.abort();
  }, [key]); // eslint-disable-line react-hooks/exhaustive-deps
  return state.key === key ? state.value : { state: "loading" };
}

/** Scheitern melden, sobald der Zustand es zeigt (nicht während des Zeichnens) */
export function useFailOn(cond: boolean, fail: (why?: string) => void, why?: string) {
  useEffect(() => {
    if (cond) fail(why);
  }, [cond]); // eslint-disable-line react-hooks/exhaustive-deps
}

/** Vorschau lädt: gemeinsamer Baustein (Fläche mit Kreisel, erst nach 300 ms – ui/Loading.tsx) */
export const Loading = () => <AppLoading kind="block" className="pv-loading" />;

/** Steckbrief: Schlüssel/Wert-Paare; Schlüssel aus dem Katalog `vorschau.info.*`, sonst wörtlich */
export function InfoList({ rows }: { rows: [string, ReactNode][] }) {
  return (
    <dl className="pv-info">
      {rows.map(([k, v]) => (
        <div key={k} className="pv-info-row">
          <dt>{label(k)}</dt>
          <dd className="app-num">{v}</dd>
        </div>
      ))}
    </dl>
  );
}

function label(k: string): string {
  const key = `vorschau.info.${k}`;
  const text = t(key as "vorschau.info.format");
  return text === key ? k : text;
}

/** Objekt-URL für Bytes (wird beim Wechsel freigegeben) */
export function useObjectUrl(data: Uint8Array | null | undefined, mime: string): string | null {
  const [url, setUrl] = useState<string | null>(null);
  useEffect(() => {
    if (!data) return setUrl(null);
    const u = URL.createObjectURL(new Blob([data as BlobPart], { type: mime }));
    setUrl(u);
    return () => URL.revokeObjectURL(u);
  }, [data, mime]);
  return url;
}

/** RGBA-Pixel auf einer Leinwand (TIFF, PSD, Rasterdaten) */
export function RgbaCanvas({ rgba, width, height, full, label: aria }: { rgba: Uint8ClampedArray | Uint8Array; width: number; height: number; full?: boolean; label: string }) {
  const ref = useRef<HTMLCanvasElement>(null);
  useEffect(() => {
    const c = ref.current;
    if (!c || !width || !height) return;
    c.width = width;
    c.height = height;
    const data = rgba instanceof Uint8ClampedArray ? rgba : new Uint8ClampedArray(rgba.buffer, rgba.byteOffset, rgba.byteLength);
    c.getContext("2d")?.putImageData(new ImageData(data as Uint8ClampedArray<ArrayBuffer>, width, height), 0, 0);
  }, [rgba, width, height]);
  return <canvas ref={ref} className={`pv-canvas${full ? " is-full" : ""}`} role="img" aria-label={aria} style={{ aspectRatio: `${width} / ${height}` }} />;
}

/** Datei-Bytes als Text – dieselbe Kodierungserkennung wie beim Bearbeiten (domain/text-encoding.ts: UTF-8, UTF-16, BOM, Windows-1252) */
export const decodeText = (bytes: Uint8Array): string => decodeBytes(bytes).text;

export const fmtNum = (n: number, digits = 0) => fmtNumber(n, { maximumFractionDigits: digits, minimumFractionDigits: digits });
