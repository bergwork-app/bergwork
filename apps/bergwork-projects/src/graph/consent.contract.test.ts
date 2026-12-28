// Vertragstest „Vollen Umfang freischalten“: Mandant ohne Admin-Zustimmung → Bergwork erkennt die fehlenden
// Funktionen; der Freigabe-Link aus der Anleitung (domain/access.ts) erteilt die Zustimmung wie Entra v2.0; danach
// hat die neue Anmeldung alle Berechtigungen. Dazu: frischer Mandant ohne Einrichtungsdatei (Chef-Pfad).
import { describe, expect, it } from "vitest";
import { createMockGraph } from "./mock/server";
import { capabilitiesOf } from "./capabilities";
import { WORK_SCOPES, accessReport, adminConsentUrl, fullAccess, waitingForAdmin } from "../domain/access";
import { seed } from "../domain/seed";

const login = async (mock: ReturnType<typeof createMockGraph>) => {
  const res = await mock.handle(new Request("http://127.0.0.1:4545/mock/login", { method: "POST", body: "{}", headers: { "content-type": "application/json" } }));
  return (await res.json()) as { account: { tenantId: string; scopes: string[]; name: string; email: string; userId: string } };
};

describe("Admin-Zustimmung (Mock-Graph)", () => {
  it("fehlt → erkannt; der eine Freigabe-Link erteilt alles; neue Anmeldung hat vollen Umfang", async () => {
    // Microsofts Standardrichtlinie: ohne Admin-Zustimmung nur das Konto
    const mock = createMockGraph({ adminConsent: false, nurKonto: true });
    const before = (await login(mock)).account;
    expect(before.scopes).toEqual(["User.Read"]);
    const caps = capabilitiesOf(before);
    expect(caps.channelMessages).toBe(false);
    expect(caps.teamMembers).toBe(false);
    const s = seed();
    const report = accessReport(s, before.scopes, "work");
    expect(fullAccess(report)).toBe(false);
    expect(waitingForAdmin(report).map((r) => r.def.id)).toEqual(["mail", "organize", "files", "teams", "company"]);

    // IT öffnet den Link aus der Anleitung
    const url = adminConsentUrl({ clientId: "00000000-0000-0000-0000-00000000b3e6", tenant: before.tenantId, authorityHost: "http://127.0.0.1:4545" });
    const res = await mock.handle(new Request(url));
    expect(res.status).toBe(302);
    const back = new URL(res.headers.get("location")!);
    expect(back.searchParams.get("admin_consent")).toBe("True");
    expect(back.origin).toBe("http://localhost");

    const after = (await login(mock)).account;
    expect(capabilitiesOf(after).teamMembers).toBe(true);
    // eine Zustimmung: auch die früheren Stufen (Teammitglieder schreiben, Kanäle löschen, Datenbibliothek) sind da
    for (const sc of WORK_SCOPES) expect(after.scopes, sc).toContain(sc);
    expect(capabilitiesOf(after)).toMatchObject({ teamMembersWrite: true, channelDelete: true, dataLibraryCreate: true });
    expect(fullAccess(accessReport(s, after.scopes, "work"))).toBe(true);
  });

  it("frischer Mandant hat keine Einrichtungsdatei, der normale schon", async () => {
    const path = "/v1.0/groups/{team}/drive/root:/.bergwork/einrichtung.json";
    for (const fresh of [false, true]) {
      const mock = createMockGraph({ fresh });
      const token = (await (await mock.handle(new Request("http://127.0.0.1:4545/mock/login", { method: "POST", body: "{}" }))).json()) as { access_token: string };
      const teams = (await (await mock.handle(new Request("http://127.0.0.1:4545/v1.0/me/joinedTeams", { headers: { authorization: `Bearer ${token.access_token}` } }))).json()) as { value: { id: string }[] };
      const res = await mock.handle(new Request(`http://127.0.0.1:4545${path.replace("{team}", teams.value[0]!.id)}`, { headers: { authorization: `Bearer ${token.access_token}` } }));
      expect(res.status === 200).toBe(!fresh);
    }
  });
});
