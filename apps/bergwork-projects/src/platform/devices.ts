// Tragbare Geräte ohne Laufwerksbuchstaben unter „Dieser PC“ (MTP/WPD, Rückmeldung 26.11.2026: TSC5), live beim Ein- und
// Ausstecken. Anders als Laufwerke keine Wurzeln im Zustand: Ein Gerät hat keinen Pfad, sein Inhalt wird nur beim
// Öffnen eine Ebene gelesen (src-tauri/src/devices.rs) und nie gespiegelt, indiziert oder angeheftet.

import { useEffect, useState, useSyncExternalStore } from "react";
import type { DeviceEntry, PortableDevice } from "./types";
import { platform } from "./index";
import { appLog } from "./applog";

let list: PortableDevice[] | null = null;
let started: Promise<void> | null = null;
const listeners = new Set<() => void>();

function set(next: PortableDevice[]) {
  list = next;
  for (const l of [...listeners]) l();
}

export function startDevices(): Promise<void> {
  const api = platform.devices;
  if (!api) return Promise.resolve();
  started ??= (async () => {
    await api.onChange(set);
    set(
      await api.list().catch((e: unknown) => {
        appLog("warn", "devices", `list failed: ${String(e)}`);
        return [];
      }),
    );
  })();
  return started;
}

export const getDevices = () => list;

function subscribe(l: () => void) {
  listeners.add(l);
  void startDevices();
  return () => listeners.delete(l);
}

export function useDevices(): PortableDevice[] | null {
  return useSyncExternalStore(subscribe, getDevices, getDevices);
}

/** Fehlertext aus Rust bzw. der Vorschau (`device:<schritt>:<ebene>:0x<hr>`, sonst der Text selbst) */
export const errorText = (e: unknown): string => (e instanceof Error ? e.message : String(e));

/**
 * Eine Ebene des Geräts: Gerät + Pfad aus relativen Namen (#233: nie ein absoluter Shell-Pfad). `error`: der Fehler,
 * wie er kam (features/files/deviceError.ts macht daraus die Meldung); `reload()` liest neu (Hineinkopieren, F5)
 */
export function useDeviceDir(device: string | null, path: readonly string[]): { entries: DeviceEntry[] | null; error: string | null; reload: () => void } {
  const key = device ? JSON.stringify([device, path]) : null;
  const [state, setState] = useState<{ key: string | null; entries: DeviceEntry[] | null; error: string | null }>({ key: null, entries: null, error: null });
  const [tick, setTick] = useState(0);
  const devices = useDevices();
  useEffect(() => {
    if (!device || !platform.devices) return;
    let alive = true;
    platform.devices.children(device, [...path]).then(
      (entries) => alive && setState({ key, entries, error: null }),
      (e: unknown) => {
        const error = errorText(e);
        // Schritt und HRESULT, ohne Gerätenamen und Pfade (Rust schreibt dieselbe Zeile als [geraete])
        appLog("warn", "devices", `children failed: ${error}`); // i18n-ignore (Protokoll)
        if (alive) setState({ key, entries: null, error });
      },
    );
    return () => {
      alive = false;
    };
  }, [key, tick, devices]); // eslint-disable-line react-hooks/exhaustive-deps
  const fresh = state.key === key;
  return { entries: fresh ? state.entries : null, error: fresh ? state.error : null, reload: () => {
    if (state.error) setState({ key, entries: null, error: null });
    setTick((t) => t + 1);
  } };
}
