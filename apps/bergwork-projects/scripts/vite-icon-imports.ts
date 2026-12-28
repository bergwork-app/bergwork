// Symbole je Datei (#336): Alle Ansichten holen ihre Symbole über src/ui/icons.ts (`export * from "lucide-react"`). Für
// Rollup hängt damit jedes Symbol am Sammelmodul von lucide – `manualChunks` (vite.config.ts) sah jedes irgendwo genutzte
// Symbol als von der Hülle erreichbar, und alle landeten im Start-Chunk `app-shell-icons` (21,6 kB gzip), auch die nur
// einer nachgeladenen Ansicht.
//
// Dieses Plugin (nur beim Bauen) schreibt `import { Mail, Map as MapIcon } from "../ui/icons"` (bzw. "lucide-react") um
// in Einzelimporte der Symboldateien (`lucide-react/dist/esm/icons/mail.js`). Damit stimmt der Modulgraph: in der Hülle
// liegen nur die Symbole, die die Hülle selbst importiert; die übrigen kommen mit ihren Ansichten. Was kein Symbol ist
// (`ICON_STROKE`, Typen, `createLucideIcon` …), bleibt beim ursprünglichen Import.
import fs from "node:fs";
import path from "node:path";
import type { Plugin } from "vite";

type Node = { type: string; start: number; end: number };
type Specifier = Node & { imported?: { name?: string; value?: string }; local: { name: string } };
type ImportDecl = Node & { source: { value: string }; specifiers: Specifier[]; importKind?: string };

/** Exportname → Datei der Symbole, aus dem Sammelmodul von lucide gelesen (`export { default as Mail, … } from './icons/mail.js'`) */
export function iconFiles(lucideDir: string): Map<string, string> {
  const text = fs.readFileSync(path.join(lucideDir, "dist/esm/lucide-react.js"), "utf8");
  const out = new Map<string, string>();
  for (const m of text.matchAll(/^export \{([^}]*)\} from '\.\/icons\/([\w-]+\.js)';$/gm)) {
    const file = path.join(lucideDir, "dist/esm/icons", m[2]!).split(path.sep).join("/");
    for (const n of m[1]!.matchAll(/default as (\w+)/g)) out.set(n[1]!, file);
  }
  return out;
}

export function iconImports(appRoot: string): Plugin {
  const lucideDir = path.join(appRoot, "node_modules/lucide-react");
  const iconsModule = path.join(appRoot, "src/ui/icons.ts");
  let files: Map<string, string> | null = null;
  return {
    name: "bergwork-icon-imports",
    apply: "build",
    enforce: "post",
    async transform(code, id) {
      if (id.includes("/node_modules/") || !/\.[jt]sx?$/.test(id.split("?")[0]!) || !/lucide-react|icons"/.test(code)) return null;
      files ??= iconFiles(lucideDir);
      const ast = this.parse(code) as unknown as { body: Node[] };
      const edits: { start: number; end: number; text: string }[] = [];
      for (const node of ast.body) {
        if (node.type !== "ImportDeclaration") continue;
        const decl = node as ImportDecl;
        const src = decl.source.value;
        if (src !== "lucide-react" && !/(^|\/)icons$/.test(src)) continue;
        if (src !== "lucide-react") {
          const resolved = await this.resolve(src, id);
          if (!resolved || path.normalize(resolved.id.split("?")[0]!) !== iconsModule) continue;
        }
        if (!decl.specifiers.length || decl.specifiers.some((s) => s.type !== "ImportSpecifier")) continue;
        const keep: string[] = [];
        const lines: string[] = [];
        for (const s of decl.specifiers) {
          const name = s.imported?.name ?? s.imported?.value ?? s.local.name;
          const file = files.get(name);
          if (file) lines.push(`import ${s.local.name} from ${JSON.stringify(file)};`);
          else keep.push(name === s.local.name ? name : `${name} as ${s.local.name}`);
        }
        if (!lines.length) continue;
        if (keep.length) lines.push(`import { ${keep.join(", ")} } from ${JSON.stringify(src)};`);
        edits.push({ start: decl.start, end: decl.end, text: lines.join("\n") });
      }
      if (!edits.length) return null;
      let out = code;
      for (const e of edits.sort((a, b) => b.start - a.start)) out = out.slice(0, e.start) + e.text + out.slice(e.end);
      return { code: out, map: null };
    },
  };
}
