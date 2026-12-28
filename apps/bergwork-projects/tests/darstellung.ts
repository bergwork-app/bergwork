// Darstellung der Mail-Ansicht in Specs: Verlauf ist seit 27.11.2026 Standard. Specs, die die klassische Darstellung
// voraussetzen, stellen sie hier ausdrücklich ein (Startwert des Geräts, src/features/mail/darstellung.ts).
import type { BrowserContext } from "@playwright/test";

const KEY = "mail:layoutStart";

/** Klassische Darstellung für alle Seiten dieses Kontexts (nur solange niemand im Test umschaltet) */
export async function klassisch(context: BrowserContext) {
  await context.addInitScript((key) => {
    try {
      if (localStorage.getItem(key) === null) localStorage.setItem(key, JSON.stringify("classic"));
    } catch {
      /* ohne Speicher: Standard */
    }
  }, KEY);
}

/** `test.beforeEach(klassischVorab)` */
export const klassischVorab = async ({ context }: { context: BrowserContext }) => klassisch(context);
