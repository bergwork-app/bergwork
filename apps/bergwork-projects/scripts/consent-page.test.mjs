// Freigabe-Seite nach Admin-Zustimmung (Punkt 63): die Schalter in Oberfläche und Desktop (Rust) müssen gleich stehen.
import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const app = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const flag = (text, re) => text.match(re)?.[1];

test("CONSENT_PAGE_LIVE und CONSENT_PAGE_URL gleich in domain/access.ts und src-tauri/src/auth/mod.rs", (t) => {
  const rs = path.join(app, "src-tauri/src/auth/mod.rs");
  // Testplatz ohne Rust-Quellen (Export-Positivliste): dort prüft der PC
  if (!existsSync(rs)) return t.skip("ohne Rust-Quellen");
  const ts = readFileSync(path.join(app, "src/domain/access.ts"), "utf8");
  const rust = readFileSync(rs, "utf8");
  assert.equal(flag(rust, /pub const CONSENT_PAGE_LIVE: bool = (true|false);/), flag(ts, /export const CONSENT_PAGE_LIVE = (true|false);/));
  assert.equal(flag(rust, /pub const CONSENT_PAGE_URL: &str = "([^"]+)";/), flag(ts, /export const CONSENT_PAGE_URL = "([^"]+)";/));
});
