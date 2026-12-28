// Welches Chromium die Mess- und Aufnahmeskripte starten: BERGWORK_CHROMIUM, sonst der feste Stand, mit dem die
// bisherigen Zahlen gemessen sind, falls er installiert ist, sonst das von Playwright mitgebrachte (undefined).
import { existsSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
const fest = join(homedir(), ".cache/ms-playwright/chromium_headless_shell-1228/chrome-headless-shell-linux64/chrome-headless-shell");
export const chromiumPfad = process.env.BERGWORK_CHROMIUM ?? (existsSync(fest) ? fest : undefined);
