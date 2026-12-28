// Ansicht „Ablagen“ (#335): aus dem Zustand einer Ablage (schnittstelle.ts) die Lage, die passenden Aktionen und genau
// eine empfohlene Aktion ableiten. Rein, ohne Oberfläche (Tests in modell.test.ts). Die Tabelle Lage → Anzeige → ein
// Klick steht in interne Notiz ablagen-ansicht-335.

import type { AblageZustand, LokalZustand } from "./schnittstelle";

/** Lage einer Ablage aus Sicht des Nutzers, schlechteste zuerst */
export type Lage =
  | "fehltOnline"
  | "ordnerFehlt"
  | "falscherOrt"
  | "anderesKonto"
  | "nichtLesbar"
  | "lokalUngleich"
  | "verknuepft"
  | "gedrosselt"
  | "nurOnline"
  | "ok";

export const LAGEN: Lage[] = ["fehltOnline", "ordnerFehlt", "falscherOrt", "anderesKonto", "nichtLesbar", "lokalUngleich", "verknuepft", "gedrosselt", "nurOnline", "ok"];
const RANG = new Map(LAGEN.map((l, i) => [l, i]));
export const lageRang = (l: Lage) => RANG.get(l) ?? LAGEN.length;

/** Lagen, die oben unter „Zu beheben“ stehen */
export const istProblem = (l: Lage) => l !== "ok" && l !== "nurOnline";

export type AktionId = "einlesen" | "online" | "lokal" | "zuordnen" | "sync" | "browser" | "erneut" | "papierkorb" | "neuAnlegen" | "archivieren";

export interface Umgebung {
  /** Gerät mit lokalen Ablagen (Desktop-App bzw. Desktop-Vorschau); Web und Handy: nur Microsoft 365 */
  lokal: boolean;
}

/** Lokaler Ordner, aus dem Bergwork lesen kann (passt zur Ablage) */
export const lokalLesbar = (z: LokalZustand | undefined) => z === "synced" || z === "chosen" || z === "shortcut";

/** Deutliche Abweichung lokal/online, bei der Bergwork beim aktuellen Leseweg Inhalte fehlen */
function fehltBeimLesen(a: AblageZustand): boolean {
  const v = a.vergleich;
  if (!v?.gross || v.lokal === null) return false;
  return a.liest.weg === "local" ? v.online > v.lokal : v.lokal > v.online;
}

export function lage(a: AblageZustand, env: Umgebung): Lage {
  const lokal = env.lokal ? a.lokal : null;
  // Projektordner fehlt in Microsoft 365 (#353: Anlegen 404 bzw. Frist abgelaufen): Schreiben wartet, auf jedem Gerät
  if (a.m365?.zustand === "missing") return "fehltOnline";
  // Ordner fehlt – auch: früher hier synchronisiert, OneDrive führt ihn nicht mehr (`seit`, #355)
  if (lokal?.zustand === "missing" || (lokal?.zustand === "notSynced" && lokal.seit)) return "ordnerFehlt";
  if (lokal?.zustand === "mismatch") return "falscherOrt";
  if (lokal?.zustand === "otherAccount") return "anderesKonto";
  if (a.m365?.zustand === "blocked") return "nichtLesbar";
  if (env.lokal && fehltBeimLesen(a)) return "lokalUngleich";
  if (lokal?.zustand === "shortcut") return "verknuepft";
  if (a.m365?.zustand === "throttled") return "gedrosselt";
  if (env.lokal && a.m365 && (!lokal || lokal.zustand === "notSynced")) return "nurOnline";
  return "ok";
}

export interface Aktionen {
  lage: Lage;
  /** passende Aktionen in fester Reihenfolge (Knöpfe der Ablage) */
  liste: AktionId[];
  /** genau eine hervorgehobene Aktion bei Problemen; null = nichts zu tun (bzw. es geht von selbst weiter) */
  empfohlen: AktionId | null;
}

export function aktionen(a: AblageZustand, env: Umgebung): Aktionen {
  const l = lage(a, env);
  const lokal = env.lokal ? a.lokal : null;
  const online = a.m365 && a.m365.zustand !== "off" && a.m365.zustand !== "missing";
  // Projektordner in Microsoft 365 gelöscht (#357): genau die drei Auswege, „Wiederherstellen“ zuerst (nichts geht verloren)
  // i18n-ignore (Aktions-IDs, kein Text)
  if (l === "fehltOnline" && a.m365?.geloescht) return { lage: l, liste: ["papierkorb", "neuAnlegen", "archivieren"], empfohlen: "papierkorb" };
  const liste: AktionId[] = [];
  if (a.m365?.zustand === "missing") liste.push("erneut");
  if (online || lokalLesbar(lokal?.zustand) || lokal?.grund) liste.push("einlesen");
  if (env.lokal && online && a.liest.weg === "local" && !a.liest.fix) liste.push("online");
  if (env.lokal && a.liest.weg === "online" && lokalLesbar(lokal?.zustand) && !a.liest.fix) liste.push("lokal");
  if (env.lokal) liste.push("zuordnen");
  if (env.lokal && a.m365 && lokal && (lokal.zustand === "notSynced" || lokal.zustand === "shortcut" || lokal.zustand === "otherAccount" || lokal.zustand === "mismatch")) liste.push("sync");

  const kann = (x: AktionId) => (liste.includes(x) ? x : null);
  let empfohlen: AktionId | null = null;
  switch (l) {
    case "fehltOnline":
      // wartende Aufträge gleich wieder versuchen, Projektordner neu anlegen (Hinweis `projektordner:<id>`)
      empfohlen = "erneut";
      break;
    case "ordnerFehlt":
      // Laufwerk nicht da, kein Zugriff (#398): der Ordner stimmt noch, nach dem Einstecken neu einlesen
      // nicht mehr synchronisiert: wieder synchronisieren; sonst den Ordner zuordnen
      empfohlen = lokal?.grund ? "einlesen" : lokal?.zustand === "notSynced" ? (kann("sync") ?? kann("zuordnen")) : kann("zuordnen");
      break;
    case "falscherOrt":
    case "anderesKonto":
      // Bergwork liest und schreibt sofort am richtigen Ort; Sync-Link bzw. Ordnerwahl bleiben daneben
      empfohlen = kann("online") ?? kann("sync") ?? kann("zuordnen");
      break;
    case "nichtLesbar":
      // lokal lesbar: dorthin umstellen; sonst zeigt Microsoft 365 im Browser, woran es liegt (Rechte, gelöscht)
      empfohlen = (a.liest.weg === "online" ? kann("lokal") : null) ?? "browser";
      break;
    case "lokalUngleich":
      empfohlen = a.liest.weg === "local" ? kann("online") : (kann("lokal") ?? kann("einlesen"));
      break;
    case "verknuepft":
      empfohlen = kann("sync");
      break;
    case "gedrosselt":
      empfohlen = a.liest.weg === "online" ? kann("lokal") : null;
      break;
    default:
      empfohlen = null;
  }
  return { lage: l, liste, empfohlen };
}

/** Projektordner zusammengefasst: Zahl je Lage, Probleme einzeln (schlechteste zuerst, dann nach Name) */
export function zusammenfassen(list: AblageZustand[], env: Umgebung): { anzahl: Map<Lage, number>; probleme: { ablage: AblageZustand; aktionen: Aktionen }[] } {
  const anzahl = new Map<Lage, number>();
  const probleme: { ablage: AblageZustand; aktionen: Aktionen }[] = [];
  for (const a of list) {
    const x = aktionen(a, env);
    anzahl.set(x.lage, (anzahl.get(x.lage) ?? 0) + 1);
    if (istProblem(x.lage)) probleme.push({ ablage: a, aktionen: x });
  }
  probleme.sort((p, q) => lageRang(p.aktionen.lage) - lageRang(q.aktionen.lage) || p.ablage.name.localeCompare(q.ablage.name, "de", { numeric: true }));
  return { anzahl, probleme };
}

const ART_RANG = { main: 0, company: 1, onedrive: 2, project: 3, other: 4 } as const;

/** Liste „Zu beheben“: alle Ablagen mit Problem, schlechteste zuerst, bei Gleichstand Hauptablage vor den anderen */
export function zuBeheben(list: AblageZustand[], env: Umgebung): { ablage: AblageZustand; aktionen: Aktionen }[] {
  return list
    .map((ablage) => ({ ablage, aktionen: aktionen(ablage, env) }))
    .filter((x) => istProblem(x.aktionen.lage))
    .sort((p, q) => lageRang(p.aktionen.lage) - lageRang(q.aktionen.lage) || ART_RANG[p.ablage.art] - ART_RANG[q.ablage.art] || p.ablage.name.localeCompare(q.ablage.name, "de", { numeric: true }));
}
