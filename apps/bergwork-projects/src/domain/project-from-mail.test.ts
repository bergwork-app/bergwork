import { describe, expect, it } from "vitest";
import { seed } from "./seed";
import { instantiate } from "./templates";
import { suggestNumber } from "./numbering";
import { attachMailToProject, firstContactRole, mailProjectSeed } from "./project-from-mail";
import { roleFolderId } from "./folder-roles";
import { copiesOf } from "./mail-share";

describe("Neues Projekt aus Mail", () => {
  it("füllt deterministisch vor: Name aus Betreff, Absender als Kontakt in der ersten Kontaktrolle, Konversation + Anhänge", () => {
    const s = seed();
    const seedInfo = mailProjectSeed(s, "conv-maier-anfrage")!;
    expect(seedInfo).toMatchObject({ name: "Neue Halle – wo genau abstecken?", party: { email: expect.stringContaining("@") }, contactId: "c-maier", attachments: 2 });
    const role = firstContactRole(s, "tpl-verm")!;
    expect(role.key).toBeTruthy();
    const number = suggestNumber(s, "tpl-verm");
    const id = instantiate(s, { templateId: "tpl-verm", name: seedInfo.name, number, ownerId: s.me, roleContacts: { [role.key]: [seedInfo.contactId!] } });
    attachMailToProject(s, id, seedInfo);
    const p = s.projects.find((x) => x.id === id)!;
    expect(p.number).toBe(number);
    expect(p.roles.find((r) => r.key === role.key)!.contactIds).toEqual(["c-maier"]);
    expect(s.contacts.find((c) => c.id === "c-maier")!.projectIds).toContain(id);
    expect(s.conversations["conv-maier-anfrage"]).toBe(id);
    // Anhänge nach der Anhangsregel unter dem Eingangsordner
    const incoming = roleFolderId(s, id, "incoming");
    const files = s.files.filter((f) => f.rootId === `root:${id}` && f.kind === "file" && f.sourceMailId);
    expect(files.map((f) => f.name).sort()).toEqual(["Hallenplan_Statik.pdf", "Lage_Skizze.jpg"]);
    if (incoming) {
      const parent = s.files.find((f) => f.id === files[0]!.parentId)!;
      expect(parent.parentId === incoming || parent.id === incoming).toBe(true);
    }
  });

  it("unbekannter Absender wird bestätigter Kontakt; „AW:“/„WG:“ verschwinden; geteilt wie beim Zuordnen", () => {
    const s = seed();
    s.mails.push({ id: "m-neu", mailboxId: "mb-alex", folderId: "mb-alex:inbox", conversationId: "conv-neu", direction: "in", from: { name: "Ines Kraft", email: "ines.kraft@example.net" }, to: [{ name: "Alex Weber", email: s.people[0]!.email }], cc: [], subject: "AW: WG: Teilungsantrag Gartenstraße", body: "…", date: "2026-11-11T08:00:00Z", read: false, done: false, flagged: false, attachments: [] });
    const info = mailProjectSeed(s, "conv-neu")!;
    expect(info.name).toBe("Teilungsantrag Gartenstraße");
    expect(info.contactId).toBeUndefined();
    const id = instantiate(s, { templateId: null, name: info.name, number: "", ownerId: s.me, memberIds: ["u-jana"] });
    attachMailToProject(s, id, info);
    const c = s.contacts.find((x) => x.emails.includes("ines.kraft@example.net"))!;
    expect(c).toMatchObject({ status: "confirmed", projectIds: [id] });
    expect(copiesOf(s, "conv-neu")).toHaveLength(1);
  });
});
