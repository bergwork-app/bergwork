import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import { fileURLToPath } from "node:url";
import { START_VIEW, SUB_VIEWS, startPreload, viewModules } from "./scripts/vite-start-preload";
import { iconImports } from "./scripts/vite-icon-imports";
import { openmojiSet } from "./scripts/openmoji";
import { tauriKernMitSeite } from "./scripts/vite-tauri-core";
import { phoneMedia } from "../../packages/ui-bergwork/schliff/breakpoints";
import { commitDefine } from "../../packages/ui-bergwork/schliff/agents/buildInfo.mjs";

// Die geteilte berg:work-UI („Schliff“) liegt in packages/ui-bergwork/schliff. Projects hat ein eigenes Lockfile; React
// und lucide kommen immer aus dieser App, damit die Paketdateien keine zweite Kopie ziehen.
const schliff = fileURLToPath(new URL("../../packages/ui-bergwork/schliff", import.meta.url));
// msgreader (Vorschau .msg) liest Codepages über iconv-lite – der TextDecoder reicht (features/preview/iconv-shim.ts)
const iconvShim = fileURLToPath(new URL("./src/features/preview/iconv-shim.ts", import.meta.url));

// Startpfad fürs Budget (#254): in welcher Datei landen die Module, die main.tsx beim Start immer lädt bzw. die vor der
// App laden? Aus Rollups Modulliste, nicht aus Chunk-Namen (gleichnamige Module verfälschten die Messung, 0.1.51).
// Schreibt `.vite/start-modules.json` neben das Vite-Manifest; scripts/bundle-budget.mjs verfolgt von dort die Importe.
const appRoot = fileURLToPath(new URL(".", import.meta.url));
const START_MODULE = /^src\/(App\.tsx|platform\/session\.ts|graph\/boot\.ts|store\/variant\.ts|i18n\/de\.ts|main\.tsx|domain\/seed[\w-]*\.ts|platform\/tauri\.ts|store\/fenster-start\.ts)$/;
const startModules = {
  name: "bergwork-start-modules",
  apply: "build" as const,
  generateBundle(_: unknown, bundle: Record<string, { type: string; fileName: string; moduleIds?: string[] }>) {
    const map: Record<string, string> = {};
    for (const chunk of Object.values(bundle)) {
      if (chunk.type !== "chunk") continue;
      for (const id of chunk.moduleIds ?? []) {
        const rel = id.startsWith(appRoot) ? id.slice(appRoot.length).replace(/\\/g, "/") : "";
        if (START_MODULE.test(rel)) map[rel] = chunk.fileName;
      }
    }
    (this as unknown as { emitFile(f: { type: "asset"; fileName: string; source: string }): void }).emitFile({ type: "asset", fileName: ".vite/start-modules.json", source: JSON.stringify(map, null, 2) });
  },
};

// Chunks, die nur die Datei-Vorschau lädt (Bibliotheken je Dateiart): eigener Name, eigenes Budget
// (scripts/bundle-budget.mjs `previewChunk`) – sie kommen erst beim Öffnen einer solchen Datei.
const PREVIEW_MODULE = /[\\/](src[\\/]features[\\/]preview|node_modules[\\/](xlsx|docx-preview|jszip|highlight\.js|marked|dompurify|utif2|geotiff|proj4|shpjs|dxf|@kenjiuno|postal-mime|@tmcw|lerc|zstddec|pako|parsedbf|but-unzip|wkt-parser|mgrs|vecks|lodash|lie|immediate|readable-stream|@petamoriken|quick-lru|xml-utils|parse-headers|web-worker|setimmediate|safe-buffer|string_decoder|util-deprecate|core-util-is|inherits|isarray|process-nextick-args))[\\/]/;
/**
 * Hülle (#253): Was main.tsx beim Start mit App, Sitzung und Microsoft-Anbindung immer lädt, liegt in einem Chunk
 * `shell` statt in vielen kleinen, gemeinsam mit nachgeladenen Ansichten genutzten Splittern (Wasserfall, Budget
 * „Dateien im Startpfad“, scripts/bundle-budget.mjs). Ausgenommen: was der Einstieg (main.tsx) und die Zustandswahl
 * (store/variant.ts, lädt vor der App) selbst brauchen – sonst liefe App-Code vor `initPlatform` –, und die
 * Sprachkataloge (je Sprache eigener Chunk). Namen mit `app-`: Rollup benennt nachgeladene Chunks nach ihrem Modul –
 * `features/shell/shell.ts` hieß sonst wie die Hülle, `features/automations/early.ts` wie der Einstieg, und das Budget
 * zählte sie fälschlich zum Start (0.1.51: 17 Dateien, 293 kB gemessen, tatsächlich 7).
 */
type ModuleInfoLike = { importedIds: readonly string[]; dynamicallyImportedIds: readonly string[] } | null;
const SHELL_ROOTS = [/\/src\/App\.tsx$/, /\/src\/platform\/session\.ts$/, /\/src\/graph\/boot\.ts$/];
const ENTRY_ROOT = /\/src\/main\.tsx$/;
const VARIANT_ROOT = /\/src\/store\/variant\.ts$/;
const CATALOG = /\/src\/i18n\/(de|en)\.ts$/;
const LUCIDE_INDEX = /\/node_modules\/lucide-react\/dist\/esm\/lucide-react\.js$/;
let shellSet: Set<string> | null = null;
let earlySet: Set<string> | null = null;
let baseSet: Set<string> | null = null;
let variantSet: Set<string> | null = null;
let startViewSet: Set<string> | null = null;
function reach(roots: string[], info: (id: string) => ModuleInfoLike): Set<string> {
  const out = new Set<string>();
  const todo = [...roots];
  while (todo.length) {
    const id = todo.pop()!;
    if (out.has(id)) continue;
    out.add(id);
    // Sammelmodul von lucide nicht verfolgen: es führt zu jedem Symbol. Welche Symbole ein Modul nutzt, steht nach
    // scripts/vite-icon-imports.ts in dessen eigenen Importen (#336)
    if (LUCIDE_INDEX.test(id)) continue;
    for (const dep of info(id)?.importedIds ?? []) todo.push(dep);
  }
  return out;
}
function manualChunks(id: string, api: { getModuleIds: () => IterableIterator<string>; getModuleInfo: (id: string) => ModuleInfoLike }): string | undefined {
  if (!shellSet || !earlySet || !baseSet || !variantSet || !startViewSet) {
    const all = [...api.getModuleIds()];
    // Einstieg ausdrücklich für sich: sonst zöge Rollup gemeinsam genutzte Bibliotheken (React) in die Hülle, und der
    // Einstieg lüde sie statisch mit – App-Code liefe dann vor `initPlatform`
    earlySet = reach(all.filter((m) => ENTRY_ROOT.test(m)), api.getModuleInfo);
    const variant = reach(all.filter((m) => VARIANT_ROOT.test(m)), api.getModuleInfo);
    // Zustandswahl für sich (liest beim Laden `platform.kind`): Rollup legte sie sonst in den Einstiegs-Chunk, dann lief
    // sie vor `initPlatform` und `?seed=…` griff nicht
    variantSet = new Set([...variant].filter((m) => !earlySet!.has(m) && !CATALOG.test(m)));
    const shell = reach(all.filter((m) => SHELL_ROOTS.some((r) => r.test(m))), api.getModuleInfo);
    // Beispielstände (`?seed=…`), die die Zustandswahl vor dem Store lädt: was sie brauchen, darf nicht die ganze Hülle
    // mitziehen – sonst liefe der Store vor der Wahl des Beispielstands (immer Standarddaten). Eigener, in sich
    // geschlossener Chunk `shell-base`; der Store selbst ist von den Beispielständen aus nicht erreichbar.
    const seeds = [...variantSet].flatMap((m) => api.getModuleInfo(m)?.dynamicallyImportedIds ?? []);
    const seedReach = reach(seeds, api.getModuleInfo);
    const own = (m: string) => !earlySet!.has(m) && !variant.has(m) && !CATALOG.test(m);
    baseSet = new Set([...shell].filter((m) => own(m) && seedReach.has(m)));
    shellSet = new Set([...shell].filter((m) => own(m) && !seedReach.has(m)));
    // Ansicht der Startroute samt Unteransichten (lädt vor dem ersten Bild, scripts/vite-start-preload.ts)
    const startView = [viewModules(appRoot)[START_VIEW]!, ...(SUB_VIEWS[START_VIEW] ?? [])].map((m) => appRoot + m);
    startViewSet = reach(all.filter((m) => startView.includes(m)), api.getModuleInfo);
  }
  if (baseSet.has(id)) return "app-shell-base";
  if (earlySet.has(id) && !CATALOG.test(id)) return "app-entry";
  if (variantSet.has(id)) return "app-variant";
  const icon = /node_modules\/lucide-react\//.test(id);
  // Symbole, die die Hülle nicht selbst nutzt (#336): die der Startansicht in einem Chunk, der mit ihr vorlädt, alle
  // übrigen in einem, der erst mit der ersten anderen Ansicht kommt. Rollup allein legte sie in Dutzende winzige Chunks
  // je Kombination von Ansichten (mehr Dateien und mehr Bytes beim Start)
  if (icon && !shellSet.has(id)) return startViewSet!.has(id) ? "icons-start" : "icons";
  if (!shellSet.has(id)) return undefined;
  // Symbole für sich (hängen nur an React): nach Verzeichnissen aufgeteilt entstanden Zyklen zwischen den Hüllen-Chunks
  return icon ? "app-shell-icons" : "app-shell";
}

const chunkFileNames = (chunk: { moduleIds: string[] }) =>
  chunk.moduleIds.length && chunk.moduleIds.every((id) => PREVIEW_MODULE.test(id) || id.includes("commonjsHelpers") || id.startsWith("\0")) ? "assets/vorschau-[name]-[hash].js" : "assets/[name]-[hash].js";

// Web-Vorschau unter /projects/ (projects.example.invalid/projects), App (Tauri, `--mode desktop`) an der Wurzel.
export default defineConfig(({ mode }) => ({
  base: mode === "desktop" ? "/" : "/projects/",
  // openmojiSet: die Emoji-Auswahl (openmoji/openmoji.json, scripts/openmoji.ts) bei jedem Build und im Dev-Server
  // Seitennummer an jedem Aufruf der Rust-Seite, auch aus @tauri-apps/api (#400, src/platform/seite.ts)
  plugins: [tauriKernMitSeite(fileURLToPath(new URL("./src/platform/tauri-core.ts", import.meta.url))), react(), iconImports(appRoot), startModules, startPreload(), openmojiSet()],
  // `@media (--phone)` / `(--rail)`: Umbrüche aus einer Stelle (packages/ui-bergwork/schliff/breakpoints.ts, #320)
  css: { postcss: { plugins: [phoneMedia()] } },
  resolve: { alias: { "@bergwork/schliff": schliff, "iconv-lite": iconvShim }, dedupe: ["react", "react-dom", "lucide-react"] },
  // QuickJS (Automationen) lädt seine .wasm-Datei relativ zum eigenen Modul – vorgebündelt zeigte der Pfad im
  // Entwicklungsserver auf die HTML-Seite („expected magic word 00 61 73 6d“); gebaut war es richtig
  optimizeDeps: { exclude: ["@jitl/quickjs-wasmfile-release-sync", "quickjs-emscripten-core"] },
  // .wasm relativ zum ladenden Modul statt `/projects/assets/…`: eine Vorschau unter anderem Pfad meldete sonst
  // „wasm fetching failed“ (Abnahme 21.11.2026); App (Wurzel) und /projects/ funktionieren so ebenso
  experimental: { renderBuiltUrl: (file: string, { hostType }: { hostType: string }) => (hostType === "js" && file.endsWith(".wasm") ? { relative: true } : undefined) },
  // Vorschau-Worker (features/preview/worker.ts) lädt seine Leser je Dateiart nach – das geht nur als ES-Modul
  worker: { format: "es", rollupOptions: { output: { entryFileNames: "assets/vorschau-[name]-[hash].js", chunkFileNames: "assets/vorschau-[name]-[hash].js" } } },
  clearScreen: false,
  // Commit im Fehlerbericht (Schnittstelle bug_report, schliff/agents/report.ts)
  define: commitDefine(),
  // Entwicklungsserver (Prüfläufe, tests/*.spec.ts): Startweg bis zur Mail-Ansicht gleich beim Start umwandeln statt
  // beim ersten Aufruf – das erste Öffnen kam sonst unter Last über die 5 s der Prüfungen (#264)
  server: { warmup: { clientFiles: ["./src/main.tsx", "./src/App.tsx", "./src/platform/session.ts", "./src/graph/boot.ts", "./src/store/variant.ts", "./src/features/mail/MailView.tsx", "./src/features/mail/verlauf/VerlaufMail.tsx", "./src/features/mail/verlauf/klassisch.tsx"] } },
  // `manifest`: welche Quelle in welcher Datei landet – das Budget (scripts/bundle-budget.mjs) bestimmt den Startpfad
  // daraus statt aus Chunk-Namen (#254)
  build: { ...(mode === "desktop" ? { outDir: "dist-desktop", target: ["es2022", "chrome110", "safari16"] } : {}), manifest: true, rollupOptions: { output: { chunkFileNames, manualChunks } } },
  test: { include: ["src/**/*.test.ts"], setupFiles: ["src/i18n/test-setup.ts", "src/graph/test-dump.ts", "src/graph/test-drossel.ts"], maxWorkers: 1, testTimeout: 30000 },
}));
