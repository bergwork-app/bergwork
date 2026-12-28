// Eingang des Anfrage-Rekorders (#329) für die Transportschicht (graph/http.ts, graph/util.ts). Der Rekorder selbst
// (graph/anfragen.ts: Schablonen, Zähler, Speichern) kommt erst mit dem Abgleich (graph/sync.ts) – nicht vor das erste
// Bild (tests/startpfad-netz.spec.ts). Bis dahin bleiben die Anfragen hier kurz im Speicher (nie im Protokoll, nie auf
// der Platte) und werden beim Laden des Rekorders übernommen.

/** `quelle`: Auslöser (Automation-ID, #348) – fehlt = Abgleich, Warteschlange, Ansicht */
type Extra = { retryAfterS?: number; batch?: boolean; skip?: boolean; now?: number; quelle?: string };
type Note = (method: string, path: string, status: number, startedAt: number, extra?: Extra) => void;

/** höchstens so viele vor dem Laden des Rekorders (der Rest ginge ohnehin über den Ring hinaus) */
const VORLAUF = 2000;
let ziel: Note | undefined;
let vorlauf: Parameters<Note>[] = [];

/** Rekorder angemeldet (graph/anfragen.ts beim Laden): Vorlauf übernehmen */
export function setAnfragenZiel(note: Note): void {
  ziel = note;
  const alt = vorlauf;
  vorlauf = [];
  for (const args of alt) note(...args);
}

/** Eine Anfrage aufnehmen (synchron, ohne Körper) */
export function noteAnfrage(method: string, path: string, status: number, startedAt: number, extra: Extra = {}): void {
  if (ziel) return ziel(method, path, status, startedAt, extra);
  if (vorlauf.length < VORLAUF) vorlauf.push([method, path, status, startedAt, { ...extra, now: extra.now ?? Date.now() }]);
}

/**
 * `$batch`: jeden Teil einzeln aufnehmen. `requests` aus dem Körper der Anfrage, `responses` aus der Antwort (fehlt bzw.
 * ganzer Batch abgelehnt: jeder Teil mit dem Status des Batches)
 */
export function noteBatch(body: unknown, outerStatus: number, resBody: unknown, startedAt: number, now?: number, quelle?: string): void {
  const reqs = (body as { requests?: { id?: string; method?: string; url?: string }[] } | undefined)?.requests;
  if (!Array.isArray(reqs)) return;
  const parts = (resBody as { responses?: { id?: string; status?: number; headers?: Record<string, string> }[] } | null | undefined)?.responses;
  const byId = new Map<string, { status?: number; headers?: Record<string, string> }>();
  if (Array.isArray(parts)) for (const p of parts) if (p && p.id !== undefined) byId.set(String(p.id), p);
  for (const r of reqs) {
    if (!r || typeof r.url !== "string") continue;
    const p = byId.get(String(r.id));
    const status = outerStatus >= 200 && outerStatus < 300 ? (p?.status ?? 0) : outerStatus;
    const ra = p?.headers ? Number(Object.entries(p.headers).find(([k]) => k.toLowerCase() === "retry-after")?.[1]) : NaN;
    const url = r.url.startsWith("/") ? r.url : `/${r.url}`;
    noteAnfrage((r.method ?? "GET").toUpperCase(), url, status, startedAt, { batch: true, ...(Number.isFinite(ra) ? { retryAfterS: ra } : {}), ...(now !== undefined ? { now } : {}), ...(quelle ? { quelle } : {}) });
  }
}
