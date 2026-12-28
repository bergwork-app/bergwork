// Zustand und Aktionen je Ablage (#334) – für die Verwaltung der Ablagen (#335, Oberfläche dort) und das Protokoll.
// Rückmeldung 17.12.2026: Die IT hatte die OneDrive-Synchronisierung umgestellt, berg:work legte danach Ordner an einer
// anderen Stelle an, und Inhalte, die im Ordner lagen, fehlten in berg:work. Hier steht je Ablage, wo sie in Microsoft 365
// und auf diesem Gerät liegt, ob der lokale Ordner zur Bibliothek gehört, woher berg:work liest und was der letzte
// Vergleich lokal ↔ online ergab. Aktionen: neu einlesen, „online lesen“ an/aus, Ordner neu zuordnen, Link zum
// Synchronisieren. Nachgeladen (nicht im Startpfad).

import type { FileRoot, ID, State } from "../domain/types";
import { applyExternal, getState } from "../store/store";
import { platform } from "./index";
import { appLog, kurz } from "./applog";
import { behoben, melde } from "./hinweise";
import { t } from "../i18n";
import "../i18n/hinweise";
import { chooseLocalPath, localPathOf as rootPathOf } from "../domain/workspace";
import { grosseAbweichung, inMicrosoft365, kopfAusScan, kopfSumme, lokalNichtSicher, syncBefund, syncLink, type Grund, type Kopf, type SyncArt } from "./ablage-sicher";
import { angelegt, onlineGestellt, setOnlineGestellt, type Angelegt } from "./ablage-geraet";
import * as fs from "./filesync";

export type LesewegWarum = "online gestellt" | "kein lokaler Ordner" | "lokaler Ordner" | "Ordner fehlt" | "ohne Ort" | "nicht auf diesem Gerät" | "kein Abgleich";

export interface Vergleich {
  at: number;
  /** null = auf diesem Gerät kein lokaler Ordner */
  lokal: Kopf | null;
  online: Kopf;
  gross: boolean;
  anlass: string;
}

export interface AblageZustand {
  ablage: ID;
  art: FileRoot["kind"];
  /** Ort in Microsoft 365 (null = Netzlaufwerk, lokaler Ordner, ohne Ort) */
  m365: { laufwerk?: string; item?: string; pfad: string; bibliothek: string; webUrl?: string } | null;
  lokal: {
    pfad: string | null;
    /** null = nicht eingelesen bzw. kein lokaler Ordner */
    vorhanden: boolean | null;
    sync: SyncArt;
    /** gehört zur Bibliothek der Ablage; null = nicht feststellbar */
    passt: boolean | null;
    gewaehlt: boolean;
    grund?: Grund;
  };
  leseweg: { weg: "lokal" | "online" | "keiner"; warum: LesewegWarum };
  /** wohin Neues kommt: lokal, online (Schreibschutz) bzw. nirgends */
  schreibweg: { weg: "lokal" | "online" | "keiner"; grund?: Grund };
  vergleich: Vergleich | null;
  /** von berg:work angelegt (dieses Gerät, lokal und online) */
  angelegt: number;
}

const zuletzt = new Map<ID, Vergleich>();
const caseless = () => platform.info.sep === "\\" || platform.info.platform === "darwin";
const device = (s: State) => s.devices?.find((d) => d.id === platform.info.deviceId);
const myMail = (s: State) => s.people.find((p) => p.id === s.me)?.email;

/** Ort in Microsoft 365: Laufwerk und Item soweit bekannt (online gelesen, Projektordner, fester Ort) */
function m365Of(s: State, root: FileRoot): AblageZustand["m365"] {
  const st = root.storage;
  if (!inMicrosoft365(st)) return null;
  const project = root.projectId ? s.projects.find((p) => p.id === root.projectId) : undefined;
  const folder = project?.graph?.extra;
  const laufwerk = root.graph?.extra?.driveId ?? folder?.driveId ?? st.driveId;
  const item = root.graph?.id ?? folder?.folderId ?? st.itemId;
  const webUrl = root.graph?.webUrl ?? project?.graph?.webUrl;
  return { ...(laufwerk ? { laufwerk } : {}), ...(item ? { item } : {}), pfad: st.path, bibliothek: st.library, ...(webUrl ? { webUrl } : {}) };
}

/**
 * Zustand einer Ablage auf diesem Gerät. null = Ablage unbekannt. Ohne laufenden Dateiabgleich (Web, Handy, Projektfenster)
 * nur, was der Zustand selbst weiß.
 */
export function ablageZustand(rootId: ID, s: State = getState()): AblageZustand | null {
  const root = s.fileRoots.find((r) => r.id === rootId);
  if (!root) return null;
  const dev = device(s);
  const lage = fs.lokaleLage(rootId, s);
  const here = lage ? null : dev ? rootPathOf(s, rootId, dev.id) : null;
  const pfad = lage?.rootPath ?? here?.path ?? null;
  const oneDrive = !root.linked && !root.drive && !root.extra;
  const befund = lage?.befund ?? (pfad && oneDrive ? syncBefund(pfad, root.storage, fs.syncEintraegeHier(), { me: myMail(s), gewaehlt: here?.source === "chosen", caseless: caseless() }) : { art: "keiner" as SyncArt, passt: null, gewaehlt: false });
  const gestellt = onlineGestellt(rootId) && inMicrosoft365(root.storage);
  const onlineHier = fs.onlineHere(s).has(rootId);
// i18n-ignore-start (Zustandscodes fürs Protokoll und #335, nicht für Nutzer)
  const leseweg: AblageZustand["leseweg"] =
    gestellt ? { weg: "online", warum: "online gestellt" }
    : lage ? { weg: "lokal", warum: lage.vorhanden === false ? "Ordner fehlt" : "lokaler Ordner" }
    : onlineHier ? { weg: "online", warum: "kein lokaler Ordner" }
    : !root.storage && !Object.keys(root.localPaths ?? {}).length ? { weg: "keiner", warum: "ohne Ort" }
    : platform.files && !platform.caps.mobile ? { weg: "keiner", warum: "nicht auf diesem Gerät" }
    : { weg: inMicrosoft365(root.storage) ? "online" : "keiner", warum: "kein Abgleich" };
  const grund = lage ? lokalNichtSicher(lage, undefined, caseless()) : gestellt ? ("online gestellt" as Grund) : undefined;
  const schreibweg: AblageZustand["schreibweg"] =
    leseweg.weg === "online" ? { weg: "online", ...(gestellt ? { grund: "online gestellt" as Grund } : {}) }
    : !lage ? { weg: "keiner" }
    : grund ? { weg: inMicrosoft365(root.storage) ? "online" : "keiner", grund }
    : { weg: "lokal" };
// i18n-ignore-end
  return {
    ablage: rootId,
    art: root.kind,
    m365: m365Of(s, root),
    lokal: { pfad, vorhanden: lage ? lage.vorhanden !== false : null, sync: befund.art, passt: befund.passt, gewaehlt: befund.gewaehlt, ...(befund.grund ? { grund: befund.grund } : grund && grund !== "online gestellt" ? { grund } : {}) },
    leseweg,
    schreibweg,
    vergleich: vergleichJetzt(rootId, lage?.vorhanden === false),
    angelegt: angelegt(rootId).length,
  };
}

/**
 * Letzter Vergleich, wie er jetzt gilt: fehlt der lokale Ordner, zählt nicht mehr „lokal 0“ von vorher, sondern nur noch
 * online („Ordner fehlt“ geht vor „lokal ≠ online“, #338)
 */
function vergleichJetzt(rootId: ID, fehlt: boolean): Vergleich | null {
  const v = zuletzt.get(rootId) ?? null;
  return v && fehlt && v.lokal ? { ...v, lokal: null, gross: false } : v;
}

/** Zustand aller Ablagen dieses Benutzers (ohne fremde persönliche) */
export function ablagenZustand(s: State = getState()): AblageZustand[] {
  return s.fileRoots.filter((r) => !(r.kind === "personal" && r.ownerId && r.ownerId !== s.me)).map((r) => ablageZustand(r.id, s)!);
}

/** Zeile fürs Protokoll (ohne Pfade und Namen) */
export function zustandZeile(z: AblageZustand): string {
  const v = z.vergleich ? `, Vergleich ${z.vergleich.lokal ? kopfSumme(z.vergleich.lokal) : "–"}/${kopfSumme(z.vergleich.online)}` : "";
  // i18n-ignore (Protokoll)
  return `${kurz(z.ablage)} (${z.art}): lesen ${z.leseweg.weg} (${z.leseweg.warum}), schreiben ${z.schreibweg.weg}${z.schreibweg.grund ? ` (${z.schreibweg.grund})` : ""}, lokal ${z.lokal.pfad ? (z.lokal.vorhanden === false ? "fehlt" : "da") : "keiner"}, Sync ${z.lokal.sync}${z.lokal.passt === false ? " passt nicht" : ""}, Microsoft 365 ${z.m365?.item ? "Item bekannt" : z.m365 ? "über Pfad" : "keins"}${v}`;
}

// ---------------------------------------------------------------- Vergleich lokal ↔ online

/** Liest die obersten Ebenen online (Standard: der Abgleich, graph/ablage-ort.ts); Tests geben einen eigenen */
export type OnlineKopf = (rootId: ID) => Promise<Kopf | { gedrosselt: true } | null>;

async function standardKopf(rootId: ID): Promise<Kopf | { gedrosselt: true } | null> {
  const sync = (await import("../graph/boot")).graphSync();
  return (await sync?.ablageKopf?.(rootId)) ?? null;
}
let onlineKopf: OnlineKopf = standardKopf;
/** Für Tests: eigener Leser (z. B. graph/ablage-ort.ts gegen den Graph-Mock) */
export function setOnlineKopf(fn: OnlineKopf | null) {
  onlineKopf = fn ?? standardKopf;
}

/**
 * Oberste Ebenen lokal und online vergleichen (eine Anfrage, ein Einlesen mit Tiefe 2). Große Abweichung: Zeile
 * `lokal ≠ online: n/m` und ein Hinweis; sonst ist ein früherer Hinweis erledigt. null = online nicht lesbar
 * (gedrosselt, offline, keine Ablage in Microsoft 365).
 */
export async function vergleiche(rootId: ID, anlass = "Wunsch"): Promise<Vergleich | null> {
  const s = getState();
  const root = s.fileRoots.find((r) => r.id === rootId);
  if (!root || !inMicrosoft365(root.storage)) return null;
  const online = await onlineKopf(rootId).catch(() => null);
  if (!online || "gedrosselt" in online) {
    // i18n-ignore (Protokoll)
    appLog("info", "ablage", `Vergleich lokal/online ${kurz(rootId)}: online nicht gelesen (${online ? "gedrosselt" : "nicht erreichbar"}), später erneut`);
    return null;
  }
  const hasLocal = fs.localRootMap().has(rootId);
  const entries = hasLocal ? await fs.kopfLokal(rootId) : null;
  // Ordner fehlt (#338): kein „lokal 0“, kein Hinweis „weicht ab“ – „Ordner fehlt“ geht vor
  const fehlt = hasLocal && (!entries || fs.ordnerFehlt(rootId));
  const lokal: Kopf | null = fehlt ? null : entries ? kopfAusScan(entries) : hasLocal ? { ordner: 0, dateien: 0, darunter: 0 } : null;
  const gross = !!lokal && grosseAbweichung(lokal, online);
  const v: Vergleich = { at: Date.now(), lokal, online, gross, anlass };
  zuletzt.set(rootId, v);
  const n = lokal ? kopfSumme(lokal) : 0;
  const m = kopfSumme(online);
  const key = `ablage:vergleich:${rootId}`;
  if (gross) {
    // i18n-ignore (Protokoll, ohne Pfade und Namen)
    appLog("warn", "ablage", `lokal ≠ online: ${n}/${m} – ${kurz(rootId)} (${anlass}; Ordner ${lokal!.ordner}/${online.ordner}, Dateien ${lokal!.dateien}/${online.dateien}, darunter ${lokal!.darunter}/${online.darunter}${online.mehr ? ", online mehr als eine Seite" : ""})`);
    melde({
      key,
      bereich: "dateien",
      // i18n-ignore (Schwere, kein Text)
      schwere: "warnung",
      was: t("hw.vergleich.was", { name: root.label }),
      protokoll: t("hw.vergleich.was", { name: kurz(rootId) }),
      warum: t("hw.vergleich.warum", { lokal: n, online: m }),
      wer: "du",
      aktionen: [
        { label: t("hw.vergleich.online"), run: () => onlineLesen(rootId, true) },
        { label: t("hw.vergleich.neu"), run: () => void neuEinlesen(rootId) },
        // Ansicht „Ablagen“ auf dieser Ablage (#335): beide Orte, Zahlen, umstellen
        { id: "ablagen", arg: rootId },
      ],
    });
  } else {
    // i18n-ignore (Protokoll)
    appLog("info", "ablage", `lokal ${lokal ? "≈" : fehlt ? "fehlt," : "–"} online: ${lokal ? n : "–"}/${m} – ${kurz(rootId)} (${anlass})`);
    behoben(key);
  }
  return v;
}

export const letzterVergleich = (rootId: ID): Vergleich | null => zuletzt.get(rootId) ?? null;

/** Je Ablage höchstens so oft auf Verdacht vergleichen */
export const VERDACHT_PAUSE_MS = 6 * 60 * 60_000;
/** Höchstens so viele Vergleiche auf Verdacht je VERDACHT_FENSTER_MS (viele Ablagen auf einmal weg: nicht alle) */
export const VERDACHT_MAX = 5;
const VERDACHT_FENSTER_MS = 10 * 60_000;
const verdachtZuletzt = new Map<ID, number>();
let verdachtFenster: number[] = [];
let verdachtKette: Promise<unknown> = Promise.resolve();

/**
 * Verdacht, dass lokal etwas anderes liegt als online (Ordner fehlt, lokal leer): einmal vergleichen – nur Ablagen mit
 * bekanntem Ort in Microsoft 365, je Ablage höchstens alle 6 h, insgesamt höchstens VERDACHT_MAX je 10 min, eine nach
 * der anderen.
 */
export function verdacht(rootId: ID, anlass: string, now = Date.now()): boolean {
  const s = getState();
  const root = s.fileRoots.find((r) => r.id === rootId);
  const z = root && m365Of(s, root);
  if (!z?.item) return false;
  if (now - (verdachtZuletzt.get(rootId) ?? -Infinity) < VERDACHT_PAUSE_MS) return false;
  verdachtFenster = verdachtFenster.filter((at) => now - at < VERDACHT_FENSTER_MS);
  if (verdachtFenster.length >= VERDACHT_MAX) return false;
  verdachtFenster.push(now);
  verdachtZuletzt.set(rootId, now);
  verdachtKette = verdachtKette.then(() => vergleiche(rootId, anlass)).catch(() => undefined);
  return true;
}

/** Für Tests: wartet auf laufende Vergleiche auf Verdacht */
export const verdachtFertig = (): Promise<unknown> => verdachtKette;

/** Für Tests */
export function resetAblageZustand() {
  zuletzt.clear();
  verdachtZuletzt.clear();
  verdachtFenster = [];
  onlineKopf = standardKopf;
}

// ---------------------------------------------------------------- Aktionen

/** Eine Ablage neu einlesen: lokal die oberste Ebene, online der nächste Abgleich (liest neue Online-Ablagen nach) */
export async function neuEinlesen(rootId: ID): Promise<"lokal" | "online" | "keiner"> {
  const z = ablageZustand(rootId);
  // i18n-ignore (Protokoll)
  appLog("info", "ablage", `neu einlesen ${kurz(rootId)}: ${z?.leseweg.weg ?? "keiner"}`);
  if (!z || z.leseweg.weg === "keiner") return "keiner";
  if (z.leseweg.weg === "lokal") {
    await fs.rescanFolder(rootId, null);
    return "lokal";
  }
  const sync = (await import("../graph/boot")).graphSync();
  await sync?.syncNow().catch(() => undefined);
  return "online";
}

/**
 * Auf diesem Gerät „online lesen“ an bzw. aus (gespeichert je Gerät). An: die Ablage wird aus Microsoft 365 gelesen und
 * geschrieben, auch wenn ein lokaler Ordner abzuleiten wäre; die bisher von der Platte gelesenen Einträge fallen aus der
 * Liste (auf der Platte bleibt alles). Aus: wieder der lokale Ordner, falls es einen gibt.
 */
// i18n-ignore-start (Zustandscodes fürs Protokoll und #335, nicht für Nutzer)
export function onlineLesen(rootId: ID, an: boolean): { ok: true } | { ok: false; grund: "keine Ablage" | "nicht in Microsoft 365" } {
  const root = getState().fileRoots.find((r) => r.id === rootId);
  if (!root) return { ok: false, grund: "keine Ablage" };
  if (an && (!inMicrosoft365(root.storage) || root.drive || root.linked || root.extra)) return { ok: false, grund: "nicht in Microsoft 365" };
  if (!setOnlineGestellt(rootId, an)) return { ok: true };
  // i18n-ignore (Protokoll)
  appLog("info", "ablage", `online lesen ${an ? "an" : "aus"} – ${kurz(rootId)} (dieses Gerät)`);
  if (an) {
    // von der Platte Gelesenes aus der Liste nehmen (Microsoft 365 liest neu); was noch hochgeladen wird, bleibt
    applyExternal((d) => {
      const keep = d.files.filter((f) => f.rootId !== rootId || !!f.graph || !!f.cloudFirst);
      if (keep.length === d.files.length) return false;
      d.files = keep;
      return true;
    });
  }
  fs.wurzelnNeu();
  if (an) void import("../graph/boot").then((b) => b.graphSync()?.syncNow().catch(() => undefined));
  return { ok: true };
}

export type ZuordnenGrund = Grund | "keine Ablage" | "kein Abgleich";
// i18n-ignore-end

/**
 * Lokalen Ordner einer Ablage auf diesem Gerät neu zuordnen (null = wieder aus dem Sync-Eintrag). Geprüft wie beim
 * Schreiben: der Ordner ist da und gehört zum Sync-Eintrag der Bibliothek (kein fremdes Konto, keine Verknüpfung, die
 * anderswohin zeigt). Sonst abgelehnt mit Grund.
 */
// i18n-ignore-start (Zustandscodes fürs Protokoll und #335, nicht für Nutzer)
export async function ordnerZuordnen(rootId: ID, path: string | null): Promise<{ ok: true } | { ok: false; grund: ZuordnenGrund }> {
  const s = getState();
  const root = s.fileRoots.find((r) => r.id === rootId);
  if (!root) return { ok: false, grund: "keine Ablage" };
  if (!platform.files || platform.caps.mobile) return { ok: false, grund: "kein Abgleich" };
  const deviceId = platform.info.deviceId;
  if (path?.trim() && inMicrosoft365(root.storage) && !root.linked && !root.drive && !root.extra) {
    const befund = syncBefund(path.trim(), root.storage, fs.syncEintraegeHier(), { me: myMail(s), gewaehlt: true, caseless: caseless() });
    const grund: Grund | null = befund.art === "keiner" || befund.art === "unbekannt" ? "kein Sync-Eintrag" : befund.passt === false ? (befund.grund ?? "kein Sync-Eintrag") : null;
    const da = grund ? null : await fs.ordnerDa(path.trim());
    const abgelehnt = grund ?? (da === false ? ("Ordner fehlt" as Grund) : null);
    if (abgelehnt) {
      // i18n-ignore (Protokoll, ohne Pfad)
      appLog("warn", "ablage", `Ordner zuordnen ${kurz(rootId)}: abgelehnt (${abgelehnt})`);
      return { ok: false, grund: abgelehnt };
    }
  }
  applyExternal((d) => chooseLocalPath(d, rootId, deviceId, path));
  setOnlineGestellt(rootId, false);
  // i18n-ignore (Protokoll, ohne Pfad)
  appLog("info", "ablage", `Ordner zuordnen ${kurz(rootId)}: ${path?.trim() ? "selbst gewählt" : "wieder aus dem Sync-Eintrag"}`);
  fs.wurzelnNeu();
  return { ok: true };
}
// i18n-ignore-end

/**
 * Link zum Synchronisieren in OneDrive (`odopen://sync` mit Site-, Web- und Listen-ID aus Microsoft 365, sonst die
 * Web-Adresse). null = Ablage nicht in Microsoft 365.
 */
export async function syncLinkFuer(rootId: ID): Promise<string | null> {
  const s = getState();
  const root = s.fileRoots.find((r) => r.id === rootId);
  if (!root || !inMicrosoft365(root.storage)) return null;
  const sync = (await import("../graph/boot")).graphSync();
  const ort = await sync?.ablageOrt?.(rootId).catch(() => null);
  const gelesen = ort && !("gedrosselt" in ort) ? ort : null;
  const link = syncLink(root.storage, { webUrl: gelesen?.webUrl ?? m365Of(s, root)?.webUrl, ids: gelesen?.ids, email: myMail(s) });
  // i18n-ignore (Protokoll)
  appLog("info", "ablage", `Link zum Synchronisieren ${kurz(rootId)}: ${link?.startsWith("odopen:") ? "OneDrive mit Kennungen" : link ? "Web-Adresse" : "keiner"}`);
  return link;
}

/** Was berg:work auf diesem Gerät angelegt hat (jüngste zuerst); `rootId` = nur diese Ablage */
export const vonBergworkAngelegt = (rootId?: ID): Angelegt[] => angelegt(rootId);
