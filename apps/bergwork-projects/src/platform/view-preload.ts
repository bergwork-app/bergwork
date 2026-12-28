// Ansicht der Startadresse sofort vorladen (#264, scripts/vite-start-preload.ts): Ohne das holte der Browser sie erst, wenn App
// ausgeführt war (nach Plattform, Sprache, Zustandswahl, Hülle) – ein Wasserfall aus fünf Stufen. `modulepreload` holt
// und parst nur, ausgeführt wird erst beim `import()`. Liegt im Einstieg (main.tsx), darum ohne Abhängigkeiten.

/** Reiter aus `#/<bereich>/<reiter>` bzw. `#/project/<id>/<reiter>` (Standard: Mail bzw. Projekte im Unternehmen) */
export function viewTab(hash: string): string {
  const parts = hash.replace(/^#\/?/, "").split("?")[0]!.split("/").filter(Boolean);
  return parts[0] === "project" ? (parts[2] ?? "files") : (parts[1] ?? (parts[0] === "company" ? "projects" : "mail"));
}

interface ViewFiles {
  base: string;
  views: Record<string, { js: string[]; css: string[] }>;
  /** Beispieldaten (`?seed=…`, Web-Vorschau und Prüfungen) */
  seeds?: string[];
}

/** Dateien der Startansicht vorladen; gibt sie zurück (leer im Entwicklungsserver: dort fehlt die Karte) */
export function preloadStartView(doc: Document = document, hash = location.hash, search = location.search): string[] {
  const meta = doc.querySelector<HTMLMetaElement>('meta[name="bw-views"]');
  if (!meta) return [];
  let map: ViewFiles;
  try {
    map = JSON.parse(meta.content) as ViewFiles;
  } catch {
    return [];
  }
  const view = map.views[viewTab(hash)] ?? { js: [], css: [] };
  const out: string[] = [];
  const add = (href: string, rel: string, as?: string) => {
    if (doc.head.querySelector(`link[href="${href}"]`)) return;
    const link = doc.createElement("link");
    link.rel = rel;
    if (as) link.as = as;
    link.crossOrigin = "";
    link.href = href;
    doc.head.append(link);
    out.push(href);
  };
  for (const f of view.js) add(`${map.base}${f}`, "modulepreload");
  if (/[?&]seed=/.test(search)) for (const f of map.seeds ?? []) add(`${map.base}${f}`, "modulepreload");
  for (const f of view.css) add(`${map.base}${f}`, "preload", "style");
  return out;
}
