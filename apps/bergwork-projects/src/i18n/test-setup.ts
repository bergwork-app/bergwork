// Vitest: Kataloge laden (sonst liefert t() nur Schlüssel); Tests laufen auf Deutsch.
import { initLocale } from "./index";

await initLocale(["de-DE"]);
// Standarddaten wie beim Erststart der App vorladen (store.ts erzeugt sie synchron)
await (await import("../store/variant")).loadStandardSeed();
