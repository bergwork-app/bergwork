// OpenMoji in Projects (Studie 8, Rückmeldung 18.12.2026: Farbe tragen nur die Emoji, Emoji pro Projekt selbst wählbar,
// Typ-Emoji als Vorschlag). Quelle: @iconify-json/openmoji (OpenMoji, CC BY-SA 4.0), unverändert.
//
// Zwei Teile:
//  - die fest eingebauten Emoji (Reiter, Bereiche, Projekttypen) als kleine TS-Datei im Repo: src/ui/openmoji-builtin.ts
//    (`node --experimental-strip-types scripts/openmoji.ts`), damit sie ohne Nachladen sofort zu sehen sind;
//  - die Auswahl (alle Emoji außer Hautton-Varianten und OpenMoji-Extras) als `openmoji/openmoji.json` neben der App:
//    das Vite-Plugin `openmojiSet()` schreibt sie bei jedem Build (auch beim Demo-Build der Webseite) und liefert sie im
//    Entwicklungsserver aus. Sie wird erst geladen, wenn jemand die Auswahl öffnet oder ein Projekt ein eigenes Emoji hat.
import fs from "node:fs";
import path from "node:path";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";
import type { Plugin } from "vite";

const here = path.dirname(fileURLToPath(import.meta.url));
// über die Modulauflösung: Vite bündelt vite.config.ts samt dieser Datei nach node_modules/.vite-temp
const pkg = path.dirname(createRequire(import.meta.url).resolve("@iconify-json/openmoji/package.json"));

/** Reiter-, Bereichs- und Typ-Emoji: lucide-Name bzw. Zweck → OpenMoji-Name (Entwurf Studie 8, v2f) */
export const PROJECT_TYPE_EMOJI: Record<string, string> = {
  "folder-kanban": "card-file-box", folder: "file-folder", briefcase: "briefcase", "file-text": "page-facing-up",
  house: "house-with-garden", home: "house", "building-2": "office-building", hotel: "hotel", school: "school",
  hospital: "hospital", store: "convenience-store", church: "church", landmark: "classical-building", factory: "factory",
  warehouse: "factory", construction: "building-construction", hammer: "hammer", wrench: "wrench", ruler: "straight-ruler",
  compass: "compass", "pen-tool": "fountain-pen", palette: "artist-palette", camera: "camera", megaphone: "megaphone",
  lightbulb: "light-bulb", rocket: "rocket", target: "bullseye", trophy: "trophy", star: "star", heart: "red-heart",
  gem: "gem-stone", users: "busts-in-silhouette", "calendar-days": "spiral-calendar", "book-open": "open-book",
  scale: "balance-scale", shield: "shield", stethoscope: "stethoscope", "flask-conical": "test-tube", database: "floppy-disk",
  layers: "card-index-dividers", box: "package", package: "package", truck: "delivery-truck", car: "automobile",
  plane: "airplane", ship: "ship", anchor: "anchor", coffee: "hot-beverage", globe: "globe-showing-europe-africa",
  map: "world-map", "map-pin": "round-pushpin", route: "motorway", split: "triangular-ruler", flag: "triangular-flag",
  mountain: "snow-capped-mountain", trees: "evergreen-tree", leaf: "leaf-fluttering-in-wind", sprout: "seedling",
  tractor: "tractor", waves: "water-wave", sun: "sun", zap: "high-voltage",
};
export const TAB_EMOJI: Record<string, string> = {
  projects: "card-file-box", files: "file-folder", mail: "envelope", tasks: "check-mark-button", chat: "speech-balloon",
  calendar: "spiral-calendar", contacts: "card-index", notes: "memo", people: "busts-in-silhouette", templates: "clipboard",
  insights: "bar-chart",
};
export const AREA_EMOJI = { company: "office-building", personal: "bust-in-silhouette" };

type IconSet = { icons: Record<string, { body: string; width?: number; height?: number }>; width?: number; height?: number };
const load = (): IconSet => JSON.parse(fs.readFileSync(path.join(pkg, "icons.json"), "utf8"));

/** Gruppen der Auswahl in der Reihenfolge von Notion/Unicode; Hautton-Varianten und OpenMoji-Extras bleiben draußen */
const GROUPS: [id: string, category: string, icon: string][] = [
  ["smileys", "Smileys Emotion", "grinning-face"], ["people", "People Body", "waving-hand"], ["nature", "Animals Nature", "dog-face"],
  ["food", "Food Drink", "red-apple"], ["travel", "Travel Places", "airplane"], ["activities", "Activities", "soccer-ball"],
  ["objects", "Objects", "light-bulb"], ["symbols", "Symbols", "red-heart"], ["flags", "Flags", "chequered-flag"],
];
const SKIN = /-(light|medium-light|medium|medium-dark|dark)-skin-tone/;

/** Die Auswahl: `{ v, groups: [{ id, icon, items: [[name, body], …] }] }` (Körper unverändert aus OpenMoji) */
export function pickerSet() {
  const set = load();
  const meta = JSON.parse(fs.readFileSync(path.join(pkg, "metadata.json"), "utf8")) as { categories: Record<string, string[]> };
  const version = JSON.parse(fs.readFileSync(path.join(pkg, "package.json"), "utf8")).version as string;
  // Reihenfolge wie in Unicode (wie die Emoji-Tastaturen): nach Codepunkt aus chars.json, Unbekanntes ans Ende
  const chars = JSON.parse(fs.readFileSync(path.join(pkg, "chars.json"), "utf8")) as Record<string, string>;
  const order = new Map<string, number>();
  for (const [hex, name] of Object.entries(chars)) {
    const cp = Number.parseInt(hex.split("-")[0]!, 16);
    if (!order.has(name) || cp < order.get(name)!) order.set(name, cp);
  }
  const rank = (name: string) => order.get(name) ?? Number.MAX_SAFE_INTEGER;
  const groups = GROUPS.map(([id, category, icon]) => ({
    id,
    icon,
    items: (meta.categories[category] ?? [])
      .filter((name) => !SKIN.test(name) && set.icons[name])
      .sort((a, b) => rank(a) - rank(b) || a.localeCompare(b))
      .map((name) => [name, set.icons[name]!.body]),
  }));
  return { v: version, groups };
}

/** Vite: `openmoji/openmoji.json` beim Bauen ausgeben und im Entwicklungsserver ausliefern */
export function openmojiSet(): Plugin {
  let json = "";
  const source = () => (json ||= JSON.stringify(pickerSet()));
  return {
    name: "bergwork-openmoji",
    generateBundle() {
      this.emitFile({ type: "asset", fileName: "openmoji/openmoji.json", source: source() });
    },
    configureServer(server) {
      server.middlewares.use((req, res, next) => {
        if (!req.url?.split("?")[0]!.endsWith("/openmoji/openmoji.json")) return next();
        res.setHeader("Content-Type", "application/json");
        res.end(source());
      });
    },
  };
}

/** src/ui/openmoji-builtin.ts: die Körper der fest eingebauten Emoji */
function writeBuiltin() {
  const set = load();
  const names = [...new Set([...Object.values(PROJECT_TYPE_EMOJI), ...Object.values(TAB_EMOJI), ...Object.values(AREA_EMOJI)])].sort();
  const missing = names.filter((n) => !set.icons[n]);
  if (missing.length) throw new Error(`OpenMoji fehlt: ${missing.join(", ")}`);
  const body = (n: string) => JSON.stringify(set.icons[n]!.body);
  const head = "// Erzeugt von scripts/openmoji.ts – nicht von Hand ändern. OpenMoji (https://openmoji.org), CC BY-SA 4.0, unverändert.\n";
  // Zuordnungen (klein, im Startpfad) und Bilddaten (lädt ui/emoji.tsx nach dem ersten Bild, tests/startpfad-netz.spec.ts)
  const maps = `${head}// Welche Emoji Reiter, Bereiche und Projektarten zeigen; die Bilder liegen in openmoji-builtin.ts.

export const PROJECT_TYPE_EMOJI: Record<string, string> = ${JSON.stringify(PROJECT_TYPE_EMOJI)};
export const TAB_EMOJI: Record<string, string> = ${JSON.stringify(TAB_EMOJI)};
export const AREA_EMOJI = ${JSON.stringify(AREA_EMOJI)} as const;
`;
  const bodies = `${head}// Die fest eingebauten Emoji (Reiter, Bereiche, Projektarten); alle übrigen lädt die Auswahl (ui/emoji.tsx).

/** Name → SVG-Inhalt (viewBox 0 0 72 72) */
export const OPENMOJI_BUILTIN: Record<string, string> = {
${names.map((n) => `  ${JSON.stringify(n)}: ${body(n)},`).join("\n")}
};
`;
  fs.writeFileSync(path.join(here, "..", "src", "ui", "openmoji-maps.ts"), maps);
  fs.writeFileSync(path.join(here, "..", "src", "ui", "openmoji-builtin.ts"), bodies);
  console.log(`src/ui/openmoji-maps.ts + openmoji-builtin.ts: ${names.length} Emoji`);
}

if (process.argv[1] && fileURLToPath(import.meta.url) === path.resolve(process.argv[1])) writeBuiltin();
