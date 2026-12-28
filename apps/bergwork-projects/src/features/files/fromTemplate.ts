// Dienst „Neu aus Vorlage …“: DOCX-Vorlage lesen, Platzhalter mit den Projektwerten füllen, als neue Datei im Zielordner
// ablegen, auf Wunsch zusätzlich als PDF (Dateikonvertierung von OneDrive, nur mit Microsoft-Konto). Dieselbe
// Funktion nutzen der Dateien-Reiter, die Schnittstelle (`document_from_template`) und später Apps.

import type { ID, State } from "../../domain/types";
import { getState, mutate } from "../../store/store";
import { nodeById, type Target } from "../../domain/files";
import { putBlob } from "../../domain/blobs";
import { addDocument, documentName, tokenValueFor, DOCX_MIME_TYPE } from "../../domain/doc-templates";
import { graphSync } from "../../graph/boot";
import { fileBlob } from "./download";
import { t as tr } from "../../i18n";

export interface FromTemplateInput {
  /** Vorlage (FileNode-ID einer DOCX/DOTX) */
  templateId: ID;
  target: Target;
  /** Werte aus diesem Projekt; null = nur Unternehmen/ich/heute */
  projectId: ID | null;
  /** Dateiname; fehlt = Vorlagenname mit aufgelösten Platzhaltern */
  name?: string;
  /** zusätzlich als PDF ablegen (nur mit Microsoft-Konto) */
  pdf?: boolean;
}

/** Zustand und Änderung: Oberfläche (Store) oder Schnittstelle (`OpContext`) */
export interface FromTemplateEnv {
  state(): State;
  mutate(label: string, fn: (d: State) => void): void;
}
const STORE: FromTemplateEnv = { state: getState, mutate: (label, fn) => mutate(label, fn) };

export interface FromTemplateResult {
  fileId: ID;
  pdfId?: ID;
  /** Platzhalter ohne Wert (stehen sichtbar im Dokument) */
  missing: string[];
}

/** PDF-Umwandlung möglich? (angemeldet mit Microsoft-Konto) */
export const pdfAvailable = () => !!graphSync()?.status().account;

async function templateBytes(templateId: ID, env: FromTemplateEnv = STORE): Promise<Uint8Array> {
  const node = nodeById(env.state(), templateId);
  if (!node || node.kind !== "file") throw new Error(tr("docTemplates.notFound"));
  const { blob } = await fileBlob(node);
  return new Uint8Array(await blob.arrayBuffer());
}

/** Platzhalter einer Vorlage (Vorschau im Dialog) */
export async function templateTokens(templateId: ID): Promise<string[]> {
  const [{ docxTokens }, bytes] = await Promise.all([import("../../domain/docx-fill"), templateBytes(templateId)]);
  return docxTokens(bytes);
}

export async function createFromTemplate(input: FromTemplateInput, env: FromTemplateEnv = STORE): Promise<FromTemplateResult> {
  const [{ fillDocx }, bytes] = await Promise.all([import("../../domain/docx-fill"), templateBytes(input.templateId, env)]);
  const s = env.state();
  const template = nodeById(s, input.templateId)!;
  const filled = fillDocx(bytes, tokenValueFor(s, input.projectId));
  const name = (input.name?.trim() || documentName(s, template, input.projectId)).replace(/\.(docx|dotx)$/i, "") + ".docx";
  const key = await putBlob(new Blob([filled.bytes as BlobPart], { type: DOCX_MIME_TYPE }));
  let fileId = "";
  env.mutate(tr("docTemplates.created", { name }), (d) => void (fileId = addDocument(d, input.target, name, key, filled.bytes.length).id));
  const out: FromTemplateResult = { fileId, missing: filled.missing };
  const sync = graphSync();
  if (input.pdf && sync?.status().account) {
    const { docxToPdf } = await import("../../graph/convert-pdf");
    const pdf = await docxToPdf(sync.transport, filled.bytes);
    const pdfKey = await putBlob(new Blob([pdf as BlobPart], { type: "application/pdf" }));
    env.mutate(tr("docTemplates.pdfCreated"), (d) => void (out.pdfId = addDocument(d, input.target, name.replace(/\.docx$/i, ".pdf"), pdfKey, pdf.length, "application/pdf").id));
  }
  return out;
}
