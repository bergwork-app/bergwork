// Regel für alle berg:work-Apps (#389, #397): keine Stelle nutzt `React.lazy` oder `Suspense`, nachgeladen wird über
// nachladen.tsx. Eine Stelle für das Muster; jede App prüft ihre Quellen in ihrem eigenen Testlauf (nachladen.test.ts hier
// für die Pakete, apps/bergwork-projects/src/ui/nachladen.test.ts für Projects). Liest Dateien – nur aus Tests importieren.
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";

/** Import von `lazy`/`Suspense` aus react (auch neben dem Standardexport) oder Zugriff über `React.` – hier nicht ausschreiben, die Regel prüft auch diese Datei */
export const LAZY_ODER_SUSPENSE = /import\s*(?:\w+\s*,\s*)?\{[^}]*\b(?:lazy|Suspense)\b[^}]*\}\s*from\s*["']react["']|\bReact\.lazy\s*[(<]|<React\.Suspense\b/;

/** Quellen unter `wurzel` (ohne Tests, Abhängigkeiten, Bauausgaben) und die, die gegen die Regel verstoßen */
export function lazyStellen(wurzel: string): { quellen: number; treffer: string[] } {
  const quellen = readdirSync(wurzel, { recursive: true, withFileTypes: true })
    .filter((f) => f.isFile() && /\.[jt]sx?$/.test(f.name) && !/\.(test|spec)\.[jt]sx?$/.test(f.name))
    .map((f) => join(f.parentPath ?? (f as unknown as { path: string }).path, f.name))
    .filter((f) => !/[\\/](node_modules|dist[^\\/]*|target|gen|vendor)[\\/]/.test(f));
  return { quellen: quellen.length, treffer: quellen.filter((f) => LAZY_ODER_SUSPENSE.test(readFileSync(f, "utf8"))) };
}
