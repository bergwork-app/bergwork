// Gemeinsames für Onboarding, Rundgang und „Vollen Umfang freischalten“: Clips (nachgeladen, nie im Startpfad),
// Stand der Microsoft-Berechtigungen (echte Anmeldung, Mock oder Beispieldaten), Öffnen von Rundgang/Freischalten.

import { useEffect, useRef, useState } from "react";
import type { Mailbox, State } from "../../../domain/types";
import { mailboxAccess } from "../../../domain/onboarding-setup";
import { accessReport, simulatedScopes, type AccessStatus, type AccountKind } from "../../../domain/access";
import { getMode, mutate } from "../../../store/store";
import { openDialog } from "../../../store/ui";
import { graphAuth, graphSync } from "../../../graph/boot";
import { ensureTourRecord } from "../../../domain/firstrun";
import { currentLang, t } from "../../../i18n";
// Texte des Onboardings (eigener, nachgeladener Katalog)
import "../../../i18n/onboarding";

// ---------------------------------------------------------------- Clips

const BASE = import.meta.env.BASE_URL ?? "/";
/** Clip eines Rundgang-Kapitels (WebM, `public/tour/<sprache>/<id>.webm`, Standbild `.jpg`) */
export const clipUrl = (id: string, ext: "webm" | "jpg") => `${BASE}tour/${currentLang() === "en" ? "en" : "de"}/${id}.${ext}`;

/** Kurzer, stummer Clip in Schleife; lädt erst, wenn sichtbar; ohne Video bleibt das Standbild */
export function TourMedia({ id, className, label }: { id: string; className?: string; label: string }) {
  const ref = useRef<HTMLVideoElement>(null);
  const [failed, setFailed] = useState(false);
  const [visible, setVisible] = useState(false);
  useEffect(() => {
    setFailed(false);
    const el = ref.current;
    if (!el || typeof IntersectionObserver === "undefined") return setVisible(true);
    const io = new IntersectionObserver((entries) => entries.some((e) => e.isIntersecting) && setVisible(true));
    io.observe(el);
    return () => io.disconnect();
  }, [id]);
  useEffect(() => {
    const el = ref.current;
    if (!el || !visible) return;
    el.load();
    // still: Einrichtung: ohne Antwort keine Vorschläge bzw. kein Fund – die Auswahl bleibt bedienbar, der Abgleich prüft erneut
    void el.play().catch(() => undefined);
  }, [id, visible]);
  return (
    <div className={`fr-media${className ? ` ${className}` : ""}`}>
      {failed ? (
        <img src={clipUrl(id, "jpg")} alt={label} />
      ) : (
        <video ref={ref} key={id} muted loop playsInline autoPlay preload="none" poster={clipUrl(id, "jpg")} aria-label={label} onError={() => setFailed(true)}>
          {visible && <source src={clipUrl(id, "webm")} type="video/webm" onError={() => setFailed(true)} />}
        </video>
      )}
    </div>
  );
}

// ---------------------------------------------------------------- Berechtigungen

/** Mandant aller persönlichen Microsoft-Konten (wie graph/capabilities.ts – nicht importiert, sonst eigener Chunk) */
const MSA_TENANT = "9188040d-6c67-4c5b-b112-36a304b66dad";

export interface AccessContext {
  kind: AccountKind;
  /** graph = echte Anmeldung (bzw. Mock-Graph), sim = Beispieldaten, local = lokal ohne Microsoft */
  mode: "graph" | "sim" | "local";
  report: AccessStatus[];
  tenant?: string;
  /** erteilte Rechte (Mock/echt) bzw. simulierte */
  scopes: readonly string[];
}

export function accessContext(s: State): AccessContext {
  const account = graphSync()?.status().account;
  if (account) {
    const kind: AccountKind = account.tenantId === MSA_TENANT ? "personal" : "work";
    return { kind, mode: "graph", report: accessReport(s, account.scopes, kind), tenant: account.tenantId, scopes: account.scopes };
  }
  if (getMode() === "real") return { kind: "none", mode: "local", report: accessReport(s, [], "none"), scopes: [] };
  const sim = simulatedScopes(s, false);
  return { kind: "work", mode: "sim", report: accessReport(s, sim, "work"), scopes: sim };
}

/** Konfiguration der Anmeldung (Client-ID, Mandant, Anmeldedienst) – leer ohne Microsoft-Anbindung */
export async function authConfig(): Promise<{ clientId: string; tenantId: string; authorityHost?: string } | null> {
  const auth = graphAuth();
  if (!auth) return null;
  // still: Einrichtung: ohne Antwort keine Vorschläge bzw. kein Fund – die Auswahl bleibt bedienbar, der Abgleich prüft erneut
  return auth.getConfig().catch(() => null);
}

/**
 * Aktuell erteilte Berechtigungen holen (nach der Freigabe durch die IT) – still über das gespeicherte Refresh-Token,
 * ohne Browser. Bis 0.1.8 stand hier eine neue Anmeldung; ohne Ab-/Anmelden kam eine spätere Freigabe nie an.
 */
export async function recheckAccess(): Promise<void> {
  const sync = graphSync();
  if (!sync) return;
  await sync.refreshAccess();
}

// ---------------------------------------------------------------- Öffnen

export function openTour(chapter?: string) {
  mutate(t("tour.title"), (d) => ensureTourRecord(d), { undoable: false });
  openDialog({ type: "tour", chapter });
}

export function openFullAccess() {
  openDialog({ type: "full-access" });
}

/** Wer hat Vollzugriff aufs Firmenpostfach – im echten Betrieb nur, was der eigene Abgleich belegt (Audit Personen P2-9) */
export function accessText(s: State, box: Mailbox): string {
  const { people, othersUnknown } = mailboxAccess(s, box);
  if (!othersUnknown) return people.map((p) => p.name).join(", ") || t("access.nobody");
  return `${people.length ? t("access.mailboxReadByYou") : t("access.mailboxNotRead")} · ${t("access.mailboxOthersUnknown")}`;
}
