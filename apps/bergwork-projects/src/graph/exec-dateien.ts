// Dateien und Ablage (Dateien, berg:work-Dateien, projekt.json): Handler und ihre Hilfen aus graph/exec.ts (#234). Nachgeladen beim ersten Auftrag dieser Art
// (exec.ts `handlerFor`); gemeinsame Hilfen und Typen bleiben im Kern.

import { isResumed, sameBytes } from "../domain/resume";
import { ablageEntfernt } from "../domain/ablage-schutz";
import { appLog } from "../platform/applog";
import { merkeAngelegt, type Ausloeser } from "../platform/ablage-geraet";
import { removeTransfer, startTransfer } from "../platform/transfers";
import { dateiLog, dateiOrt, etagKurz, etagWechsel, kurz, schluessel } from "../platform/teamlog";
import type { PrefFile } from "../domain/account-prefs";
import { writePrefDoc } from "./prefs-sync";
import type { Person, FileNode, ID, Project, State, StorageLocation, TemplateFolder } from "../domain/types";
import { resolve } from "../domain/templates";
import { projectTitle } from "../domain/selectors";
import { canManageCompany, hasRight } from "../domain/onboarding";
import { canTakeOver } from "../domain/einrichtung";
import { describeChanges, mergeSetupDoc, sameJson } from "../domain/setup-merge";
import { overlay } from "./doc-merge";
import { TEAM_FILE, applyTeamDoc, type TeamDoc } from "./docs";
import { docLabel, meldeUngueltig } from "./doc-file";
import { flattenPersonal, personalToDoc, projectToDoc, setupToDoc, timeToDoc, withPersonalMirror } from "./docs";
import { ABLAGEN_FILE, COMPANY_KEY, mergeAblagen, parseAblagen, type AblageValue, type AblagenDoc } from "../domain/ablagen";
import { dateiAenderung, dateiFassung, type Ersetzung, type GraphOp } from "./ops";
import { klein } from "./unterschied";
import { healOf, m365ReadOf, type M365Heal } from "./m365-heal";
import { originalGeaendert, projectRootId, relativePath, setRootDeep } from "../domain/files";
import { encodePath, resolveStorage, setupPath, type Wegweiser } from "./pull";
import type { GraphRequest } from "./types";
import { GraphError, getAll, textToBase64 } from "./util";
import { t as tr } from "../i18n";
import { base64ToBytes } from "./http";
import { newerDoc } from "../domain/doc-format";
import "../i18n/hinweise";
import "../i18n/einrichtung";
import "../i18n/vorlage-ordner";
import "../i18n/aufgaben-anhaenge";
import "../i18n/aufgaben-bilder";
import "../i18n/aussen";
import "../i18n/einrichtung";
import "../i18n/voraussetzungen";
import { APPROOT, type DriveUser, Exec, sendChunks, type ExecResult, type Handler, type DriveItemRes, type RivalSign, Stop, UNREADABLE_RETRY_MS, clearConflict, done, driveUploadSession, drivePutTimeout, find, gone, guardNewer, numberedName, patchItem, projectDrive, pushNotice, putJson, waitProjectFolder, readForWrite, same, tasksIn, uploadWeg, whereOf, writeDoc } from "./exec";

/** Online neu Angelegtes merken (#334, „Bergwork hat hier angelegt“): Graph-ID, Ablage, Auslöser – keine Namen */
// i18n-ignore-start (Zustandscodes fürs Protokoll und #335, nicht für Nutzer)
function merkeOnline(f: FileNode, graphId: string) {
  const ausloeser: Ausloeser = f.mailCopy ? "eml" : f.sourceMailId ? "mail" : f.viaCloud ? "vorlage" : f.onlineAbgelegt ? "änderung" : f.cloudFirst ? "aufgabe" : f.kind === "file" ? "upload" : "änderung";
  merkeAngelegt([{ ziel: graphId, ablage: f.rootId, wo: "online", art: f.kind === "folder" ? "ordner" : "datei", ausloeser }]);
}
// i18n-ignore-end

/** Name und Ort des Anlegens am Auftrag merken, bevor es abgeht (#370): kommt die Antwort nicht an, weiß der nächste Versuch, wonach er sucht */
async function merkeVersuch(x: Exec, f: FileNode, name: string, unter: string) {
  await x.ctx.merke?.({ data: { angelegtAls: name, angelegtUnter: unter, angelegtIn: f.parentId }, nurAuftrag: true });
}

/**
 * Umbenannt bzw. verschoben, während das Anlegen lief (#370): die Neuanlage trug noch den alten Namen – danach online
 * nachziehen. Der Abgleich sieht das nicht sicher (er vergleicht erst nach 250 ms, dann ist die Neuanlage vielleicht schon
 * durch und hat keine Graph-ID im alten Stand).
 */
function nachziehen(x: Exec, f: FileNode, als: string): GraphOp[] {
  const cur = (x.ctx.jetzt?.() ?? x.s).files.find((y) => y.id === f.id);
  if (!cur || cur.trashedAt) return [];
  // nur die Nummerierung „(2)“ beim Anlegen, der Nutzer hat nichts geändert
  if (als !== f.name && cur.name === f.name) als = f.name;
  const diff = dateiAenderung({ name: als, parentId: f.parentId, rootId: f.rootId }, cur);
  return diff ? [{ key: `file.patch:${f.id}`, kind: "file.patch", ref: f.id, ...diff }] : [];
}

/** Bis hierhin gilt eine Datei nach dem eigenen Hochladen als unbearbeitet (Microsoft 365 setzt teils noch Eigenschaften) */
const NACHLAUF_MS = 60_000;

/**
 * Eben neu angelegt bzw. hochgeladen, aber das Rückgängigmachen eines Ablegens hat den Eintrag inzwischen entfernt
 * (#407: Strg Z nach dem Zuordnen, während das Hochladen lief) – sonst bliebe er online ohne Gegenstück. Nur mit Beleg
 * (`ablageEntfernt`): ein Eintrag verschwindet auch anders aus dem Zustand (Ort aus berg:work genommen, Einlesen der
 * Platte, anderer Zustand), dann bleibt online alles. Nur, was dieser Auftrag wirklich neu angelegt hat (`neu`), nie
 * Übernommenes (unklarer Ausgang, Wiederholung, gleiche Datei schon da). Datei nur in genau dieser Fassung, Ordner nur leer.
 */
function inzwischenWeg(x: Exec, f: FileNode, item: { id: string; eTag?: string }, driveId: string | undefined, neu: boolean): ExecResult | null {
  if (!neu || !driveId || !ablageEntfernt(f.id)) return null;
  const jetzt = x.ctx.jetzt?.();
  if (!jetzt || jetzt.files.some((y) => y.id === f.id)) return null;
  // i18n-ignore (Protokoll, ohne Namen und Pfade)
  appLog("info", "ablage", `${f.kind === "folder" ? "Ordner" : "Datei"} ${kurz(f.id)}: während des Anlegens entfernt (Rückgängig), wird online wieder gelöscht`);
  const data = { graphId: item.id, driveId, ...(f.kind === "folder" ? { ifEmpty: true } : { ablage: true, ...(item.eTag ? { etag: item.eTag } : {}) }) };
  return { status: "done", follow: [{ key: `file.delete:${f.id}`, kind: "file.delete", ref: f.id, data }] };
}

/**
 * Anlegen kam an, die Antwort nicht, und danach wurde umbenannt bzw. verschoben (#370): der nächste Versuch nähme den
 * neuen Namen und legte einen zweiten Ordner an. Unter dem zuerst versuchten Namen nachsehen, übernehmen und danach
 * umbenennen (`file.patch`). Nur nach unklarem Ausgang (`unknown`) und nur, wenn sich Name bzw. Ort geändert haben.
 */
async function frueherAngelegt(x: Exec, op: GraphOp, f: FileNode, driveId: string): Promise<ExecResult | null> {
  const als = op.data?.angelegtAls;
  const unter = op.data?.angelegtUnter;
  const vorher = (op.data?.angelegtIn as ID | null | undefined) ?? null;
  if (!x.ctx.unknown || f.kind !== "folder" || typeof als !== "string" || typeof unter !== "string") return null;
  if (als === f.name && vorher === f.parentId) return null;
  type Item = { id: string; eTag?: string; webUrl?: string; folder?: unknown; parentReference?: { driveId?: string } };
  const got = await x.call<Item>({ method: "GET", path: `/drives/${driveId}/items/${unter}:/${encodePath(als)}?$select=id,eTag,webUrl,folder,parentReference` }, [404]);
  if (got.status !== 200 || !got.body.folder) return null;
  const item = got.body;
  // i18n-ignore (Protokoll, ohne Namen und Pfade)
  appLog("info", "ablage", `Ordner ${kurz(f.id)}: erster Versuch kam an (Antwort verloren), übernommen und wird umbenannt – kein zweiter`);
  merkeOnline(f, item.id);
  const follow: GraphOp[] = [{ key: `file.patch:${f.id}`, kind: "file.patch", ref: f.id, ...dateiAenderung({ name: als, parentId: vorher }, f) }];
  return { status: "done", apply: (s) => patchItem(s.files, f.id, (y) => void (y.graph = { id: item.id, etag: item.eTag, webUrl: item.webUrl, extra: { driveId: item.parentReference?.driveId ?? driveId } })), follow };
}

/**
 * Umbenennen bzw. Verschieben eines Eintrags, der zuerst in Microsoft 365 entstand und noch nicht über OneDrive auf der
 * Platte ist (`cloudFirst`, #370): per Graph; den Elternordner kennt oft nur die Platte – dann über den Pfad.
 */
/**
 * Datei ohne gemerkten cTag (Bestand bis 0.1.103): vor dem Umbenennen nachsehen. Steht online noch die gemerkte Fassung,
 * gilt deren cTag weiter, denn Umbenennen ändert den Inhalt nicht. Ein späteres Speichern hält dann nicht an mir selbst
 * an. Hat jemand inzwischen geändert, bleibt es bei der Fassung von vorher (#419).
 */
/** Dateien, die SharePoint nach dem Hochladen selbst nachbearbeitet (Dokumenteigenschaften) */
const OFFICE = /\.(docx?|docm|dotx|xlsx?|xlsm|xltx|pptx?|pptm|potx|vsdx)$/i;

// Nur eine Namensänderung kollidiert mit Umbenennen. Den geprüften Stand bis zum PATCH schützen.
async function vorUmbenennen(x: Exec, f: FileNode, path: string, op: GraphOp, rename: boolean): Promise<{ cTag?: string; headers?: GraphRequest["headers"] } | null> {
  const ohneCTag = f.kind === "file" && !f.graph?.extra?.cTag && !!f.graph?.etag;
  if (!rename && !ohneCTag) return {};
  const da = await x.call<{ name: string; eTag?: string; cTag?: string }>({ method: "GET", path: `${path}?$select=id,eTag,cTag,name` }, [404]);
  if (da.status === 404) return rename ? null : {};
  const { name, eTag, cTag } = da.body;
  const passt = typeof op.base?.name === "string" ? name === op.base.name : eTag === f.graph?.etag;
  if (rename && (!eTag || (!passt && name !== f.name))) return null;
  return { cTag: ohneCTag && eTag === f.graph?.etag ? cTag : undefined, headers: rename && eTag ? { "if-match": eTag } : undefined };
}
const namenskonflikt = (f: FileNode): ExecResult => ({ status: "conflict", text: tr("sync.wasChangedInOnedriveSharepoint", { name: f.name }) });

const umbenannt = (eTag: string | undefined, cTag: string | undefined) => (y: FileNode) => {
  if (!y.graph) return;
  y.graph.etag = eTag;
  if (cTag && !y.graph.extra?.cTag) y.graph.extra = { ...y.graph.extra, cTag };
};

async function patchOnline(x: Exec, op: GraphOp, f: FileNode, moved: boolean, rename: boolean): Promise<ExecResult> {
  if (!f.graph) x.defer(tr("sync.folderIsStillBeingCreated2"));
  const graph = f.graph!;
  const root = x.s.fileRoots.find((r) => r.id === f.rootId);
  const storage = root?.storage;
  if (!storage || storage.kind === "network") return { status: "failed", text: tr("taskAtt.err.notInCloud") };
  let driveId = graph.extra?.driveId;
  let parentReference: { id: string } | undefined;
  if (moved || !driveId) {
    const place = await resolveStorage(x.t, storage);
    driveId ??= place.driveId;
    if (moved) {
      const parent = f.parentId ? x.s.files.find((y) => y.id === f.parentId) : undefined;
      if (f.parentId && !parent) return gone();
      if (!parent) parentReference = { id: place.itemId };
      else if (parent.graph?.id) parentReference = { id: parent.graph.id };
      else {
        const rel = relativePath(x.s, parent).split("\\").join("/");
        const there = await x.call<{ id: string }>({ method: "GET", path: `/drives/${place.driveId}/items/${place.itemId}:/${encodePath(rel)}?$select=id` }, [404]);
        if (there.status === 404) x.defer(tr("sync.folderIsStillBeingCreated2"));
        parentReference = { id: there.body.id };
      }
    }
  }
  if (op.data?.ersatz && parentReference) return ersetzen(x, op, f, driveId!, parentReference.id, rename);
  const stand = await vorUmbenennen(x, f, `/drives/${driveId}/items/${graph.id}`, op, rename);
  if (!stand) return namenskonflikt(f);
  // außenwirkung: niemand – Nutzer benennt bzw. verschiebt einen eben angelegten Eintrag in der eigenen bzw. Projektablage
  const res = await x.call<{ eTag?: string }>({ method: "PATCH", path: `/drives/${driveId}/items/${graph.id}`, headers: stand.headers, body: { ...(rename ? { name: f.name } : {}), ...(parentReference ? { parentReference } : {}) } }, [404, 409, 412]);
  if (res.status === 412) return namenskonflikt(f);
  // online inzwischen gelöscht: der Abgleich zeigt es
  if (res.status === 404) return gone();
  if (res.status === 409) return { status: "conflict", text: tr("sync.alreadyExistsInTheDestination", { name: f.name }) };
  // i18n-ignore (Protokoll, ohne Namen und Pfade)
  appLog("info", "ablage", `${f.kind === "folder" ? "Ordner" : "Datei"} ${kurz(f.id)} online ${moved ? "verschoben" : "umbenannt"} (noch nicht über OneDrive gebracht)`);
  return done((s) => patchItem(s.files, f.id, umbenannt(res.body?.eTag, stand.cTag)));
}

/**
 * Ordner, der wegen des Schreibschutzes online entsteht (#334, `onlineAbgelegt`): über den Pfad im Ordner der Ablage,
 * Teil für Teil (fehlende Elternordner mit, vorhandene übernommen) – der Elternordner hat keine Graph-ID, er war nur
 * auf der Platte bekannt.
 */
async function createFolderByPath(x: Exec, f: FileNode, op: GraphOp): Promise<ExecResult> {
  const root = x.s.fileRoots.find((r) => r.id === f.rootId);
  const storage = root?.storage;
  if (!storage || storage.kind === "network") return { status: "failed", text: tr("taskAtt.err.notInCloud") };
  type Item = { id: string; eTag?: string; webUrl?: string; parentReference?: { driveId?: string } };
  const place = await resolveStorage(x.t, storage);
  const early = await frueherAngelegt(x, op, f, place.driveId);
  if (early) return early;
  const rel = relativePath(x.s, f).split("\\").join("/");
  // schon da (früherer Versuch, Kollege, OneDrive): übernehmen
  const there = await x.call<Item>({ method: "GET", path: `/drives/${place.driveId}/items/${place.itemId}:/${encodePath(rel)}?$select=id,eTag,webUrl,parentReference` }, [404]);
  let item: Item | undefined = there.status === 200 ? there.body : undefined;
  let parent = place.itemId;
  if (!item) {
    const segs = rel.split("/").filter(Boolean);
    for (const [i, seg] of segs.entries()) {
      if (i === segs.length - 1 && f.kind === "folder") await merkeVersuch(x, f, seg, parent);
      // außenwirkung: niemand – neuer Ordner in der Ablage, lokal nicht sicher (#334), Nutzer bzw. Automation legt ab
      const made = await x.call<Item>({ method: "POST", path: `/drives/${place.driveId}/items/${parent}/children`, body: { name: seg, folder: {}, "@microsoft.graph.conflictBehavior": "fail" } }, [409]);
      item = made.status === 409 ? (await x.call<Item>({ method: "GET", path: `/drives/${place.driveId}/items/${parent}:/${encodePath(seg)}?$select=id,eTag,webUrl,parentReference` })).body : made.body;
      parent = item.id;
    }
  }
  if (!item) return gone();
  const got = item;
  // i18n-ignore (Protokoll, nicht für Nutzer)
  appLog("info", "ablage", `Ordner online angelegt (lokal nicht sicher) ${kurz(f.id)}, Pfad ${rel.split("/").length} Teile`);
  merkeOnline(f, got.id);
  const follow = nachziehen(x, f, f.name);
  return { ...done((s) => patchItem(s.files, f.id, (y) => void (y.graph = { id: got.id, etag: got.eTag, webUrl: got.webUrl, extra: { driveId: got.parentReference?.driveId ?? place.driveId } }))), ...(follow.length ? { follow } : {}) };
}

/**
 * Gleichnamiger Mailanhang, Wiederholung einer Automation oder verlorene Antwort (#417). Die Größe grenzt nur ein.
 * Zum Vergleich die Bytes genau dieser ID lesen. Ohne Leserecht lieber eine Kopie, bei Netzausfall später erneut.
 */
async function gleicherInhalt(x: Exec, driveId: string, pfad: string, size: number, bytes: () => Uint8Array): Promise<DriveItemRes | null> {
  const da = await x.call<DriveItemRes>({ method: "GET", path: `${pfad}?$select=id,eTag,cTag,webUrl,size,parentReference,folder` }, [400, 403, 404]);
  if (da.status !== 200 || da.body.folder || da.body.size !== size) return null;
  const inhalt = await x.call<string>({ method: "GET", path: `/drives/${driveId}/items/${da.body.id}/content`, responseType: "base64" }, [400, 403, 404, 409, 423]);
  return inhalt.status === 200 && typeof inhalt.body === "string" && sameBytes(base64ToBytes(inhalt.body), bytes()) ? da.body : null;
}

const jetztDa = (x: Exec, id: ID) => (x.ctx.jetzt?.() ?? x.s).files.find((y) => y.id === id);

/**
 * Kopie einer hier nie geladenen Datei: Bytes des Originals (Base64), genau in der Fassung beim Kopieren. Sonst ein
 * Ergebnis: Original gelöscht oder seitdem geändert (nie still den neuen Stand in ein anderes Projekt geben, #426), oder
 * die Kopie hat inzwischen eigenen Inhalt bzw. ist wieder weg.
 */
async function ausOriginal(x: Exec, f: FileNode): Promise<string | ExecResult> {
  const pfad = `/drives/${f.kopieVon!.driveId}/items/${f.kopieVon!.itemId}`;
  const von = await x.call<string>({ method: "GET", path: `${pfad}/content`, responseType: "base64", timeoutMs: drivePutTimeout(f.size ?? 0) }, [404]);
  // nach dem Laden nachsehen: gleiche Fassung = auch die Bytes sind die von damals
  const meta = von.status === 404 ? von : await x.call<{ eTag?: string; cTag?: string }>({ method: "GET", path: `${pfad}?$select=id,eTag,cTag` }, [404]);
  const da = jetztDa(x, f.id);
  if (!da || da.trashedAt) return gone();
  if (da.content) return done((s) => patchItem(s.files, f.id, (y) => void delete y.kopieVon), undefined, [{ key: `file.upload:${f.id}`, kind: "file.upload", ref: f.id }]);
  if (meta.status === 404) return originalWeg(f, tr("sync.contentOfNotFound", { name: f.name }));
  return originalGeaendert(f.kopieVon!, meta.body as { eTag?: string; cTag?: string }) ? originalWeg(f, tr("sync.changedSinceCopy", { name: f.name })) : (von.body as string);
}
/** Kein leerer Eintrag ohne Original; die Person erfährt es. Eigener Inhalt bleibt */
const originalWeg = (f: FileNode, text: string): ExecResult => ({
  status: "failed",
  text,
  apply: (s) => void (s.files = s.files.filter((y) => y.id !== f.id || !!y.content)),
});

/** In Microsoft 365 gelöscht: der Eintrag liegt im Papierkorb der App, die Kennung bleibt fürs Zurückholen dort (graph/map.ts) */
function onlineWeg(y: FileNode) {
  const at = new Date().toISOString();
  y.onlineGeloescht = at;
  y.trashedAt ??= at;
}

/**
 * In der App zurückgeholt, was hier online gelöscht wurde (#428): Die App legt nichts neu an, übernimmt nichts und verschiebt
 * nichts. Holt es jemand aus dem Papierkorb von Microsoft 365 zurück, ist es wieder dasselbe Objekt; sonst liegt es weiter hier
 */
async function zurueckgeholt(x: Exec, f: FileNode): Promise<ExecResult> {
  const da = await x.call({ method: "GET", path: `/drives/${f.graph!.extra!.driveId}/items/${f.graph!.id}?$select=id` }, [404]);
  if (da.status !== 404) return gone();
  return { status: "failed", text: tr("sync.onlyInMicrosoftBin", { name: f.name }), apply: (s) => patchItem(s.files, f.id, onlineWeg) };
}

/** Neue Datei hochladen, ohne eine vorhandene gleichen Namens zu überschreiben. Bei Kollision unter „Name (2)“ ablegen. */
async function uploadNew(x: Exec, f: FileNode, driveId: string, parent: string, req: Pick<GraphRequest, "bodyText" | "bodyBase64" | "contentType">): Promise<ExecResult> {
  type Item = { id: string; eTag?: string; cTag?: string; webUrl?: string; size?: number; name?: string };
  const size = req.bodyText !== undefined ? new TextEncoder().encode(req.bodyText).length : Math.floor(((req.bodyBase64 ?? "").length * 3) / 4) - ((req.bodyBase64 ?? "").endsWith("==") ? 2 : (req.bodyBase64 ?? "").endsWith("=") ? 1 : 0);
  const at = `/drives/${driveId}/items/${parent}:/`;
  const adopt = (item: Item, name: string, neu = false) => (
    merkeOnline(f, item.id),
    inzwischenWeg(x, f, item, driveId, neu) ??
    done(
      (s) =>
        patchItem(s.files, f.id, (y) => {
          y.graph = { id: item.id, etag: item.eTag, webUrl: item.webUrl, extra: { driveId, ...(item.cTag ? { cTag: item.cTag } : {}) } };
          // „Name (2)“ übernehmen, eine Umbenennung während des Hochladens nicht zurücknehmen
          if (name !== f.name && y.name === f.name) y.name = name;
          delete y.kopieVon;
          // Kopie einer Datei von der Platte: ab jetzt gilt ihr eigener Inhalt online, nicht mehr die Datei des Originals
          if (y.content?.type === "blob" && y.content.key.startsWith("local:")) delete y.content;
          clearConflict(y);
        }),
      name !== f.name ? tr("sync.uploadedUnderOtherName", { name: f.name, other: name }) : undefined,
      nachziehen(x, f, name),
    )
  );
  // in der Übertragungsliste (still, die Liste klappt nicht auf) und als Fortschritt an der Datei; endgültige Fehler
  // bleiben dort stehen, „später erneut“ (offline, gedrosselt) nicht – der nächste Versuch zeigt sich neu (#300)
  const transfer = startTransfer({ name: f.name, kind: "upload", total: size, nodeId: f.id, quiet: true });
  try {
    for (let n = 1; n <= 20; n += 1) {
      const name = n === 1 ? f.name : numberedName(f.name, n);
      // außenwirkung: niemand – neue Datei in der eigenen bzw. Projektablage, Nutzer hat sie angelegt oder eingefügt
      const res = await x.call<Item>({ method: "PUT", path: `${at}${encodePath(name)}:/content?@microsoft.graph.conflictBehavior=fail`, ...req }, [409]);
      if (res.status !== 409) {
        transfer.done({ name });
        return adopt(res.body, name, true);
      }
      if (x.ctx.unknown || isResumed(f.id) || f.sourceMailId) {
        const da = await gleicherInhalt(x, driveId, at + encodePath(name), size, () => req.bodyText !== undefined ? new TextEncoder().encode(req.bodyText) : base64ToBytes(req.bodyBase64 ?? ""));
        if (da) return (transfer.done({ name }), adopt(da, name));
      }
    }
  } catch (error) {
    const later = !(error instanceof Stop) || ["retry", "offline", "defer", "auth"].includes(error.result.status);
    if (later) removeTransfer(transfer.id);
    else transfer.fail("text" in error.result ? error.result.text : error.result.status);
    throw error;
  }
  const text = tr("sync.alreadyExistsInTheDestination", { name: f.name });
  transfer.fail(text);
  return { status: "failed", text };
}

/** Nach endgültigem Fehler: so oft nachsehen, ob der OneDrive-Client die Datei hochgeladen hat (1, 2, 4 … 30 min) */
const CLOUD_LOOKS = 10;

/** Bis zu dieser Größe ein einfacher PUT an Graph statt Upload-Sitzung (Graph: „simple upload“ bis 4 MB, FUND 127) */
const SIMPLE_MAX = 4 * 1024 * 1024;
/**
 * So oft darf ein Upload ohne Antwort bleiben, während Graph sonst antwortet (uploadUrl einer Sitzung nicht erreichbar,
 * einfacher PUT über langsame Leitung), dann gilt er als gescheitert
 */
const CHUNK_FAILS = 3;

/** Stückgröße der Pfad-Uploads (#308): Vielfaches von 320 KiB (Graph), klein genug für sichtbaren Fortschritt */
const FIRST_CHUNK = 320 * 1024;

/**
 * Datei einer Aufgabe zuerst in Microsoft 365 (`cloudFirst`, #308, Rückmeldung 04.12.2026): über den Pfad im Projektordner der
 * Bibliothek hochladen (Upload-Sitzung, Ordner entstehen mit), auch wenn der OneDrive-Client dieses Geräts die Ablage
 * synchronisiert – vorher landete das Bild nur im Sync-Ordner und der Planner-Verweis wartete auf dessen Hochladen.
 * Mit dem zurückgegebenen driveItem steht die Adresse fest; der Verweis folgt im selben Abgleich (task.attachments).
 * Fortschritt in Bytes an der Datei und still in der Übertragungsliste; „später erneut“ (429, offline) hinterlässt dort
 * nichts, Endgültiges bleibt als Fehler stehen (plus Hinweis der Warteschlange mit „Erneut versuchen“).
 */
async function uploadCloudFirst(x: Exec, f: FileNode): Promise<ExecResult> {
  const root = x.s.fileRoots.find((r) => r.id === f.rootId);
  const storage = root?.storage;
  if (!storage || storage.kind === "network") return { status: "failed", text: tr("taskAtt.err.notInCloud") };
  const original = !f.content && f.kopieVon && !f.cloudFailed ? await ausOriginal(x, f) : null;
  if (original !== null && typeof original !== "string") return original;
  const b64 = original !== null ? original : f.content?.type === "blob" ? await x.ctx.blob?.(f.content.key, true) : f.content?.type === "text" ? textToBase64(f.content.text) : null;
  // leere Datei (Base64 "") ist ein Inhalt (#372)
  if (b64 == null) return { status: "failed", text: tr("sync.contentOfNotFound", { name: f.name }) };
  const data = base64ToBytes(b64);
  // nach endgültigem Fehler liegt die Datei im Sync-Ordner (cloudFailed): nicht noch einmal über Graph hochladen – das gäbe
  // im OneDrive eine Konfliktkopie –, sondern nachsehen, ob der OneDrive-Client sie schon hochgeladen hat
  if (f.cloudFailed) {
    const place = await resolveStorage(x.t, storage);
    const rel = relativePath(x.s, f).split("\\").join("/");
    const there = await x.call<{ id: string; eTag?: string; webUrl?: string; size?: number; parentReference?: { driveId?: string } }>({ method: "GET", path: `/drives/${place.driveId}/items/${place.itemId}:/${encodePath(rel)}?$select=id,eTag,webUrl,size,parentReference` }, [404]);
    if (there.status !== 200) {
      // höchstens CLOUD_LOOKS-mal mit wachsendem Abstand; dann endgültig (Hinweis mit „Erneut versuchen“, das von vorn
      // zählt) – lädt auch OneDrive nie hoch (403), fragt die App sonst ewig (Wache 08:43)
      const n = (f.cloudLooks ?? 0) + 1;
      // i18n-ignore (Protokoll, nicht für Nutzer)
      appLog("info", "aufgabe-bild", `nach Fehler noch nicht oben ${kurz(f.id)} (${n}/${CLOUD_LOOKS})`);
      if (n >= CLOUD_LOOKS) return { status: "failed", text: tr("taskImg.err.notUploaded"), apply: (d) => patchItem(d.files, f.id, (y) => void delete y.cloudLooks) };
      return { status: "retry", error: tr("taskAtt.wait.upload"), afterMs: Math.min(30 * 60_000, 60_000 * 2 ** (n - 1)), apply: (d) => patchItem(d.files, f.id, (y) => void (y.cloudLooks = n)) };
    }
    const item = there.body;
    // i18n-ignore (Protokoll, nicht für Nutzer)
    appLog("info", "aufgabe-bild", `nach Fehler vom Sync-Ordner hochgeladen ${kurz(f.id)}`);
    return done((s) =>
      patchItem(s.files, f.id, (y) => {
        y.graph = { id: item.id, etag: item.eTag, webUrl: item.webUrl, extra: { driveId: item.parentReference?.driveId ?? place.driveId } };
        delete y.cloudFailed;
        delete y.cloudLooks;
      }),
    );
  }
  const transfer = startTransfer({ name: f.name, kind: "upload", total: data.length, nodeId: f.id, quiet: true });
  const started = Date.now();
  type Item = { id: string; eTag?: string; webUrl?: string; size?: number; parentReference?: { driveId?: string } };
  // bis 4 MB ein einfacher PUT an Graph – derselbe Host wie jeder andere Aufruf, ohne uploadUrl und Content-Range
  // (FUND 127: die Upload-Sitzung scheiterte im Windows-Vorlauf an der Vorabanfrage für content-range); größere in Stücken
  const simple = !x.t.uploadChunk || data.length <= SIMPLE_MAX;
  /** einfacher PUT: klein, oder Microsoft lehnt Upload-Sitzungen im Laufwerk ab (#378, Weg fürs Protokoll) */
  let put = simple;
  let putWeg: string | undefined;
  /** Graph hat die Upload-Sitzung angelegt (erreichbar) – scheitert danach nur die uploadUrl, ist das kein „offline“ */
  let session = false;
  /** Ordner der Ablage in Graph: kurze Nachfrage nach einem Status 0 (Graph erreichbar = Leitung zu langsam bzw. Upload weg) */
  let probe: string | undefined;
  try {
    const place = await resolveStorage(x.t, storage);
    probe = `/drives/${place.driveId}/items/${place.itemId}?$select=id`;
    const rel = relativePath(x.s, f).split("\\").join("/");
    const dir = rel.split("/").slice(0, -1).join("/");
    const at = (name: string) => `/drives/${place.driveId}/items/${place.itemId}:/${encodePath(dir ? `${dir}/${name}` : name)}:`;
    const adopt = (item: Item, name: string, schonOben = false, neu = false) => {
      transfer.done({ name });
      // Beleg gegen echtes Microsoft 365 im Diagnose-ZIP (#308): Weg, Größe, Dauer, Kurz-ID – keine Namen
      // i18n-ignore (Protokoll, nicht für Nutzer)
      if (schonOben) appLog("info", "ablage", `schon online (gleicher Name und Inhalt), übernommen statt doppelt ${kurz(f.id)} ${Math.round(data.length / 1024)} kB`);
      // i18n-ignore (Protokoll, nicht für Nutzer)
      else appLog("info", f.onlineAbgelegt ? "ablage" : "aufgabe-bild", `hochgeladen (graph${f.onlineAbgelegt ? ", lokal nicht sicher" : ""}) ${kurz(f.id)} ${Math.round(data.length / 1024)} kB in ${Date.now() - started} ms${put ? ", ein PUT" : `, ${Math.ceil(data.length / FIRST_CHUNK)} Stücke`}`);
      merkeOnline(f, item.id);
      const weg = inzwischenWeg(x, f, item, item.parentReference?.driveId ?? place.driveId, neu && !schonOben);
      if (weg) return weg;
      return done(
        (s) =>
          patchItem(s.files, f.id, (y) => {
            y.graph = { id: item.id, etag: item.eTag, webUrl: item.webUrl, extra: { driveId: item.parentReference?.driveId ?? place.driveId } };
            if (name !== f.name && y.name === f.name) y.name = name;
            delete y.kopieVon;
            delete y.cloudChunkFails;
          }),
        name !== f.name ? tr("sync.uploadedUnderOtherName", { name: f.name, other: name }) : undefined,
        nachziehen(x, f, name),
      );
    };
    const sameThere = (name: string) => gleicherInhalt(x, place.driveId, at(name).slice(0, -1), data.length, () => data);
    for (let n = 1; n <= 20; n += 1) {
      const name = n === 1 ? f.name : numberedName(f.name, n);
      if (x.ctx.unknown) {
        const da = await sameThere(name);
        if (da) return adopt(da, name, true);
      }
      if (!put) {
        // außenwirkung: niemand – neue Datei im Projektordner, Nutzer hat sie an eine Aufgabe eingefügt bzw. gezogen
        const created = await driveUploadSession(x, at(name), name, data.length, "aufgaben");
        if (created.status === 409) {
          const same = !x.ctx.unknown && (f.sourceMailId || isResumed(f.id)) ? await sameThere(name) : null;
          if (same) return adopt(same, name, true);
          continue;
        }
        if (created.status === "session") {
          session = true;
          const last = await sendChunks(x, created.uploadUrl, data, name, "aufgaben", { transfer, chunk: FIRST_CHUNK, countOutside: true });
          const item = last?.body as Item | undefined;
          uploadWeg("aufgaben", created.weg, data.length);
          if (item?.id) return adopt(item, name, false, true);
          const found = await x.call<Item>({ method: "GET", path: `${at(name).slice(0, -1)}?$select=id,eTag,webUrl,size,parentReference` });
          return adopt(found.body, name, false, true);
        }
        // Microsoft lehnt Upload-Sitzungen hier ab (#378): einfacher PUT bis zur Grenze
        put = true;
        putWeg = created.weg;
      }
      // außenwirkung: niemand – neue Datei im Projektordner, Nutzer hat sie an eine Aufgabe eingefügt bzw. gezogen
      const res = await x.call<Item>({ method: "PUT", path: `${at(name)}/content?@microsoft.graph.conflictBehavior=fail`, bodyBase64: b64, contentType: f.mime ?? "application/octet-stream", timeoutMs: drivePutTimeout(data.length) }, [409]);
      if (res.status === 409) {
        const same = !x.ctx.unknown && (f.sourceMailId || isResumed(f.id)) ? await sameThere(name) : null;
        if (same) return (transfer.progress(data.length, data.length), adopt(same, name, true));
        continue;
      }
      transfer.progress(data.length, data.length);
      if (putWeg) uploadWeg("aufgaben", putWeg, data.length);
      return adopt(res.body, name, false, true);
    }
  } catch (error) {
    const why = error instanceof Stop ? ("text" in error.result ? error.result.text : "error" in error.result ? String(error.result.error) : error.result.status) : String(error);
    const http = /:\s(\d{3})\b/.exec(why)?.[1] ?? (error instanceof Stop ? error.result.status : "netz");
    // Graph antwortet (Sitzung angelegt), nur die uploadUrl ist nicht erreichbar: höchstens CHUNK_FAILS-mal, dann
    // endgültig (Datei auf die Platte, Hinweis) – nie endlos „später erneut“ mit „Wird hochgeladen“ (FUND 127)
    const zero = error instanceof Stop && (error.result.status === "offline" || (error.result.status === "retry" && /: 0\b/.test(why)));
    // einfacher PUT ohne Antwort: nur zählen, wenn Graph sonst antwortet – sonst ist das Gerät wirklich offline
    const graphUp = zero && !session && !!probe && (await x.t.request({ method: "GET", path: probe }).then((r) => r.status === 200, () => false));
    const unreachable = zero && (session || graphUp);
    const tries = unreachable ? (f.cloudChunkFails ?? 0) + 1 : 0;
    const later = unreachable ? tries < CHUNK_FAILS : !(error instanceof Stop) || ["retry", "offline", "defer", "auth"].includes(error.result.status);
    // i18n-ignore (Protokoll, nicht für Nutzer)
    appLog("warn", "aufgabe-bild", `hochladen (graph) ${later ? "später erneut" : "fehlgeschlagen"} ${kurz(f.id)} HTTP ${http}${unreachable ? ` (${session ? "uploadUrl nicht erreichbar" : "Upload nicht angekommen"}, ${tries}/${CHUNK_FAILS})` : ""} nach ${Date.now() - started} ms`);
    if (later) {
      removeTransfer(transfer.id);
      // `unknown`: das letzte Stück kann angekommen sein, nur die Antwort nicht – vor dem nächsten Versuch nachsehen (#309)
      if (unreachable) return { status: "retry", error: why, unknown: true, afterMs: 30_000 * tries, apply: (d) => patchItem(d.files, f.id, (y) => void (y.cloudChunkFails = tries)) };
      throw error;
    }
    if (unreachable) {
      const text = tr("taskImg.err.notUploaded");
      transfer.fail(text);
      return failedHere(x, f, text);
    }
    const text = "text" in (error as Stop).result ? ((error as Stop).result as { text: string }).text : why;
    transfer.fail(text);
    return failedHere(x, f, text);
  }
  const text = tr("sync.alreadyExistsInTheDestination", { name: f.name });
  // i18n-ignore (Protokoll, nicht für Nutzer)
  appLog("warn", "aufgabe-bild", `hochladen (graph) fehlgeschlagen ${kurz(f.id)} HTTP 409 (20 Namen belegt)`);
  transfer.fail(text);
  return failedHere(x, f, text);
}

/**
 * Endgültig gescheitert (Hinweis mit „Erneut versuchen“). Synchronisiert dieses Gerät die Ablage, kommt die Datei doch
 * auf die Platte in den Eingangsordner (`cloudFailed`, platform/localfs `planOps`) – sie hängt nie nur im Gerätespeicher
 */
function failedHere(x: Exec, f: FileNode, text: string): ExecResult {
  const synced = syncedOn(x, f.rootId);
  return {
    status: "failed",
    text,
    apply: (d) =>
      patchItem(d.files, f.id, (y) => {
        delete y.cloudChunkFails;
        if (synced) y.cloudFailed = true;
      }),
  };
}

/**
 * Hauptablage verlegt: In die alte Einrichtungsdatei kommt `movedTo`, damit Kollegen, deren Abgleich zuerst den alten
 * Ort liest, dem neuen Ort folgen (pull.ts `findSetup`). Vorher lasen sie die alte Datei weiter und sahen keine Änderung
 * mehr (Prüfung Übernahme 21.11.2026). Nur die eigene Einrichtung: gleicher Ursprung, eigener App-Ordner, oder – ältere
 * Einrichtung ohne Ursprung, z. B. in der Team-Ablage – unverändert seit dem Lesen (gleicher ETag). Inhalt = der neue
 * Stand (ältere App-Stände, die `movedTo` nicht kennen, lesen so nicht den alten). Fehlende Rechte o. Ä. stören nicht.
 */
async function forwardSetup(x: Exec, oldPath: string, anchor: string, doc: Record<string, unknown> & { setup?: { origin?: { at?: string } } }, readEtag: string | undefined) {
  const meta = await x.call<{ eTag?: string }>({ method: "GET", path: `${oldPath}?$select=id,eTag` }, [403, 404]);
  if (meta.status !== 200) return;
  // kodierung-ok: eigene JSON-Datei der App (alte .bergwork/einrichtung.json, immer UTF-8)
  const content = await x.call<string>({ method: "GET", path: `${oldPath}:/content`, responseType: "text" }, [403, 404]);
  let old: Record<string, unknown> & { setup?: { origin?: { at?: string } } };
  try {
    old = JSON.parse(typeof content.body === "string" ? content.body : JSON.stringify(content.body));
  } catch {
    return;
  }
  const originAt = doc.setup?.origin?.at;
  const sameOrigin = !!originAt && old.setup?.origin?.at === originAt;
  const unchanged = !old.setup?.origin?.at && !!readEtag && meta.body.eTag === readEtag;
  if (!APPROOT.test(oldPath) && !sameOrigin && !unchanged) {
    // i18n-ignore (Protokoll, nicht für Nutzer)
    appLog("warn", "einrichtung", "alter Ort der Einrichtung inzwischen geändert bzw. fremd – keine Weiterleitung geschrieben");
    return;
  }
  // neuere Fassung (höheres Format, anderer App-Stand) nicht anfassen
  if (newerDoc(old, "einrichtung.json")) return; // i18n-ignore (Dateiname)
  const res = await putJson(x, oldPath, { ...doc, movedTo: { anchor } }, meta.body.eTag, [403, 404, 409, 412, 423]);
  // i18n-ignore (Protokoll, nicht für Nutzer)
  appLog(res.status < 300 ? "info" : "warn", "einrichtung", `Weiterleitung am alten Ort der Einrichtung ${dateiOrt(oldPath)} → ${kurz(anchor.split("/").pop())}: HTTP ${res.status}, ETag ${etagWechsel(meta.body.eTag, (res.body as { eTag?: string } | null)?.eTag)}`);
}

/** Wurzeln, in die ein Wegweiser gehört: Bibliothek der Hauptablage, Ablage des gemeinsamen Teams */
function signTargets(storage: StorageLocation, teamId: string | undefined): string[] {
  return [`/drives/${storage.driveId}/root`, ...(teamId ? [`/groups/${teamId}/drive/root`] : [])];
}

/**
 * Wegweiser in die Wurzel der Bibliothek der Hauptablage und in die Ablage des gemeinsamen Teams: so finden
 * Kollegen die Einrichtung, auch wenn die Hauptablage ein Unterordner ist (pull.ts `findSetup`). Fehlende
 * Schreibrechte an einer Wurzel stören nicht (Beitritt dann über Ordnerwahl/Link). Liefert die geschriebenen Ziele.
 */
async function writeWegweiser(x: Exec, storage: StorageLocation, targets: string[], company: string, originAt: string | undefined): Promise<{ written: string; foreign: boolean; rival?: RivalSign }> {
  const sign = { format: 1, einrichtung: { driveId: storage.driveId, itemId: storage.itemId }, company };
  let foreign = false;
  let rival: RivalSign | undefined;
  for (const base of targets) {
    // Zeigt der vorhandene Wegweiser auf eine andere, lesbare Einrichtung (anderer Ursprung), nicht überschreiben – sonst
    // landeten neue Kollegen bei der zweiten „Firma“ (Prüfung Übernahme 21.11.2026). Sichtbar als zweite Einrichtung
    // (Banner „Vergleichen“), nicht nur im Protokoll.
    for (let attempt = 0; attempt < 3; attempt += 1) {
      const there = await signAt(x, base, storage, originAt);
      if (there.foreign) {
        foreign = true;
        rival ??= there.foreign;
        // i18n-ignore (Protokoll, nicht für Nutzer)
        appLog("warn", "einrichtung", `Wegweiser ${base.startsWith("/groups") ? "Team-Ablage" : "Bibliothekswurzel"} ${dateiOrt(base)}: zeigt auf eine andere Einrichtung (${kurz(there.foreign.anchor.split("/").pop())}) – nicht überschrieben`);
        break;
      }
      if (there.newer) {
        // i18n-ignore (Protokoll, nicht für Nutzer)
        dateiLog("warn", "wegweiser.json", dateiOrt(base), "nicht geschrieben: stammt von einer neueren App-Fassung");
        break;
      }
      // bedingt: ändert ihn jemand gleichzeitig (zwei richten zugleich ein), von vorn prüfen statt zu überschreiben
      const res = await x.call({ method: "PUT", path: `${base}:/.bergwork/wegweiser.json:/content${there.etag ? "" : "?@microsoft.graph.conflictBehavior=fail"}`, bodyText: JSON.stringify({ ...there.doc, ...sign }, null, 2), contentType: "application/json", headers: there.etag ? { "if-match": there.etag } : undefined }, [403, 404, 409, 412, 423]);
      if (res.status === 409 || res.status === 412) continue;
      // i18n-ignore (Protokoll, nicht für Nutzer)
      appLog(res.status < 300 ? "info" : "warn", "einrichtung", `Wegweiser ${base.startsWith("/groups") ? "Team-Ablage" : "Bibliothekswurzel"} ${dateiOrt(base)}: HTTP ${res.status}, ETag ${etagWechsel(there.etag, (res.body as { eTag?: string } | null)?.eTag)}, zeigt auf ${kurz(storage.itemId)}${attempt ? `; ${attempt + 1} Versuche` : ""}`);
      break;
    }
  }
  return { written: targets.join(","), foreign, ...(rival ? { rival } : {}) };
}

const parseJson = <T,>(body: unknown): T | null => {
  try {
    return (typeof body === "string" ? JSON.parse(body) : body) as T;
  } catch {
    return null;
  }
};

/**
 * Wegweiser an dieser Wurzel: ETag und Inhalt (zum bedingten Schreiben), `foreign` = zeigt auf eine andere Einrichtung,
 * die es noch gibt und die nicht unsere ist; `newer` = von einer neueren App-Fassung (nicht anfassen)
 */
async function signAt(x: Exec, base: string, storage: StorageLocation, originAt: string | undefined): Promise<{ etag?: string; doc?: Record<string, unknown>; foreign?: RivalSign; newer?: boolean }> {
  const meta = await x.call<{ eTag?: string }>({ method: "GET", path: `${base}:/.bergwork/wegweiser.json?$select=id,eTag` }, [403, 404]);
  if (meta.status !== 200) return {};
  // kodierung-ok: eigene JSON-Datei der App (.bergwork/wegweiser.json, immer UTF-8)
  const res = await x.call<string>({ method: "GET", path: `${base}:/.bergwork/wegweiser.json:/content`, responseType: "text" }, [403, 404]);
  if (res.status !== 200) return {};
  const doc = parseJson<Record<string, unknown>>(res.body) ?? {};
  if (newerDoc(doc, "wegweiser.json")) return { etag: meta.body.eTag, doc, newer: true };
  const at = (doc as unknown as Partial<Wegweiser>).einrichtung;
  if (!at?.driveId || !at.itemId || (at.driveId === storage.driveId && at.itemId === storage.itemId)) return { etag: meta.body.eTag, doc };
  // kodierung-ok: eigene JSON-Datei der App (.bergwork/einrichtung.json, immer UTF-8)
  const there = await x.call<string>({ method: "GET", path: `/drives/${at.driveId}/items/${at.itemId}:/.bergwork/einrichtung.json:/content`, responseType: "text" }, [403, 404]);
  if (there.status !== 200) return { etag: meta.body.eTag, doc };
  const other = parseJson<{ company?: { name?: string }; setup?: { origin?: { at?: string; name?: string } } }>(there.body);
  const origin = other?.setup?.origin?.at;
  if (!origin || origin === originAt) return { etag: meta.body.eTag, doc };
  return { etag: meta.body.eTag, doc, foreign: { anchor: `${at.driveId}/${at.itemId}`, company: other?.company?.name, by: other?.setup?.origin?.name, at: origin } };
}

/** LIESMICH in `.bergwork/` (der Ordner ist im Explorer sichtbar): nicht bearbeiten oder löschen */
async function writeReadme(x: Exec, setupFile: string) {
  const path = setupFile.replace(/einrichtung\.json$/, tr("einr.readmeName"));
  // still: Leseanleitung neben der Einrichtung: nur Komfort
  await x.call({ method: "PUT", path: `${path}:/content`, bodyText: tr("einr.readme"), contentType: "text/plain" }, [403, 404, 409, 423]).catch(() => undefined);
}

/** Eigene Änderung an der Einrichtung nicht gespeichert: Protokoll + Hinweis mit den nicht gespeicherten Werten */
function refuseSetup(reason: "steward" | "takenOver" | "noWrite", by: string, op: GraphOp): never {
  const ch = describeChanges(op.base, op.fields);
  const items = ch.items.length ? ch.items.join(", ") : tr("einr.notice.someSettings");
  const key = reason === "steward" ? "einr.sync.notSteward" : reason === "takenOver" ? "einr.sync.takenOver" : "einr.sync.noWrite";
  throw new Stop({ status: "failed", text: tr(key, { name: by, items }), apply: (d) => pushNotice(d, { kind: "setup", reason, by, items: ch.items, detail: ch.detail }) });
}

const samePersonRef = (a: { id?: string; email?: string } | undefined, p: Person | undefined) => !!a && !!p && (a.id === p.id || (!!a.email && !!p.email && a.email.toLowerCase() === p.email.toLowerCase()));

/** Dieser Eintrag gibt die Verwaltung weiter (Verwalter wechselt per „handover“) */
function isHandover(op: GraphOp): boolean {
  const next = (op.fields?.setup as { steward?: { via?: string } } | undefined)?.steward;
  const before = (op.base?.setup as { steward?: unknown } | undefined)?.steward;
  return next?.via === "handover" && !sameJson(before, next);
}

/** Dieser Eintrag enthält die eigene Übernahme (Verwalter wechselt zu mir, „takeover“) */
function isTakeover(op: GraphOp, me: Person | undefined): boolean {
  const next = (op.fields?.setup as { steward?: { id?: string; email?: string; via?: string } } | undefined)?.steward;
  const before = (op.base?.setup as { steward?: unknown } | undefined)?.steward;
  return next?.via === "takeover" && samePersonRef(next, me) && !sameJson(before, next);
}

/**
 * Einrichtung bedingt schreiben (If-Match) mit Wiederholung: Bei gleichzeitiger Änderung die aktuelle Fassung lesen,
 * prüfen, ob ich laut ihr noch schreiben darf (sonst Hinweis „übernommen“ statt Konflikt), und je Einstellung
 * zusammenführen (domain/setup-merge.ts) – eine Übernahme gewinnt. Datei gelöscht (Ordner `.bergwork` weg): neu anlegen.
 */
async function writeSetupDoc(x: Exec, path: string, doc: Record<string, unknown>, op: GraphOp, etag: string | undefined, me: Person | undefined) {
  const dropped: { items: string[]; detail: string } = { items: [], detail: "" };
  if (APPROOT.test(path)) return { res: await writeDoc(x, path, doc, op, etag), merged: false, dropped };
  const takeover = isTakeover(op, me);
  const stewardOf = (setup: Record<string, unknown> | undefined) => (setup?.steward as { name?: string; email?: string; via?: string } | undefined) ?? undefined;
  let body = doc;
  let tag = etag;
  let merged = false;
  let recreated = false;
  // Datei schon gelesen: vor dem Schreiben die aktuelle Fassung holen und zusammenführen wie bei 412 – nie aus dem
  // eigenen Stand neu schreiben, sonst gingen Felder einer neueren App-Fassung verloren (domain/doc-format.ts)
  let readFirst = !!tag;
  const keys = Object.keys(op.fields ?? {});
  const log = (level: "info" | "warn", msg: string) => dateiLog(level, "einrichtung.json", dateiOrt(path), msg); // i18n-ignore (Dateiname)
  for (let attempt = 0; attempt < 5; attempt += 1) {
    // neu: nur anlegen, wenn sie nicht inzwischen jemand anderes angelegt hat (gleichzeitig einrichten → 409, dann
    // wie 412 lesen; ist sie fremd, meldet `doc.setup` das, statt zu überschreiben)
    const res = readFirst
      ? ({ status: 412 } as Awaited<ReturnType<typeof putJson>>)
      : tag
        ? await putJson(x, path, body, tag, [412, 403, 404])
        : await x.call<{ id: string; eTag?: string; webUrl?: string; parentReference?: { driveId?: string } }>({ method: "PUT", path: `${path}:/content?@microsoft.graph.conflictBehavior=fail`, bodyText: JSON.stringify(body, null, 2), contentType: "application/json" }, [409, 403, 404]);
    readFirst = false;
    if (res.status === 409) {
      // kodierung-ok: eigene JSON-Datei der App (.bergwork/einrichtung.json, immer UTF-8)
      const there = await x.call<string>({ method: "GET", path: `${path}:/content`, responseType: "text" }, [404]);
      const origin = parseJson<{ setup?: { origin?: { at?: string } } }>(there.body)?.setup?.origin?.at;
      if (origin && origin !== (doc.setup as { origin?: { at?: string } } | undefined)?.origin?.at) {
        // i18n-ignore (Protokoll, nicht für Nutzer)
        log("warn", `nicht angelegt: dort liegt inzwischen eine andere Einrichtung (Ursprung ${kurz(origin)}, eigener ${kurz((doc.setup as { origin?: { at?: string } } | undefined)?.origin?.at)})`);
        throw new Stop({ status: "conflict", text: tr("einr.sync.foreignSetup") });
      }
    }
    if (res.status === 403) {
      const st = stewardOf(doc.setup as Record<string, unknown>);
      // i18n-ignore (Protokoll, nicht für Nutzer)
      log("warn", `nicht geschrieben: kein Schreibrecht am Ort (403); Schlüssel ${schluessel(keys)}`);
      refuseSetup("noWrite", st?.name || st?.email || "", op);
    }
    if (res.status === 404) {
      // mit ETag: Datei gelöscht → neu anlegen; ohne: der Ordner selbst fehlt (Hauptablage verschoben/gelöscht)
      if (tag && !recreated) {
        // i18n-ignore (Protokoll, nicht für Nutzer)
        log("warn", `Datei fehlt (404, gemerkt war ${etagKurz(tag)}) – lege neu an`);
        tag = undefined;
        recreated = true;
        continue;
      }
      // i18n-ignore (Protokoll, nicht für Nutzer)
      log("warn", "nicht geschrieben: Ordner der Einrichtung fehlt (404) – Hauptablage verschoben/gelöscht?");
      throw new Stop({ status: "failed", text: tr("einr.notice.setupGone"), apply: (d) => pushNotice(d, { kind: "setupGone", items: [] }) });
    }
    if (res.status !== 412 && res.status !== 409) {
      // i18n-ignore (Protokoll, nicht für Nutzer)
      log("info", `${recreated || !etag ? "angelegt" : "geschrieben"} ETag ${etagWechsel(tag, res.body?.eTag)}; Schlüssel ${schluessel(keys)}; ${merged ? "fremde Änderung seit eigenem Lesen – je Einstellung zusammengeführt" : "seit eigenem Lesen unverändert"}${dropped.items.length ? `; ${dropped.items.length} eigene Einstellungen verworfen (Übernahme/Widerspruch)` : ""}${attempt > 1 ? `; ${attempt} Versuche` : ""}${takeover ? "; Übernahme" : ""}`);
      return { res, merged, dropped };
    }
    const meta = await x.call<{ id?: string; eTag?: string; webUrl?: string; lastModifiedBy?: DriveUser; parentReference?: { driveId?: string } }>({ method: "GET", path: `${path}?$select=id,eTag,webUrl,lastModifiedBy,parentReference` }, [404]);
    // i18n-ignore (Dateiname)
    const remote = meta.status === 404 ? null : await readForWrite(x, path, meta.body, docLabel("einrichtung.json"));
    if (!remote) {
      tag = undefined;
      recreated = true;
      continue;
    }
    guardNewer(path, remote, meta.body.lastModifiedBy, undefined, (d) => forgetDoc(d, "setup"));
    const remoteSetup = (remote.setup ?? {}) as Record<string, unknown>;
    const view = { ...x.s, setup: remoteSetup } as unknown as State;
    const st = stewardOf(remoteSetup);
    if (takeover) {
      // schon übernommen von jemand anderem (zwei Chefs gleichzeitig): klar sagen, nicht zurückfallen
      if (st && !samePersonRef(st, me) && !canTakeOver(view, me)) {
        // i18n-ignore (Protokoll, nicht für Nutzer)
        log("warn", `nicht geschrieben: schon übernommen von ${kurz((st as { id?: string }).id ?? st.email)} (ETag ${etagKurz(meta.body.eTag)})`);
        refuseSetup("takenOver", st.name || st.email || "", op);
      }
    } else if (x.ctx.caps.account === "work" && st && !canManageCompany(me, view) && !(templatesOnly(op) && hasRight(view, "editTemplates"))) {
      // (Weitergeben: `view` ist die entfernte Fassung vor meiner Änderung – dort bin ich noch Verwalter)
      // i18n-ignore (Protokoll, nicht für Nutzer)
      log("warn", `nicht geschrieben: ich verwalte die Einrichtung laut Datei nicht (Verwalter ${kurz((st as { id?: string }).id ?? st.email)}, ${st.via ?? "?"}; ETag ${etagKurz(meta.body.eTag)}); Schlüssel ${schluessel(keys)}`);
      refuseSetup(st.via === "takeover" ? "takenOver" : "steward", st.name || st.email || "", op);
    }
    // seit dem eigenen Lesen hat niemand geschrieben (ETag gleich): die eigene Fassung gilt, nur Unbekanntes (neuere
    // App-Fassung) bleibt aus der Datei; sonst je Einstellung zusammenführen
    const unchanged = attempt === 0 && !!tag && meta.body.eTag === tag;
    const m = unchanged
      ? { doc: { ...remote, ...Object.fromEntries(Object.keys(op.fields ?? {}).map((k) => [k, overlay(op.base?.[k], doc[k], remote[k])])) }, dropped: { items: [] as string[], detail: "" } }
      : mergeSetupDoc({ remote, local: doc, fields: (op.fields ?? {}) as Record<string, unknown>, base: (op.base ?? {}) as Record<string, unknown>, takeover });
    body = m.doc;
    // nur wirklich fremde Änderungen machen die gespeicherte Fassung „zusammengeführt“ (neu lesen)
    if (meta.body.eTag !== tag || attempt > 0) merged = true;
    tag = meta.body.eTag;
    for (const it of m.dropped.items) if (!dropped.items.includes(it)) dropped.items.push(it);
    if (m.dropped.detail) dropped.detail = dropped.detail ? `${dropped.detail}\n\n${m.dropped.detail}` : m.dropped.detail;
  }
  // i18n-ignore (Protokoll, nicht für Nutzer)
  log("warn", "nicht geschrieben: ändert sich gerade (5× 409/412) – später erneut");
  throw new Stop({ status: "retry", error: tr("sync.fileIsChangingRightNow") });
}

/** Gemerkten ETag einer persönlichen Bergwork-Datei vergessen: der nächste Abgleich liest ihren Inhalt neu */
function forgetDoc(d: State, which: "personal" | "time" | "setup") {
  const ref = d.graph?.docs?.[which];
  if (ref) ref.etag = undefined;
}

/** Nur Vorlagen, Firmen-Automationen bzw. „Einzusortieren“-Ordner geändert (darf, wer das Vorlagen-Recht hat) */
function templatesOnly(op: GraphOp): boolean {
  const keys = Object.keys(op.fields ?? {});
  if (!keys.length || keys.some((k) => k !== "templates" && k !== "setup")) return false;
  if (!keys.includes("setup")) return true;
  const rest = (v: unknown) => {
    const { automations, intakeFolders, ...other } = (v ?? {}) as Record<string, unknown>;
    void automations;
    void intakeFolders;
    return other;
  };
  return same(rest(op.base?.setup), rest(op.fields!.setup));
}

/** Verweis auf eine geschriebene Bergwork-Datei; `merged` = mit fremden Änderungen zusammengeführt (neu einlesen) */
const docRef = (r: { id: string; eTag?: string; webUrl?: string; parentReference?: { driveId?: string }; merged?: boolean }) => {
  const extra = { ...(r.parentReference?.driveId ? { driveId: r.parentReference.driveId } : {}), ...(r.merged ? { merged: "1" } : {}) };
  return { id: r.id, etag: r.eTag, webUrl: r.webUrl, extra: Object.keys(extra).length ? extra : undefined };
};

/** Nächster Versuch für eine nur auf diesem Gerät gespeicherte Projektänderung */
export const LOCAL_ONLY_RETRY_MS = 5 * 60_000;

/** Hinweis „nur auf diesem Gerät gespeichert“ (Projektname) setzen bzw. nach dem Nachholen entfernen */
function noteLocalOnly(d: State, name: string, on: boolean) {
  const list = d.graph?.notices ?? [];
  const before = list.find((n) => n.kind === "localOnly");
  const items = [...(before?.items ?? []).filter((x) => x !== name), ...(on ? [name] : [])];
  d.graph = { pending: d.graph?.pending ?? 0, ...d.graph, notices: [...list.filter((n) => n.kind !== "localOnly"), ...(items.length ? [{ id: before?.id ?? `localOnly-${Date.now().toString(36)}`, kind: "localOnly" as const, at: before?.at ?? new Date().toISOString(), items }] : [])] };
}

/** Felder in projekt.json, deren ausdrückliches Setzen gestempelt wird (wer, wann) */
const STAMPED = ["ownerId"] as const;

/**
 * Stempel (wer hat die Projektleitung gesetzt) und Widersprüche in `.bergwork/projekt-team.json` eintragen: lesen,
 * ändern, bedingt schreiben. Eigene Datei, weil 0.1.19 projekt.json aus dem eigenen Stand neu schreibt und unbekannte
 * Schlüssel verlöre (domain/doc-format.ts).
 */
async function recordTeamFields(x: Exec, driveId: string, folderId: string, op: GraphOp, stamped: Record<string, unknown>, clashed: Record<string, unknown>): Promise<TeamDoc> {
  const path = `/drives/${driveId}/items/${folderId}:/.bergwork/${TEAM_FILE}`;
  const me = x.person(x.s.me);
  const at = new Date((op as { createdAt?: number }).createdAt ?? Date.now()).toISOString();
  const who = { by: x.s.me, ...(me?.name ? { byName: me.name } : {}), at };
  for (let attempt = 0; attempt < 4; attempt += 1) {
    const meta = await x.call<{ id?: string; eTag?: string; webUrl?: string; parentReference?: { driveId?: string } }>({ method: "GET", path: `${path}?$select=id,eTag,webUrl,parentReference` }, [404]);
    let doc: TeamDoc = { format: 1 };
    if (meta.status !== 404) {
      // von Hand unlesbar gemacht: nicht neu aufbauen (Kontakte und Stempel gingen verloren)
      const p = x.s.projects.find((y) => y.graph?.extra?.folderId === folderId);
      const parsed = await readForWrite(x, path, meta.body, docLabel(TEAM_FILE, p ? projectTitle(p, x.s) : ""));
      if (!parsed) continue;
      doc = parsed as unknown as TeamDoc;
      // von einer neueren App-Fassung (format/minApp, domain/doc-format.ts): nicht schreiben, Stand bleibt wie er ist
      if (newerDoc(doc, TEAM_FILE)) return doc;
    }
    const stamps = { ...(doc.stamps ?? {}) };
    const conflicts = { ...(doc.conflicts ?? {}) };
    for (const [k, v] of Object.entries(stamped)) {
      // ausdrückliche Wahl: gilt, löst den Widerspruch
      stamps[k] = { value: v, ...who };
      delete conflicts[k];
    }
    for (const [k, v] of Object.entries(clashed)) conflicts[k] = { ...(conflicts[k] ?? {}), [who.by]: { value: v, ...who } };
    const next: TeamDoc = { ...doc, format: 1, ...(Object.keys(stamps).length ? { stamps } : {}), conflicts };
    if (!Object.keys(conflicts).length) delete next.conflicts;
    const put = await x.call<{ id: string; eTag?: string }>(
      { method: "PUT", path: meta.status === 404 ? `${path}:/content?@microsoft.graph.conflictBehavior=fail` : `${path}:/content`, bodyText: JSON.stringify(next, null, 1), contentType: "application/json", headers: meta.status === 404 ? undefined : { "if-match": meta.body.eTag ?? "*" } },
      [412, 409],
    );
    if (put.status === 412 || put.status === 409) continue;
    return next;
  }
  throw new Stop({ status: "retry", error: tr("sync.fileIsChangingRightNow") });
}

/**
 * Verweise in projekt.json nachtragen, nur wo die Datei (noch) keinen hat: ein vorhandener Wert bleibt, auch die
 * bewusste Wahl „none“ und alles, was diese App nicht kennt. Gelesen und geschrieben mit ETag (412 → neu lesen).
 * null: keine (lesbare) Datei – der Aufrufer legt sie wie sonst ganz an.
 */
async function healM365(x: Exec, p: Project, path: string, heal: M365Heal, found?: { driveId: string; folderId: string }): Promise<ExecResult | null> {
  const name = projectTitle(p, x.s);
  for (let attempt = 0; attempt < 4; attempt += 1) {
    const meta = await x.call<{ id?: string; eTag?: string; lastModifiedBy?: DriveUser }>({ method: "GET", path: `${path}?$select=id,eTag,lastModifiedBy` }, [404]);
    if (meta.status === 404) return null;
    // kodierung-ok: eigene JSON-Datei der App (lesen vor dem Schreiben)
    const raw = await x.call<string>({ method: "GET", path: `${path}:/content`, responseType: "text" });
    let remote: Record<string, unknown>;
    try {
      const parsed: unknown = typeof raw.body === "string" ? JSON.parse(raw.body) : raw.body;
      if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return null;
      remote = parsed as Record<string, unknown>;
    } catch {
      return null;
    }
    guardNewer(path, remote, meta.body.lastModifiedBy, docLabel("projekt.json", name), (d) => patchItem(d.projects, p.id, (y) => y.graph && (y.graph = { ...y.graph, etag: undefined })));
    const m365 = remote.m365 && typeof remote.m365 === "object" && !Array.isArray(remote.m365) ? { ...(remote.m365 as Record<string, unknown>) } : {};
    const folders = m365.outlookFolders && typeof m365.outlookFolders === "object" ? { ...(m365.outlookFolders as Record<string, unknown>) } : {};
    const empty = (v: unknown) => v === undefined || v === null || v === "";
    const filled: M365Heal = {};
    for (const [k, v] of Object.entries(heal)) {
      if (k.startsWith("outlook:")) {
        const addr = k.slice("outlook:".length).toLowerCase();
        if (empty(folders[addr])) (folders[addr] = v), (filled[`outlook:${addr}`] = v);
      } else if (["planId", "channelId", "notebookId", "sectionId"].includes(k) && empty(m365[k])) (m365[k] = v), (filled[k] = v);
    }
    if (Object.keys(folders).length) m365.outlookFolders = folders;
    const keys = Object.keys(filled);
    if (!keys.length) {
      // i18n-ignore (Protokoll, nicht für Nutzer)
      dateiLog("info", "projekt.json", dateiOrt(path), `Verweise ${schluessel(Object.keys(heal))}: stehen schon drin (ETag ${etagKurz(meta.body.eTag)}), nichts geschrieben`);
      // gelesener Stand: kein erneuter Nachtrag derselben Verweise
      const readNow = m365ReadOf(m365);
      return done((s) => patchItem(s.projects, p.id, (y) => y.graph && (y.graph = { ...y.graph, extra: { ...(y.graph.extra ?? {}), m365Read: readNow } })));
    }
    const res = await putJson(x, path, { ...remote, m365 }, meta.body.eTag);
    if (res.status === 412) continue;
    // i18n-ignore (Protokoll, nicht für Nutzer)
    dateiLog("info", "projekt.json", dateiOrt(path), `Verweise nachgetragen ${schluessel(keys)} (ETag ${etagWechsel(meta.body.eTag, res.body.eTag)})${attempt ? `; ${attempt + 1} Versuche` : ""}`);
    // eigene Fassung kannte die Datei schon (ETag gleich): neuer ETag gilt; sonst beim nächsten Abgleich neu lesen
    const known = !!p.graph?.etag && p.graph.etag === meta.body.eTag;
    return done((s) =>
      patchItem(s.projects, p.id, (y) => {
        const extra = { ...(y.graph?.extra ?? {}), ...(found ? { folderId: found.folderId, driveId: found.driveId } : {}), ...filled, m365Read: m365ReadOf(m365), ...(known ? {} : { merged: "1" }) };
        y.graph = { ...y.graph, id: res.body.id || meta.body.id || y.graph?.id || "", etag: known ? res.body.eTag : undefined, extra };
      }),
    );
  }
  throw new Stop({ status: "retry", error: tr("sync.fileIsChangingRightNow") });
}

// ---------------------------------------------------------------- Dateien: Ersetzen und leere Ordner

/**
 * Office-Dateien ändert SharePoint nach dem Hochladen oft selbst (Eigenschaften im Dokument). Nur Office-Dateien, nur ich
 * als Bearbeiter und höchstens 2 Minuten nach meinem Upload (Uhr des Servers). Word mit demselben Konto später ist eigene
 * Arbeit und hält an (#419).
 */
function nurNachgezogen(x: Exec, f: FileNode, online: { lastModifiedDateTime?: string; lastModifiedBy?: { user?: { id?: string } } }): boolean {
  const ich = x.s.people.find((p) => p.id === x.s.me)?.graph?.id;
  const spaeter = Date.parse(online.lastModifiedDateTime ?? "") - Date.parse(f.graph?.extra?.hochgeladen ?? "");
  return OFFICE.test(f.name) && !!ich && klein(online.lastModifiedBy?.user?.id ?? "") === klein(ich) && spaeter >= 0 && spaeter <= 2 * 60_000;
}

/**
 * Vor dem Löschen eines abgelegten Anhangs (#407, `ablage` am Auftrag): online frisch lesen. Fassung noch die bekannte
 * (`etag`) – oder nur von Microsoft 365 nach dem Hochladen nachgezogen (gleicher Ändernder, kaum später als angelegt)?
 * Dann gilt der gelesene ETag als die Fassung, die gelöscht wird (if-match). Sonst bleibt die Datei; der nächste Abgleich
 * bringt sie wieder in die Ablage. Ohne bekannten ETag zählt nur „nachgezogen“.
 */
async function unbearbeitetOnline(x: Exec, op: GraphOp, path: string): Promise<boolean> {
  type Item = { eTag?: string; createdDateTime?: string; lastModifiedDateTime?: string; createdBy?: { user?: { id?: string } }; lastModifiedBy?: { user?: { id?: string } } };
  const cur = await x.call<Item>({ method: "GET", path: `${path}?$select=id,eTag,createdDateTime,lastModifiedDateTime,createdBy,lastModifiedBy` }, [404]);
  if (cur.status === 404) return true;
  const it = cur.body;
  if (op.data!.etag && it.eTag === op.data!.etag) return true;
  const angelegt = Date.parse(it.createdDateTime ?? "");
  const geaendert = Date.parse(it.lastModifiedDateTime ?? "");
  const wer = it.lastModifiedBy?.user?.id;
  const erst = it.createdBy?.user?.id;
  const frisch = Number.isFinite(angelegt) && Number.isFinite(geaendert) && geaendert - angelegt <= NACHLAUF_MS && (!wer || !erst || wer === erst);
  // i18n-ignore (Protokoll, ohne Namen und Pfade)
  appLog(frisch ? "info" : "warn", "ablage", `abgelegte Datei #${kurz(op.ref)}: online neue Fassung ${frisch ? "nur nachgezogen, wird gelöscht" : "bearbeitet, bleibt"}`);
  if (frisch && it.eTag) op.data!.etag = it.eTag;
  return frisch;
}

/** Die Kinderliste kann mehrere Seiten haben. Unbekannte Unterordner,
 * Dateien oder Fassungen verhindern das Löschen des ganzen Baums. */
async function inhaltWieBestaetigt(x: Exec, op: GraphOp) {
  const bekannt = new Map<string, ReturnType<typeof dateiFassung> | null>(op.data!.inhalt ?? []);
  const offen = [op.data!.graphId as string];
  for (const id of offen) {
    const kinder = await getAll<DriveItemRes & { cTag?: string }>(x.t,
      `/drives/${op.data!.driveId}/items/${id}/children?$select=id,folder,eTag,cTag`, undefined, Infinity);
    for (const k of kinder) {
      const alt = bekannt.get(k.id);
      if (alt === undefined) return false;
      bekannt.delete(k.id);
      if (k.folder && alt === null) offen.push(k.id);
      else if (k.folder || !alt || (!(k.eTag && k.eTag === alt.etag) && !(k.cTag && k.cTag === alt.cTag))) return false;
    }
  }
  return true;
}

/** Ordner bleibt (nicht leer bzw. geändert): im Zustand wieder zeigen, ohne erneuten Abgleich */
function keepFolder(op: GraphOp, why: string): ExecResult {
  appLog("warn", "ablage", `Ordner #${kurz(op.ref)} nicht gelöscht: ${why}`); // i18n-ignore
  return done((s) => {
    const f = s.files.find((y) => y.id === op.ref);
    if (f?.trashedAt) f.trashedAt = undefined;
  });
}

/**
 * „Ersetzen“ ist bei Graph kein bedingtes Verschieben auf eine bestimmte Zielfassung. Deshalb zuerst genau die gesehene
 * Fassung des Ziels mit ihrem eTag löschen (SharePoint-Papierkorb, wiederherstellbar), dann verschieben. Kein
 * Zwischenname: Der bliebe nach Absturz oder ohne Netz bei allen sichtbar und käme über OneDrive auf jede Platte
 * (#419). Scheitert das Verschieben, liegt das Ziel im Papierkorb, und der Hinweis sagt das.
 */
async function ersetzen(x: Exec, op: GraphOp, f: FileNode, driveId: string, parent: string, rename: boolean): Promise<ExecResult> {
  const alt = op.data!.ersatz as Ersetzung;
  const ziel = x.s.files.find((y) => y.id === alt.ref);
  const amAltenOrt = (s: State) => patchItem(s.files, f.id, (y) => {
    if (y.parentId === alt.parentId && "parentId" in op.base!) y.parentId = op.base!.parentId as ID | null;
    if (op.base!.rootId && y.rootId === f.rootId) y.rootId = op.base!.rootId as ID;
    if (rename && y.name === f.name) y.name = op.base!.name as string;
  });
  const konflikt = (): ExecResult => ({
    status: "conflict", text: tr("sync.wasChangedInOnedriveSharepoint", { name: alt.name }),
    apply(s) {
      patchItem(s.files, alt.ref, (y) => { if (y.graph?.id === alt.graphId) delete y.trashedAt; });
      amAltenOrt(s);
    },
  });
  const zielWeg = (s: State) => patchItem(s.files, alt.ref, (y) => {
    if (y.graph?.id !== alt.graphId) return;
    if (y.cloudFirst) delete y.graph;
    else onlineWeg(y);
  });
  const geloescht = !!op.data!.zielGeloescht;
  if (!geloescht && (!alt.etag || !ziel?.trashedAt || ziel.graph?.id !== alt.graphId || f.parentId !== alt.parentId || f.name.toLowerCase() !== alt.name.toLowerCase())) return konflikt();
  const quelle = `/drives/${driveId}/items/${f.graph!.id}`;
  const stand = rename ? await vorUmbenennen(x, f, quelle, op, rename) : { headers: undefined };
  if (!stand && !geloescht) return konflikt();
  type Item = { id: string; eTag?: string; name?: string; parentReference?: { id: string } };
  const fertig = (item: Item) => done((s) => {
    patchItem(s.files, f.id, (y) => { if (y.graph && item.eTag) y.graph.etag = item.eTag; });
    zielWeg(s);
  });
  if (!geloescht) {
    // außenwirkung: alle mit Zugriff sehen die ersetzte Datei in den SharePoint-Papierkorb wandern – Nutzer hat „Ersetzen“ gewählt
    const del = await x.call({ method: "DELETE", path: `/drives/${driveId}/items/${alt.graphId}`, headers: { "if-match": alt.etag! } }, [400, 403, 404, 409, 412]);
    // 404: schon weg, auch nach verlorener Antwort auf das eigene Löschen. 412: inzwischen geändert, beide bleiben
    if (del.status !== 204 && del.status !== 404) return konflikt();
    await x.ctx.merke?.({ data: { zielGeloescht: true }, nurAuftrag: true });
  } else if (x.ctx.unknown) {
    // Antwort auf das Verschieben verloren: steht die Quelle schon dort, nicht noch einmal
    const da = await x.call<Item>({ method: "GET", path: `${quelle}?$select=id,name,eTag,parentReference` }, [404]);
    if (da.status === 200 && da.body.parentReference?.id === parent && da.body.name === f.name) return fertig(da.body);
  }
  // außenwirkung: alle mit Zugriff sehen die verschobene Datei – Nutzer hat „Ersetzen“ gewählt
  const res = stand && await x.call<Item>({ method: "PATCH", path: quelle, headers: stand.headers, body: { ...(rename ? { name: f.name } : {}), parentReference: { id: parent } } }, [400, 403, 404, 409, 412]);
  if (res?.status !== 200) {
    const hinweis = { was: tr("sync.notMoved"), warum: tr("sync.isInRecycleBin", { name: alt.name }) };
    return { status: "conflict", text: `${hinweis.was} · ${hinweis.warum}`, hinweis, apply: (s) => (zielWeg(s), amAltenOrt(s)) };
  }
  return fertig(res.body);
}

/** Verschieben ging nicht: Eintrag samt Inhalt wieder dorthin, wo er online noch liegt */
function zurueckAnDenOrt(s: State, op: GraphOp, f: FileNode) {
  const y = s.files.find((z) => z.id === f.id);
  const rootId = op.base?.rootId as ID | undefined;
  if (!y || !rootId || y.rootId !== f.rootId || y.parentId !== f.parentId) return;
  const parentId = "parentId" in op.base! ? (op.base!.parentId as ID | null) : y.parentId;
  y.parentId = parentId && s.files.some((z) => z.id === parentId && !z.trashedAt) ? parentId : null;
  if (op.base!.name && y.name === f.name) y.name = op.base!.name as string;
  setRootDeep(s, y, rootId);
}

/** So lange wartet „Projektordner übernehmen“ still auf OneDrive, danach sichtbar (Hinweis im Dateiabgleich) */
export const UPLOAD_WAIT_MS = 10 * 60_000;

/**
 * Synchronisiert der OneDrive-Client dieses Geräts die Ablage (lokal zuerst)? `null` = noch nicht zugeordnet (warten);
 * ohne Angabe (Handy, Web, Tests ohne Platte): nein – dann legt Microsoft 365 an
 */
function syncedOn(x: Exec, rootId: ID): boolean | null {
  const set = x.ctx.localSync?.();
  if (set === undefined) return false;
  return set === null ? null : set.has(rootId);
}

function fileParent(x: Exec, f: FileNode): { driveId: string; parent: string } {
  const root = x.s.fileRoots.find((r) => r.id === f.rootId);
  const driveId = root?.graph?.extra?.driveId;
  if (!root?.graph || !driveId) {
    // Projektablage: wartet auf den Projektordner – höchstens bis zur Frist, dann „Projektordner fehlt“ (#353)
    const p = root?.kind === "project" && !root.linked && root.storage && root.storage.kind !== "network" ? x.s.projects.find((y) => y.id === root.projectId) : undefined;
    if (p) waitProjectFolder(x, p);
    x.defer(tr("sync.storageNotConnectedYet"));
  }
  if (!f.parentId) return { driveId: driveId!, parent: root!.graph!.id };
  const parent = x.s.files.find((y) => y.id === f.parentId);
  if (!parent?.graph) x.defer(tr("sync.folderIsStillBeingCreated2"));
  return { driveId: driveId!, parent: parent!.graph!.id };
}

export const HANDLERS: Partial<Record<GraphOp["kind"], Handler>> = {

  // ------------------------------------------------------------ Projekte
  async "project.folder"(op, x) {
    const p = find(x.s.projects, op.ref, tr("common.project"));
    if (p.graph?.extra?.folderId) return gone();
    if (!x.ctx.caps.onedrive) return { status: "failed", text: tr("sync.onedriveSharepointNotAvailable") };
    const root = x.s.fileRoots.find((r) => r.projectId === p.id && r.kind === "project" && !r.linked);
    const storage = root?.storage;
    const parentLoc = x.s.setup?.projectsStorage;
    if (!storage || !parentLoc) return { status: "failed", text: tr("sync.projectStorageNotSetUp") };
    if (storage.kind === "sharepoint" && !x.ctx.caps.sharepoint) return { status: "failed", text: tr("sync.sharepointIsnTAvailableFor") };
    const name = storage.path.split("/").filter(Boolean).pop()!;
    const parentPath = storage.path.split("/").filter(Boolean).slice(0, -1).join("/");
    // anderer Pfad = anderer Ordner: nie die feste Item-ID des Projektordners mitnehmen (domain/workspace.ts `childStorage`)
    const { itemId: _ownId, ...byPath } = storage;
    void _ownId;
    const linked = (item: { id: string; webUrl?: string }, driveId: string, log: string): ExecResult =>
      done((s) => {
        patchItem(s.projects, p.id, (y) => (y.graph = { id: y.graph?.id ?? "", ...y.graph, webUrl: item.webUrl, extra: { ...(y.graph?.extra ?? {}), folderId: item.id, driveId } }));
        if (root) patchItem(s.fileRoots, root.id, (r) => (r.graph = { id: item.id, webUrl: item.webUrl, extra: { driveId } }));
        if (s.graph?.cloudFolders?.includes(p.id)) s.graph.cloudFolders = s.graph.cloudFolders.filter((id) => id !== p.id);
      }, log);
    // Immer nur eine Seite legt an. Seit #346 neue Ordner online zuerst: Führt der OneDrive-Client dieses Geräts die Ablage
    // nachweislich, legt Microsoft 365 an (hier, `fail`, 409 übernimmt), OneDrive bringt ihn herunter. Nur wo der
    // Sync-Eintrag nicht feststellbar ist, hat die Platte angelegt (`localSync`, platform/filesync.ts `plattenAnlage`) –
    // dann hier übernehmen, sobald OneDrive ihn hochgeladen hat. `cloudFolders`: lokal nicht sicher (#334)
    const requested = !!x.s.graph?.cloudFolders?.includes(p.id);
    const local = root ? syncedOn(x, root.id) : false;
    if (local === null && !requested) x.defer(tr("vo.sync.waitScopes"));
    if (local && !requested) {
      const above = await resolveStorage(x.t, { ...byPath, path: parentPath }).catch((error: unknown) => {
        if (error instanceof GraphError && error.status === 404) return null;
        throw error;
      });
      const found = above ? await x.call<{ id: string; webUrl?: string }>({ method: "GET", path: `/drives/${above.driveId}/items/${above.itemId}:/${encodePath(name)}?$select=id,webUrl` }, [404]) : null;
      if (above && found && found.status !== 404) {
        // i18n-ignore (Protokoll, nicht für Nutzer)
        appLog("info", "ablage", `Projektordner ${kurz(p.id)}: von OneDrive hochgeladen, übernommen`);
        return linked(found.body, above.driveId, tr("sync.projectFolderCreated", { name }));
      }
      // noch nicht oben: warten (der Hinweis „OneDrive lädt nicht hoch“ kommt vom Dateiabgleich), nie still anlegen
      if (Date.now() - Date.parse(p.createdAt) < UPLOAD_WAIT_MS) x.defer(tr("vo.sync.waitUpload"));
      return { status: "retry", error: tr("vo.sync.waitUpload"), afterMs: 120_000 };
    }
    const parent = await resolveStorage(x.t, { ...byPath, path: parentPath }).catch(async (error: unknown) => {
      // Nur wenn der Hauptordner wirklich fehlt (persönlich „Projekte“): anlegen. Netz weg, 5xx, keine Rechte → wie jede
      // Anfrage einordnen (nie einen vorhandenen Ordner ersetzen, Befund 22.11.2026)
      if (!(error instanceof GraphError && error.status === 404)) throw error;
      const lib = await resolveStorage(x.t, { ...byPath, path: "" });
      let cur = lib.itemId;
      for (const seg of parentPath.split("/").filter(Boolean)) {
        const r = await x.call<{ id: string }>({ method: "POST", path: `/drives/${lib.driveId}/items/${cur}/children`, body: { name: seg, folder: {}, "@microsoft.graph.conflictBehavior": "fail" } }, [409]);
        cur = r.status === 409 ? (await x.call<{ id: string }>({ method: "GET", path: `/drives/${lib.driveId}/items/${cur}:/${encodePath(seg)}?$select=id` })).body.id : r.body.id;
      }
      return { driveId: lib.driveId, itemId: cur, webUrl: undefined };
    });
    const res = await x.call<{ id: string; webUrl?: string }>({ method: "POST", path: `/drives/${parent.driveId}/items/${parent.itemId}/children`, body: { name, folder: {}, "@microsoft.graph.conflictBehavior": "fail" } }, [409]);
    const item = res.status === 409 ? (await x.call<{ id: string; webUrl?: string }>({ method: "GET", path: `/drives/${parent.driveId}/items/${parent.itemId}:/${encodePath(name)}?$select=id,webUrl` })).body : res.body;
    // i18n-ignore (Protokoll, nicht für Nutzer)
    appLog("info", "ablage", `Projektordner ${kurz(p.id)}: in Microsoft 365 ${res.status === 409 ? "vorhanden, übernommen" : "angelegt"}${requested ? " (ausdrücklich)" : ""}`);
    return linked(item, parent.driveId, tr("sync.projectFolderCreated", { name }));
  },
  /**
   * Vorlagenordner eines bestehenden Projekts einmal prüfen (ops.ts `templateFoldersDue`, beim Start): Bis 0.1.35 legte
   * ein Gerät mit synchronisierter Bibliothek sie nur auf der Platte an, teils gar nicht (Rückmeldung 26.11.2026). Steht in
   * Microsoft 365 schon einer der obersten Vorlagenordner, gilt die Vorlage als angewandt (umbenannt/gelöscht bleibt so);
   * fehlen alle, werden sie angelegt – nie doppelt (`fail`, vorhandene übernommen), nie wird etwas gelöscht.
   */
  async "project.templateFolders"(op, x) {
    const mark = (s: State) => void (s.graph = { pending: s.graph?.pending ?? 0, ...s.graph, templateFolders: [...new Set([...(s.graph?.templateFolders ?? []), op.ref])] });
    const p = x.s.projects.find((y) => y.id === op.ref);
    const folderId = p?.graph?.extra?.folderId;
    const driveId = p?.graph?.extra?.driveId;
    const t = p && x.s.templates.find((y) => y.id === p.templateId);
    if (!p || !folderId || !driveId || !t?.folders.length) return done(mark);
    if (!x.ctx.caps.onedrive) return gone();
    const rootId = projectRootId(p.id);
    const nameOf = (n: string) => resolve(n, { project: p, state: x.s }).text;
    type Item = { id: string; name: string; folder?: unknown; eTag?: string; webUrl?: string };
    // nur Ordner, die mit dem Projekt entstanden sind: ein vorhandener Ordner, der mit Vorlage, aber bewusst ohne deren
    // Ordner zum Projekt wurde (Dialog „Vorlagenordner ergänzen“ aus), bleibt wie er ist
    const self = await x.call<{ createdDateTime?: string }>({ method: "GET", path: `/drives/${driveId}/items/${folderId}?$select=id,createdDateTime` }, [404]);
    if (self.status === 404) return done(mark);
    const born = Date.parse(self.body.createdDateTime ?? "");
    if (!Number.isFinite(born) || Math.abs(born - Date.parse(p.createdAt)) > 60 * 60_000) {
      // i18n-ignore (Protokoll, nicht für Nutzer)
      appLog("info", "ablage", `Vorlagenordner ${kurz(p.id)}: Projektordner älter als das Projekt, nichts geprüft`);
      return done(mark);
    }
    const listed = await getAll<Item>(x.t, `/drives/${driveId}/items/${folderId}/children?$select=id,name,folder,eTag,webUrl`).catch((error: unknown) => {
      if (error instanceof GraphError && error.status === 404) return null;
      throw error;
    });
    // Projektordner weg: der Abgleich archiviert das Projekt, hier nichts anlegen
    if (!listed) return done(mark);
    const top = new Map(listed.filter((i) => i.folder).map((i) => [i.name.toLowerCase(), i] as const));
    const found: { path: string[]; item: Item }[] = [];
    const present = t.folders.filter((f) => top.has(nameOf(f.name).toLowerCase()));
    for (const f of present) found.push({ path: [nameOf(f.name)], item: top.get(nameOf(f.name).toLowerCase())! });
    let made = 0;
    // Nur noch in Microsoft 365 (#346), auch auf einem Gerät, das die Ablage synchronisiert: bis 0.1.78 legte es sie dort
    // lokal an – zwei Geräte, die zugleich nachholten, legten denselben neuen Ordner je lokal an, und der OneDrive-Client
    // konnte ihn doppeln („Ordner-PCNAME“). Per Graph mit `fail` übernimmt das zweite Gerät den Ordner des ersten (409).
    // Steht auf diesem Gerät schon einer, der noch nicht oben ist (OneDrive lädt hoch): nichts, sonst zwei neue gleichnamige
    if (!present.length) {
      const names = new Set(t.folders.map((f) => nameOf(f.name).toLowerCase()));
      const there = x.s.files.some((f) => f.rootId === rootId && !f.parentId && f.kind === "folder" && !f.trashedAt && !f.graph && names.has(f.name.toLowerCase()));
      if (there) {
        // i18n-ignore (Protokoll, nicht für Nutzer)
        appLog("info", "ablage", `Vorlagenordner ${kurz(p.id)}: lokal schon vorhanden, nichts angelegt`);
        return done(mark);
      }
    }
    if (!present.length) {
      const create = async (list: TemplateFolder[], parent: string, path: string[]) => {
        for (const f of list) {
          const name = nameOf(f.name);
          if (!name) continue;
          const res = await x.call<Item>({ method: "POST", path: `/drives/${driveId}/items/${parent}/children`, body: { name, folder: {}, "@microsoft.graph.conflictBehavior": "fail" } }, [409]);
          const item = res.status === 409 ? (await x.call<Item>({ method: "GET", path: `/drives/${driveId}/items/${parent}:/${encodePath(name)}?$select=id,name,eTag,webUrl` })).body : res.body;
          if (res.status !== 409) made += 1;
          found.push({ path: [...path, name], item });
          await create(f.children, item.id, [...path, name]);
        }
      };
      await create(t.folders, folderId, []);
    }
    // i18n-ignore (Protokoll, nicht für Nutzer)
    appLog("info", "ablage", `Vorlagenordner ${kurz(p.id)}: ${present.length ? `${present.length} von ${t.folders.length} schon in Microsoft 365, nichts angelegt` : `${made} in Microsoft 365 angelegt`}`);
    return done((s) => {
      mark(s);
      // gleichnamige Knoten im Zustand mit dem Ordner in Microsoft 365 verbinden
      const live = s.files.filter((f) => f.rootId === rootId && f.kind === "folder" && !f.trashedAt);
      const byPath = (path: string[]) => {
        let parent: ID | null = null;
        let node: FileNode | undefined;
        for (const seg of path) {
          node = live.find((f) => f.parentId === parent && f.name.toLowerCase() === seg.toLowerCase());
          if (!node) return undefined;
          parent = node.id;
        }
        return node;
      };
      for (const { path, item } of found) {
        const node = byPath(path);
        if (!node || node.graph) continue;
        node.graph = { id: item.id, etag: item.eTag, webUrl: item.webUrl, extra: { driveId } };
      }
    });
  },
  async "project.doc"(op, x) {
    const p = find(x.s.projects, op.ref, tr("common.project"));
    // Status-Definition hängt an der Graph-ID der Planner-Buckets: erst schreiben, wenn alle angelegt sind
    if (tasksIn(x, p) === "planner" && p.graph?.extra?.planId && x.s.buckets.some((b) => b.projectId === p.id && !b.graph)) x.defer(tr("sync.bucketIsStillBeingCreated"));
    // Ordner-Projekt ohne Microsoft-365-Zuordnung: Ordner über Adresse und Pfad suchen (der synchronisierte Ordner liegt
    // in SharePoint/OneDrive); nicht erreichbar → sichtbar „nur auf diesem Gerät“, später erneut (nie still)
    let found: { driveId: string; folderId: string } | undefined;
    if (p.folderOnly && !(p.graph?.extra?.folderId && p.graph.extra.driveId)) {
      const storage = x.s.fileRoots.find((r) => r.id === projectRootId(p.id))?.storage;
      const at = storage && storage.kind !== "network" ? await resolveStorage(x.t, storage).catch((error: unknown) => (error instanceof GraphError && error.status === 404 ? null : Promise.reject(error))) : null;
      const name = projectTitle(p, x.s);
      if (!at) {
        const text = tr("sync.projectLocalOnly", { name });
        return { status: "retry", error: text, afterMs: LOCAL_ONLY_RETRY_MS, apply: (d) => noteLocalOnly(d, name, true) };
      }
      found = { driveId: at.driveId, folderId: at.itemId };
    }
    const { driveId, folderId } = found ?? projectDrive(x, p);
    // nur Verweise nachtragen (angelegt bzw. Heilung): je Eintrag, nur wo projekt.json keinen hat; ohne Datei wie sonst
    // die ganze Fassung anlegen (Ordner-Projekt wird geweckt, die Verweise stehen dann darin)
    const heal = healOf(op);
    if (heal) {
      const r = await healM365(x, p, `/drives/${driveId}/items/${folderId}:/.bergwork/projekt.json`, heal, found);
      if (r) return r;
    }
    const doc = projectToDoc(x.s, p) as unknown as Record<string, unknown>;
    // Der Ordner gibt die Bezeichnung vor. Auch nach abgelehntem project.rename darf der separate
    // Schreibauftrag für projekt.json den abgelehnten Namen nicht hinterher eintragen (#437).
    if (op.fields?.name || (!op.fields && p.graph?.conflict)) {
      const { body } = await x.call<{ name: string }>({ method: "GET", path: `/drives/${driveId}/items/${folderId}?$select=id,name` });
      doc.name = body.name;
    }
    // Echter Widerspruch (z. B. Projektleitung gleichzeitig gesetzt): die frühere Fassung bleibt, die eigene wird in
    // `.bergwork/projekt-team.json` sichtbar; ausdrücklich gesetzte Projektleitung wird dort gestempelt
    let clashed: Record<string, unknown> = {};
    const res = await writeDoc(x, `/drives/${driveId}/items/${folderId}:/.bergwork/projekt.json`, doc, op, p.graph?.id ? p.graph.etag : undefined, {
      deep: true,
      label: docLabel("projekt.json", projectTitle(p, x.s)),
      reread: (d) => patchItem(d.projects, p.id, (y) => y.graph && (y.graph = { ...y.graph, etag: undefined })),
      keepRemote: (c) => void (clashed = c),
      // „Letzte Aktivität“ ist eine Ableitung: der spätere Zeitpunkt gilt, nie ein Widerspruch (Wahrheitsquellen-Karte)
      latest: ["lastActivity"],
    });
    // Wie bei zwei Änderungen in der Datei bleibt die eigene Eingabe als Widerspruch erhalten.
    if (op.fields?.name === p.name && doc.name !== p.name) clashed.name = p.name;
    const stampNow = STAMPED.filter((k) => k in (op.fields ?? {}) && !(k in clashed));
    let team: TeamDoc | undefined;
    // außenwirkung: Stempel und abweichende Eingaben stehen im gemeinsamen Projekt.
    if (stampNow.length || Object.keys(clashed).length) team = await recordTeamFields(x, driveId, folderId, op, Object.fromEntries(stampNow.map((k) => [k, doc[k]])), clashed);
    // projekt.json liegt jetzt im Ordner: ab hier ein normales Bergwork-Projekt (auch für andere Geräte)
    return done((s) => {
      patchItem(s.projects, p.id, (y) => {
        const extra = { ...(y.graph?.extra ?? {}), ...(found ? { folderId: found.folderId, driveId: found.driveId } : {}) };
        y.graph = { ...y.graph, id: res.body.id, etag: res.body.merged ? undefined : res.body.eTag, extra: res.body.merged ? { ...extra, merged: "1" } : extra };
        delete y.folderOnly;
        clearConflict(y);
        // geschriebene Stempel/Widersprüche gleich übernehmen (erkennt Überschreiben durch ältere App-Stände)
        if (team) applyTeamDoc(y, team);
      });
      if (found) noteLocalOnly(s, projectTitle(p, s), false);
    });
  },

  // ------------------------------------------------------------ Bergwork-Dateien
  async "doc.setup"(op, x) {
    const doc = setupToDoc(x.s);
    if (!doc || !x.ctx.caps.onedrive) return gone();
    // Ort (ABLAUF.md Grundsatz 3): `.bergwork/` der Hauptablage (feste Drive-/Item-ID); ältere Stände dort, wo sie
    // gelesen wurde (Team-Ablage, eigener App-Ordner); persönliches Konto: eigener App-Ordner. Ohne gewählte
    // Hauptablage schreibt ein Arbeitskonto nichts – nie still eine eigene „Firma“ in den persönlichen App-Ordner.
    const storage = x.s.setup?.projectsStorage;
    const read = x.s.graph?.docs?.setup;
    // Netzlaufwerk: keine Cloud-Hauptablage – in die Ablage des gemeinsamen Teams (dort finden Kollegen sie),
    // ohne Team in den eigenen App-Ordner der einrichtenden Person
    const nas = storage?.kind === "network" ? (x.s.setup?.teamId ? `team:${x.s.setup.teamId}` : "approot") : undefined;
    const anchor = storage?.driveId && storage.itemId ? `${storage.driveId}/${storage.itemId}` : (nas ?? read?.extra?.anchor);
    const path = setupPath(anchor, x.ctx.caps.account);
    if (!path) {
      // i18n-ignore (Protokoll, nicht für Nutzer)
      appLog("info", "einrichtung", "noch keine Hauptablage gewählt – Einrichtung wird mit ihr gespeichert");
      return gone();
    }
    // Nur wer die Einrichtung verwalten darf, schreibt sie (Verwalter bzw. nach der Übernahme die Chef-Rolle)
    const me = x.s.people.find((p) => p.id === x.s.me);
    // Ausnahme: nur Vorlagen/Firmen-Automationen geändert und das Vorlagen-Recht (Richtlinie des Chefs) erlaubt es.
    // Sonst nicht still verwerfen (Prüfung Übernahme 21.11.2026): Meldung, und der nächste Abgleich holt den
    // gespeicherten Stand zurück – vorher blieb die Änderung nur auf diesem Gerät und wich dauerhaft ab.
    // Weitergeben: geprüft wird das Recht vor der Änderung (danach ist die andere Person Verwalter)
    const asBefore = op.base?.setup ? ({ ...x.s, setup: op.base.setup } as unknown as State) : undefined;
    const handing = isHandover(op) && !!asBefore && canManageCompany(me, asBefore);
    if (x.ctx.caps.account === "work" && x.s.setup?.steward && !handing && !canManageCompany(me, x.s) && !(templatesOnly(op) && hasRight(x.s, "editTemplates"))) {
      // i18n-ignore (Protokoll, nicht für Nutzer)
      appLog("info", "einrichtung", "Einrichtung nicht geschrieben: verwaltet von jemand anderem");
      refuseSetup(x.s.setup.steward.via === "takeover" && !sameJson(op.base?.setup && (op.base.setup as { steward?: unknown }).steward, x.s.setup.steward) ? "takenOver" : "steward", x.s.setup.steward.name || x.s.setup.steward.email, op);
    }
    // neuer Ort: der gemerkte Stand gehört zur alten Datei. Liegt dort schon eine fremde Einrichtung, nie still
    // überschreiben (die Oberfläche fragt vorher „beitreten“) – eigene (gleicher Ursprung) wird fortgeschrieben
    const moved = (read?.extra?.anchor ?? "") !== anchor;
    let etag = moved ? undefined : read?.etag;
    if (moved) {
      // i18n-ignore (Protokoll, nicht für Nutzer)
      appLog("info", "einrichtung", `schreibe Einrichtung an neuen Ort (${anchor!.includes("/") ? "Hauptablage" : anchor})`);
      const there = await x.call<{ eTag?: string }>({ method: "GET", path: `${path}?$select=id,eTag` }, [404]);
      if (there.status === 200) {
        // kodierung-ok: eigene JSON-Datei der App (.bergwork/einrichtung.json)
        const content = await x.call<string>({ method: "GET", path: `${path}:/content`, responseType: "text" }, [404]);
        let origin: string | undefined;
        try {
          origin = (JSON.parse(typeof content.body === "string" ? content.body : JSON.stringify(content.body)) as { setup?: { origin?: { at?: string } } }).setup?.origin?.at;
        } catch {
          origin = undefined;
        }
        if (origin && origin !== doc.setup.origin?.at) throw new Stop({ status: "conflict", text: tr("einr.sync.foreignSetup") });
        etag = there.body.eTag;
      }
    }
    const { res, merged, dropped } = await writeSetupDoc(x, path, doc as unknown as Record<string, unknown>, op, etag, me);
    if (moved && anchor!.includes("/")) await writeReadme(x, path);
    const before = read?.extra?.anchor;
    // auch der eigene App-Ordner (Umzug älterer Einrichtungen, graph/setup-move.ts): sonst fände ein neues eigenes Gerät
    // dort zuerst den alten Stand
    if (moved && before && before !== anchor) {
      const oldPath = setupPath(before, x.ctx.caps.account);
      if (oldPath && oldPath !== path) await forwardSetup(x, oldPath, anchor!, doc as unknown as Record<string, unknown> & { setup?: { origin?: { at?: string } } }, read?.etag);
    }
    // Wegweiser: Bibliothekswurzel der Hauptablage + Ablage des gemeinsamen Teams – neu, sobald sich eines davon ändert
    // (das Team wird oft erst nach der Hauptablage gewählt)
    const signs = anchor!.includes("/") ? signTargets(storage!, x.s.setup?.teamId) : [];
    const sign = !moved && read?.extra?.signs === signs.join(",") ? { written: read.extra.signs, foreign: false } : await writeWegweiser(x, storage!, signs, doc.company.name || x.s.company.name, doc.setup.origin?.at);
    return done(
      (s) => {
        // zusammengeführt: die gespeicherte Fassung enthält Änderungen anderer – beim nächsten Abgleich neu lesen
        s.graph = { pending: s.graph?.pending ?? 0, ...s.graph, docs: { ...(s.graph?.docs ?? {}), setup: { ...docRef(res.body), extra: { ...(docRef(res.body).extra ?? {}), anchor: anchor!, signs: sign.written, ...(merged ? { stale: "1" } : {}) } } } };
        if (dropped.items.length) pushNotice(s, { kind: "setup", reason: "clash", items: dropped.items, detail: dropped.detail });
        // fremder Wegweiser: zweite Einrichtung sichtbar machen (Banner „Vergleichen“), nicht nur im Protokoll
        if (sign.rival && s.graph) s.graph.rivalSetup = sign.rival;
      },
      sign.foreign ? tr("einr.sync.foreignSign") : dropped.items.length ? tr("einr.sync.clash", { items: dropped.items.join(", ") }) : undefined,
    );
  },
  async "doc.ablagen"(op, x) {
    // persönliches Konto: kein Team, Orte bleiben am Gerät
    if (!x.ctx.caps.onedrive || x.ctx.caps.account !== "work") return gone();
    // neben der Einrichtung (domain/ablagen.ts); Ort erst bekannt, wenn sie gelesen bzw. geschrieben ist
    const anchor = x.s.graph?.docs?.setup?.extra?.anchor;
    const setupAt = setupPath(anchor, x.ctx.caps.account);
    if (!anchor || !setupAt) return x.defer(tr("abl.sync.waitSetup"));
    const path = setupAt.replace(/einrichtung\.json$/, ABLAGEN_FILE);
    const me = x.s.people.find((p) => p.id === x.s.me);
    const changes: Record<string, AblageValue | null> = {};
    let refused = false;
    for (const [k, v] of Object.entries(op.fields ?? {})) {
      // Unternehmensablage: nur wer die Einrichtung verwaltet (sonst bleibt sie an diesem Gerät, sichtbar)
      if (k === COMPANY_KEY && x.ctx.caps.account === "work" && x.s.setup?.steward && !canManageCompany(me, x.s)) {
        refused = true;
        continue;
      }
      changes[k] = (v ?? null) as AblageValue | null;
    }
    if (!Object.keys(changes).length) return refused ? { status: "failed", text: tr("abl.sync.notSteward") } : gone();
    const by = me?.graph?.id ?? me?.email;
    for (let attempt = 0; attempt < 4; attempt += 1) {
      const meta = await x.call<{ id: string; eTag?: string; webUrl?: string; lastModifiedBy?: DriveUser; parentReference?: { driveId?: string } }>({ method: "GET", path: `${path}?$select=id,eTag,webUrl,lastModifiedBy,parentReference` }, [404, 403]);
      if (meta.status === 403) {
        // i18n-ignore (Protokoll, nicht für Nutzer)
        dateiLog("warn", ABLAGEN_FILE, dateiOrt(path), "nicht gelesen: kein Zugriff (403)");
        return { status: "failed", text: tr("sync.noPermission", { text: ABLAGEN_FILE }) };
      }
      let read: AblagenDoc | null = null;
      if (meta.status !== 404) {
        // von Hand unlesbar gemacht: nie überschreiben, Auftrag wartet, Hinweis (readForWrite)
        const json = await readForWrite(x, path, meta.body, tr("abl.file"));
        if (!json) continue;
        read = parseAblagen(json);
        // unerwarteter Aufbau: ebenso nie überschreiben
        if (!read) {
          meldeUngueltig(whereOf(path, meta.body, tr("abl.file")), ["company", "projects"]);
          throw new Stop({ status: "retry", error: tr("abl.sync.broken"), afterMs: UNREADABLE_RETRY_MS });
        }
        guardNewer(path, read, meta.body.lastModifiedBy, tr("abl.file"));
      }
      const next = mergeAblagen(read, changes, new Date().toISOString(), by);
      const put = await x.call<{ id: string; eTag?: string }>(
        {
          method: "PUT",
          path: meta.status === 404 ? `${path}:/content?@microsoft.graph.conflictBehavior=fail` : `${path}:/content`,
          bodyText: JSON.stringify(next, null, 1),
          contentType: "application/json",
          headers: meta.status === 404 ? undefined : { "if-match": meta.body.eTag ?? "*" },
        },
        [412, 409, 403],
      );
      if (put.status === 403) {
        // i18n-ignore (Protokoll, nicht für Nutzer)
        dateiLog("warn", ABLAGEN_FILE, dateiOrt(path), "nicht geschrieben: kein Schreibrecht (403)");
        return { status: "failed", text: tr("sync.noPermission", { text: ABLAGEN_FILE }) };
      }
      if (put.status === 412 || put.status === 409) continue;
      // i18n-ignore (Protokoll, nicht für Nutzer)
      dateiLog("info", ABLAGEN_FILE, dateiOrt(path), `${meta.status === 404 ? "angelegt" : "geschrieben"} ETag ${etagWechsel(meta.status === 404 ? undefined : meta.body.eTag, put.body.eTag)}; Einträge ${schluessel(Object.keys(changes))}${attempt ? `; ${attempt + 1} Versuche (409/412)` : ""}${refused ? "; Unternehmensablage nicht (nicht Verwalter)" : ""}`);
      return done((d) => void (d.graph = { pending: d.graph?.pending ?? 0, ...d.graph, ablagen: { etag: put.body.eTag, doc: next } }), refused ? tr("abl.sync.notSteward") : undefined);
    }
    // i18n-ignore (Protokoll, nicht für Nutzer)
    dateiLog("warn", ABLAGEN_FILE, dateiOrt(path), "nicht geschrieben: ändert sich gerade (4× 409/412) – später erneut");
    throw new Stop({ status: "retry", error: tr("sync.fileIsChangingRightNow") });
  },
  async "doc.personal"(op, x) {
    if (!x.ctx.caps.onedrive) return gone();
    // je Feld zusammenführen, die eigene (neuere) Änderung gewinnt – Handy und PC überschreiben sich nicht
    const res = await writeDoc(x, "/me/drive/special/approot:/einstellungen.json", personalToDoc(x.s) as unknown as Record<string, unknown>, op, x.s.graph?.docs?.personal?.etag, { normalize: flattenPersonal, finish: withPersonalMirror, clash: "local", reread: (d) => forgetDoc(d, "personal") });
    return done((s) => (s.graph = { pending: s.graph?.pending ?? 0, ...s.graph, docs: { ...(s.graph?.docs ?? {}), personal: docRef(res.body) } }));
  },
  async "doc.prefs"(op, x) {
    if (!x.ctx.caps.onedrive || !x.ctx.prefs) return gone();
    const r = await writePrefDoc((req, accept) => x.call(req, accept), op.ref as PrefFile, x.ctx.prefs);
    if (r === "busy") throw new Stop({ status: "retry", error: tr("sync.fileIsChangingRightNow") });
    if (typeof r === "object") guardNewer(`${op.ref as string}.json`, r.newer, r.by);
    return gone();
  },
  async "doc.time"(op, x) {
    if (!x.ctx.caps.onedrive) return gone();
    const res = await writeDoc(x, "/me/drive/special/approot:/zeiten.json", timeToDoc(x.s) as unknown as Record<string, unknown>, op, x.s.graph?.docs?.time?.etag, { reread: (d) => forgetDoc(d, "time") });
    return done((s) => (s.graph = { pending: s.graph?.pending ?? 0, ...s.graph, docs: { ...(s.graph?.docs ?? {}), time: docRef(res.body) } }));
  },

  // ------------------------------------------------------------ Dateien (online geführte Wurzeln)
  async "file.create"(op, x) {
    const f = find(x.s.files, op.ref, tr("common.folder"));
    if (f.onlineGeloescht && !f.trashedAt) return zurueckgeholt(x, f);
    if (f.graph || f.trashedAt) return gone();
    // lokal nicht sicher (#334): über den Pfad im Ordner der Ablage
    if (f.onlineAbgelegt) return createFolderByPath(x, f, op);
    // Ordner eines neuen Projekts auf einem Gerät, das die Ablage synchronisiert: legt die Platte an (lokal zuerst)
    if (f.viaCloud) {
      const local = syncedOn(x, f.rootId);
      if (local === null) x.defer(tr("vo.sync.waitScopes"));
      if (local) return gone();
    }
    const { driveId, parent } = fileParent(x, f);
    const early = await frueherAngelegt(x, op, f, driveId);
    if (early) return early;
    await merkeVersuch(x, f, f.name, parent);
    const res = await x.call<{ id: string; eTag?: string; webUrl?: string }>({ method: "POST", path: `/drives/${driveId}/items/${parent}/children`, body: { name: f.name, folder: {}, "@microsoft.graph.conflictBehavior": "fail" } }, [409]);
    const item = res.status === 409 ? (await x.call<{ id: string; eTag?: string; webUrl?: string }>({ method: "GET", path: `/drives/${driveId}/items/${parent}:/${encodePath(f.name)}` })).body : res.body;
    if (res.status !== 409) merkeOnline(f, item.id);
    const weg = inzwischenWeg(x, f, item, driveId, res.status !== 409);
    if (weg) return weg;
    const follow = nachziehen(x, f, f.name);
    return { ...done((s) => patchItem(s.files, f.id, (y) => (y.graph = { id: item.id, etag: item.eTag, webUrl: item.webUrl, extra: { driveId } }))), ...(follow.length ? { follow } : {}) };
  },
  async "file.upload"(op, x) {
    const f = find(x.s.files, op.ref, tr("common.file"));
    if (f.kind !== "file" || f.trashedAt) return gone();
    if (f.onlineGeloescht) return zurueckgeholt(x, f);
    // Datei einer Aufgabe: zuerst in Microsoft 365, über den Pfad (#308)
    if ((f.cloudFirst || f.cloudFailed) && !f.graph) return uploadCloudFirst(x, f);
    const { driveId, parent } = fileParent(x, f);
    let req: Pick<GraphRequest, "bodyText" | "bodyBase64" | "contentType">;
    if (f.content?.type === "text") req = { bodyText: f.content.text, contentType: f.mime ?? "text/plain" };
    else if (f.content?.type === "blob") {
      const b64 = await x.ctx.blob?.(f.content.key, true);
      // leere Datei (Windows „Neu › Textdokument“, Base64 "") ist ein Inhalt, kein fehlender – Rückmeldung 21.12.2026:
      // „Datei nicht in SharePoint gespeichert – Inhalt nicht gefunden“, bis jemand etwas hineinschrieb
      if (b64 == null) return { status: "failed", text: tr("sync.contentOfNotFound", { name: f.name }) };
      req = { bodyBase64: b64, contentType: f.mime ?? "application/octet-stream" };
    } else if (f.kopieVon && !f.graph) {
      const original = await ausOriginal(x, f);
      if (typeof original !== "string") return original;
      req = { bodyBase64: original, contentType: f.mime ?? "application/octet-stream" };
    } else return gone();
    if (!f.graph) return uploadNew(x, f, driveId, parent, req);
    const path = `/drives/${driveId}/items/${f.graph.id}`;
    const konflikt = (): ExecResult => ({ status: "conflict", text: tr("sync.wasChangedInOnedriveSharepoint", { name: f.name }) });
    // Fassung, auf der meine Bearbeitung beruht. Solange der Auftrag wartet, lässt der Abgleich die Datei stehen: Nur
    // unsere eigene Arbeit (Upload, Umbenennen) ändert dann die gemerkte Fassung. Ein inzwischen gemerkter cTag ist also
    // mein letzter Upload, ein Umbenennen ändert ihn nicht (#419: zweimal speichern ist nie ein Konflikt mit mir selbst).
    // Ohne cTag (Bestand bis 0.1.103) zählt die Fassung vor dem eigenen Umbenennen (`cTagVorUmbenennen` merkt einen
    // cTag, wenn niemand dazwischen geändert hat).
    const jetzt = dateiFassung(f);
    const base = jetzt.cTag ? jetzt : (op.base ?? jetzt);
    type Item = { id: string; eTag?: string; cTag?: string; webUrl?: string; lastModifiedDateTime?: string };
    const fertig = (item: Item) => done((s) => patchItem(s.files, f.id, (y) => {
      y.graph = { id: item.id, etag: item.eTag, webUrl: item.webUrl, extra: { driveId, ...(item.cTag ? { cTag: item.cTag } : {}), ...(item.lastModifiedDateTime ? { hochgeladen: item.lastModifiedDateTime } : {}) } };
      clearConflict(y);
    }));
    if (x.ctx.unknown) {
      const bytes = req.bodyText !== undefined ? new TextEncoder().encode(req.bodyText) : base64ToBytes(req.bodyBase64!);
      const da = await gleicherInhalt(x, driveId, path, bytes.length, () => bytes);
      if (da) return fertig(da);
    }
    // cTag deckt nur den Inhalt ab. PUT selbst mit dem zugehörigen eTag schützen, auch gegen Änderungen nach dem Lesen.
    const da = await x.call<{ cTag?: string; eTag?: string; lastModifiedDateTime?: string; lastModifiedBy?: { user?: { id?: string } } }>({ method: "GET", path: `${path}?$select=id,cTag,eTag,lastModifiedDateTime,lastModifiedBy` });
    const tag = da.body.eTag;
    const nachMir = nurNachgezogen(x, f, da.body);
    if (!tag || (!nachMir && (base.cTag && da.body.cTag ? base.cTag !== da.body.cTag : base.etag !== tag))) return konflikt();
    const res = await x.call<Item>({ method: "PUT", path: `${path}/content`, ...req, headers: { "if-match": tag } }, [412]);
    return res.status === 412 ? konflikt() : fertig(res.body);
  },
  async "file.patch"(op, x) {
    const f = find(x.s.files, op.ref, tr("common.file"));
    if (f.trashedAt) return gone();
    // Bis 0.1.103 stand auch das unveränderte Feld im Auftrag. Ohne fields zählt nur ein belegter Unterschied.
    const geaendert = (k: "name" | "parentId" | "rootId") => op.fields
      ? k in op.fields && (!op.base || !(k in op.base) || op.fields[k] !== op.base[k])
      : !!op.base && k in op.base && f[k] !== op.base[k];
    const rename = geaendert("name");
    const moved = geaendert("parentId") || geaendert("rootId");
    if (!rename && !moved) return gone();
    // zuerst in Microsoft 365, noch nicht über OneDrive auf der Platte (#370)
    if (f.cloudFirst && !f.cloudFailed) return patchOnline(x, op, f, moved, rename);
    // Anlegen lief noch, als umbenannt wurde: wartet auf die Graph-ID
    if (!f.graph) x.defer(tr("sync.folderIsStillBeingCreated2"));
    const { driveId, parent } = fileParent(x, f);
    // Graph verschiebt nur innerhalb eines Laufwerks. Sonst bleibt die Datei, wo sie ist, und die Person erfährt es
    const quelle = f.graph!.extra?.driveId;
    if (moved && quelle && quelle !== driveId) return { status: "failed", text: tr("sync.onlyCopyBetweenStorages"), apply: (s) => zurueckAnDenOrt(s, op, f) };
    const body = { ...(rename ? { name: f.name } : {}), ...(moved ? { parentReference: { id: parent } } : {}) };
    if (op.data?.ersatz) return ersetzen(x, op, f, driveId, parent, rename);
    const stand = await vorUmbenennen(x, f, `/drives/${driveId}/items/${f.graph!.id}`, op, rename);
    if (!stand) return namenskonflikt(f);
    // außenwirkung: alle mit Zugriff sehen den neuen Namen bzw. Ort des Eintrags
    const res = await x.call<{ eTag?: string }>({ method: "PATCH", path: `/drives/${driveId}/items/${f.graph!.id}`, headers: stand.headers, body }, [409, 412]);
    if (res.status === 412) return namenskonflikt(f);
    if (res.status === 409) return { status: "conflict", text: tr("sync.alreadyExistsInTheDestination", { name: f.name }) };
    return done((s) => patchItem(s.files, f.id, umbenannt(res.body?.eTag, stand.cTag)));
  },
  /**
   * Einmal nach dem Start (graph/ops.ts `geisterOps`): Eintrag zuerst in Microsoft 365 angelegt, noch nicht über OneDrive
   * gebracht. Bis 0.1.92 ging ein Umbenennen solcher Einträge nur an die Platte und dort ins Leere (#370, Rückmeldung 21.12.2026):
   * berg:work zeigte den neuen Namen, online und im Explorer blieb „Neuer Ordner“. Weicht der Name online ab: der Eintrag
   * ist ein Geist – liegt der echte (online benannte) schon daneben, verschwindet der Geist, sonst heißt er wie online.
   * Nichts wird online geändert oder gelöscht; umbenennen kann man danach neu.
   */
  async "file.geist"(op, x) {
    const f = x.s.files.find((y) => y.id === op.ref);
    const driveId = f?.graph?.extra?.driveId;
    if (!f || !f.cloudFirst || f.cloudFailed || f.trashedAt || !f.graph?.id || !driveId) return gone();
    const res = await x.call<{ name?: string }>({ method: "GET", path: `/drives/${driveId}/items/${f.graph.id}?$select=id,name` }, [404]);
    const name = res.status === 200 ? res.body.name : undefined;
    if (!name || name.toLowerCase() === f.name.toLowerCase()) return gone();
    const voll = x.s.files.some((y) => y.parentId === f.id && !y.trashedAt);
    const twin = x.s.files.find((y) => y.id !== f.id && y.rootId === f.rootId && y.parentId === f.parentId && !y.trashedAt && y.name.toLowerCase() === name.toLowerCase());
    // i18n-ignore (Protokoll, ohne Namen und Pfade)
    appLog("warn", "ablage", `Umbenennung kam nie in Microsoft 365 an ${kurz(f.id)}: ${voll ? "nicht leer, bleibt" : twin ? "doppelter Eintrag entfernt, der echte bleibt" : "heißt wieder wie online"}`);
    if (voll) return gone();
    return done((s) => {
      if (twin) s.files = s.files.filter((y) => y.id !== f.id);
      else patchItem(s.files, f.id, (y) => void (y.name = name));
    });
  },
  async "file.delete"(op, x) {
    const path = `/drives/${op.data!.driveId}/items/${op.data!.graphId}`;
    const da = jetztDa(x, op.ref);
    // inzwischen zurückgeholt (Papierkorb der App, Rückgängig): nicht löschen. Ein früherer Versuch kann angekommen sein,
    // ohne dass wir es wissen (#426)
    if (da && !da.trashedAt && da.graph?.id === op.data!.graphId) {
      const noch = await x.call({ method: "GET", path: `${path}?$select=id` }, [404]);
      return noch.status === 404 ? geloescht() : gone();
    }
    // Ablegen zurückgenommen und wiederholt (#426): die frühere Fassung gehört nicht mehr dazu und wird aufgeräumt
    if (da && !da.trashedAt && !op.data!.ablage && !op.data!.ifEmpty) return gone();
    function geloescht(): ExecResult {
      const node = jetztDa(x, op.ref);
      if (!node || node.graph?.id !== op.data!.graphId) return done();
      // Datei, die zuerst in Microsoft 365 entstand (#308): ohne die alte Adresse weiterführen – die Bytes bleiben im
      // Gerätespeicher, solange der Papierkorb der App sie hält; zurückgeholt lädt der Abgleich sie neu hoch (Wache 09:13)
      if (node.cloudFirst) return done((s) => patchItem(s.files, node.id, (y) => void delete y.graph), undefined, node.trashedAt ? [] : [{ key: `file.upload:${node.id}`, kind: "file.upload", ref: node.id }]);
      const apply = (s: State) => patchItem(s.files, node.id, onlineWeg);
      // schon wieder zurückgeholt, während das Löschen lief: zurück in den Papierkorb der App, die Person erfährt es
      return node.trashedAt ? done(apply) : { status: "failed", text: tr("sync.onlyInMicrosoftBin", { name: node.name }), apply };
    }
    if (op.data?.ifEmpty) {
      // leerer Ordner ohne Rückfrage (ops.ts markEmptyFolderDeletes, Quelle nach dem Zusammenführen): unmittelbar vorher
      // frisch lesen – childCount UND Kinderliste leer –, dann löschen (SharePoint-Papierkorb, wiederherstellbar).
      // if-match auf den cTag, falls geliefert (deckt den Inhalt ab, nur OneDrive Personal), sonst auf den eTag. Der
      // eTag eines Ordners ändert sich laut driveItem-Doku nicht, wenn etwas hineinkommt: Legt ein Kollege genau
      // zwischen Lesen und Löschen etwas hinein, geht es mit dem Ordner in den Papierkorb (Restfall, Wache 17:05).
      const cur = await x.call<{ eTag?: string; cTag?: string; folder?: { childCount?: number } }>({ method: "GET", path: `${path}?$select=id,eTag,cTag,folder` }, [404]);
      if (cur.status === 404) return geloescht();
      const count = cur.body.folder?.childCount ?? 1;
      if (count > 0) return keepFolder(op, `online nicht leer (${count} Einträge)`); // i18n-ignore
      const kids = await x.call<{ value?: unknown[] }>({ method: "GET", path: `${path}/children?$top=1&$select=id` }, [404]);
      if (kids.status === 404) return geloescht();
      if (kids.body.value?.length) return keepFolder(op, "online nicht leer (Kinderliste)"); // i18n-ignore
      // nie ohne Bedingung löschen: ohne cTag und eTag bleibt der Ordner
      const tag = cur.body.cTag ?? cur.body.eTag;
      if (!tag) return keepFolder(op, "kein Tag – nicht gelöscht"); // i18n-ignore
      // außenwirkung: alle mit Zugriff auf die geteilte Ablage sehen den leeren Quellordner verschwinden (SharePoint-Papierkorb) – Nutzer verschiebt einen Ordner auf einen gleichnamigen (zusammenführen)
      const res = await x.call({ method: "DELETE", path, headers: { "if-match": tag } }, [404, 412]);
      if (res.status === 412) return keepFolder(op, "online inzwischen geändert (412)"); // i18n-ignore
      appLog("info", "ablage", `leerer Ordner #${kurz(op.ref)} online gelöscht (frisch gelesen leer, if-match ${cur.body.cTag ? "cTag" : "eTag"})`); // i18n-ignore
      return geloescht();
    }
    if (op.data?.inhalt || da?.kind === "folder" && da.trashedAt) {
      const cur = await x.call<DriveItemRes & { cTag?: string }>({ method: "GET", path: `${path}?$select=id,eTag,cTag,folder` }, [404]);
      if (cur.status === 404) return geloescht();
      const tag = cur.body.cTag ?? cur.body.eTag;
      if (tag && cur.body.folder && await inhaltWieBestaetigt(x, op)) {
        const jetzt = jetztDa(x, op.ref);
        if (jetzt && !jetzt.trashedAt) return gone();
        // außenwirkung: Der Nutzer hat den Ordner mit genau diesem Inhalt für alle in den Papierkorb verschoben.
        const res = await x.call({ method: "DELETE", path, headers: { "if-match": tag } }, [404, 412]);
        if (res.status !== 412) return geloescht();
      }
      return { status: "conflict", text: tr("hw.warum.clash"), apply: (s) => patchItem(s.files, op.ref, (y) => void delete y.trashedAt) };
    }
    // abgelegter Mailanhang, Ablegen zurückgenommen (#407): nur löschen, was online seitdem niemand bearbeitet hat
    if ((op.data?.ablage || op.data?.etag) && !(await unbearbeitetOnline(x, op, path))) return done();
    // Nur die Fassung löschen, die beim Löschen hier bekannt war (#439). Solange der Auftrag wartet, ändert nur ein eigenes
    // Hochladen den Stand am Eintrag; ältere Aufträge ohne `fassung` nehmen ihn ebenfalls. Ordner haben keine Inhaltsfassung.
    const gesehen = op.data?.ablage || op.data?.etag ? undefined : da ? (da.kind === "file" ? dateiFassung(da) : undefined) : op.data?.fassung as ReturnType<typeof dateiFassung> | undefined;
    // Alter Auftrag nach dem Leeren des Papierkorbs: Weder die Art noch der bestätigte Inhalt ist bekannt.
    if (!da && x.ctx.wieder && !gesehen?.etag && !op.data?.etag && !op.data?.ablage) return { status: "conflict", text: tr("hw.warum.clash") };
    const loeschen = (etag?: string | null) =>
      // außenwirkung: alle mit Zugriff auf die geteilte Ablage sehen die Datei verschwinden (SharePoint-Papierkorb) – Nutzer löscht sie
      x.call({ method: "DELETE", path, ...(etag ? { headers: { "if-match": etag } } : {}) }, [404, 412]);
    let del = await loeschen(op.data?.etag ?? gesehen?.etag);
    if (del.status === 412 && gesehen) {
      // online umbenannt oder verschoben, derselbe Inhalt: weiter löschen
      const cur = await x.call<{ eTag?: string; cTag?: string; lastModifiedDateTime?: string; lastModifiedBy?: { user?: { id?: string } } }>({ method: "GET", path: `${path}?$select=id,eTag,cTag,lastModifiedDateTime,lastModifiedBy` }, [404]);
      if (cur.status === 404) return geloescht();
      if (cur.body.eTag && ((gesehen.cTag && cur.body.cTag === gesehen.cTag) || (da && nurNachgezogen(x, da, cur.body)))) del = await loeschen(cur.body.eTag);
      if (del.status === 412) return { status: "conflict", text: tr("hw.warum.clash"), apply: (s) => patchItem(s.files, op.ref, (y) => void delete y.trashedAt) };
    }
    // i18n-ignore (Protokoll, ohne Namen und Pfade)
    if (del.status === 412) return (appLog("warn", "ablage", `abgelegte Datei #${kurz(op.ref)}: online eben geändert, bleibt`), done());
    return geloescht();
  }
};
