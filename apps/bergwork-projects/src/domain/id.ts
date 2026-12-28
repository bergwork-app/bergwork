/** Kurze, kollisionsfreie IDs – nur für Dinge, die genau ein Gerät anlegt und die kein anderes Gerät unabhängig erzeugt */
let counter = 0;
export function uid(prefix = "id"): string {
  counter += 1;
  return `${prefix}-${Date.now().toString(36)}${counter.toString(36)}${Math.random().toString(36).slice(2, 6)}`;
}

/**
 * Stabile ID aus einem Schlüssel: auf jedem Gerät gleich (zwei FNV-1a-Hashes). Für alles, was mehrere Geräte unabhängig
 * voneinander anlegen können und was in gemeinsame Daten gelangt (Objekte aus Microsoft 365 über ihre Graph-ID,
 * Ablauf eines leeren Projekts) – interne Notiz wahrheitsquellen, Fehlerklasse „Gerätezufall“.
 */
export function stableId(prefix: string, key: string): string {
  let h1 = 0x811c9dc5;
  let h2 = 0x01000193;
  for (let i = 0; i < key.length; i += 1) {
    const c = key.charCodeAt(i);
    h1 = Math.imul(h1 ^ c, 16777619) >>> 0;
    h2 = Math.imul(h2 ^ c, 2246822519) >>> 0;
  }
  return `${prefix}-${h1.toString(36)}${h2.toString(36)}`;
}
