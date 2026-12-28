import { afterAll, describe, expect, it } from "vitest";
import { dumpRequests, harness } from "./testing";

// Anfragen fließen in die API-Teilmenge (mock-graph/update-openapi-subset.sh)
afterAll(() => dumpRequests());

// Audit Personen P2-10 (20.11.2026): nur der Standardordner „Kontakte“ wurde gelesen, Kontakte in Unterordnern fehlten
describe("Kontakte aus Unterordnern", () => {
  it("liest verschachtelte Kontaktordner und ändert Kontakte darin über /contacts/{id}", async () => {
    const h = await harness();
    const me = h.store.getState().people.find((p) => p.id === h.store.getState().me)!;
    const mb = h.mock.mailbox(me.email);
    mb.contactFolders = new Map([
      ["cf-kunden", { id: "cf-kunden", displayName: "Kunden" }],
      ["cf-alt", { id: "cf-alt", displayName: "Alt", _parent: "cf-kunden" }],
    ]);
    const contact = (id: string, name: string, folder: string) => ({ id, displayName: name, emailAddresses: [{ address: `${id}@kunde.example`, name }], changeKey: "ck", _folder: folder, parentFolderId: folder });
    mb.contacts.set("con-ordner-1", contact("con-ordner-1", "Bauherr Unterordner", "cf-kunden"));
    mb.contacts.set("con-ordner-2", contact("con-ordner-2", "Altkunde Tief", "cf-alt"));
    await h.pull();
    const s = h.store.getState();
    const a = s.contacts.find((c) => c.graph?.id === "con-ordner-1");
    const b = s.contacts.find((c) => c.graph?.id === "con-ordner-2");
    expect(a?.name).toBe("Bauherr Unterordner");
    expect(b?.name).toBe("Altkunde Tief");
    // nicht doppelt
    expect(s.contacts.filter((c) => c.graph?.id === "con-ordner-1")).toHaveLength(1);
    await h.change((d) => {
      d.contacts.find((c) => c.id === a!.id)!.organization = "Neue Firma";
    });
    expect(mb.contacts.get("con-ordner-1")?.companyName).toBe("Neue Firma");
  });
});
