// „Neu prüfen“ (Rückmeldung 24.11.2026: fehlt eine Freigabe, prüft ein Knopf sie noch einmal und zeigt das Ergebnis): prüft sofort live über die gemeinsame Prüfstelle (graph/ms-pruefen.ts), zeigt solange
// „wird geprüft …“ und danach „jetzt freigegeben ✓“ oder den Grund, den Microsoft meldet. Dazu das gedrosselte
// Nachprüfen fälliger Fehlschläge beim Öffnen einer betroffenen Ansicht. Ohne Oberfläche (Knopf: NeuPruefen.tsx).

import { useSyncExternalStore } from "react";
import type { State } from "../../domain/types";
import { faellig, msArgOf, msArtOf, msGrund, msPruefung, type MsPruefung } from "../../domain/ms-pruefung";
import { applyExternal, getMode, getState } from "../../store/store";
import { toast } from "../../store/ui";
import { t } from "../../i18n";
import "../../i18n/voraussetzungen";

/** Laufende bzw. gerade beendete Prüfung je Kennung (nur diese Sitzung) */
type Lauf = { state: "busy" } | { state: "done"; r: MsPruefung; at: number };
const laeufe = new Map<string, Lauf>();
const listeners = new Set<() => void>();
let version = 0;
const emit = () => {
  version += 1;
  for (const l of listeners) l();
};

/** Stand von „Neu prüfen“ für diese Kennung (Komponente zeichnet neu, sobald er sich ändert) */
export function useLauf(id: string): Lauf | undefined {
  useSyncExternalStore(
    (l) => (listeners.add(l), () => void listeners.delete(l)),
    () => version,
  );
  return laeufe.get(id);
}

async function host() {
  const [{ graphSync }, { pruefe }] = await Promise.all([import("../../graph/boot"), import("../../graph/ms-pruefen")]);
  const sync = graphSync();
  const account = sync?.status().account;
  if (!sync || !account) return null;
  const ohneLizenz = () => {
    const caps = sync.status().capabilities;
    const scopes = (sync.status().account?.scopes ?? []).map((x) => x.toLowerCase());
    // i18n-ignore-start (Dienstnamen)
    return [...(caps && !caps.mail && scopes.includes("mail.readwrite") ? ["Exchange"] : []), ...(caps && !caps.teams && scopes.includes("team.readbasic.all") ? ["Teams"] : [])];
    // i18n-ignore-end
  };
  return {
    pruefe,
    h: {
      t: sync.transport,
      getState,
      apply: (fn: (d: State) => void) => applyExternal(fn),
      account: () => sync.status().account,
      refreshAccess: () => sync.refreshAccess(),
      ohneLizenz,
      syncNow: () => void sync.syncNow().catch(() => undefined),
      resumeArea: (name: string) => sync.resumeArea?.(name),
    },
  };
}

/** Name zur Kennung (Kalender: Kollege; Postfach: Adresse; Team: Teamname) */
function nameOf(s: State, id: string): string {
  const arg = msArgOf(id);
  const art = msArtOf(id);
  if (art === "kalender") return s.people.find((p) => p.email?.toLowerCase() === arg)?.name.split(" ")[0] || arg || "";
  if (art === "firmenteam") return s.company.teamName || "";
  return arg ?? "";
}

/** Grund kurz („nur Frei/Gebucht freigegeben“); null = ok */
export function grundKurz(id: string, r: MsPruefung | undefined): string | null {
  const g = r ? msGrund(msArtOf(id), r) : null;
  return g ? t(`ms.grund.${g}` as "ms.grund.unbekannt") : null;
}

/** Was Microsoft meldet, als ganzer Satz mit Microsoft-Code (Ergebnis von „Neu prüfen“, Tooltip) */
export function msMeldung(id: string, r: MsPruefung | undefined, s: State = getState()): string | null {
  if (!r || r.ok) return null;
  const g = msGrund(msArtOf(id), r);
  if (!g) return null;
  const name = nameOf(s, id);
  const text =
    g === "nurFreiGebucht" || g === "nurTitel" || g === "nichtFreigegeben" || g === "keinVollzugriff" || g === "keinMitglied" || g === "berechtigung" || g === "anmeldung"
      ? // i18n-ignore (Schlüssel)
        t(`ms.meldung.${g}` as "ms.meldung.nurTitel", { name })
      : t("ms.meldung.allgemein", { grund: t(`ms.grund.${g}` as "ms.grund.unbekannt") });
  const code = r.code && !["scope", "admin", "lizenz", "notMember"].includes(r.code) ? r.code : r.status ? `HTTP ${r.status}` : "";
  return code ? t("ms.meldung.code", { text, code }) : text;
}

/**
 * Sofort live prüfen. Zeigt am Knopf „wird geprüft …“ und danach das Ergebnis; mit `laut` zusätzlich als Toast (aus
 * einem Hinweis-Menü, das sich beim Klick schließt). Beispieldaten: nichts zu prüfen, gilt als erfüllt.
 */
export async function neuPruefen(ids: string[], options: { laut?: boolean } = {}): Promise<MsPruefung[]> {
  for (const id of ids) laeufe.set(id, { state: "busy" });
  emit();
  if (options.laut) toast(t("ms.checking"));
  const ctx = getMode() === "real" ? await host().catch(() => null) : null;
  const out: MsPruefung[] = [];
  for (const id of ids) {
    const at = new Date().toISOString();
    const r: MsPruefung = ctx ? await ctx.pruefe(ctx.h, id).catch(() => ({ ok: false, at, status: 0, temp: true })) : { ok: true, at };
    out.push(r);
    laeufe.set(id, { state: "done", r, at: Date.now() });
    emit();
  }
  if (options.laut) {
    const bad = ids.map((id, i) => msMeldung(id, out[i])).filter(Boolean);
    toast(bad.length ? bad.join(" ") : t("ms.nowOk"));
  }
  return out;
}

/** Fällige Fehlschläge still nachprüfen (beim Öffnen der Ansicht; je Kennung höchstens einmal je Minute) */
export async function nachpruefen(ids: string[], now = Date.now()): Promise<void> {
  if (getMode() !== "real" || !ids.length) return;
  const s = getState();
  const due = ids.filter((id) => faellig(msPruefung(s, id), now));
  if (!due.length) return;
  const ctx = await host().catch(() => null);
  if (!ctx) return;
  const { gedrosselt } = await import("../../graph/ms-pruefen");
  for (const id of due) if (!gedrosselt(id, now)) await ctx.pruefe(ctx.h, id).catch(() => undefined);
}
