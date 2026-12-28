// Dokumentierte Ergänzungen der OpenAPI-Teilmenge: genau diese Anfragen gelten, sonst nichts.

import { describe, expect, it } from "vitest";
import { createValidator } from "./openapi";
import { OPENAPI_SUBSET } from "./openapi-subset";
import { DOCUMENTED_PATHS } from "./openapi-documented";

describe("OpenAPI-Ergänzungen mit Beleg", () => {
  const validate = createValidator();
  it("Rohinhalt eines Anhangs (eigenes und fremdes Postfach) gilt nur mit GET", () => {
    expect(validate("GET", "/me/messages/AAMk-1/attachments/AAMk-att-1/$value", undefined)).toEqual([]);
    expect(validate("GET", "/users/jana%40firma.example/messages/AAMk-1/attachments/AAMk-att-1/$value", undefined)).toEqual([]);
    expect(validate("DELETE", "/me/messages/AAMk-1/attachments/AAMk-att-1/$value", undefined)).not.toEqual([]);
  });
  it("ohne Ergänzung lehnt die reine Teilmenge den Pfad ab (Gegenprobe)", () => {
    expect(createValidator(OPENAPI_SUBSET)("GET", "/me/messages/AAMk-1/attachments/AAMk-att-1/$value", undefined)).not.toEqual([]);
  });
  it("jede Ergänzung fehlt wirklich in der Teilmenge und nennt ihren Beleg", () => {
    for (const [path, ops] of Object.entries(DOCUMENTED_PATHS)) {
      for (const [method, op] of Object.entries(ops)) {
        expect((OPENAPI_SUBSET.paths[path] as Record<string, unknown> | undefined)?.[method], `${method} ${path}`).toBeUndefined();
        expect(op?.summary).toMatch(/https:\/\/learn\.microsoft\.com\//);
      }
    }
  });
  it("Plan löschen gilt, Lesen und Ändern des Plans bleiben wie in der Teilmenge", () => {
    expect(validate("DELETE", "/planner/plans/plan-1", undefined)).toEqual([]);
    expect(validate("GET", "/planner/plans/plan-1", undefined)).toEqual([]);
    // seit projekt-loeschen steht DELETE /planner/plans/{id} in der Teilmenge selbst (keine Ergänzung mehr nötig)
  });

  it("Teammitglieder: Lesen aus der Teilmenge bleibt, Aufnehmen und Rolle ändern kommen dazu (nicht DELETE)", () => {
    expect(validate("GET", "/teams/t1/members", undefined)).toEqual([]);
    expect(validate("POST", "/teams/t1/members", { "@odata.type": "#microsoft.graph.aadUserConversationMember", roles: [], "user@odata.bind": "https://graph.microsoft.com/v1.0/users('u1')" })).toEqual([]);
    expect(validate("PATCH", "/teams/t1/members/m1", { "@odata.type": "#microsoft.graph.aadUserConversationMember", roles: ["owner"] })).toEqual([]);
    expect(validate("DELETE", "/teams/t1/members/m1", undefined)).not.toEqual([]);
  });
});
