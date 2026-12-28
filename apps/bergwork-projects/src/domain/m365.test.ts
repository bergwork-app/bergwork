import { describe, expect, it } from "vitest";
import { seed } from "./seed";
import { fileWebUrl, officeAppOf, officeDesktopUrl, officeWebUrl, oneNoteLink, outlookSettings, teamsConversation, teamsMeeting, tenantOf } from "./m365";
import { projectRootId } from "./files";

describe("Microsoft-365-Links", () => {
  it("leitet den Mandanten aus der Firmendomain ab", () => {
    expect(tenantOf(seed())).toBe("kerblervermessung");
  });

  it("öffnet Outlook-Einstellungen direkt an der richtigen Stelle", () => {
    expect(outlookSettings("signatures")).toMatch(/^https:\/\/outlook\.office\.com\/.*signatures/);
    expect(outlookSettings("automaticReplies")).toMatch(/automaticReplies/);
  });

  it("verlinkt OneNote-Seiten zum Bearbeiten", () => {
    const s = seed();
    const page = s.pages.find((p) => p.id === "pg-co-1")!;
    const section = s.sections.find((x) => x.id === page.sectionId)!;
    const nb = s.notebooks.find((n) => n.id === section.notebookId)!;
    const url = oneNoteLink(s, nb, section, page)!;
    expect(url).toMatch(/^https:\/\/kerblervermessung\.sharepoint\.com\//);
    expect(url).toContain("action=edit");
    expect(decodeURIComponent(url)).toContain(`${section.name}.one|${section.id}/${page.title}|${page.id}`);
    const personal = s.notebooks.find((n) => n.id === "nb-alex")!;
    expect(oneNoteLink(s, personal)).toMatch(/-my\.sharepoint\.com\/personal\//);
  });

  it("Teams: Kanal, Chat und Besprechung", () => {
    const s = seed();
    const channel = s.channels.find((c) => c.kind === "channel")!;
    expect(teamsConversation(s, channel)).toMatch(/^https:\/\/teams\.microsoft\.com\/l\/channel\//);
    const chat = s.channels.find((c) => c.kind === "chat")!;
    expect(teamsConversation(s, chat)).toMatch(/\/l\/chat\//);
    expect(teamsMeeting("ev-1")).toMatch(/meetup-join/);
  });

  it("Office-Dateien im Browser oder in der Desktop-App", () => {
    const s = seed();
    const root = s.fileRoots.find((r) => r.id === projectRootId("p-sonnenhain"))!;
    const doc = s.files.find((f) => f.rootId === root.id && /\.docx$/i.test(f.name));
    expect(officeAppOf("Plan.XLSX")).toBe("excel");
    expect(officeAppOf("Plan.pdf")).toBeNull();
    if (doc) {
      expect(officeWebUrl(s, root, doc)).toContain("action=edit");
      expect(officeDesktopUrl(s, root, doc)).toMatch(/^ms-word:ofe\|u\|https:/);
      expect(decodeURIComponent(fileWebUrl(s, root, doc))).toContain("26-014 Neubau Sonnenhain");
    }
  });
});
