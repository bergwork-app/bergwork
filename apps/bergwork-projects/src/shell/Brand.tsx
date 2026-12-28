// Marke in Titelleiste, Schublade, Willkommen, Einrichtung und Fehlerseite: Zeichen, „berg:work“ und „Projects“ aus der
// gemeinsamen UI-Core. App-Icon und Favicon behalten das Werkzeichen von Projects.
import { Brand } from "@bergwork/schliff/brand/Brand";

export function BrandMark({ size }: { size?: number }) {
  return <Brand product="Projects" size={size} />;
}
