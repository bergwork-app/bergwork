// Wo ein herausgezogener Tab als eigenes Fenster erscheint (Rückmeldung 26.11.2026 #215: „das mit tabs zu fenster und retour
// funktioniert nicht gut, vor allem bei zwei bildschirmen“). Reine Rechnung, alles in physischen Pixeln wie die
// Tauri-Monitor-API (`availableMonitors`, `cursorPosition`): Bildschirme liegen nebeneinander im virtuellen Desktop, jeder
// mit eigener Skalierung. Die Lage des Zeigers kommt aus Rust (physisch, je Bildschirm richtig) – nicht aus
// `screenX × devicePixelRatio` der Seite: das rechnet mit der Skalierung des Quellfensters und lag auf einem zweiten
// Bildschirm mit anderer Skalierung daneben (Chromium führt `screenX` je Bildschirm in eigenen DIP-Koordinaten).

/** Bildschirm (physisch): Fläche, Arbeitsbereich ohne Taskleiste, Skalierung */
export interface Screen {
  x: number;
  y: number;
  width: number;
  height: number;
  scale: number;
  work?: { x: number; y: number; width: number; height: number };
}

export interface Rect {
  x: number;
  y: number;
  width: number;
  height: number;
}

/** Gemerkte Lage eines Fensters (physisch, wie platform/fenster.ts `WindowGeometry`) */
export interface SavedRect extends Rect {
  maximized?: boolean;
}

const inside = (p: { x: number; y: number }, r: Rect) => p.x >= r.x && p.y >= r.y && p.x < r.x + r.width && p.y < r.y + r.height;

/** Bildschirm unter dem Punkt; daneben (zwischen versetzten Bildschirmen) der nächstgelegene */
export function screenAt(p: { x: number; y: number }, screens: Screen[]): Screen | undefined {
  const hit = screens.find((s) => inside(p, s));
  if (hit) return hit;
  const dist = (s: Screen) => Math.hypot(Math.max(s.x - p.x, 0, p.x - (s.x + s.width - 1)), Math.max(s.y - p.y, 0, p.y - (s.y + s.height - 1)));
  return [...screens].sort((a, b) => dist(a) - dist(b))[0];
}

/** Standardgröße eines eigenen Fensters (logisch, wie src-tauri/src/fenster.rs `DEFAULT`) */
export const WINDOW_DEFAULT = { width: 1100, height: 800 };
/** Kleinstgröße (logisch, wie fenster.rs `MIN`) */
export const WINDOW_MIN = { width: 800, height: 500 };
/** Wo der Zeiger im neuen Fenster liegt (logisch): auf der Titelleiste, etwas rechts vom linken Rand – wie im Browser */
export const GRAB = { x: 160, y: 18 };

/**
 * Lage des neuen Fensters, wenn ein Tab bei `cursor` losgelassen wurde: auf dem Bildschirm unter dem Zeiger, in dessen
 * Skalierung (logische Größe × Skalierung), Titelleiste unter dem Zeiger, ganz im Arbeitsbereich. Eine gemerkte Größe
 * (anderer Bildschirm, andere Skalierung) wird über die Skalierung ihres Bildschirms in logische Größe zurückgerechnet.
 */
export function placeAtCursor(cursor: { x: number; y: number }, screens: Screen[], saved?: SavedRect | null): Rect | null {
  const screen = screenAt(cursor, screens);
  if (!screen) return null;
  const scale = screen.scale || 1;
  let logical = WINDOW_DEFAULT;
  if (saved && saved.width > 0 && saved.height > 0) {
    const from = screenAt({ x: saved.x + saved.width / 2, y: saved.y + 10 }, screens);
    const s = from?.scale || scale;
    logical = { width: saved.width / s, height: saved.height / s };
  }
  const work = screen.work ?? { x: screen.x, y: screen.y, width: screen.width, height: screen.height };
  const width = Math.min(work.width, Math.round(Math.max(WINDOW_MIN.width, logical.width) * scale));
  const height = Math.min(work.height, Math.round(Math.max(WINDOW_MIN.height, logical.height) * scale));
  const x = Math.round(Math.min(Math.max(cursor.x - GRAB.x * scale, work.x), work.x + work.width - width));
  const y = Math.round(Math.min(Math.max(cursor.y - GRAB.y * scale, work.y), work.y + work.height - height));
  return { x, y, width, height };
}

/** Bildschirmpunkt (physisch) → Seitenkoordinaten eines Fensters (Innenfläche physisch, Skalierung seines Bildschirms) */
export function toClientPoint(screen: { x: number; y: number }, inner: { x: number; y: number }, scale: number): { x: number; y: number } {
  return { x: (screen.x - inner.x) / (scale || 1), y: (screen.y - inner.y) / (scale || 1) };
}
