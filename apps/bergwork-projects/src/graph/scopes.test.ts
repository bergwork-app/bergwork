// Die eine Liste: Rust (Anmeldung) und TypeScript (Gruppen, Abgleich, IT-Seite) fragen dasselbe an, die Gruppen für
// Menschen decken genau die Liste ab, und die Liste ist frei von Rechten auf Verzeichnis, Gruppen oder Rollen.
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { LEGACY_SCOPES, PERSONAL_SCOPES, WORK_SCOPES, revokedScopes } from "./scopes";
import { ACCESS, PERSONAL_SCOPES as GROUP_PERSONAL, WORK_SCOPES as GROUP_WORK } from "../domain/access";

const rust = readFileSync(new URL("../../src-tauri/src/auth/oauth.rs", import.meta.url), "utf8");
const rustList = (name: string) => {
  const m = rust.match(new RegExp(`pub const ${name}: &\\[&str\\] = &\\[([^\\]]*)\\]`));
  if (!m) throw new Error(`${name} fehlt in oauth.rs`);
  return [...m[1]!.matchAll(/"([^"]+)"/g)].map((x) => x[1]);
};

describe("eine Liste, eine Zustimmung", () => {
  it("Rust und TypeScript fragen dieselben Rechte an", () => {
    expect(rustList("SCOPES_WORK")).toEqual([...WORK_SCOPES]);
    expect(rustList("SCOPES_PERSONAL")).toEqual([...PERSONAL_SCOPES]);
    expect(rustList("LEGACY_SCOPES")).toEqual([...LEGACY_SCOPES]);
  });

  it("die Gruppen für Menschen decken genau die Liste ab, ohne Dopplung", () => {
    expect([...GROUP_WORK].sort()).toEqual([...WORK_SCOPES].sort());
    expect(new Set(GROUP_WORK).size).toBe(GROUP_WORK.length);
    expect([...ACCESS.flatMap((a) => a.scopes)].sort()).toEqual([...WORK_SCOPES].sort());
    expect([...ACCESS.filter((a) => !a.workOnly).flatMap((a) => a.personalScopes ?? a.scopes)].sort()).toEqual([...PERSONAL_SCOPES].sort());
    expect([...GROUP_PERSONAL].sort()).toEqual([...PERSONAL_SCOPES].sort());
  });

  it("nur delegierte Rechte auf eigene Inhalte, nichts auf Verzeichnis, Gruppen, Rollen oder Apps", () => {
    for (const s of WORK_SCOPES) expect(s).not.toMatch(/^(Directory|Group|RoleManagement|Application|User\.ReadWrite|Policy|AuditLog)\b/);
    // abgedeckte Rechte stehen nicht zusätzlich in der Liste
    for (const s of LEGACY_SCOPES) expect(WORK_SCOPES as readonly string[]).not.toContain(s);
  });

  it("ein abgedecktes Recht, das durch das stärkere ersetzt wird, gilt nicht als zurückgenommen", () => {
    expect(revokedScopes(["TeamMember.Read.All", "Notes.ReadWrite", "Mail.Send"], ["TeamMember.ReadWrite.All", "Notes.ReadWrite.All", "Mail.Send"])).toEqual([]);
    expect(revokedScopes(["TeamMember.Read.All", "Mail.Send"], ["Mail.ReadWrite"])).toEqual(["TeamMember.Read.All", "Mail.Send"]);
  });
});
