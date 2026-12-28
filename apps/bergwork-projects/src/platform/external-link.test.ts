// Positivlisten der Öffnen-Stelle (#297): eng für fremden Inhalt, weit für eigene Adressen der App; nie file:/javascript:.
import { beforeAll, describe, expect, it, vi } from "vitest";
import { ONENOTE_ALL } from "../testing/onenote-links";

const opened: string[] = [];
vi.mock("./index", () => ({ platform: { openUrl: async (url: string) => void opened.push(url) } }));
vi.mock("./applog", () => ({ logInfo: () => undefined }));

const { APP_SCHEMES, CONTENT_SCHEMES, appUrl, contentUrl, openAppLink, openContentUrl } = await import("./external-link");

const BOTH = [
  ["https://example.org/plan?x=1#a", "https://example.org/plan?x=1#a"],
  ["  http://intranet.local/wiki  ", "http://intranet.local/wiki"],
  ["HTTPS://EXAMPLE.ORG", "HTTPS://EXAMPLE.ORG"],
  ["mailto:info@example.org?subject=Plan 3", "mailto:info@example.org?subject=Plan 3"],
  ["tel:+49891234567", "tel:+49891234567"],
  ["onenote:https://contoso.sharepoint.com/sites/A/Notizen/Termine.one#Montag&section-id={1A}&page-id={2B}&end", "onenote:https://contoso.sharepoint.com/sites/A/Notizen/Termine.one#Montag&section-id={1A}&page-id={2B}&end"],
  ["ms-onenote:https://x/S.one", "ms-onenote:https://x/S.one"],
  ["https://example.org/a\nb", "https://example.org/ab"],
] as const;

// Programm-Schemata, die nur die App selbst baut – ein fremder Absender darf sie nie klickbar machen
const APP_ONLY = [
  "ms-word:ofe|u|https://fremd.example/x.docm",
  "ms-excel:ofv|u|https://contoso.sharepoint.com/A/Liste.xlsx",
  "ms-powerpoint:ofe|u|https://contoso.sharepoint.com/A/Folien.pptx",
  "msteams:/l/chat/0/0?users=a@example.org",
  "odopen://sync/?siteId=1&webUrl=https://fremd.example",
  " MS-WORD:ofe|u|https://fremd.example/x.docm",
];

const NEVER = [
  "javascript:alert(1)",
  " JavaScript:alert(1)",
  "java\nscript:alert(1)",
  "file:///C:/Windows/System32/calc.exe",
  "FILE://server/share/x.exe",
  "data:text/html,<script>alert(1)</script>",
  "vbscript:msgbox(1)",
  "blob:https://example.org/1",
  "bergwork://o/task?g=1",
  "tauri://localhost/#/x",
  "ms-settings:defaultapps",
  "search-ms:query=x",
  "\\\\server\\share\\x.exe",
  "C:\\Windows\\calc.exe",
  "https://",
  "https:///pfad",
  "mailto:",
  'https://example.org/"><img src=x>',
  "",
  "   ",
];

describe("contentUrl: fremder Inhalt (eng)", () => {
  it.each(BOTH)("erlaubt %s", (raw, want) => expect(contentUrl(raw)).toBe(want));
  it.each(APP_ONLY)("nie %s", (raw) => expect(contentUrl(raw)).toBeNull());
  it.each(NEVER)("nie %s", (raw) => expect(contentUrl(raw)).toBeNull());
  it.each(ONENOTE_ALL.map((l) => [l.slice(0, 50), l]))("OneNote byte-gleich: %s…", (_, l) => expect(contentUrl(l)).toBe(l));
  it("genau Web, Mail, Telefon, OneNote", () => expect([...CONTENT_SCHEMES].sort()).toEqual(["http:", "https:", "mailto:", "ms-onenote:", "onenote:", "tel:"]));
});

describe("appUrl: eigene Adressen der App (weit)", () => {
  it.each(BOTH)("erlaubt %s", (raw, want) => expect(appUrl(raw)).toBe(want));
  it.each(APP_ONLY)("erlaubt %s", (raw) => expect(appUrl(raw)).toBe(raw.trim()));
  it.each(NEVER)("nie %s", (raw) => expect(appUrl(raw)).toBeNull());
});

describe("öffnen", () => {
  it("openContentUrl gibt nur die enge Liste weiter, openAppLink die weite", async () => {
    opened.length = 0;
    expect(openContentUrl("ms-word:ofe|u|https://fremd.example/x.docm")).toBe(false);
    expect(openContentUrl("odopen://sync/?siteId=1")).toBe(false);
    expect(openContentUrl("javascript:alert(1)")).toBe(false);
    expect(openAppLink("file:///etc/passwd")).toBe(false);
    expect(openContentUrl(ONENOTE_ALL[1])).toBe(true);
    expect(openContentUrl("https://example.org/x")).toBe(true);
    expect(openAppLink("ms-word:ofe|u|https://contoso.sharepoint.com/A/Plan.docx")).toBe(true);
    await Promise.resolve();
    expect(opened).toEqual([ONENOTE_ALL[1], "https://example.org/x", "ms-word:ofe|u|https://contoso.sharepoint.com/A/Plan.docx"]);
  });
});

describe("weite Liste gleich der des Desktop-Befehls (src-tauri/src/lib.rs SCHEMES)", () => {
  let rust = "";
  beforeAll(async () => {
    const fs = (await import(/* @vite-ignore */ "node:" + "fs")) as unknown as { readFileSync(p: string, e: "utf8"): string };
    rust = fs.readFileSync(new URL("../../src-tauri/src/lib.rs", import.meta.url).pathname, "utf8");
  });
  it("SCHEMES", () => {
    const line = /const SCHEMES: &\[&str\] = &\[([^\]]*)\]/.exec(rust)?.[1] ?? "";
    const schemes = [...line.matchAll(/"([^"]+)"/g)].map((m) => m[1]);
    expect(new Set(schemes)).toEqual(new Set(APP_SCHEMES));
  });
});
