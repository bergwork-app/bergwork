// Meldungen zu tragbaren Geräten (#233): „entsperren und Dateiübertragung erlauben“ nur, wenn das der Grund sein kann –
// kein Speicher sichtbar (gesperrtes Handy, „Nur laden“) oder ein Code, den Windows dafür liefert. Sonst ehrlich mit dem
// Code (0.1.42 sagte bei jedem Fehler „entsperren“, auch bei E_INVALIDARG, und versteckte so die Ursache).

import { t } from "../../i18n";
import "../../i18n/laufwerke";

export interface DeviceFailure {
  step: string;
  level: number;
  /** HRESULT als „0x80070057“ */
  code: string;
}

/** `device:<schritt>:<ebene>:0x<hresult>` (src-tauri/src/devices.rs `Fail::wire`); sonst null */
export function parseDeviceError(text: string | null | undefined): DeviceFailure | null {
  const m = /device:([a-z-]+):(\d+):(0x[0-9A-Fa-f]{8})/.exec(text ?? "");
  return m ? { step: m[1]!, level: Number(m[2]), code: m[3]!.toUpperCase().replace("0X", "0x") } : null;
}

/** Codes, bei denen ein gesperrtes Gerät bzw. eine nicht erlaubte Übertragung dahinterstecken kann */
const LOCKED = new Set(["0x80070005" /* E_ACCESSDENIED */, "0x80070015" /* ERROR_NOT_READY */, "0x800700AA" /* ERROR_BUSY */]);

/** Text für eine Ebene des Geräts: Fehler (wie er kam) bzw. leere oberste Ebene; null = nichts Besonderes */
export function deviceDirText(name: string, error: string | null, opts: { top: boolean; empty: boolean }): string | null {
  if (!error) return opts.top && opts.empty ? t("drives.deviceUnreadable", { name }) : null;
  const f = parseDeviceError(error);
  if (f?.step === "gone") return t("drives.deviceGone", { name });
  if (f && LOCKED.has(f.code)) return t("drives.deviceUnreadable", { name });
  return t("drives.deviceReadFailed", { name, code: f?.code ?? error.slice(0, 80) });
}

/** Text, wenn Kopieren mit dem Gerät scheitert */
export function deviceCopyText(name: string, error: unknown): string {
  const text = error instanceof Error ? error.message : String(error);
  const f = parseDeviceError(text);
  if (f?.step === "gone") return t("drives.deviceGone", { name });
  if (f && LOCKED.has(f.code)) return t("drives.deviceUnreadable", { name });
  return t("drives.deviceCopyFailed", { name, code: f?.code ?? text.slice(0, 80) });
}
