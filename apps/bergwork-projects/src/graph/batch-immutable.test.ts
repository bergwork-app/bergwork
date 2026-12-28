// Prüfung 30.11.2026 (#288): Teilanfragen eines $batch bekommen „Prefer: IdType=ImmutableId“ – Graph überträgt das
// Prefer der äußeren Anfrage nicht; der 3-s-Puls holte Mails sonst mit veränderlichen IDs.
import { describe, expect, it } from "vitest";
import { withImmutableIds } from "./http";

describe("unveränderliche IDs im $batch", () => {
  it("jede Teilanfrage bekommt IdType, vorhandenes Prefer bleibt", () => {
    const out = withImmutableIds({ path: "/$batch", body: { requests: [{ id: "a", method: "GET", url: "/me/mailFolders/inbox/messages/delta", headers: { prefer: "odata.maxpagesize=50" } }, { id: "b", method: "GET", url: "/me/events" }] } }) as { requests: { headers: Record<string, string> }[] };
    expect(out.requests[0]!.headers.prefer).toBe('IdType="ImmutableId", odata.maxpagesize=50');
    expect(out.requests[1]!.headers.prefer).toBe('IdType="ImmutableId"');
  });
  it("vorhandenes IdType wird nicht überschrieben, andere Anfragen bleiben unverändert", () => {
    const body = { requests: [{ id: "a", method: "GET", url: "/x", headers: { Prefer: 'IdType="RestId"' } }] };
    expect(withImmutableIds({ path: "/$batch", body })).toEqual(body);
    const plain = { subject: "x" };
    expect(withImmutableIds({ path: "/me/messages", body: plain })).toBe(plain);
  });
});
