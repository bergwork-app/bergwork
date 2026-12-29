// Gemeinsame Typen der Microsoft-Graph-Anbindung. Die ganze Graph-Logik läuft in TypeScript mit `fetch`
// (Desktop, Mobil, Tests gleich); nur die Anmeldung liegt in Rust (src-tauri/src/auth) bzw. im Mock.

export type GraphMethod = "GET" | "POST" | "PATCH" | "PUT" | "DELETE";

export interface GraphRequest {
  method: GraphMethod;
  /** relativ zur Graph-Basis (`/me/messages`) oder eine `@odata.nextLink`/`deltaLink`-Adresse derselben Basis */
  path: string;
  /** JSON-Körper */
  body?: unknown;
  /** Text-Körper (OneNote-Seiten als HTML, Textdateien) */
  bodyText?: string;
  /** Binärer Körper (Datei-Upload) als Base64 */
  bodyBase64?: string;
  contentType?: string;
  headers?: Record<string, string>;
  /** Antwort als Base64 statt JSON/Text (Datei- und Anhanginhalte) */
  responseType?: "json" | "text" | "base64";
  /** Fortschritt beim Empfangen (nur `base64`): Bytes bisher, gesamt laut `content-length` (falls bekannt) */
  onProgress?: (loaded: number, total?: number) => void;
  /**
   * Lesen im Abgleich: bei Drosselung (429/503) höchstens so lange warten; länger → Antwort gleich zurück (der Abgleich
   * lässt den Teil aus, der nächste holt ihn nach), und solange der Dienst gesperrt ist, geht die Anfrage nicht raus
   * (graph/throttle.ts). Fehlt = wie bisher nach Retry-After wiederholen.
   */
  maxWaitMs?: number;
  /** Zeitlimit dieser Anfrage (ms) statt des allgemeinen – z. B. Datei-Upload nach Größe (langsame Leitung, #308) */
  timeoutMs?: number;
  /**
   * Nie selbst wiederholen (`POST …/send`, Rückmeldung 27.11.2026): eine Antwort wie 502/503/504 kann von der Schicht
   * davor kommen, nachdem Exchange schon gesendet hat. Ausnahme nur 429 mit Retry-After (Graph hat nachweislich nicht
   * ausgeführt) und 401 (Token erneuern, abgewiesen vor der Ausführung) – alles andere geht an den Aufrufer
   */
  once?: boolean;
  /**
   * Was jemand gerade tut und worauf er wartet (#323: Originale beim Hinausziehen, solange die Maus gedrückt ist): an der
   * Outlook-Ampel vor den Anfragen des Abgleichs (graph/mailbox-gate.ts)
   */
  vorrang?: boolean;
  /** Auslöser für den Anfrage-Rekorder (graph/anfragen.ts, #348): Automation-ID, sonst Abgleich/Ansicht */
  quelle?: string;
}

export interface GraphResponse<T = any> {
  /** 0 = Netzwerkfehler (eine Änderung ist evtl. trotzdem angekommen) */
  status: number;
  headers: Record<string, string>;
  body: T;
  /**
   * Die Anfrage ging nie raus (kein Token, Dienst gedrosselt und nicht gewartet): Ausgang klar, nichts ausgeführt –
   * auch bei Status 0 kein „vielleicht angekommen“ (graph/exec.ts `classify`)
   */
  notSent?: boolean;
  /** Der HTTP-Transport hat Hülle und Teilantworten bereits je Dienst und Postfach erfasst. */
  batchRecorded?: boolean;
}

/** Transport zu Graph (http.ts; in Tests auch direkt gegen den Mock) */
export interface GraphTransport {
  request<T = any>(req: GraphRequest): Promise<GraphResponse<T>>;
  /**
   * Stück einer Upload-Sitzung (`uploadUrl` aus createUploadSession, vorab berechtigt): absolute Adresse, auch
   * außerhalb von Graph (outlook.office.com) – daher ausdrücklich OHNE Token. Fehlt = keine großen Anhänge.
   */
  uploadChunk?(url: string, bytes: Uint8Array, headers: Record<string, string>, opts?: { timeoutMs?: number; /** eigene Wiederholungen (Standard 2); `sendChunks` wiederholt selbst und setzt 0 */ retries?: number }): Promise<GraphResponse>;
  /** Stand der Upload-Sitzung (GET an die uploadUrl, ohne Token): nur 200 mit `nextExpectedRanges` ist ein Stand (#309) */
  uploadStatus?(url: string): Promise<GraphResponse>;
  /** Lesen im Abgleich (graph/pull.ts `readingTransport`): Drosselung höchstens so lange abwarten, sonst auslassen */
  maxWaitMs?: number;
}

export interface GraphAccountInfo {
  name: string;
  email: string;
  tenantId: string;
  /** Objekt-ID des Benutzers in Entra */
  userId: string;
  /** erteilte Berechtigungen (ohne Admin-Zustimmung fehlen z. B. Kanalnachrichten) */
  scopes: string[];
  /** Verzeichnisrollen (Vorlagen-IDs) aus dem `wids`-Claim; fehlt = unbekannt (App-Manifest gibt ihn nicht aus) */
  directoryRoles?: string[];
}

/** Einstellbare Anmeldedaten (Unternehmenseinrichtung); Client-ID ist kein Geheimnis */
export interface GraphAuthConfig {
  clientId: string;
  /** GUID, Domain (firma.onmicrosoft.com) oder „organizations“ */
  tenantId: string;
  authorityHost: string;
  graphBaseUrl: string;
  /** Fester Loopback-Port (leer = beliebiger freier Port) */
  redirectPort?: number;
}

/**
 * Anmeldung – austauschbar: Tauri (Rust, System-Browser + Loopback bzw. Deep-Link mobil),
 * Mock (Web-Vorschau/Tests). Siehe auth.ts.
 */
export interface GraphAuthProvider {
  kind: "tauri" | "mock";
  getConfig(): Promise<GraphAuthConfig>;
  setConfig(patch: Partial<GraphAuthConfig>): Promise<GraphAuthConfig>;
  /** `hint`: Adresse für die Anmeldeseite (z. B. erneut als dasselbe Konto nach MFA-Abfrage) */
  login(hint?: string): Promise<GraphAccountInfo>;
  logout(): Promise<void>;
  account(): Promise<GraphAccountInfo | null>;
  /** Zugriffstoken für Graph; `forceRefresh` nach 401 */
  token(forceRefresh?: boolean): Promise<string>;
  /** Adresse der Admin-Zustimmung (zum Kopieren/Weiterschicken an den Admin) */
  adminConsentUrl(tenant?: string): Promise<string>;
  /** Admin-Zustimmung im Browser einholen und auf die Antwort warten */
  adminConsent(tenant?: string): Promise<{ ok: boolean; error?: string; tenant?: string }>;
  /** Wartende Anmeldung: Stufe 1 (Konto, Mandant) geklappt, Freigabe der IT fehlt (src-tauri/src/auth/mod.rs) */
  pending?(): Promise<GraphAccountInfo | null>;
  /** Still prüfen, ob die Freigabe inzwischen da ist (Refresh-Token, kein Browser): Konto = angemeldet */
  checkConsent?(): Promise<GraphAccountInfo | null>;
  /** Angemeldet: still nachholen, was die IT inzwischen freigegeben hat (kein Browser); sonst wie `checkConsent` */
  refreshScopes?(): Promise<GraphAccountInfo | null>;
  /** Nebenweg „Ich darf selbst zustimmen“: im Browser zustimmen */
  consentSelf?(hint?: string): Promise<GraphAccountInfo>;
  /** Mandanten-ID (GUID) zur Domain einer Firmenadresse, ohne Anmeldung */
  tenantOf?(email: string): Promise<string | null>;
  /** Firmenadresse des Rechners (Windows-Konto, Office) als Vorschlag */
  accountHint?(): Promise<string | null>;
  /** Wartenden Browser-Schritt abbrechen (Tab geschlossen …) */
  cancel?(): Promise<void>;
  /**
   * Kontowechsel entschieden: `keepNew` = mit dem neuen Konto weiter (das vorige wird abgemeldet), sonst ist das vorige
   * wieder angemeldet (Rückgabe; null = dessen Anmeldung ist weg, neu anmelden)
   */
  decideSwitch?(keepNew: boolean): Promise<GraphAccountInfo | null>;
}

/** Kleiner Speicher für Delta-Links und Warteschlange (Standard: localStorage der Webview) */
export interface KeyValueStore {
  get<T = unknown>(key: string): Promise<T | null>;
  set(key: string, value: unknown): Promise<void>;
}
