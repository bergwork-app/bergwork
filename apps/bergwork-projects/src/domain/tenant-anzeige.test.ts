// #373 (Rückmeldung 21.12.2026): „contoso.onmicrosoft.com“ stand im echten Mandanten unter „Vollen Umfang freischalten“.
// Rotprobe: Ein Konto mit echtem Mandanten ergibt nie den Beispielnamen – nicht in der Anzeige, nicht in der
// IT-Anleitung, nicht in Planner- oder SharePoint-Admin-Links. Beispieldaten behalten ihren Beispielmandanten.
import { describe, expect, it } from "vitest";
import { produce } from "immer";
import { seed } from "./seed";
import type { State } from "./types";
import { companySetup, tenantLabel } from "./workspace";
import { sharePointAdmin } from "./onboarding-setup";
import { plannerTask } from "./m365";
import { buildItGuide, itGuideText } from "./it-guide";
import { ACCESS } from "./access";
import { onlyNewMissing } from "../graph/scopes";

const TID = "6b3f1a2c-0d4e-4f5a-9b8c-7d6e5f4a3b2c";
/** echtes Konto, keine Firmendomain bekannt, alte Einrichtung mit gespeichertem Rateergebnis */
const real = (mut?: (d: State) => void): State =>
  produce(seed(), (d) => {
    d.company.domain = "";
    d.graph = { pending: 0, account: { name: "Alex", email: "alex@kunde.example", tenantId: TID } };
    if (d.setup) d.setup.tenant = "contoso.onmicrosoft.com";
    mut?.(d);
  });

describe("Mandant anzeigen: nie der Beispielname im echten Betrieb (#373)", () => {
  it("echtes Konto: Mandanten-ID statt „contoso“, auch wenn die Einrichtung das Rateergebnis gespeichert hat", () => {
    const s = real();
    expect(tenantLabel(s)).toBe(TID);
    expect(tenantLabel(s)).not.toMatch(/contoso/i);
    // eine neue Einrichtung rät gar nicht erst
    expect(companySetup(produce(s, (d) => void (d.setup = undefined))).tenant).toBe("");
  });

  it("ein von der IT eingetragener Mandant bleibt", () => {
    expect(tenantLabel(real((d) => void (d.setup!.tenant = "kunde.onmicrosoft.com")))).toBe("kunde.onmicrosoft.com");
  });

  it("Links und IT-Anleitung ohne Beispielname", () => {
    const s = real();
    expect(sharePointAdmin(s)).not.toMatch(/contoso/i);
    expect(plannerTask(s, { id: "t1", graph: { id: "g1" } })).toContain(`/${TID}/`);
    const g = buildItGuide(s, { missing: ACCESS, now: new Date("2026-12-21T09:00:00Z") });
    expect(itGuideText(g)).not.toMatch(/contoso/i);
    // echte SharePoint-Adresse der Ablage → Admin Center dieses Mandanten
    const withLib = real((d) => void (d.setup!.projectsStorage = { ...d.setup!.projectsStorage, url: "https://kunde.sharepoint.com/sites/Projekte/Shared Documents" }));
    expect(sharePointAdmin(withLib)).toBe("https://kunde-admin.sharepoint.com/");
  });

  it("Beispieldaten behalten den Beispielmandanten, lokal ohne Microsoft steht nichts", () => {
    expect(tenantLabel(seed())).toMatch(/\.onmicrosoft\.com$/);
    expect(tenantLabel(produce(seed(), (d) => void (d.graph = { pending: 0 })))).toBe("");
  });
});

describe("Altbüro: nur neue Funktionen fehlen (#373)", () => {
  it("erkennt die drei neuen Rechte, sonst nicht", () => {
    expect(onlyNewMissing(["TeamMember.ReadWrite.All", "Channel.Delete.All", "Sites.Manage.All"])).toBe(true);
    expect(onlyNewMissing(["Sites.Manage.All"])).toBe(true);
    expect(onlyNewMissing(["Sites.Manage.All", "Mail.ReadWrite"])).toBe(false);
    expect(onlyNewMissing([])).toBe(false);
  });
});
