// Auslöser einer Graph-Anfrage für den Anfrage-Rekorder (graph/anfragen.ts, #348): Anfragen, die eine Automation stellt
// (Nachholen, Marken, Sperren), tragen ihre ID – der Überblick nennt dann bei dauerhaften Fehlern die Automation statt
// nur „Mail“. Ohne Auslöser = Abgleich, Warteschlange, Ansicht.

import type { GraphTransport } from "./types";

/** Derselbe Transport, jede Anfrage mit Auslöser `quelle` (ausdrücklich gesetzte Auslöser bleiben) */
export function mitQuelle(t: GraphTransport, quelle: string): GraphTransport {
  return {
    request: (req) => t.request({ ...req, quelle: req.quelle ?? quelle }),
    ...(t.uploadChunk ? { uploadChunk: t.uploadChunk.bind(t) } : {}),
    ...(t.uploadStatus ? { uploadStatus: t.uploadStatus.bind(t) } : {}),
    ...(t.maxWaitMs !== undefined ? { maxWaitMs: t.maxWaitMs } : {}),
  };
}
