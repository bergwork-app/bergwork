// Ansicht „Ablagen“ (#335): füllt die Schnittstelle (schnittstelle.ts).
//
// - Ablagen (Wurzeln): Zustand und Aktionen aus #334 (platform/ablage-zustand.ts: Sync-Art, passt, vorhanden, Leseweg,
//   Vergleich lokal ↔ online, online lesen, Ordner zuordnen mit Prüfung, Sync-Link, angelegte Orte), abgebildet in
//   aus334.ts.
// - Hauptablage: keine Wurzel, sondern der Ort aus der Einrichtung; lokaler Ordner aus den Sync-Einträgen des Geräts,
//   zuordnen über „Ordner selbst wählen“ (platform/sync-scopes.ts).
// - Microsoft-365-Zustand (gedrosselt, nicht lesbar) und „zuletzt gelesen“ aus #329 (m365/struktur.ts).
// - Web-Vorschau ohne Platte (Demo): kein Dateiabgleich – „Auf diesem PC“ zeigt dort den Arbeitsplatz-PC der
//   Beispieldaten (Sync-Einträge), „online lesen“ merkt sich #334 wie am Desktop.

import type { Device, FileNode, FileRoot, ID, State, StorageLocation } from "../../domain/types";
import { getMode, getState, mutate } from "../../store/store";
import { confirmAction } from "../../store/ui";
import { openAppLink } from "../../platform/external-link";
import { ordnerGeloescht, papierkorbUrl } from "../../domain/ordner-geloescht";
import "../../i18n/hinweise";
import { t } from "../../i18n";
import "../../i18n/ablagen";
import { platform } from "../../platform";
import { getHinweise, type Hinweis } from "../../platform/hinweise";
import { rootLocalPath, storageLocalPath } from "../../platform/localfs";
import { localPathOf, onlineHere } from "../../platform/filesync-here";
import { chooseLocalPath, oneDriveSyncUrl, storageUrl } from "../../domain/workspace";
import { chooseMainFolder } from "../../platform/sync-scopes";
import * as z334 from "../../platform/ablage-zustand";
import { ablageGeraetVersion, onAblageGeraet, onlineGestellt, zugeordnetSeit } from "../../platform/ablage-geraet";
import { hauptablageLage, hauptablagePruefen, onOrdnerLage, ordnerGrund, ordnerLageStand, syncEintraegeHier } from "../../platform/filesync";
import { fruehereOrte } from "../../platform/fruehere-orte";
import { syncBefund } from "../../platform/ablage-sicher";
import { normScopeUrl } from "../../domain/sync-scope";
import { alleKnoten, struktur, type Knoten } from "../m365/struktur";
import { fehlendeOrdner, fehlendeProjektordner, strukturInput } from "../m365/sammeln";
import { aus334 } from "./aus334";
import type { AblageArt, AblageZustand, AblagenAktionen, AngelegterOrt, Leseweg, LokalZustand, OnlineZustand } from "./schnittstelle";

/** Kennung der Hauptablage in der Ansicht (keine Ablage-Wurzel, sondern der Ort aus der Einrichtung) */
export const MAIN_ID = "main";

export interface Ablagen {
  main: AblageZustand | null;
  /** Unternehmensablage(n) und persönliches OneDrive */
  weitere: AblageZustand[];
  projekte: AblageZustand[];
  /** weitere Projektordner (NAS, CAD …) */
  verknuepft: AblageZustand[];
}

/** Desktop-Vorschau ohne Platte: lokaler Teil simuliert aus den Beispieldaten */
const simuliert = () => getMode() === "demo" && !platform.files;

// ---------------------------------------------------------------- Gerät

/**
 * Dieses Gerät: Desktop-App über die Kennung. Desktop-Vorschau (Demo) ohne eigenen Eintrag: der Arbeitsplatz-PC der
 * angemeldeten Person aus den Beispieldaten; Prüfmandant mit Platte: leeres Gerät mit der Kennung der Vorschau.
 */
export function diesesGeraet(s: State): Device {
  const id = platform.info.deviceId;
  const own = s.devices?.find((d) => d.id === id);
  if (own) return own;
  if (simuliert()) {
    const pc = s.devices?.find((d) => d.userId === s.me && d.syncs.length && d.platform !== "ios" && d.platform !== "android");
    if (pc) return pc;
  }
  return { id, userId: s.me, name: "", platform: "windows", syncs: [], lastSeen: "" };
}

/**
 * Änderungen am Gerätestand von #334 (online lesen, angelegte Orte), neue Vergleiche und „Ordner da / fehlt“ (#338:
 * meldet der Schreibschutz „fehlt“, zeigt die Ansicht es sofort), für useSyncExternalStore
 */
let vergleichStand = 0;
const vergleichHoerer = new Set<() => void>();
export const geraetAbo = {
  subscribe(l: () => void) {
    const off = onAblageGeraet(l);
    const offOrdner = onOrdnerLage(l);
    vergleichHoerer.add(l);
    return () => {
      off();
      offOrdner();
      vergleichHoerer.delete(l);
    };
  },
  stand: () => `${ablageGeraetVersion()}:${vergleichStand}:${ordnerLageStand()}`,
};

// ---------------------------------------------------------------- Zustand je Ablage

interface Ctx {
  s: State;
  device: Device;
  lokal: boolean;
  missing: Map<string, number>;
  /** Projektordner fehlt in Microsoft 365 (#353): Projekt-ID → seit */
  fehltOnline: Map<string, number>;
  online: Set<ID>;
  knoten: Map<string, Knoten>;
}

function m365Teil(storage: StorageLocation | undefined, k: Knoten | undefined, connected: boolean, webUrl?: string): AblageZustand["m365"] {
  if (!storage || storage.kind === "network" || !storage.url) return null;
  const z: OnlineZustand = k?.zustand === "blocked" ? "blocked" : k?.zustand === "throttled" ? "throttled" : connected ? "ok" : "off";
  return {
    kind: storage.kind,
    site: storage.site,
    library: storage.library,
    path: storage.path,
    webUrl: webUrl ?? storageUrl(storage),
    zustand: z,
    ...(k?.seit && z === "blocked" ? { seit: k.seit } : {}),
    ...(k?.bis && z === "throttled" ? { bis: k.bis } : {}),
    ...(k?.code ? { code: k.code } : {}),
  };
}

/** Lokaler Teil aus dem Gerät (Hauptablage; Demo ohne Platte) */
function lokalAusGeraet(ctx: Ctx, id: ID, pfad: string | null, gewaehlt: boolean): AblageZustand["lokal"] {
  if (!ctx.lokal) return null;
  const seit = ctx.missing.get(id);
  if (seit !== undefined) return { zustand: "missing", ...(pfad ? { pfad } : {}), seit };
  if (!pfad) return { zustand: "notSynced" };
  const z: LokalZustand = gewaehlt ? "chosen" : "synced";
  return { zustand: z, pfad };
}

function liestAusGeraet(ctx: Ctx, id: ID, lokal: AblageZustand["lokal"], hatOnline: boolean): AblageZustand["liest"] {
  const lokalDa = !!lokal && lokal.zustand !== "notSynced" && lokal.zustand !== "missing";
  const gestellt = ctx.lokal && hatOnline && onlineGestellt(id);
  const weg: Leseweg = gestellt || !ctx.lokal || ctx.online.has(id) || !lokalDa ? "online" : "local";
  return { weg, ...(gestellt ? { fest: "online" as const } : {}) };
}

const verbunden = (s: State) => getMode() !== "real" || !!s.graph?.account;

function ablage(ctx: Ctx, root: FileRoot, art: AblageArt, name: string, knotenId: string): AblageZustand {
  const k = ctx.knoten.get(knotenId);
  const z = simuliert() ? null : z334.ablageZustand(root.id, ctx.s);
  let m365 = m365Teil(root.storage, k, verbunden(ctx.s), z?.m365?.webUrl);
  const fehlt = art === "project" && root.projectId ? ctx.fehltOnline.get(root.projectId) : undefined;
  // in Microsoft 365 gelöscht (#357): aus dem Projekt selbst (auch ohne wartenden Auftrag), dieselbe Lage wie #353
  const p = art === "project" && root.projectId ? ctx.s.projects.find((x) => x.id === root.projectId) : undefined;
  if (m365 && p && ordnerGeloescht(p)) m365 = { ...m365, zustand: "missing", seit: Date.parse(p.vanishedAt ?? p.ordnerGeloeschtAt!), geloescht: true };
  else if (m365 && fehlt !== undefined) m365 = { ...m365, zustand: "missing", seit: fehlt };
  let teil: Pick<AblageZustand, "lokal" | "liest" | "vergleich">;
  if (z) {
    teil = aus334(z, ctx.lokal);
    // Hinweis „Ordner der Ablage fehlt“ des Dateiabgleichs zählt auch, wenn #334 den Ordner noch nicht eingelesen hat
    const seit = ctx.missing.get(root.id);
    if (teil.lokal && seit !== undefined) teil.lokal = { ...teil.lokal, zustand: "missing", seit };
    // online gestellt: der Dateiabgleich führt den Ordner nicht mehr; der Ordner der Ablage auf diesem Gerät bleibt
    // bekannt (sonst ließe sich nicht zurück auf „Lokal“ schalten)
    else if (teil.lokal?.zustand === "notSynced") {
      const pfad = rootLocalPath(root, ctx.device);
      if (pfad) teil.lokal = { zustand: root.localPaths?.[ctx.device.id] ? "chosen" : "synced", pfad };
    }
  } else {
    const pfad = rootLocalPath(root, ctx.device);
    const lokal = lokalAusGeraet(ctx, root.id, pfad, !!root.localPaths?.[ctx.device.id]);
    teil = { lokal, liest: liestAusGeraet(ctx, root.id, lokal, !!m365) };
  }
  // Laufwerk nicht da bzw. kein Zugriff (#398): eigener Grund statt „gelöscht“
  const grund = simuliert() ? undefined : ordnerGrund(root.id);
  if (grund && teil.lokal?.pfad) teil.lokal = { ...teil.lokal, zustand: "missing", grund };
  if (k?.zuletzt && teil.liest.weg === "online") teil.liest = { ...teil.liest, zuletzt: k.zuletzt };
  teil.lokal = mitSeit(root.id, teil.lokal);
  return { id: root.id, art, name, m365, ...teil, ...(root.projectId ? { projectId: root.projectId } : {}) };
}

/** Seit wann die Ablage auf diesem Gerät auf ihren Ordner zeigt (#355) */
function mitSeit(id: string, lokal: AblageZustand["lokal"]): AblageZustand["lokal"] {
  if (!lokal?.pfad || lokal.zustand === "missing" || lokal.zustand === "notSynced") return lokal;
  const seit = zugeordnetSeit(id, lokal.pfad);
  return seit ? { ...lokal, zugeordnet: seit } : lokal;
}

/**
 * Lokaler Teil der Hauptablage (#355): Ordner da bzw. fehlt (Prüfung des Dateiabgleichs), nur als Verknüpfung, selbst
 * gewählt; nicht mehr synchronisiert, aber früher auf diesem Gerät (OneDrive führt den Ordner nicht mehr): mit dem
 * früheren Ordner und seit wann.
 */
function hauptLokal(ctx: Ctx, main: StorageLocation): AblageZustand["lokal"] {
  const pfad = storageLocalPath(main, ctx.device);
  const manual = ctx.device.syncs.some((x) => x.manual && x.url === main.url);
  const l = lokalAusGeraet(ctx, MAIN_ID, pfad, manual);
  if (!l || simuliert() || main.kind === "network") return l;
  if (l.zustand === "notSynced") {
    const url = normScopeUrl(main.url);
    const f = fruehereOrte().find((o) => normScopeUrl(o.url) === url);
    return f ? { zustand: "notSynced", pfad: f.localPath, ...(f.bis ? { seit: f.bis } : {}) } : l;
  }
  const lage = hauptablageLage();
  if (pfad && lage?.fehlt && lage.pfad === pfad) return { zustand: "missing", pfad, ...(lage.seit ? { seit: lage.seit } : {}), ...(lage.grund ? { grund: lage.grund } : {}), ...(manual ? { gewaehlt: true as const } : {}) };
  const befund = pfad ? syncBefund(pfad, main, syncEintraegeHier(), { gewaehlt: manual }) : null;
  const zustand: LokalZustand = befund?.art === "verknüpfung" ? "shortcut" : befund?.passt === false ? "mismatch" : befund?.art === "sync" ? "synced" : l.zustand;
  return mitSeit(MAIN_ID, { ...l, zustand, ...(manual ? { gewaehlt: true as const } : {}) });
}

const projektName = (s: State, r: FileRoot) => {
  const p = s.projects.find((x) => x.id === r.projectId);
  return p ? (p.number ? `${p.number} ${p.name}` : p.name) : r.label;
};

export function ablagen(s: State, hinweise: Hinweis[], now: number, lokal: boolean): Ablagen {
  const tree = struktur(strukturInput(s, hinweise, now));
  const knoten = new Map(alleKnoten(tree).map((k) => [k.id, k]));
  const device = diesesGeraet(s);
  const ctx: Ctx = { s, device, lokal, missing: fehlendeOrdner(hinweise), fehltOnline: fehlendeProjektordner(hinweise), online: onlineHere(s), knoten };

  const mainSt = s.setup?.projectsStorage;
  let main: AblageZustand | null = null;
  if (mainSt && (mainSt.url || mainSt.driveId)) {
    const k = knoten.get("mainStorage");
    const l = hauptLokal(ctx, mainSt);
    const m365 = mainSt.kind === "network" ? null : m365Teil(mainSt, k, verbunden(s));
    const liest = liestAusGeraet(ctx, MAIN_ID, l, false);
    main = { id: MAIN_ID, art: "main", name: mainSt.crumbs?.length ? mainSt.crumbs.join(" › ") : [mainSt.site, mainSt.library, mainSt.path].filter(Boolean).join(" › "), m365, lokal: l, liest: { ...liest, ...(k?.zuletzt && liest.weg === "online" ? { zuletzt: k.zuletzt } : {}), fix: true } };
  }

  const weitere: AblageZustand[] = [];
  for (const r of s.fileRoots.filter((x) => x.kind === "company" && !x.extra && !x.drive)) weitere.push(ablage(ctx, r, "company", r.label, `ablage:${r.id}`));
  const personal = s.fileRoots.find((x) => x.kind === "personal" && !x.extra && !x.drive && (x.ownerId === s.me || !x.ownerId));
  if (personal) weitere.push(ablage(ctx, personal, "onedrive", personal.label, `ablage:${personal.id}`));

  const archived = new Set(s.projects.filter((p) => p.archived).map((p) => p.id));
  const projekte = s.fileRoots.filter((r) => r.kind === "project" && !r.linked && !(r.projectId && archived.has(r.projectId))).map((r) => ablage(ctx, r, "project", projektName(s, r), `project:${r.id}`));
  const verknuepft = s.fileRoots.filter((r) => r.linked && !(r.projectId && archived.has(r.projectId))).map((r) => ablage(ctx, r, "other", `${projektName(s, r)} · ${r.label}`, `ablage:${r.id}`));
  return { main, weitere, projekte, verknuepft };
}

// ---------------------------------------------------------------- Aktionen

const sync = () => import("../../graph/boot").then((m) => m.graphSync());
const projektWurzeln = (s: State) => s.fileRoots.filter((r) => r.kind === "project" && !r.linked).map((r) => r.id);

/** Grund einer abgelehnten Zuordnung (#334 `ZuordnenGrund`) als kurzer Text */
const GRUND: Record<string, string> = {
  "Ordner fehlt": "abl.grund.missing",
  "kein Sync-Eintrag": "abl.grund.noSync",
  "anderes Konto": "abl.grund.otherAccount",
  "andere Bibliothek": "abl.grund.otherLibrary",
  "Verknüpfung zeigt woanders hin": "abl.grund.shortcutElsewhere",
  "anderer Ordner der Bibliothek": "abl.grund.otherFolder",
  "außerhalb der Ablage": "abl.grund.outside",
  "kein Abgleich": "abl.grund.noSyncHere",
};
const grundText = (g: string) => t((GRUND[g] ?? "abl.grund.other") as "abl.grund.missing");

/** Projekt einer Projektablage */
const projektVon = (id: ID) => getState().fileRoots.find((r) => r.id === id)?.projectId;

export const aktionen: AblagenAktionen = {
  async papierkorb(id) {
    const s = getState();
    const p = s.projects.find((x) => x.id === projektVon(id));
    const url = papierkorbUrl(p?.graph?.webUrl ?? s.fileRoots.find((r) => r.id === id)?.graph?.webUrl);
    if (url) openAppLink(url);
  },
  async neuAnlegen(id) {
    const pid = projektVon(id);
    if (!pid) return false;
    const m = await import("../../graph/auftrag-hinweis");
    return m.projektordnerNeuAnlegen(pid);
  },
  async archivieren(id) {
    const pid = projektVon(id);
    if (!pid) return false;
    const m = await import("../../graph/auftrag-hinweis");
    const n = m.projektordnerWartend(pid);
    if (n && !(await new Promise<boolean>((ok) => confirmAction(t("hw.archivieren.frage", { count: n }), t("hw.aus.archivieren"), () => ok(true), { onCancel: () => ok(false) })))) return false;
    return m.projektordnerArchivieren(pid);
  },
  async erneut(id) {
    // „Erneut versuchen“ des Hinweises „Projektordner fehlt“ (#353); Hauptablage: alle fehlenden Projektordner
    const s = getState();
    const pid = id === MAIN_ID ? null : s.fileRoots.find((r) => r.id === id)?.projectId;
    if (id !== MAIN_ID && !pid) return;
    const list = getHinweise().filter((h) => (pid ? h.key === `projektordner:${pid}` : h.key.startsWith("projektordner:")));
    for (const h of list) await h.erneut?.();
  },
  async neuEinlesen(id) {
    const s = getState();
    if (id === MAIN_ID) {
      // Hauptablage: ihre Projektordner, die lokal gelesen werden, je eine Ebene; online ein Abgleich
      const fs = await import("../../platform/filesync");
      await hauptablagePruefen();
      const lokal = projektWurzeln(s).filter((x) => fs.localRootMap().has(x) && !onlineGestellt(x));
      for (const x of lokal) await fs.rescanFolder(x, null);
      if (getMode() === "real") await (await sync())?.syncNow().catch(() => undefined);
      return;
    }
    if (simuliert()) return;
    const weg = await z334.neuEinlesen(id);
    // lokal gelesen: gleich mit Microsoft 365 vergleichen (eine Anfrage), damit die Zahlen lokal · online stimmen
    if (weg === "lokal" && getMode() === "real") {
      await z334.vergleiche(id, "Ablagen").catch(() => null);
      vergleichStand += 1;
      for (const l of vergleichHoerer) l();
    }
  },
  async lesen(id, weg) {
    if (id === MAIN_ID) return;
    z334.onlineLesen(id, weg === "online");
  },
  async ordnerZuordnen(id) {
    const s = getState();
    const device = diesesGeraet(s);
    const { pickFolder } = await import("../../platform/filesync");
    const path = await pickFolder(t("abl.do.zuordnen"));
    if (!path) return null;
    if (id === MAIN_ID) {
      mutate(t("abl.mut.mapped"), (d) => void chooseMainFolder(d, device.id, path), { undoable: false });
      return { ok: true };
    }
    if (simuliert()) {
      mutate(t("abl.mut.mapped"), (d) => chooseLocalPath(d, id, device.id, path), { undoable: false });
      return { ok: true };
    }
    const r = await z334.ordnerZuordnen(id, path);
    return r.ok ? r : { ok: false, grund: grundText(r.grund) };
  },
  async syncLink(id) {
    const s = getState();
    if (id === MAIN_ID || simuliert()) {
      const st = id === MAIN_ID ? s.setup?.projectsStorage : s.fileRoots.find((r) => r.id === id)?.storage;
      return st && st.kind !== "network" && st.url ? oneDriveSyncUrl(st) : null;
    }
    return z334.syncLinkFuer(id);
  },
  angelegt(): AngelegterOrt[] {
    const s = getState();
    const byId = new Map<string, FileNode>();
    for (const f of s.files) {
      byId.set(f.id, f);
      if (f.graph?.id) byId.set(f.graph.id, f);
    }
    return z334.vonBergworkAngelegt().map((a, i): AngelegterOrt => {
      const node = byId.get(a.ziel);
      const root = s.fileRoots.find((r) => r.id === a.ablage);
      const ablageName = root ? (root.kind === "project" ? projektName(s, root) : root.label) : "";
      const pfad = node && a.wo === "lokal" ? (localPathOf(node) ?? undefined) : undefined;
      return { id: `${a.wo}:${a.ziel}:${i}`, name: node?.name ? `${ablageName} › ${node.name}` : ablageName, ablageId: a.ablage, at: a.at, ...(pfad ? { pfad } : {}), ...(node?.graph?.webUrl ? { webUrl: node.graph.webUrl } : {}) };
    });
  },
};
