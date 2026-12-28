// Rechte-Namen für Automationen und Apps – dieselben wie im Manifest eines App-Pakets (`.bwapp`,
// interne Notiz PLAN-APPS-GEOBUERO §5/§10): `<bereich>.<art>[:<wo>,<wo>…]`, z. B. `projects.read`,
// `files.write:project/outgoing`, `mail.draft`, `net:api.example.com`, `storage:company,project`.
// Jede Operation des Registers (features/api/ops.ts) nennt, welches Recht sie braucht und wo sie wirkt; ein Manifest
// gewährt Rechte, optional eingeschränkt auf Orte. Eine Automation ist ein Paket ohne Oberfläche.
//
// Orte: `project/<pfad>`, `company/<pfad>`, `personal/<pfad>` (Pfad in der jeweiligen Ablage). Ordnerrollen gelten als
// Ortsname: `project/outgoing` trifft den Ausgangsordner des Projekts, wie immer er heißt.

/** Was ein Aufruf braucht: ein Recht, optional an einem oder mehreren gleichwertigen Orten (Pfad oder Rollen-Alias) */
export interface Access {
  permission: string;
  where?: string[];
}

export function parsePermission(p: string): { base: string; scopes: string[] } {
  const i = p.indexOf(":");
  if (i < 0) return { base: p.trim(), scopes: [] };
  return {
    base: p.slice(0, i).trim(),
    scopes: p
      .slice(i + 1)
      .split(",")
      .map((x) => x.trim().replace(/^\/+|\/+$/g, ""))
      .filter(Boolean),
  };
}

const baseMatches = (granted: string, needed: string) => granted === "*" || granted === needed || (granted.endsWith(".*") && needed.startsWith(granted.slice(0, -1)));

const norm = (s: string) => s.toLowerCase().replace(/\\/g, "/").replace(/\/+/g, "/").replace(/\/$/, "");

function scopeMatches(scope: string, where: string): boolean {
  const s = norm(scope);
  const w = norm(where);
  return w === s || w.startsWith(`${s}/`);
}

/** Ist dieser Zugriff durch die Liste gewährt? */
export function grants(granted: readonly string[], need: Access): boolean {
  return granted.some((g) => {
    const { base, scopes } = parsePermission(g);
    if (!baseMatches(base, need.permission)) return false;
    if (!scopes.length) return true;
    // eingeschränktes Recht, Ort des Aufrufs unbekannt: nicht gewährt
    if (!need.where?.length) return false;
    return scopes.some((scope) => need.where!.some((w) => scopeMatches(scope, w)));
  });
}

/** Alle nötigen Zugriffe gewährt? (fehlende als Text für die Fehlermeldung) */
export function missingAccess(granted: readonly string[], needs: Access[]): string[] {
  return needs.filter((n) => !grants(granted, n)).map((n) => (n.where?.length ? `${n.permission}:${n.where[0]}` : n.permission));
}

/**
 * Netz (`bw.http`): nur Hosts, die ausdrücklich als `net:<host>` gewährt sind – `*` und fehlende Rechte gewähren kein
 * Netz. `net:api.example.com` = https auf diesen Host (jeder Port 443), `net:*.example.com` = Unterdomains,
 * `net:http://kalk.local:8080` = genau dieses Schema und dieser Port (Programme im Büronetz). Mehrere mit Komma.
 */
export function netAllowed(granted: readonly string[], url: string): boolean {
  let u: URL;
  try {
    u = new URL(url);
  } catch {
    return false;
  }
  if ((u.protocol !== "https:" && u.protocol !== "http:") || u.username || u.password) return false;
  const host = u.hostname.toLowerCase();
  const port = u.port || (u.protocol === "https:" ? "443" : "80");
  return granted.some((g) => {
    const m = /^net:(.+)$/i.exec(g.trim());
    if (!m) return false;
    return m[1]!.split(",").some((raw) => {
      const entry = raw.trim().toLowerCase();
      const scheme = /^(https?):\/\//.exec(entry)?.[1] ?? "https";
      const rest = entry.replace(/^https?:\/\//, "").replace(/\/.*$/, "");
      const [h, p] = rest.split(":");
      if (!h || `${scheme}:` !== u.protocol || port !== (p || (scheme === "https" ? "443" : "80"))) return false;
      return h.startsWith("*.") ? host.endsWith(h.slice(1)) && host.length > h.length - 1 : host === h;
    });
  });
}

/** Form prüfen (Name, Orte; `net:` mit Adresse) */
export const isPermission = (p: unknown) => typeof p === "string" && (/^net:\S+$/i.test(p.trim()) || /^(\*|[a-z][a-z0-9]*(\.[a-z0-9*]+)*)(:[^:\s][^:]*)?$/i.test(p.trim()));
