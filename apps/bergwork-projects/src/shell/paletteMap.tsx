// Lage eines Koordinatentreffers in der Vorschau von Strg K (#246, Rückmeldung 27.11.2026: auf der Karte die Entfernung
// zur kopierten Koordinate zeigen, vergrößert mit Hintergrundkarte). Ohne Zustimmung nur die
// Zeichnung (gesuchter Punkt, Box der Datei, Maßstab) – kein Abruf bei Dritten. Erst „Karte zeigen“ (bzw. „Immer
// zeigen“, je Gerät gemerkt) holt Kacheln vom amtlichen Dienst basemap.de (BKG, WMTS, Web-Mercator; Datenlizenz
// Deutschland – Namensnennung – 2.0). Keine Kartenbibliothek: Kacheln als Bilder, Zeichnung als SVG.

import { useEffect, useRef, useState } from "react";
import { Btn } from "../ui/primitives";
import { t } from "../i18n";
import "../i18n/suche";

const TILE = 256;
const MAX_ZOOM = 18;
const MIN_ZOOM = 5;
const HEIGHT = 200;
/** Quellenvermerk nach den Nutzungsbedingungen von basemap.de (dl-de/by-2-0): fester Wortlaut, nicht übersetzt */
const CREDIT = `© basemap.de / BKG ${new Date().getFullYear()}`; // i18n-ignore (Quellenvermerk)
/** Zustimmung je Gerät („Immer zeigen“) */
const CONSENT_KEY = "bergwork-projects:suche-karte";
/** basemap.de Web Raster (grau: ruhig unter der Zeichnung), Web-Mercator-Kachelschema */
const TILE_URL = (z: number, x: number, y: number) => `https://sgx.geodatenzentrum.de/wmts_basemapde/tile/1.0.0/de_basemapde_web_raster_grau/default/GLOBAL_WEBMERCATOR/${z}/${y}/${x}.png`;

/** Web-Mercator: Breite/Länge → Weltpixel bei Zoom z */
export function toPixel(lat: number, lon: number, z: number): [number, number] {
  const n = TILE * 2 ** z;
  const s = Math.sin((Math.max(-85, Math.min(85, lat)) * Math.PI) / 180);
  return [((lon + 180) / 360) * n, (0.5 - Math.log((1 + s) / (1 - s)) / (4 * Math.PI)) * n];
}

/** Größter Zoom, bei dem Punkt und Box mit Rand in die Fläche passen */
export function fitZoom(point: [number, number], bounds: [number, number, number, number] | undefined, w: number, h: number, pad = 28): number {
  const lats = [point[0], ...(bounds ? [bounds[0], bounds[2]] : [])];
  const lons = [point[1], ...(bounds ? [bounds[1], bounds[3]] : [])];
  for (let z = MAX_ZOOM - 1; z > MIN_ZOOM; z -= 1) {
    const [x0, y0] = toPixel(Math.max(...lats), Math.min(...lons), z);
    const [x1, y1] = toPixel(Math.min(...lats), Math.max(...lons), z);
    if (x1 - x0 <= w - 2 * pad && y1 - y0 <= h - 2 * pad) return z;
  }
  return MIN_ZOOM;
}

/** Maßstab: runde Länge (m) für etwa 80 px */
function scaleBar(lat: number, z: number): { px: number; label: string } {
  const mPerPx = (156543.03392 * Math.cos((lat * Math.PI) / 180)) / 2 ** z;
  const raw = mPerPx * 80;
  const step = [1, 2, 5].flatMap((f) => [1, 10, 100, 1000, 10000].map((p) => f * p)).sort((a, b) => a - b).find((x) => x >= raw * 0.6) ?? raw;
  return { px: step / mPerPx, label: step >= 1000 ? `${step / 1000} km` : `${step} m` }; // i18n-ignore (Einheit)
}

function consented(): boolean {
  try {
    return localStorage.getItem(CONSENT_KEY) === "immer";
  } catch {
    return false;
  }
}

export default function CoordMap({ point, bounds }: { point: [number, number]; bounds?: [number, number, number, number] }) {
  const box = useRef<HTMLDivElement>(null);
  const [w, setW] = useState(480);
  const [always, setAlways] = useState(consented);
  const [show, setShow] = useState(always);
  useEffect(() => {
    const el = box.current;
    if (!el) return;
    const ro = new ResizeObserver(([e]) => e && setW(Math.round(e.contentRect.width)));
    ro.observe(el);
    return () => ro.disconnect();
  }, []);
  const z = fitZoom(point, bounds, w, HEIGHT);
  // Mitte: zwischen Punkt und Box
  const lats = [point[0], ...(bounds ? [bounds[0], bounds[2]] : [])];
  const lons = [point[1], ...(bounds ? [bounds[1], bounds[3]] : [])];
  const [cx, cy] = toPixel((Math.max(...lats) + Math.min(...lats)) / 2, (Math.max(...lons) + Math.min(...lons)) / 2, z);
  const left = cx - w / 2;
  const top = cy - HEIGHT / 2;
  const at = (lat: number, lon: number) => {
    const [x, y] = toPixel(lat, lon, z);
    return [x - left, y - top] as const;
  };
  const [px, py] = at(point[0], point[1]);
  const rect = bounds ? [at(bounds[2], bounds[1]), at(bounds[0], bounds[3])] : null;
  const scale = scaleBar(point[0], z);
  const tiles: { key: string; x: number; y: number; url: string }[] = [];
  if (show) {
    const n = 2 ** z;
    for (let ty = Math.floor(top / TILE); ty <= Math.floor((top + HEIGHT) / TILE); ty += 1)
      for (let tx = Math.floor(left / TILE); tx <= Math.floor((left + w) / TILE); tx += 1)
        if (ty >= 0 && ty < n) tiles.push({ key: `${z}/${tx}/${ty}`, x: tx * TILE - left, y: ty * TILE - top, url: TILE_URL(z, ((tx % n) + n) % n, ty) });
  }
  return (
    <div className={`pk-map${show ? " has-tiles" : ""}`} ref={box} style={{ height: HEIGHT }}>
      {tiles.map((tile) => (
        // außenwirkung: Kachelabruf bei basemap.de (BKG) verrät den Kartenausschnitt – nur nach „Karte zeigen“ bzw. „Immer zeigen“ (je Gerät), kein Referrer
        <img key={tile.key} className="pk-tile" src={tile.url} alt="" width={TILE} height={TILE} style={{ left: tile.x, top: tile.y }} referrerPolicy="no-referrer" decoding="async" draggable={false} />
      ))}
      <svg className="pk-geo" width={w} height={HEIGHT} role="img" aria-label={`${t("suche.mapPoint")} · ${t("suche.mapFile")}`}>
        {rect && <rect className="pk-geo-box" x={rect[0][0]} y={rect[0][1]} width={Math.max(4, rect[1][0] - rect[0][0])} height={Math.max(4, rect[1][1] - rect[0][1])} rx={2} />}
        <circle className="pk-geo-ring" cx={px} cy={py} r={9} />
        <circle className="pk-geo-point" cx={px} cy={py} r={4} />
        <g className="pk-geo-scale" transform={`translate(12 ${HEIGHT - 14})`}>
          <line x1={0} x2={scale.px} y1={0} y2={0} />
          <line x1={0} x2={0} y1={-4} y2={0} />
          <line x1={scale.px} x2={scale.px} y1={-4} y2={0} />
          <text x={scale.px + 6} y={3}>
            {scale.label}
          </text>
        </g>
      </svg>
      {show && always && (
        // „Immer zeigen“ wieder zurücknehmen, an derselben Stelle: Karte aus, ab jetzt wieder nur auf Klick
        <span className="pk-map-off">
          <Btn
            variant="ghost"
            onClick={() => {
              try {
                localStorage.removeItem(CONSENT_KEY);
              } catch {
                // ohne Speicher: war ohnehin nicht gemerkt
              }
              setAlways(false);
              setShow(false);
            }}
          >
            {t("suche.mapNever")}
          </Btn>
        </span>
      )}
      {show ? (
        <span className="pk-map-credit" title={t("suche.mapLicense")}>
          {CREDIT}
        </span>
      ) : (
        <span className="pk-map-ask">
          <Btn onClick={() => setShow(true)}>{t("suche.mapShow")}</Btn>
          <Btn
            variant="ghost"
            onClick={() => {
              try {
                localStorage.setItem(CONSENT_KEY, "immer");
              } catch {
                // ohne Speicher: nur dieses Mal
              }
              setAlways(true);
              setShow(true);
            }}
          >
            {t("suche.mapAlways")}
          </Btn>
        </span>
      )}
    </div>
  );
}
