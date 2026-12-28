// Web-Vorschau: Zustand im localStorage, Microsoft 365 und Ablage simuliert, keine lokalen Ordner.

import type { Platform } from "./types";
import { idbJournal } from "./idb-journal";

// Schlüssel bei inkompatiblen Modelländerungen erhöhen (alte Beispieldaten werden dann neu angelegt).
export const WEB_KEY = "bergwork-projects:v3";

/** Großer Prüfmandant (`?seed=gross`): Projektordner auf einer simulierten Platte mit Datei-Index (src/demo/gross-disk) */
const gross = typeof location !== "undefined" && new URLSearchParams(location.search).get("seed") === "gross";

let drivesSim: Promise<import("./types").DrivesApi> | null = null;
const demoDrives = () => (drivesSim ??= import("../demo/drives").then((m) => m.demoDrives()));
let devicesSim: Promise<import("./types").DevicesApi> | null = null;
const demoDevices = () => (devicesSim ??= import("../demo/devices").then((m) => m.demoDevices()));

export function webPlatform(): Platform {
  const p: Platform = {
    kind: "web",
    caps: { localFiles: false, windowControls: false, reveal: false, mobile: false },
    // `?seed=gross&e2e=1`: Test-Schnittstelle wie in der Desktop-Prüfung (platform/session.ts), nur im Prüfmandanten
    info: { deviceId: "web", hostName: "", userName: "", platform: "web", version: "", sep: "/", mobile: false, e2e: gross && new URLSearchParams(location.search).get("e2e") === "1" },
    async init() {
      if (!gross) return;
      p.files = (await import("../demo/gross-disk")).grossDisk();
      p.caps = { ...p.caps, localFiles: true };
    },
    async loadState() {
      // der große Prüfmandant liegt nur in IndexedDB (eigene Datenbank, überschreibt die Beispieldaten nicht)
      if (gross) return null;
      try {
        return localStorage.getItem(WEB_KEY);
      } catch {
        return null;
      }
    },
    async saveState(json) {
      if (gross) return;
      try {
        localStorage.setItem(WEB_KEY, json);
      } catch {
        /* Speicher voll oder privat: Zustand bleibt im Speicher */
      }
    },
    // große Zustände inkrementell in IndexedDB (platform/persist.ts)
    journal: typeof indexedDB === "undefined" ? undefined : idbJournal(gross ? "bergwork-projects-gross" : "bergwork-projects-state"),
    // Browser-Vorschau: Web-Adresse im neuen Tab, Programm-Schema (Mail, OneNote, Office …) über einen Link; geprüft
    // hat die eine Stelle davor (platform/external-link.ts)
    async openUrl(url) {
      if (/^https?:/i.test(url)) {
        window.open(url, "_blank", "noopener,noreferrer");
        return;
      }
      const a = document.createElement("a");
      a.href = url;
      a.rel = "noopener";
      a.click();
    },
    // „Dieser PC“ simuliert (Beispieldaten); erst beim Öffnen der Dateien geladen
    drives: {
      list: async () => (await demoDrives()).list(),
      onChange: async (listener) => (await demoDrives()).onChange(listener),
      eject: async (path) => (await demoDrives()).eject?.(path),
    },
    // tragbares Gerät (TSC5) simuliert, ohne Buchstaben wie unter Windows
    devices: {
      list: async () => (await demoDevices()).list(),
      onChange: async (listener) => (await demoDevices()).onChange(listener),
      children: async (device, path) => (await demoDevices()).children(device, path),
      read: async (device, path) => (await demoDevices()).read!(device, path),
      put: async (device, folder, files) => (await demoDevices()).put!(device, folder, files),
    },
  };
  return p;
}
