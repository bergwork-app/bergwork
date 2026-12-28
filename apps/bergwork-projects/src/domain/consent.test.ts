// Anmeldung mit der eingebauten Client-ID in Firmen mit Microsofts Standard-Zustimmungsrichtlinie: Fehler erkennen,
// Mandant für den Link, Anleitung für die IT nur mit dem Zustimmungslink (ohne Registrierung), Mail innerhalb der Grenze.
import { afterEach, describe, expect, it, vi } from "vitest";
import { CONSENT_CHECK_MS, consentProblem, consentRequest, consentTenant, linkTenant, rememberConsentRequest, signInCancelled, watchConsent } from "./consent";
import { ACCESS, adminConsentUrl } from "./access";
import { MAILTO_MAX, buildItGuide, itGuideText, itMailto } from "./it-guide";
import { setLangPref } from "../i18n";

const CLIENT = "2dfbee8d-69e4-42d8-8d73-f3a5b8e0fdb3";
const at = new Date("2026-11-18T09:00:00Z");

describe("Zustimmung fehlt – Erkennung", () => {
  it("liest die Präfixe der Rust-Anmeldung (oauth.rs AuthError)", () => {
    expect(consentProblem("consent_declined: access_denied: AADSTS65004: User declined to consent to access the app.")).toBe("declined");
    expect(consentProblem("admin_consent_required: access_denied: AADSTS90094: The grant requires admin permission.")).toBe("admin");
    expect(consentProblem(new Error("admin_consent_required: invalid_grant: AADSTS65001"))).toBe("admin");
  });
  it("erkennt die Codes auch ohne Präfix, sonst nichts", () => {
    expect(consentProblem("access_denied: AADSTS90095: Admin consent is required")).toBe("admin");
    expect(consentProblem("access_denied: AADSTS65004: declined")).toBe("declined");
    expect(consentProblem("cancelled: Zeit abgelaufen")).toBeNull();
    expect(consentProblem("interaction_required: AADSTS700082 expired")).toBeNull();
    expect(consentProblem(undefined)).toBeNull();
    expect(signInCancelled("cancelled: Browser geschlossen")).toBe(true);
    expect(signInCancelled("consent_declined: AADSTS65004")).toBe(false);
  });
});

describe("echte Microsoft-Antworten (18.11.2026)", () => {
  it("Rückkehr von „Administratorgenehmigung erforderlich“ ohne Beschreibung → Weg über die IT, nicht „abgebrochen“", () => {
    // Redirect ?error=access_denied&error_subcode=cancel – so liefert ihn src-tauri/src/auth (Stufe 1 gesperrt)
    const e = "consent_declined: access_denied: error_subcode=cancel";
    expect(consentProblem(e)).toBe("declined");
    expect(signInCancelled(e)).toBe(false);
  });
  it("stille Stufe 2 mit invalid_grant/AADSTS65001 → Freigabe fehlt, Konto bekannt", () => {
    const e = "admin_consent_required: Freigabe fehlt für alex@firma.example (Mandant 11111111-2222-4333-8444-555555555555) – admin_consent_required: invalid_grant: AADSTS65001: The user or administrator has not consented to use the application with ID '2dfbee8d-69e4-42d8-8d73-f3a5b8e0fdb3' named 'berg:work Projects'.";
    expect(consentProblem(e)).toBe("admin");
  });
  it("Nebenweg selbst zustimmen abgelehnt → Microsoft verlangt die IT", () => {
    expect(consentProblem("admin_consent_required: Microsoft verlangt die Freigabe durch die IT – consent_declined: access_denied: error_subcode=cancel")).toBe("admin");
  });
  it("persönliches Konto lehnt selbst ab → nur abgebrochen", () => {
    expect(consentProblem("cancelled: access_denied: error_subcode=cancel")).toBeNull();
    expect(signInCancelled("cancelled: access_denied: error_subcode=cancel")).toBe(true);
  });
  it("Mandant im Link: exakt aus der Anmeldung vor aufgelöst vor Domain", () => {
    const tid = "11111111-2222-4333-8444-555555555555";
    expect(linkTenant(tid, null, "anna@kerbler-partner.example")).toBe(tid);
    expect(linkTenant(null, tid, "anna@kerbler-partner.example")).toBe(tid);
    expect(linkTenant(null, null, "anna@kerbler-partner.example")).toBe("kerbler-partner.example");
    expect(linkTenant(undefined, null, "")).toBe("organizations");
  });
});

describe("stille Prüfung auf der IT-Seite", () => {
  afterEach(() => {
    vi.useRealTimers();
  });
  const focusTarget = () => {
    const fns = new Set<() => void>();
    return { addEventListener: (_: "focus", fn: () => void) => void fns.add(fn), removeEventListener: (_: "focus", fn: () => void) => void fns.delete(fn), fire: () => fns.forEach((f) => f()), size: () => fns.size };
  };

  it("prüft alle 2 Minuten und beim Fokus, wird grün, sobald die IT freigegeben hat, und hört dann auf", async () => {
    vi.useFakeTimers();
    let approved = false;
    const check = vi.fn(async () => approved);
    const onGranted = vi.fn();
    const checked: boolean[] = [];
    const target = focusTarget();
    const w = watchConsent({ check, onGranted, onChecked: (_, g) => checked.push(g), target });
    expect(CONSENT_CHECK_MS).toBe(120_000);
    await vi.advanceTimersByTimeAsync(CONSENT_CHECK_MS);
    expect(check).toHaveBeenCalledTimes(1);
    target.fire();
    await vi.advanceTimersByTimeAsync(0);
    expect(check).toHaveBeenCalledTimes(2);
    expect(onGranted).not.toHaveBeenCalled();
    // IT öffnet den Link
    approved = true;
    await vi.advanceTimersByTimeAsync(CONSENT_CHECK_MS);
    expect(onGranted).toHaveBeenCalledTimes(1);
    expect(checked).toEqual([false, false, true]);
    // danach keine Prüfungen mehr, Fokus-Lauscher entfernt
    await vi.advanceTimersByTimeAsync(CONSENT_CHECK_MS * 3);
    target.fire();
    expect(check).toHaveBeenCalledTimes(3);
    expect(target.size()).toBe(0);
    expect(await w.checkNow()).toBe(false);
  });

  it("nie zwei Prüfungen gleichzeitig, Fehler (offline) zählen als „noch nicht“", async () => {
    let resolve: (v: boolean) => void = () => undefined;
    const check = vi.fn(() => new Promise<boolean>((r) => (resolve = r)));
    const w = watchConsent({ check, onGranted: () => undefined, target: null });
    const a = w.checkNow();
    const b = w.checkNow();
    expect(check).toHaveBeenCalledTimes(1);
    resolve(false);
    expect(await a).toBe(false);
    expect(await b).toBe(false);
    const failing = watchConsent({ check: () => Promise.reject(new Error("offline")), onGranted: () => undefined });
    expect(await failing.checkNow()).toBe(false);
    w.stop();
    failing.stop();
  });
});

describe("Mandant für den Zustimmungslink", () => {
  it("Firmendomain aus der Adresse, freie Anbieter und Leeres → organizations", () => {
    expect(consentTenant("anna@kerbler-partner.example")).toBe("kerbler-partner.example");
    expect(consentTenant("  Anna@Kendall-Partners.CO.UK ")).toBe("kendall-partners.co.uk");
    expect(consentTenant("alex@outlook.com")).toBe("organizations");
    expect(consentTenant("alex@hotmail.de")).toBe("organizations");
    expect(consentTenant("alex@gmail.com")).toBe("organizations");
    expect(consentTenant("")).toBe("organizations");
    expect(consentTenant("kein-mail")).toBe("organizations");
  });
  it("Link: v2.0-adminconsent mit .default und registrierter Umleitung", () => {
    const url = adminConsentUrl({ clientId: CLIENT, tenant: consentTenant("anna@kerbler-partner.example") });
    expect(url).toBe(`https://login.microsoftonline.com/kerbler-partner.example/v2.0/adminconsent?client_id=${CLIENT}&scope=https%3A%2F%2Fgraph.microsoft.com%2F.default&redirect_uri=https%3A%2F%2Fbergwork.app%2Ffreigabe`);
    expect(adminConsentUrl({ clientId: CLIENT, tenant: "common" })).toContain("/organizations/v2.0/adminconsent?");
  });
});

describe("Anleitung für die IT: nur Zustimmung", () => {
  afterEach(async () => {
    await setLangPref("de");
  });
  const url = adminConsentUrl({ clientId: CLIENT, tenant: "kerbler-partner.example" });

  it("ohne Registrierungsabschnitt und Skript, mit Link und allen Berechtigungen", () => {
    const g = buildItGuide(null, { clientId: CLIENT, consentUrl: url, missing: ACCESS, consentOnly: true, now: at });
    expect(g.register).toBe(false);
    // Zustimmung, dazu Datenweg/Herausgeber/Widerruf (Vertrauen ohne Publisher-Verifizierung)
    expect(g.sections.map((x) => x.title)).toEqual(["Administratorzustimmung erteilen", "Datenweg, Herausgeber, Widerruf"]);
    expect(itGuideText(g)).toContain("Kein berg:work-Server");
    expect(itGuideText(g)).toContain("info@bergwork.app");
    expect(g.sections[0]!.link).toBe(url);
    expect(g.sections.some((sec) => sec.code)).toBe(false);
    const text = itGuideText(g);
    expect(text).not.toMatch(/Connect-MgGraph|New-MgApplication|App registrieren|Client-ID und Mandant/);
    // kein Umweg über die Unternehmensanwendung (gibt es vor der ersten Zustimmung im Mandanten noch nicht)
    expect(text).not.toContain("Unternehmensanwendungen");
    expect(text).toContain("Zustimmungsrichtlinie");
    expect(text).not.toMatch(/\{[a-z]+\}|undefined/);
    for (const scope of ["Mail.ReadWrite", "Calendars.ReadWrite", "Files.ReadWrite.All", "Sites.Read.All", "ChannelMessage.Read.All", "TeamMember.ReadWrite.All", "Channel.Delete.All", "Sites.Manage.All"]) expect(g.scopes.map((x) => x.scope)).toContain(scope);
    // je Recht ein eigener Satz (welcher Knopf es nutzt), nicht nur der Gruppenname
    expect(new Set(g.scopes.map((x) => x.why)).size).toBe(g.scopes.length);
    expect(g.subject).toContain("berg:work Projects");
    expect(g.fileName).toBe("Bergwork Freigabe für die IT.pdf");
  });

  it("Mail an die IT: Link steht im Text, innerhalb der mailto-Grenze", () => {
    const g = buildItGuide(null, { clientId: CLIENT, consentUrl: url, missing: ACCESS, consentOnly: true, now: at });
    const m = itMailto(g, "it@kerbler-partner.example");
    expect(m.url.length).toBeLessThanOrEqual(MAILTO_MAX);
    const body = decodeURIComponent(m.url.split("body=")[1]!);
    expect(body).toContain(url);
    expect(body).not.toMatch(/PowerShell|Client-ID und Mandant/);
  });

  it("ohne Link bzw. ohne Client-ID bleibt es die volle Einrichtung", () => {
    expect(buildItGuide(null, { missing: ACCESS, consentOnly: true, now: at }).register).toBe(true);
    expect(buildItGuide(null, { clientId: CLIENT, missing: ACCESS, consentOnly: true, now: at }).title).not.toContain("Administratorzustimmung");
  });

  it("englisch", async () => {
    await setLangPref("en");
    const g = buildItGuide(null, { clientId: CLIENT, consentUrl: url, missing: ACCESS, consentOnly: true, now: at });
    expect(g.title).toBe("Approve berg:work Projects (admin consent)");
    expect(itGuideText(g)).toContain("consent policy");
    expect(decodeURIComponent(itMailto(g, "it@kendall.co.uk").url)).toContain(url);
  });
});

describe("gemerkte Anfrage an die IT", () => {
  it("überlebt einen Neustart (localStorage) und wird nach der Anmeldung gelöscht", () => {
    const store = new Map<string, string>();
    const ls = { getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => void store.set(k, v), removeItem: (k: string) => void store.delete(k) };
    const prev = (globalThis as { localStorage?: unknown }).localStorage;
    (globalThis as { localStorage?: unknown }).localStorage = ls;
    try {
      expect(consentRequest()).toBeNull();
      rememberConsentRequest({ to: "it@firma.de", email: "anna@firma.de", at: at.toISOString() });
      expect(consentRequest()).toEqual({ to: "it@firma.de", email: "anna@firma.de", at: at.toISOString() });
      rememberConsentRequest(null);
      expect(consentRequest()).toBeNull();
    } finally {
      (globalThis as { localStorage?: unknown }).localStorage = prev;
    }
  });
});

describe("IT-Anleitung: Hinweis nach dem Zustimmen passt zum Rücksprung (0.1.17)", () => {
  it("berg:work-Registrierung → Freigabe-Seite, eigene Registrierung → localhost", async () => {
    const { buildItGuide: build, itGuideText: text } = await import("./it-guide");
    const { adminConsentUrl: link, BERGWORK_CLIENT_ID: ID } = await import("./access");
    const ours = text(build(null, { clientId: ID, consentUrl: link({ clientId: ID, tenant: "contoso.example" }), missing: [] }));
    expect(ours).toContain("„Freigabe erteilt“");
    expect(ours).not.toContain("localhost");
    const own = "11111111-2222-3333-4444-555555555555";
    const theirs = text(build(null, { clientId: own, consentUrl: link({ clientId: own, tenant: "contoso.example" }), missing: [] }));
    expect(theirs).toContain("localhost nicht erreichbar");
  });
});

