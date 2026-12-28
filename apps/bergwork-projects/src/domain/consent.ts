// Anmeldung scheitert an der Zustimmung. Die Anmeldung ist zweistufig (src-tauri/src/auth/mod.rs `Auth::login`):
// Stufe 1 im Browser nur Konto und Mandant, Stufe 2 still alle Graph-Berechtigungen. Fehlt die Freigabe der IT, weiß das
// die App selbst (`admin_consent_required: … AADSTS65001`) und kennt Konto und Mandanten (wartende Anmeldung) → IT-Seite
// mit dem Link für genau diesen Mandanten, stille Prüfung bis zur Freigabe ([`watchConsent`]). Lässt die Firma nicht
// einmal Stufe 1 zu (unverifizierte App), kommt Microsoft mit `access_denied&error_subcode=cancel` ohne Beschreibung
// zurück (`consent_declined: …`) → dieselbe Seite mit Adressfeld und „Nur abgebrochen? Erneut anmelden“.
// docs/GRAPH.md §2a, docs/onboarding/ONBOARDING.md.

/** admin = Microsoft verlangt eine Administratorzustimmung; declined = Zustimmung nicht erteilt (selbst abgelehnt oder
 *  von „Genehmigung erforderlich“ ohne Zustimmung zurückgekehrt – in Firmen der häufigste Fall) */
export type ConsentProblem = "admin" | "declined";

/** Fehler der Anmeldung (Tauri-Befehl `graph_auth_login` liefert einen Text) → Zustimmungsproblem oder null */
export function consentProblem(error: unknown): ConsentProblem | null {
  const text = error instanceof Error ? error.message : String(error ?? "");
  if (text.startsWith("admin_consent_required:")) return "admin";
  if (text.startsWith("consent_declined:")) return "declined";
  // Rückfall, falls ein Fehler ohne Präfix durchkommt (z. B. aus einer älteren Rust-Schicht)
  if (/AADSTS(65001|90094|90095)\b/.test(text)) return "admin";
  if (/AADSTS65004\b/.test(text)) return "declined";
  return null;
}

/** Mandant für den Zustimmungslink: aus der wartenden Anmeldung (exakt), sonst aufgelöst aus der Adresse, sonst Domain */
export function linkTenant(pendingTenant: string | null | undefined, resolved: string | null | undefined, email: string | undefined): string {
  return pendingTenant || resolved || consentTenant(email);
}

/** Stille Prüfung, solange die IT-Seite offen ist: alle 2 Minuten und wenn das Fenster wieder den Fokus bekommt */
export const CONSENT_CHECK_MS = 120_000;

export interface ConsentWatch {
  /** sofort prüfen (Knopf „Jetzt prüfen“); true = Freigabe ist da */
  checkNow(): Promise<boolean>;
  stop(): void;
}

interface FocusTarget {
  addEventListener(type: "focus", fn: () => void): void;
  removeEventListener(type: "focus", fn: () => void): void;
}

export function watchConsent(opts: { check: () => Promise<boolean>; onGranted: () => void; onChecked?: (at: Date, granted: boolean) => void; intervalMs?: number; target?: FocusTarget | null }): ConsentWatch {
  let stopped = false;
  let running: Promise<boolean> | null = null;
  const run = (): Promise<boolean> => {
    if (stopped) return Promise.resolve(false);
    // nie zwei Prüfungen gleichzeitig (Fokus und Takt fallen zusammen)
    running ??= opts
      .check()
      // still: Prüfung offen gilt als „nicht zugestimmt“; die Einrichtung zeigt den Weg
      .catch(() => false)
      .then((granted) => {
        running = null;
        if (stopped) return false;
        opts.onChecked?.(new Date(), granted);
        if (granted) {
          stop();
          opts.onGranted();
        }
        return granted;
      });
    return running;
  };
  const onFocus = () => void run();
  const timer = setInterval(onFocus, opts.intervalMs ?? CONSENT_CHECK_MS);
  opts.target?.addEventListener("focus", onFocus);
  const stop = () => {
    stopped = true;
    clearInterval(timer);
    opts.target?.removeEventListener("focus", onFocus);
  };
  return { checkNow: run, stop };
}

/** Abgebrochen (Browser geschlossen, Zeit abgelaufen) – kein Fehler, den man melden muss */
export const signInCancelled = (error: unknown) => String(error instanceof Error ? error.message : error ?? "").startsWith("cancelled:");

/** Mail-Domains persönlicher Microsoft-Konten und großer freier Anbieter: kein Firmenmandant */
const PERSONAL_DOMAINS = /^(outlook|hotmail|live|msn|passport|windowslive|gmail|googlemail|icloud|me|yahoo|gmx|web|t-online|aol|proton|protonmail)\.[a-z.]+$/i;

/**
 * Mandant für den Zustimmungslink: die Domain der Firmenadresse (Microsoft löst eine verifizierte Domain zum Mandanten
 * auf); ohne Adresse bzw. bei freien Anbietern `organizations` – dann stimmt der Administrator für seinen eigenen
 * Mandanten zu (https://learn.microsoft.com/en-us/entra/identity-platform/v2-admin-consent).
 */
export function consentTenant(email: string | undefined): string {
  const m = /^[^@\s]+@([a-z0-9-]+(\.[a-z0-9-]+)+)$/i.exec((email ?? "").trim());
  if (!m) return "organizations";
  const domain = m[1]!.toLowerCase();
  return PERSONAL_DOMAINS.test(domain) ? "organizations" : domain;
}

// ---------------------------------------------------------------- gemerkte Anfrage (je Gerät, vor der Anmeldung)

export interface ConsentRequest {
  /** Adresse der IT (leer: nur PDF gespeichert bzw. Link kopiert) */
  to: string;
  /** eigene Firmenadresse (für den Mandanten im Link) */
  email: string;
  at: string;
}

const KEY = "bergwork-projects:consent-request";

export function consentRequest(): ConsentRequest | null {
  try {
    const v = JSON.parse(localStorage.getItem(KEY) ?? "null") as Partial<ConsentRequest> | null;
    return v && typeof v.at === "string" ? { to: String(v.to ?? ""), email: String(v.email ?? ""), at: v.at } : null;
  } catch {
    return null;
  }
}

export function rememberConsentRequest(r: ConsentRequest | null) {
  try {
    if (r) localStorage.setItem(KEY, JSON.stringify(r));
    else localStorage.removeItem(KEY);
  } catch {
    // ohne Speicher erscheint der Hinweis beim nächsten Start nicht – Anmelden zeigt ihn wieder
  }
}
