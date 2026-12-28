import { describe, expect, it } from "vitest";
import { produce } from "immer";
import { seedFirstStart } from "./seed-onboarding";
import { seed } from "./seed";
import {
  FIRST_RUN_STEPS,
  beginFirstRun,
  companyExists,
  companyFacts,
  detectPath,
  finishFirstRun,
  firstRunOf,
  markTipSeen,
  needsFirstRun,
  nextStep,
  onboardingLayerActive,
  openTourChapter,
  pendingTips,
  prevStep,
  setFirstRunPath,
  setTipsOff,
  skipFirstRun,
  skipTour,
  tourChapters,
  tourOffered,
} from "./firstrun";
import { WORK_SCOPES, accessReport, adminConsentUrl, fullAccess, isClientId, simulatedScopes, waitingForAdmin } from "./access";
import { CODE_WIDTH, MAILTO_MAX, buildItGuide, itGuideText, itMailto, parseItReply, registerCommand, saveItMail } from "./it-guide";
import { ACCESS } from "./access";
import { notifyEvents } from "./notify";
import { setModule } from "./modules";
import { ensureSetup } from "./onboarding";
import { applyPreset, generalPreset, planPreset } from "./company-presets";
import { importFolders } from "./folder-projects";
import { detectFolders } from "./workspace";
import type { State } from "./types";
import { onboardingDe, onboardingEn } from "../i18n/onboarding";

const at = new Date("2026-11-12T10:00:00Z");

describe("Erster Start", () => {
  it("erkennt Chef (keine Einrichtung) und Beitritt (Einrichtung vorhanden)", () => {
    const neu = seedFirstStart("neu");
    expect(neu.signedIn).toBe(false);
    expect(companyExists(neu)).toBe(false);
    expect(detectPath(neu, false)).toBe("owner");
    expect(detectPath(neu, true)).toBe("local");
    const join = seedFirstStart("beitritt");
    expect(companyExists(join)).toBe(true);
    expect(detectPath(join, false)).toBe("member");
    // Einrichtungsdatei aus Microsoft 365 genügt (noch nicht als abgeschlossen markiert)
    const viaGraph = produce(neu, (d) => void (d.graph = { pending: 0, docs: { setup: { id: "x" } } }));
    expect(companyExists(viaGraph)).toBe(true);
  });

  it("Beispieldaten ohne Durchlauf zeigen nichts (Tests und Vorschau unverändert)", () => {
    const s = seed();
    expect(firstRunOf(s)).toBeUndefined();
    expect(needsFirstRun(s)).toBe(false);
    expect(onboardingLayerActive(s)).toBe(false);
  });

  it("Chef-Pfad: Schritte, Überspringen, Zurück, Abschluss ohne Admin-Zustimmung", () => {
    let s = seedFirstStart("neu");
    s = produce(s, (d) => void beginFirstRun(d, "owner", at));
    expect(needsFirstRun(s)).toBe(true);
    expect(s.personalSetup![s.me]!.oneDriveConfirmed).toBe(true);
    expect(firstRunOf(s)!.step).toBe("role");
    s = produce(s, (d) => nextStep(d));
    s = produce(s, (d) => nextStep(d, true));
    expect(firstRunOf(s)!.step).toBe("import");
    expect(firstRunOf(s)!.skipped).toEqual(["storage"]);
    s = produce(s, (d) => prevStep(d));
    s = produce(s, (d) => nextStep(d));
    expect(firstRunOf(s)!.skipped).toEqual([]);
    // fortsetzen: erneutes Beginnen behält den Stand
    s = produce(s, (d) => void beginFirstRun(d, "owner", at));
    expect(firstRunOf(s)!.step).toBe("import");
    expect(s.setup?.consentAt).toBeUndefined();
    s = produce(s, (d) => finishFirstRun(d, at));
    expect(needsFirstRun(s)).toBe(false);
    expect(s.setup?.completedAt).toBe(at.toISOString());
    expect(s.personalSetup![s.me]!.completedAt).toBe(at.toISOString());
    expect(companyExists(s)).toBe(true);
    // danach: Rundgang-Angebot
    expect(tourOffered(s)).toBe(true);
    s = produce(s, (d) => skipTour(d, at));
    expect(tourOffered(s)).toBe(false);
  });

  it("Abwahl im Schritt bleibt beim Abschluss erhalten (OneDrive aus)", () => {
    let s = produce(seedFirstStart("beitritt"), (d) => void beginFirstRun(d, "member", at));
    s = produce(s, (d) => void (d.personalSetup![d.me]!.oneDriveConfirmed = false));
    s = produce(s, (d) => finishFirstRun(d, at));
    expect(s.personalSetup![s.me]!.oneDriveConfirmed).toBe(false);
    expect(s.personalSetup![s.me]!.completedAt).toBe(at.toISOString());
  });

  it("Pfadwechsel und „Später einrichten“", () => {
    let s = produce(seedFirstStart("neu"), (d) => void beginFirstRun(d, "owner", at));
    s = produce(s, (d) => setFirstRunPath(d, "member"));
    expect(firstRunOf(s)!.path).toBe("member");
    expect(FIRST_RUN_STEPS.member).toContain(firstRunOf(s)!.step);
    s = produce(s, (d) => skipFirstRun(d, at));
    expect(needsFirstRun(s)).toBe(false);
    expect(s.setup?.completedAt).toBeUndefined();
    expect(tourOffered(s)).toBe(true);
  });

  it("Vorlage und Ordner-Import im leeren Mandanten", () => {
    let s = produce(seedFirstStart("neu"), (d) => void beginFirstRun(d, "owner", at));
    const preset = generalPreset();
    const keys = planPreset(s, preset).filter((c) => c.status === "new").map((c) => c.key);
    expect(keys.length).toBeGreaterThan(0);
    s = produce(s, (d) => void applyPreset(d, preset, keys, at));
    expect(s.templates.length).toBe(1);
    const found = detectFolders(s);
    expect(found.length).toBeGreaterThanOrEqual(5);
    s = produce(s, (d) => void importFolders(d, found.slice(0, 3).map((f) => f.candidate.id), at));
    expect(s.projects.length).toBe(3);
    const facts = companyFacts(s);
    expect(facts.statuses.length).toBeGreaterThan(1);
    expect(facts.templates[0]!.name).toBe(preset.templates![0]!.name);
  });

  it("Rundgang: Kapitel folgen den Modulen, Fortschritt bleibt", () => {
    let s = produce(seed(), (d) => void beginFirstRun(d, "demo", at));
    const all = tourChapters(s).map((c) => c.id);
    expect(all).toContain("work");
    s = produce(s, (d) => {
      ensureSetup(d);
      setModule(d, "tasks", false);
    });
    expect(tourChapters(s).map((c) => c.id)).not.toContain("work");
    s = produce(s, (d) => openTourChapter(d, "intake"));
    expect(firstRunOf(s)!.tour!.chapter).toBe("intake");
    expect(firstRunOf(s)!.tour!.seen).toEqual(["intake"]);
    expect(tourOffered(s)).toBe(false);
  });

  it("Kontext-Tipps: einmalig, ganz abschaltbar", () => {
    let s = produce(seedFirstStart("neu"), (d) => {
      beginFirstRun(d, "owner", at);
      finishFirstRun(d, at);
    });
    const tips = pendingTips(s, { tab: "mail", scope: "personal" }).map((x) => x.id);
    expect(tips).toContain("assignMail");
    s = produce(s, (d) => markTipSeen(d, "assignMail"));
    expect(pendingTips(s, { tab: "mail", scope: "personal" }).map((x) => x.id)).not.toContain("assignMail");
    s = produce(s, (d) => setTipsOff(d, true));
    expect(pendingTips(s, { tab: "mail", scope: "personal" })).toEqual([]);
  });
});

describe("Vollen Umfang freischalten", () => {
  it("eine Liste: was fehlt, wartet auf die eine Freigabe; nur Arbeitskonto; Modul aus", () => {
    const s = seed();
    // Büro mit der Freigabe von heute (ohne TeamMember.ReadWrite.All, Channel.Delete.All): zwei Gruppen warten
    const today = WORK_SCOPES.filter((x) => x !== "TeamMember.ReadWrite.All" && x !== "Channel.Delete.All").concat("TeamMember.Read.All");
    const older = accessReport(s, today, "work");
    expect(fullAccess(older)).toBe(false);
    expect(waitingForAdmin(older).map((r) => r.def.id)).toEqual(["teams", "company"]);
    expect(waitingForAdmin(older).flatMap((r) => r.missing)).toEqual(["Channel.Delete.All", "TeamMember.ReadWrite.All"]);
    expect(fullAccess(accessReport(s, WORK_SCOPES, "work"))).toBe(true);
    // nur das Konto: alles wartet
    expect(waitingForAdmin(accessReport(s, ["User.Read"], "work")).length).toBe(5);
    const personal = accessReport(s, ["User.Read", "Mail.ReadWrite", "Mail.Send", "MailboxSettings.Read", "Calendars.ReadWrite", "Contacts.ReadWrite", "Tasks.ReadWrite", "Notes.ReadWrite", "Files.ReadWrite.All"], "personal");
    expect(fullAccess(personal)).toBe(true);
    expect(personal.find((r) => r.def.id === "company")!.state).toBe("na");
    const noChat = produce(s, (d) => {
      ensureSetup(d);
      setModule(d, "chat", false);
    });
    expect(accessReport(noChat, ["User.Read"], "work").find((r) => r.def.id === "teams")!.state).toBe("off");
    // Simulation: Zustimmung eingetragen → voller Umfang
    expect(fullAccess(accessReport(s, simulatedScopes(s, false), "work"))).toBe(true);
    expect(fullAccess(accessReport(seedFirstStart("neu"), simulatedScopes(seedFirstStart("neu"), false), "work"))).toBe(false);
  });

  it("Admin-Zustimmungs-Adresse wie Entra v2.0", () => {
    const url = new URL(adminConsentUrl({ clientId: "11111111-2222-3333-4444-555555555555", tenant: "kerbler.example" }));
    expect(url.origin + url.pathname).toBe("https://login.microsoftonline.com/kerbler.example/v2.0/adminconsent");
    // der Link zum Weitergeben bleibt kurz (`.default` = die eine Liste der App-Registrierung)
    expect(url.searchParams.get("scope")).toBe("https://graph.microsoft.com/.default");
    expect(url.searchParams.get("redirect_uri")).toBe("http://localhost");
    expect(new URL(adminConsentUrl({ clientId: "x", tenant: "common" })).pathname).toBe("/organizations/v2.0/adminconsent");
    expect(isClientId("11111111-2222-3333-4444-555555555555")).toBe(true);
    expect(isClientId("abc")).toBe(false);
  });

  it("Anleitung für die IT und Mail-Entwurf", () => {
    const s = seedFirstStart("neu");
    const missing = waitingForAdmin(accessReport(s, simulatedScopes(s, false), "work")).map((r) => r.def);
    const noId = buildItGuide(s, { missing, now: at });
    expect(noId.sections.length).toBe(4); // registrieren, zustimmen, Firmenpostfach, Datenweg/Herausgeber
    const url = adminConsentUrl({ clientId: "11111111-2222-3333-4444-555555555555", tenant: "kerbler.example" });
    const g = buildItGuide(s, { clientId: "11111111-2222-3333-4444-555555555555", consentUrl: url, missing, now: at });
    expect(g.sections[0]!.link).toBe(url);
    expect(g.scopes.map((x) => x.scope)).toEqual(expect.arrayContaining(["TeamMember.ReadWrite.All", "Channel.Create", "Sites.Manage.All"]));
    const text = itGuideText(g);
    expect(text).toContain(url);
    expect(text).toContain("Add-MailboxPermission");
    let id = "";
    const next = produce(s, (d) => void (id = saveItMail(d, g, "support@it.example", { id: "a", name: g.fileName, mime: "application/pdf", size: 10 }, at)));
    const draft = next.mails.find((m) => m.id === id)!;
    expect(draft.isDraft).toBe(true);
    expect(draft.to[0]!.email).toBe("support@it.example");
    expect(draft.attachments[0]!.mime).toBe("application/pdf");
    expect(draft.body).toContain(url);
  });
});

describe("Mit Microsoft 365 verbinden (ohne Client-ID)", () => {
  it("Registrierungsskript: alle delegierten Berechtigungen, nur dieses Verzeichnis, Zeilen ohne Umbruch im PDF", () => {
    const lines = registerCommand();
    const all = lines.join("\n");
    for (const scope of new Set(ACCESS.flatMap((a) => a.scopes))) expect(all).toMatch(new RegExp(`[" ]${scope.replace(/\./g, "\\.")}[" ]`));
    expect(all).toContain('signInAudience = "AzureADMyOrg"');
    expect(all).toContain('redirectUris = @("http://localhost")');
    expect(all).toContain("New-MgApplication -BodyParameter $b");
    expect(lines.filter((l) => l.length > CODE_WIDTH)).toEqual([]);
  });

  it("vor der Anmeldung: Anleitung in der ersten Person, Mail im Mailprogramm innerhalb der mailto-Grenze", () => {
    const g = buildItGuide(null, { missing: ACCESS, now: at });
    expect(g.register).toBe(true);
    expect(g.sections.map((x) => x.title)).toEqual(["App registrieren (einmalig)", "Administratorzustimmung erteilen", "Datenweg, Herausgeber, Widerruf"]);
    expect(itGuideText(g)).not.toMatch(/\{[a-z]+\}|undefined/);
    const m = itMailto(g, "it@firma.example");
    expect(m.url.length).toBeLessThanOrEqual(MAILTO_MAX);
    expect(m.full).toBe(false);
    expect(m.url.startsWith("mailto:it@firma.example?subject=")).toBe(true);
    expect(decodeURIComponent(m.url.split("body=")[1]!)).toContain("PDF");
  });

  it("Antwort der IT einfügen: Client-ID und Mandant aus der Skriptausgabe", () => {
    const id = "11111111-2222-3333-4444-555555555555";
    const tenant = "99999999-8888-7777-6666-555555555555";
    expect(parseItReply(`Client-ID: ${id}   Mandant: ${tenant}`)).toEqual({ clientId: id, tenant });
    expect(parseItReply(` ${id} `)).toEqual({ clientId: id });
    expect(parseItReply("1234")).toEqual({ clientId: "1234" });
  });
});

describe("Benachrichtigungen", () => {
  const withNotify = (s: State) => produce(s, (d) => void (d.personalSetup![d.me] = { ...d.personalSetup![d.me]!, notify: { mail: true, tasks: true, shared: true } }));

  it("meldet neue Mail, neue Zuweisung – nichts ohne Einstellung", () => {
    const prev = withNotify(seed());
    const own = prev.mailboxes.find((m) => m.kind === "personal" && m.ownerId === prev.me)!.id;
    const base = prev.mails.find((m) => m.mailboxId === own)!;
    const task = prev.tasks.find((x) => !x.assigneeIds.includes(prev.me))!;
    const next = produce(prev, (d) => {
      d.mails.push({ ...base, id: "m-neu", folderId: `${own}:inbox`, read: false, isDraft: false, from: { name: "Kundin", email: "kundin@example.org" }, subject: "Anfrage", shared: undefined });
      d.tasks.find((x) => x.id === task.id)!.assigneeIds.push(d.me);
    });
    const events = notifyEvents(prev, next);
    expect(events.map((e) => e.kind).sort()).toEqual(["mail", "tasks"]);
    expect(events.find((e) => e.kind === "mail")!.body).toBe("Anfrage");
    const quiet = produce(next, (d) => void (d.personalSetup![d.me]!.notify = {}));
    expect(notifyEvents(prev, quiet)).toEqual([]);
  });
});

describe("Texte des Onboardings (eigener Katalog)", () => {
  it("Deutsch und Englisch haben dieselben Schlüssel, Platzhalter und Pluralformen", () => {
    const holes = (v: unknown) => [...new Set((typeof v === "string" ? v : Object.values(v as object).join(" ")).match(/\{\w+\}/g) ?? [])].sort();
    const de = onboardingDe as Record<string, unknown>;
    const en = onboardingEn as Record<string, unknown>;
    expect(Object.keys(en).sort()).toEqual(Object.keys(de).sort());
    expect(Object.keys(de).filter((k) => JSON.stringify(holes(de[k])) !== JSON.stringify(holes(en[k])) || typeof de[k] !== typeof en[k])).toEqual([]);
  });
});
