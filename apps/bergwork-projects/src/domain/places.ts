// Orte: Objektadresse eines Projekts (erste ausgefüllte Variable vom Typ Adresse, wie die Vorlage sie anlegt) und der
// Kartenlink zu einem Ort – derselbe allgemeine Suchlink wie am Handy, ohne Schlüssel und ohne eigenen Dienst.

import type { ID, State } from "./types";

/** Adresse des Projekts für Termine; leer = keine */
export function projectAddress(s: Pick<State, "projects">, projectId: ID | undefined): string {
  if (!projectId) return "";
  const p = s.projects.find((x) => x.id === projectId);
  return p?.variables.find((v) => v.type === "address" && v.value.trim())?.value.trim().replace(/\s*\n\s*/g, ", ") ?? "";
}

/** Kartensuche zu einem Ort (öffnet am Handy die Karten-App, am PC die Karte im Browser) */
export function mapUrl(location: string): string {
  return `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(location.trim())}`;
}
