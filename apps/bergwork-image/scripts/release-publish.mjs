// berg:work Image hochladen: Pakete aus release-out/<version>/ nach Cloudflare R2 (https://updates.bergwork.app/image), dann
// latest.json. Ablauf geteilt: packages/desktop-release/publish.mjs. Zugang nur außerhalb des Repos.
//
//   node scripts/release-publish.mjs [version] [--channel test|stable] [--keep 5] [--out release-out] [--dry-run] [--untested]

import path from "node:path";
import { fileURLToPath } from "node:url";
import { runPublish } from "../../../packages/desktop-release/publish.mjs";
import { main } from "../../../packages/desktop-release/release.mjs";

const app = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
main(() => runPublish({ name: "berg:work Image", app }));
