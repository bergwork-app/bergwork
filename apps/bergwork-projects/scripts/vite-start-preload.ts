// Startkette ohne Wasserfall (#264): Bis zur Startansicht lud die App fünf Stufen nacheinander – Einstieg →
// Zustandswahl (store/variant.ts, erst nach `initPlatform`) → Hülle (App, Sitzung, Anbindung) → Ansicht der Route
// (features/registry.tsx, erst wenn App ausgeführt ist) → deren Unteransicht (Mail: Verlauf, Gliederung). Unter Last (ein
// Abruf 2,5 s, Oracle 27.11.2026 22:42) summierte sich das über 5 s bis zur ersten Mail.
//
// Dieses Plugin (nur beim Bauen) trägt in index.html ein:
//   - `<link rel="modulepreload">` für die festen Startstufen samt statischer Abhängigkeiten: der Browser holt und parst
//     sie sofort parallel, ausgeführt werden sie erst beim `import()` – die Reihenfolge nach `initPlatform` bleibt
//   - `<meta name="bw-views">`: je Reiter die Dateien seiner Ansicht (Daten, kein Skript – CSP); main.tsx lädt damit die
//     Ansicht der Route vor, bevor die Plattform bereit ist (src/platform/view-preload.ts)
import fs from "node:fs";
import path from "node:path";
import type { Plugin } from "vite";

/** Startstufen nach dem Einstieg (den lädt Vite schon selbst vor) */
const START = ["src/store/variant.ts", "src/App.tsx", "src/platform/session.ts", "src/graph/boot.ts", "src/i18n/de.ts"];
/** Reiter der Startroute (`#/personal/mail`): seine Symbole liegen in einem eigenen, mit ihm vorgeladenen Chunk (vite.config.ts) */
export const START_VIEW = "mail";
/** Unteransichten, die eine Ansicht zum ersten Bild sofort nachlädt */
export const SUB_VIEWS: Record<string, string[]> = { mail: ["src/features/mail/verlauf/VerlaufMail.tsx", "src/features/mail/verlauf/klassisch.tsx"] };

type Chunk = { type: "chunk"; fileName: string; imports: string[]; dynamicImports: string[]; moduleIds: string[]; isEntry: boolean; viteMetadata?: { importedCss: Set<string> } };
type Asset = { type: "asset"; fileName: string };

/** Reiter → Modul der Ansicht, aus features/registry.tsx (`VIEW_LOADERS`) gelesen, damit nichts doppelt gepflegt wird */
export function viewModules(root: string): Record<string, string> {
  const text = fs.readFileSync(path.join(root, "src/features/registry.tsx"), "utf8");
  const block = text.slice(text.indexOf("VIEW_LOADERS"), text.indexOf("};", text.indexOf("VIEW_LOADERS")));
  const out: Record<string, string> = {};
  for (const m of block.matchAll(/^\s*(\w+):\s*\(\)\s*=>\s*import\("\.\/([^"]+)"\)/gm)) out[m[1]!] = `src/features/${m[2]}.tsx`;
  return out;
}

export function startPreload(): Plugin {
  let root = process.cwd();
  let base = "/";
  return {
    name: "bergwork-start-preload",
    apply: "build",
    configResolved(config) {
      root = config.root;
      base = config.base;
    },
    transformIndexHtml: {
      order: "post",
      handler(_html, ctx) {
        const bundle = ctx.bundle as Record<string, Chunk | Asset> | undefined;
        if (!bundle) return;
        const chunks = Object.values(bundle).filter((c): c is Chunk => c.type === "chunk");
        const rel = (id: string) => path.relative(root, id).split(path.sep).join("/");
        const byModule = new Map<string, Chunk>();
        for (const c of chunks) for (const id of c.moduleIds) byModule.set(rel(id), c);
        const byFile = new Map(chunks.map((c) => [c.fileName, c]));
        const closure = (files: string[]) => {
          const seen = new Set<string>();
          const todo = [...files];
          while (todo.length) {
            const f = todo.pop()!;
            if (seen.has(f)) continue;
            seen.add(f);
            for (const d of byFile.get(f)?.imports ?? []) todo.push(d);
          }
          return seen;
        };
        const entry = closure(chunks.filter((c) => c.isEntry).map((c) => c.fileName));
        const fileOf = (m: string) => {
          const c = byModule.get(m);
          if (!c) throw new Error(`#264 Vorladen: ${m} in keinem Chunk (scripts/vite-start-preload.ts)`); // i18n-ignore (Bau)
          return c.fileName;
        };
        const start = [...closure(START.map(fileOf))].filter((f) => !entry.has(f));
        const cssOf = (files: Iterable<string>) => new Set([...files].flatMap((f) => [...(byFile.get(f)?.viteMetadata?.importedCss ?? [])]));
        const entryCss = cssOf(entry);
        const startCss = cssOf([...entry, ...start]);
        // Beispieldaten der Web-Vorschau und der Prüfungen (`?seed=…`): was die Zustandswahl nachlädt (store/variant.ts)
        const seeds = [...closure(byModule.get("src/store/variant.ts")?.dynamicImports ?? [])].filter((f) => !entry.has(f) && !start.includes(f)).sort();
        const views: Record<string, { js: string[]; css: string[] }> = {};
        for (const [tab, mod] of Object.entries(viewModules(root))) {
          const own = [mod, ...(SUB_VIEWS[tab] ?? [])].filter((m) => byModule.has(m)).map(fileOf);
          const js = [...closure(own)].filter((f) => !entry.has(f) && !start.includes(f)).sort();
          const css = [...new Set(js.flatMap((f) => [...(byFile.get(f)?.viteMetadata?.importedCss ?? [])]))].filter((f) => !startCss.has(f)).sort();
          views[tab] = { js, css };
        }
        return [
          ...start.sort().map((f) => ({ tag: "link", attrs: { rel: "modulepreload", crossorigin: true, href: `${base}${f}` }, injectTo: "head" as const })),
          // CSS der Hülle nur holen: `import("./App")` wartet darauf (Vites Vorladehilfe); eingehängt wird es wie bisher
          // erst dann – die Reihenfolge der Stylesheets bleibt
          ...[...startCss].filter((f) => !entryCss.has(f)).sort().map((f) => ({ tag: "link", attrs: { rel: "preload", as: "style", crossorigin: true, href: `${base}${f}` }, injectTo: "head" as const })),
          { tag: "meta", attrs: { name: "bw-views", content: JSON.stringify({ base, views, seeds }) }, injectTo: "head" as const },
        ];
      },
    },
  };
}
