// Stille Ableitungen (Rückmeldung 20.11.2026: Stellen, an denen die App sonst rät, ABLAUF.md Grundsatz 7) – was gestrichen
// ist, bleibt gestrichen: kein gleichnamiger Plan/Kanal/Notizbuch an ein Ordner-Projekt, keine erfundenen Adressen
// für echte Objekte, keine Firma aus der Mail-Domain, Outlook-Ordner nicht über „beginnt mit der Nummer“.

import { describe, expect, it } from "vitest";
import { applySnapshot, emptyState } from "./map";
import type { GraphSnapshot } from "./pull";
import { localId } from "./util";
import type { ChatChannel, FileRoot, Notebook, State } from "../domain/types";
import { oneNoteLink, plannerPlan, plannerTask, rootWebUrl, teamsConversation, fileWebUrl } from "../domain/m365";
import { seed } from "../domain/seed";
import { suggestContact } from "../domain/mail";

const base = (extra: Partial<GraphSnapshot> = {}): GraphSnapshot =>
  ({
    at: "2026-11-20T12:00:00Z",
    me: { id: "aad-flo", displayName: "Florian", mail: "florian@firma.example" },
    organization: { displayName: "Firma", verifiedDomains: [{ name: "firma.example", isDefault: true }] },
    mailboxes: [],
    calendars: [],
    contacts: [],
    docs: {},
    ...extra,
  }) as unknown as GraphSnapshot;

const drive = (folders: { id: string; name: string }[]) => ({
  driveId: "drv",
  folderId: "root-a",
  folders: folders.map((f) => ({ ...f, folder: {}, webUrl: `https://firma.sharepoint.com/sites/Ablage/Docs/${f.name}`, lastModifiedDateTime: "2026-11-19T10:00:00Z" })),
  metas: {},
});

describe("Gleichnamige Microsoft-365-Objekte", () => {
  it("Ordner-Projekt „Marketing“ bekommt den gleichnamigen Plan, Kanal und das Notizbuch des Teams nicht still zugeordnet", () => {
    const s = emptyState();
    applySnapshot(
      s,
      base({
        team: { id: "team-1", displayName: "Firma" },
        channels: [{ id: "ch-1", displayName: "Marketing", webUrl: "https://teams.microsoft.com/l/channel/19%3Aabc/Marketing" }],
        plans: [{ plan: { id: "plan-1", title: "Marketing" }, buckets: [], tasks: [] }],
        notebooks: [{ owner: "team", notebook: { id: "nb-1", displayName: "Marketing", links: {} }, sections: [] }],
        projectsDrive: drive([{ id: "f-1", name: "Marketing" }]),
      } as unknown as Partial<GraphSnapshot>),
    );
    const p = s.projects.find((x) => x.id === localId("pf", "f-1"))!;
    expect(p.folderOnly).toBe(true);
    expect([p.teamsChannelId, p.notebookId, p.graph?.extra?.planId]).toEqual(["", "", undefined]);
    expect(s.channels.find((c) => c.name === "Marketing")).toBeTruthy();
    expect(s.channels.find((c) => c.name === "Marketing")!.projectId).toBeUndefined();
    expect(s.notebooks.find((n) => n.name === "Marketing")).toBeTruthy();
    expect(s.buckets.filter((b) => b.projectId === p.id)).toEqual([]);
  });

  it("Outlook-Ordner „26-014 Irgendwas“ wird nicht über die Nummer einem Projekt zugeordnet", () => {
    const s = seed();
    const p = s.projects.find((x) => x.number)!;
    const box = s.mailboxes.find((m) => m.kind === "personal" && m.ownerId === s.me)!;
    p.graph = { id: "doc-1", extra: { folderId: "f-x" } };
    // Outlook: „Projekte“ › „<Nummer> Irgendwas“ (von Hand angelegt, kein berg:work-Ordner)
    const folders = [
      { id: "g-inbox", displayName: "Posteingang", wellKnown: "inbox" },
      { id: "g-proj", displayName: "Projekte", parentFolderId: "g-root" },
      { id: "g-mf", displayName: `${p.number} Irgendwas`, parentFolderId: "g-proj" },
    ];
    applySnapshot(s, base({ me: { id: "aad-me", displayName: "Ich", mail: box.address }, mailboxes: [{ kind: "personal", address: box.address, displayName: "Ich", folders, messages: {}, windowStart: "2026-01-01T00:00:00Z" }] } as unknown as Partial<GraphSnapshot>));
    const folder = s.mailFolders.find((f) => f.name === `${p.number} Irgendwas`);
    expect(folder).toBeTruthy();
    expect(folder!.projectId).toBeUndefined();
  });
});

describe("Adressen echter Objekte statt erfundener", () => {
  const s = seed();
  s.company.domain = "firma.example";

  it("Teams-Kanal, Planner, OneNote und Ordner öffnen ihre Adresse aus Microsoft 365", () => {
    const ch: ChatChannel = { id: "ch-x", kind: "channel", name: "Bau", memberIds: [], graph: { id: "19:abc@thread.tacv2", webUrl: "https://teams.microsoft.com/l/channel/echt" } };
    expect(teamsConversation(s, ch)).toBe("https://teams.microsoft.com/l/channel/echt");
    const p = s.projects[0]!;
    p.graph = { id: "doc", extra: { planId: "PLAN-42" } };
    expect(plannerPlan(s, { id: p.id })).toMatch(/^https:\/\/tasks\.office\.com\/firma\.example\/.+\/Home\/PlanViews\/PLAN-42$/);
    expect(plannerTask(s, { id: "t-local", graph: { id: "TASK-7" } })).toMatch(/\/Home\/Task\/TASK-7$/);
    p.graph = { id: "doc", extra: {} };
    expect(plannerPlan(s, { id: p.id })).not.toContain(p.id);
    const nb: Notebook = { id: "nb-x", name: "Bau", scope: "project", graph: { id: "g-nb", webUrl: "https://firma-my.sharepoint.com/echtes-notizbuch" } };
    expect(oneNoteLink(s, nb)).toBe("https://firma-my.sharepoint.com/echtes-notizbuch");
    const root: FileRoot = { id: "root:x", kind: "project", projectId: p.id, label: "X", graph: { id: "f", webUrl: "https://firma.sharepoint.com/sites/Ablage/Docs/X" } };
    expect(rootWebUrl(s, root)).toBe("https://firma.sharepoint.com/sites/Ablage/Docs/X");
    expect(rootWebUrl(s, root)).not.toContain("/sites/Projekte");
    expect(fileWebUrl(s, root, { id: "n", rootId: "root:x", parentId: null, name: "a.pdf", kind: "file", createdAt: "", modifiedAt: "", modifiedBy: "", graph: { id: "g", webUrl: "https://firma.sharepoint.com/a.pdf" } })).toBe("https://firma.sharepoint.com/a.pdf");
  });

  it("Beispieldaten (ohne Microsoft-365-Objekt) behalten ihre simulierten Adressen", () => {
    const ch = s.channels.find((c) => c.kind === "channel" && !c.graph)!;
    expect(teamsConversation(s, ch)).toContain("teams.microsoft.com/l/channel/");
  });
});

describe("Kontaktvorschlag", () => {
  it("rät keine Firma aus der Mail-Domain", () => {
    const s: State = seed();
    const box = s.mailboxes.find((m) => m.kind === "personal")!;
    suggestContact(s, { name: "Kim Gast", email: "kim.gast@gmail.example" }, undefined, box.id);
    const c = s.contacts.find((x) => x.emails.includes("kim.gast@gmail.example"));
    expect(c?.status).toBe("suggested");
    expect(c?.organization).toBeUndefined();
  });
});
