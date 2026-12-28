// Vorschau von Dateien auf tragbaren Geräten unter „Dieser PC“ (#263, Rückmeldung 27.11.2026: Dateien eines
// angesteckten Messgeräts am Rechner ansehen): dieselbe Vorschau wie für Dateien auf der
// Platte. Ein Gerät ohne Laufwerksbuchstaben hat keinen Pfad – Rust legt eine Zwischenkopie an (je Gerät, Datei und
// Stand einmal, src-tauri/src/device_cache.rs), die Vorschau liest sie wie eine Datei der Platte. MTP ist langsam:
// große Dateien erst auf Klick. Web-Vorschau: Inhalt aus dem simulierten Gerät (src/demo/devices.ts).

import { createContext, useContext, useEffect, useState, type ReactNode } from "react";
import type { FileNode } from "../../domain/types";
import { mimeFor } from "../../domain/files";
import { platform } from "../../platform";
import { appLog } from "../../platform/applog";
import { errorText } from "../../platform/devices";
import { FilePreview } from "../preview/FilePreview";
import { bytesSource, localFileSource, type PreviewSource } from "../preview/source";
import { Btn, fmtSize } from "../../ui/primitives";
import { Loading } from "../../ui/Loading";
import { t } from "../../i18n";
import "../../i18n/laufwerke";
import { deviceCopyText } from "./deviceError";

/** Datei auf einem Gerät: Gerät + Pfad aus relativen Namen (#233) und Stand aus der Liste */
export interface DeviceRef {
  device: string;
  deviceName: string;
  path: string[];
  size?: number;
  modified?: number;
}

/** Von der Dateiansicht gesetzt: Geräte-Knoten (`@dev:…`) → Gerät und Pfad; sonst null */
export const DeviceFiles = createContext<(node: FileNode) => DeviceRef | null>(() => null);

/** Bis zu dieser Größe lädt die Vorschau von selbst; darüber erst auf Klick („Vorschau laden“) */
export const DEVICE_PREVIEW_AUTO_MAX = 20 * 1024 * 1024;

export const isDeviceNode = (node: FileNode) => node.id.startsWith("@dev:");

export function DeviceEntryContent({ node, full, none }: { node: FileNode; full?: boolean; /** „keine Vorschau“ (Symbol, Art) mit Zusatz darunter */ none: (extra?: ReactNode) => ReactNode }) {
  const ref = useContext(DeviceFiles)(node);
  const key = ref ? JSON.stringify([ref.device, ref.path, ref.modified ?? 0, ref.size ?? 0]) : null;
  const big = (ref?.size ?? 0) > DEVICE_PREVIEW_AUTO_MAX;
  const [asked, setAsked] = useState<string | null>(null);
  const want = !!ref && (!big || asked === key);
  const [state, setState] = useState<{ key: string | null; source: PreviewSource | null; error: string | null }>({ key: null, source: null, error: null });
  useEffect(() => {
    if (!ref || !key || !want) return;
    const api = platform.devices;
    let alive = true;
    const stamp = { modified: ref.modified, size: ref.size };
    const mime = mimeFor(node.name);
    const load: Promise<PreviewSource> = api?.preview
      ? api.preview(ref.device, ref.path, stamp).then((path) => localFileSource(path, node.name, { size: ref.size, mime, key: `dev:${key}` }))
      : api?.read
        ? api.read(ref.device, ref.path).then((bytes) => bytesSource(node.name, bytes, { mime, parentKey: `dev:${key}` }))
        : Promise.reject(new Error("unsupported"));
    load.then(
      (source) => alive && setState({ key, source, error: null }),
      (e: unknown) => {
        // Schritt und HRESULT, ohne Namen und Pfade (Rust schreibt die Zeile mit Dauer als [geraete] vorschau)
        appLog("warn", "devices", `preview failed: ${errorText(e)}`); // i18n-ignore (Protokoll)
        if (alive) setState({ key, source: null, error: errorText(e) });
      },
    );
    return () => {
      alive = false;
    };
  }, [key, want]); // eslint-disable-line react-hooks/exhaustive-deps
  if (!ref || node.kind === "folder") return <>{none()}</>;
  if (!want) return <>{none(<Btn onClick={() => setAsked(key)}>{t("drives.loadPreview", { size: fmtSize(ref.size ?? 0) })}</Btn>)}</>;
  const fresh = state.key === key;
  if (fresh && state.error) return <div className="fx-noprev app-muted">{deviceCopyText(ref.deviceName, state.error)}</div>;
  if (!fresh || !state.source) return <Loading kind="block" fill />;
  return <FilePreview key={state.source.key} source={state.source} full={full} />;
}
