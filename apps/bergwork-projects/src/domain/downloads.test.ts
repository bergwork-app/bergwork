import { describe, expect, it } from "vitest";
import { seed } from "./seed";
import type { FileNode, State } from "./types";
import { downloadsCountMode, downloadsRoot, isFinishedDownload, openDownloads, openDownloadsCount } from "./downloads";
import { isOpenDownload, setDownloadsCountMode, setDownloadsDone, setDownloadsFolder, transferSorting } from "./downloads-edit";
import { personalIntakeCount } from "./intake";
import { addExtraRoot, removeExtraRoot } from "./files-roots";
import { transferNodes, trashNodes, projectRootId } from "./files";
import { computeDigest } from "./digest-compute";
import { digestKey } from "./digest";
import { downloadsDe, downloadsEn } from "../i18n/downloads";

const START = "2026-11-10T08:00:00.000Z";

/** Zustand mit Beginn mit berg:work am 10.11. und einem Downloads-Ordner am Desktop */
function withDownloads(): { s: State; root: string } {
  const s = seed();
  s.personalSetup ??= {};
  s.personalSetup[s.me] = { ...(s.personalSetup[s.me] ?? { oneDriveConfirmed: true, mailboxIds: [], calendarIds: [s.me], timeTracking: false }), since: START };
  const root = setDownloadsFolder(s, { path: "C:\\Users\\alex\\Downloads", deviceId: "dev-1", label: "Downloads", auto: true });
  return { s, root };
}

let n = 0;
function put(s: State, rootId: string, name: string, at: string, over: Partial<FileNode> = {}): FileNode {
  const node: FileNode = { id: `dl-${(n += 1)}`, rootId, parentId: null, name, kind: "file", size: 10, createdAt: at, modifiedAt: at, modifiedBy: s.me, ...over };
  s.files.push(node);
  return node;
}

describe("Downloads als offene Punkte (Rückmeldung 21.11.)", () => {
  it("zählt fertige Dateien und Ordner der obersten Ebene, nicht halbe Downloads, versteckte, Sperrdateien oder Unterordner-Inhalt", () => {
    const { s, root } = withDownloads();
    const before = personalIntakeCount(s);
    put(s, root, "Angebot.pdf", "2026-11-20T10:00:00Z");
    const folder = put(s, root, "Fotos", "2026-11-20T10:00:00Z", { kind: "folder", size: undefined });
    put(s, root, "Plan.dwg", "2026-11-20T10:00:00Z", { parentId: folder.id });
    put(s, root, "Video.mp4.crdownload", "2026-11-20T10:00:00Z");
    put(s, root, "setup.exe.part", "2026-11-20T10:00:00Z");
    put(s, root, "x.tmp", "2026-11-20T10:00:00Z");
    put(s, root, "Safari.zip.download", "2026-11-20T10:00:00Z", { kind: "folder" });
    // desktop.ini, Thumbs.db, ~$-Sperrdateien kommen gar nicht erst in den Zustand (Rust-Scan `is_junk`)
    put(s, root, "~$Angebot.docx", "2026-11-20T10:00:00Z");
    put(s, root, ".versteckt", "2026-11-20T10:00:00Z");
    put(s, root, "geheim.txt", "2026-11-20T10:00:00Z", { hidden: true });
    expect(openDownloads(s).map((f) => f.name).sort()).toEqual(["Angebot.pdf", "Fotos"]);
    expect(openDownloadsCount(s)).toBe(2);
    // gleiche Zahl am eigenen Namen (Eingang)
    expect(personalIntakeCount(s)).toBe(before + 2);
    expect(isFinishedDownload({ name: "Bericht.PDF" })).toBe(true);
    expect(isFinishedDownload({ name: "Bericht.pdf.CRDOWNLOAD" })).toBe(false);
  });

  it("Standard „seit Einrichtung“: ältere Downloads gelten als erledigt; „alle“ zählt sie, „aus“ zählt nichts", () => {
    const { s, root } = withDownloads();
    put(s, root, "alt.pdf", "2026-10-01T10:00:00Z");
    put(s, root, "neu.pdf", "2026-11-20T10:00:00Z");
    // kopiert: alte Änderungszeit, aber neu angelegt → neu
    put(s, root, "kopie.pdf", "2026-11-20T10:00:00Z", { modifiedAt: "2026-01-01T10:00:00Z" });
    expect(downloadsCountMode(s)).toBe("since");
    expect(openDownloads(s).map((f) => f.name).sort()).toEqual(["kopie.pdf", "neu.pdf"]);
    setDownloadsCountMode(s, "all");
    expect(openDownloadsCount(s)).toBe(3);
    setDownloadsCountMode(s, "off");
    expect(openDownloadsCount(s)).toBe(0);
    setDownloadsCountMode(s, "since");
    expect(s.personalSetup![s.me]!.downloads?.count).toBeUndefined();
    expect(openDownloadsCount(s)).toBe(2);
  });

  it("ohne bekannten Beginn mit berg:work zählt „seit Einrichtung“ ab dem Erkennen des Ordners", () => {
    const s = seed();
    s.personalSetup ??= {};
    s.personalSetup[s.me] = { oneDriveConfirmed: true, mailboxIds: [], calendarIds: [s.me], timeTracking: false };
    const root = setDownloadsFolder(s, { path: "/home/alex/Downloads", deviceId: "dev-1", label: "Downloads", auto: true }, new Date("2026-11-15T00:00:00Z"));
    put(s, root, "vorher.pdf", "2026-11-14T10:00:00Z");
    put(s, root, "nachher.pdf", "2026-11-16T10:00:00Z");
    expect(openDownloads(s).map((f) => f.name)).toEqual(["nachher.pdf"]);
  });

  it("Weg aus der Zahl: verschieben (Projekt), löschen oder „Erledigt“ ohne Verschieben – neue Datei gleichen Namens zählt wieder", () => {
    const { s, root } = withDownloads();
    const a = put(s, root, "a.pdf", "2026-11-20T10:00:00Z");
    const b = put(s, root, "b.pdf", "2026-11-20T10:00:00Z");
    const c = put(s, root, "c.pdf", "2026-11-20T10:00:00Z");
    expect(openDownloadsCount(s)).toBe(3);
    expect(isOpenDownload(s, a)).toBe(true);
    transferNodes(s, [a.id], { rootId: projectRootId("p-muehlenhof"), parentId: null }, "move", "keep-both");
    expect(openDownloadsCount(s)).toBe(2);
    trashNodes(s, [b.id]);
    expect(openDownloadsCount(s)).toBe(1);
    setDownloadsDone(s, [c], true, new Date("2026-11-21T09:00:00Z"));
    expect(openDownloadsCount(s)).toBe(0);
    expect(s.personalSetup![s.me]!.downloads?.done).toEqual({ "c.pdf": "2026-11-21T09:00:00.000Z" });
    // gleiche Datei erneut heruntergeladen (ersetzt): zählt wieder
    const again = s.files.find((f) => f.id === c.id)!;
    again.modifiedAt = "2026-11-21T10:00:00Z";
    expect(openDownloadsCount(s)).toBe(1);
    setDownloadsDone(s, [again], true, new Date("2026-11-21T11:00:00Z"));
    expect(openDownloadsCount(s)).toBe(0);
    setDownloadsDone(s, [again], false);
    expect(openDownloadsCount(s)).toBe(1);
    expect(s.personalSetup![s.me]!.downloads?.done).toBeUndefined();
  });

  it("Erledigt-Merker verschwundener Dateien werden beim nächsten Markieren aufgeräumt", () => {
    const { s, root } = withDownloads();
    const x = put(s, root, "x.pdf", "2026-11-20T10:00:00Z");
    const y = put(s, root, "y.pdf", "2026-11-20T10:00:00Z");
    setDownloadsDone(s, [x], true);
    s.files = s.files.filter((f) => f.id !== x.id);
    setDownloadsDone(s, [y], true);
    expect(Object.keys(s.personalSetup![s.me]!.downloads!.done!)).toEqual(["y.pdf"]);
  });

  it("Ordner: erkannt bzw. selbst gewählt, Umzug ersetzt den Ort; Entfernen schaltet das Zählen aus, Hinzufügen wieder an", () => {
    const { s, root } = withDownloads();
    expect(downloadsRoot(s)!.extra).toMatchObject({ preset: "downloads", auto: true });
    put(s, root, "a.pdf", "2026-11-20T10:00:00Z");
    expect(setDownloadsFolder(s, { path: "D:\\Downloads", deviceId: "dev-1", label: "Downloads", auto: false })).toBe(root);
    const r = downloadsRoot(s)!;
    expect(r.localPaths).toEqual({ "dev-1": "D:\\Downloads" });
    expect(r.location).toBe("D:\\Downloads");
    expect(r.extra?.auto).toBeUndefined();
    // Knoten des alten Orts sind weg (der Abgleich liest den neuen ein)
    expect(s.files.some((f) => f.rootId === root)).toBe(false);
    removeExtraRoot(s, root);
    expect(downloadsRoot(s)).toBeUndefined();
    expect(downloadsCountMode(s)).toBe("off");
    const again = addExtraRoot(s, { preset: "downloads", device: { id: "dev-1", path: "C:\\DL" }, auto: true });
    expect(downloadsCountMode(s)).toBe("since");
    expect(downloadsRoot(s)!.id).toBe(again);
    expect(downloadsRoot(s)!.extra?.auto).toBe(true);
  });

  it("ohne Downloads-Ordner: keine Zahl, kein Eintrag im Auszug; mit Ordner: Zahl im Auszug für den Start", () => {
    const s = seed();
    expect(openDownloadsCount(s)).toBe(0);
    expect(computeDigest(s)[digestKey.downloads(s.me)]).toBeUndefined();
    const { s: t, root } = withDownloads();
    put(t, root, "a.pdf", "2026-11-20T10:00:00Z");
    expect(computeDigest(t)[digestKey.downloads(t.me)]).toBe(1);
  });

  it("Texte: Deutsch und Englisch mit denselben Schlüsseln und Platzhaltern", () => {
    const holes = (v: unknown) => JSON.stringify([...new Set((typeof v === "string" ? v : Object.values(v as object).join(" ")).match(/\{\w+\}/g) ?? [])].sort());
    expect(Object.keys(downloadsEn).sort()).toEqual(Object.keys(downloadsDe).sort());
    for (const k of Object.keys(downloadsDe) as (keyof typeof downloadsDe)[]) expect(holes(downloadsEn[k]), k).toBe(holes(downloadsDe[k]));
  });

  it("aus Downloads in ein Projekt kopiert (Ziehen zwischen Fenstern): einsortiert; in „Meine Dateien“ kopiert: bleibt offen", () => {
    const { s, root } = withDownloads();
    const a = put(s, root, "Angebot.pdf", "2026-11-20T10:00:00Z");
    const b = put(s, root, "Foto.jpg", "2026-11-20T10:00:00Z");
    const project = projectRootId(s.projects[0]!.id);
    transferSorting(s, [a.id], { rootId: project, parentId: null }, "copy");
    expect(openDownloads(s).map((f) => f.name)).toEqual(["Foto.jpg"]);
    expect(s.files.filter((f) => f.name === "Angebot.pdf" && !f.trashedAt)).toHaveLength(2);
    const mine = s.fileRoots.find((r) => r.kind === "personal" && !r.extra)!.id;
    transferSorting(s, [b.id], { rootId: mine, parentId: null }, "copy");
    expect(openDownloads(s).map((f) => f.name)).toEqual(["Foto.jpg"]);
  });
});
