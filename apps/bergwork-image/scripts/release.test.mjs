// Release-Stimmigkeit von berg:work Image: Feed, Bucket-Pfad, Schlüssel, Kennung, Versionsdateien, CHANGELOG
// (packages/desktop-release/app-checks.mjs). Teil von `npm run test:release` und des pre-push.
import { appChecks } from "../../../packages/desktop-release/app-checks.mjs";
import { imageProduct } from "./release.mjs";

appChecks(imageProduct(), { prefix: "image", identifier: "app.bergwork.image" });
