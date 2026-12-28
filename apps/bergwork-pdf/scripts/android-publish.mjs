// berg:work PDF: APKs nach Cloudflare R2 (https://updates.bergwork.app/android/pdf/<kanal>/), feste Adresse
// latest.json. Ablauf geteilt in packages/desktop-release/android.mjs. Zugang nur außerhalb des Repos.
//
//   node apps/bergwork-pdf/scripts/android-publish.mjs [ORDNER] [--channel test] [--dry-run]

import path from "node:path";
import { fileURLToPath } from "node:url";
import { runApkPublish } from "../../../packages/desktop-release/android.mjs";
import { main } from "../../../packages/desktop-release/release.mjs";

const app = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
main(() => runApkPublish({ name: "berg:work PDF", stem: "bergwork-pdf", app, androidPrefix: "android/pdf" }));
