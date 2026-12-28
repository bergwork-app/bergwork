// Eine schon gebaute Version für einen weiteren Update-Feed signieren (Schlüsselwechsel, docs/RELEASE.md §3): dieselben Pakete,
// daneben `<paket>.<feed>.sig`. Gebraucht für den Rückweg vom Übergangs-Release. Lädt nichts hoch.
//
//   node scripts/release-sign-feed.mjs <version> <feed> [--out release-out]
import { main, runSignFeed } from "../../../packages/desktop-release/release.mjs";
import { projectsProduct } from "./release.mjs";

main(async () => runSignFeed(projectsProduct()));
