// Release-Stimmigkeit von berg:work PDF: Feed, Bucket-Pfad, Schlüssel, Kennung, Versionsdateien, CHANGELOG
// (packages/desktop-release/app-checks.mjs). Teil von `npm run test:release` und des pre-push.
import { appChecks } from "../../../packages/desktop-release/app-checks.mjs";
import { pdfProduct } from "./release.mjs";

appChecks(pdfProduct(), { prefix: "pdf", identifier: "app.bergwork.pdf" });
