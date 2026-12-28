// Bytes vorher = nachher auf jedem Weg, auf dem Dateien in Projects ankommen oder bearbeitet werden (Windows-Nachweis
// 21.11.2026: hochgeladene windows-1252-Datei kam mit EF BF BD statt Umlauten an). Prüft je Weg die vier häufigen
// Kodierungen von Windows-Textdateien. Ausgelesen wird wie beim Zurückschreiben (Herunterladen/ZIP/Schnittstelle:
// fileBlob; Desktop-Abgleich und Microsoft 365 schreiben Text genauso als UTF-8).

import "fake-indexeddb/auto";
import { describe, expect, it, vi } from "vitest";
import { seed } from "../../domain/seed";
import type { FileContent, FileNode, State } from "../../domain/types";
import { produce } from "../../store/patches";

let state: State = seed();
vi.mock("../../store/store", async (orig) => {
  const real = await orig<typeof import("../../store/store")>();
  return { ...real, getState: () => state, mutate: (_label: string, fn: (d: State) => void) => void (state = produce(state, fn).next) };
});

const { prepare } = await import("./upload");
const { zipPrepared } = await import("./zip");
const { fileBlob } = await import("./download");
const { saveEditedText } = await import("./text-save");
const { zipBuild } = await import("../../domain/files-zip");
const { storedBytes } = await import("../../domain/stored-content");
const { readEditable, editedBytes, blobText } = await import("../../domain/text-encoding");
const { createFile, nodeById, transferNodes } = await import("../../domain/files");
const { restoreVersion } = await import("../../domain/files-share");
const { fileAttachment } = await import("../../domain/mail-actions");
const { putBlob } = await import("../../domain/blobs");
const { httpBody } = await import("../automations/engine");
const { OPS } = await import("../api/ops");
const { handleRest } = await import("../api/rest");

const TEXT = "Punkt;Höhe;Bemerkung\r\n1001;512,40;Grenzstein „Süd“ – Größe 5 €\r\n";
const cp1252 = (s: string) => Uint8Array.from(Array.from(s), (ch) => ({ "„": 0x84, "“": 0x93, "–": 0x96, "€": 0x80 })[ch] ?? ch.charCodeAt(0));
const utf16le = (s: string) => {
  const out = new Uint8Array(2 + s.length * 2);
  out.set([0xff, 0xfe]);
  for (let i = 0; i < s.length; i++) (out[2 + i * 2] = s.charCodeAt(i) & 0xff), (out[3 + i * 2] = s.charCodeAt(i) >> 8);
  return out;
};
const utf8 = (s: string) => new TextEncoder().encode(s);
const withBom = (b: Uint8Array) => Uint8Array.from([0xef, 0xbb, 0xbf, ...b]);

/** die vier Fälle: Name, Bytes, Bytes desselben Inhalts nach einer Bearbeitung */
const CASES: { name: string; enc: (s: string) => Uint8Array }[] = [
  { name: "windows-1252", enc: cp1252 },
  { name: "UTF-8 mit BOM", enc: (s) => withBom(utf8(s)) },
  { name: "UTF-16 LE", enc: utf16le },
  { name: "UTF-8", enc: utf8 },
];

const bytesOf = async (node: Pick<FileNode, "name" | "mime" | "content">) => new Uint8Array(await (await fileBlob(node as FileNode)).blob.arrayBuffer());
const fileOf = (bytes: Uint8Array, name = "Koordinaten.csv") => new File([bytes as BlobPart], name, { type: "text/csv" });

function fresh() {
  state = seed();
  state.signedIn = true;
  const root = state.fileRoots.find((r) => r.id.startsWith("root:"))!;
  return { rootId: root.id, projectId: root.id.slice("root:".length) };
}

function newFile(content: FileContent, size: number, name = "Koordinaten.csv"): FileNode {
  const { rootId } = fresh();
  let id = "";
  state = produce(state, (d) => void (id = createFile(d, { rootId, parentId: null, name, content, size, mime: "text/csv" }).id)).next;
  return nodeById(state, id)!;
}

describe.each(CASES)("Kodierung $name: Bytes vorher = nachher", ({ enc }) => {
  const original = enc(TEXT);

  it("Hochladen und Ziehen aus Explorer/Mail (upload.prepare)", async () => {
    const [p] = await prepare([{ path: "Koordinaten.csv", file: fileOf(original) }]);
    expect(await bytesOf({ name: "Koordinaten.csv", mime: "text/csv", content: p!.content })).toEqual(original);
    expect(p!.size).toBe(original.length);
  });

  it("ZIP entpacken (zipPrepared)", async () => {
    const zip = zipBuild([{ path: "Messung/Koordinaten.csv", data: original }]);
    const [p] = await zipPrepared(zip);
    expect(await bytesOf({ name: "Koordinaten.csv", mime: "text/csv", content: p!.content })).toEqual(original);
  });

  it("Mail-Anhang ablegen (Anhangsregel, fileAttachment)", async () => {
    const { projectId } = fresh();
    const mail = state.mails.find((m) => m.attachments.length)!;
    const key = await putBlob(new Blob([original as BlobPart], { type: "text/csv" }));
    state = produce(state, (d) => {
      const att = d.mails.find((m) => m.id === mail.id)!.attachments[0]!;
      att.name = "Koordinaten.csv";
      att.content = { type: "blob", key };
    }).next;
    let id: string | null = null;
    state = produce(state, (d) => void (id = fileAttachment(d, mail.id, mail.attachments[0]!.id, projectId))).next;
    expect(id).toBeTruthy();
    expect(await bytesOf(nodeById(state, id!)!)).toEqual(original);
  });

  it("Kopieren, Verschieben, Version wiederherstellen", async () => {
    const node = newFile(await storedBytes(original, true, "text/csv"), original.length);
    let copies: string[] = [];
    state = produce(state, (d) => void (copies = transferNodes(d, [node.id], { rootId: node.rootId, parentId: null }, "copy"))).next;
    expect(await bytesOf(nodeById(state, copies[0]!)!)).toEqual(original);
    await saveEditedText(node.id, "anders", readEditable(original).format);
    const v = nodeById(state, node.id)!.versions!.at(-1)!;
    state = produce(state, (d) => void restoreVersion(d, node.id, v.id)).next;
    expect(await bytesOf(nodeById(state, node.id)!)).toEqual(original);
  });

  it("Editor: Öffnen ohne Änderung schreibt nichts um, Bearbeiten behält Kodierung, BOM und CRLF", async () => {
    const read = readEditable(original);
    expect(read.text).toBe(TEXT);
    expect(editedBytes(read.text, read.format)).toEqual(original);
    const node = newFile(await storedBytes(original, true, "text/csv"), original.length);
    // Textfelder liefern LF – zurück kommt CRLF wie in der Datei
    const edited = read.text.replace("Süd", "Nord").replace(/\r\n/g, "\n");
    await saveEditedText(node.id, edited, read.format);
    const saved = nodeById(state, node.id)!;
    expect(await bytesOf(saved)).toEqual(enc(TEXT.replace("Süd", "Nord")));
    expect(saved.size).toBe(enc(TEXT.replace("Süd", "Nord")).length);
  });

  it("Schnittstelle/Automation: file_read → file_write mit Text behält die Kodierung", async () => {
    fresh();
    const ctx = { client: { id: "c1", name: "Test", scopes: ["read", "write"], confirm: "none" }, state: () => state, mutate: (_l: string, fn: (d: State) => void) => void (state = produce(state, fn).next), confirm: async () => true, now: () => new Date("2026-11-21T10:00:00") } as unknown as Parameters<(typeof OPS)[number]["run"]>[0];
    const project = state.projects[0]!;
    const rest = async (path: string, body: unknown) => {
      const r = await handleRest(ctx, { method: "POST", path: `/api/v1${path}`, query: "", headers: {}, body: JSON.stringify(body) });
      return r.body ? JSON.parse(r.body) : null;
    };
    const b64 = btoa(String.fromCharCode(...original));
    await rest("/files/content", { projectId: project.id, path: "Export/Koordinaten.csv", base64: b64 });
    const r = await handleRest(ctx, { method: "GET", path: "/api/v1/files/content", query: `projectId=${project.id}&path=Export/Koordinaten.csv&encoding=base64`, headers: {}, body: "" });
    expect(JSON.parse(r.body).base64).toBe(b64);
    const read = await handleRest(ctx, { method: "GET", path: "/api/v1/files/content", query: `projectId=${project.id}&path=Export/Koordinaten.csv`, headers: {}, body: "" });
    const text = JSON.parse(read.body).text as string;
    expect(text).toBe(TEXT);
    await rest("/files/content", { projectId: project.id, path: "Export/Koordinaten.csv", text: text.replace("Süd", "Nord") });
    const node = state.files.find((f) => f.name === "Koordinaten.csv" && !f.trashedAt)!;
    expect(await bytesOf(node)).toEqual(enc(TEXT.replace("Süd", "Nord")));
  });

  it("Automation lädt per HTTP herunter: Text nur verlustfrei, sonst base64", () => {
    const body = httpBody(original);
    const back = body.base64 ? Uint8Array.from(atob(body.body), (c) => c.charCodeAt(0)) : utf8(body.body);
    expect(back).toEqual(original);
  });

  it("vCard/Vorschau lesen: Umlaute richtig erkannt (nur Anzeige)", async () => {
    expect(await blobText(new Blob([original as BlobPart]))).toBe(TEXT);
  });
});

describe("Grundregel", () => {
  it("nur gültiges UTF-8 ohne BOM steht als Text im Zustand, alles andere als Blob", async () => {
    for (const { name, enc } of CASES) {
      const c = await storedBytes(enc(TEXT), true);
      expect(c.type, name).toBe(name === "UTF-8" ? "text" : "blob");
    }
  });

  it("große Textdateien und Nicht-Text bleiben Blob", async () => {
    expect((await storedBytes(utf8("x".repeat(1_000_001)), true)).type).toBe("blob");
    expect((await storedBytes(utf8("abc"), false)).type).toBe("blob");
  });
});
