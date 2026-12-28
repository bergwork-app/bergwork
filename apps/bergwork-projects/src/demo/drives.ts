// Web-Vorschau: „Dieser PC“ mit simulierten Laufwerken (Systemplatte, Datenplatte, USB-Stick). Inhalt kommt wie bei
// den simulierten Ordnern unter „Meine Dateien“ aus den Beispieldaten (demo/profiles.ts). Prüfungen und Bilder stecken
// den Stick über `window.__bergworkDrives` ein und aus.

import type { Drive, DrivesApi } from "../platform/types";
import type { State } from "../domain/types";
import { applyExternal, getMode, getState } from "../store/store";
import { demoProfile } from "./profiles";
import { uid } from "../domain/id";
import { driveRootId } from "../domain/drives";
import { platform } from "../platform";

const GB = 1024 ** 3;

function all(lang: State["demoLang"]): Drive[] {
  const en = lang === "en";
  return [
    { path: "C:\\", label: "", letter: "C", kind: "fixed", system: true, volume: "DEMO0C01", fs: "NTFS", total: 476 * GB, free: 182 * GB },
    { path: "D:\\", label: en ? "Data" : "Daten", letter: "D", kind: "fixed", system: false, volume: "DEMO0D02", fs: "NTFS", total: 931 * GB, free: 640 * GB },
    { path: "E:\\", label: en ? "FIELD" : "AUSSENDIENST", letter: "E", kind: "removable", system: false, volume: "DEMO0E03", fs: "exFAT", total: 29.8 * GB, free: 21.3 * GB },
  ];
}

const unplugged = new Set<string>();
const listeners = new Set<(d: Drive[]) => void>();

// großer Prüfmandant (simulierte Platte mit Pfaden): keine Laufwerke dazu
const current = () => (getMode() === "demo" && !platform.files ? all(getState().demoLang).filter((d) => !unplugged.has(d.volume)) : []);

/** Beispielinhalt für ein Laufwerk ohne Knoten (wie ein frisch eingesteckter Stick) */
function seed() {
  applyExternal((s) => {
    let changed = false;
    const at = (days: number) => new Date(Date.now() + days * 86_400_000).toISOString();
    const samples = demoProfile(s.demoFlavor, s.demoLang).samples();
    const en = s.demoLang === "en";
    for (const d of current()) {
      const rootId = driveRootId(d.volume);
      if (!s.fileRoots.some((r) => r.id === rootId) || s.files.some((f) => f.rootId === rootId)) continue;
      const folder = (name: string, days: number) => {
        const id = uid("f");
        s.files.push({ id, rootId, parentId: null, name, kind: "folder", createdAt: at(days), modifiedAt: at(days), modifiedBy: s.me });
        return id;
      };
      const files = (list: typeof samples.documents, parentId: string | null) => {
        for (const f of list) s.files.push({ id: uid("f"), rootId, parentId, name: f.name, kind: "file", mime: f.mime, size: f.size, createdAt: at(f.days), modifiedAt: at(f.days), modifiedBy: s.me, content: f.content });
      };
      if (d.system) {
        for (const [name, days] of [[en ? "Program Files" : "Programme", -200], [en ? "Users" : "Benutzer", -300], ["Windows", -30]] as const) folder(name, days);
      } else if (d.kind === "removable") {
        files(samples.documents.slice(0, 3), folder(en ? "Documents" : "Unterlagen", -3));
        files(samples.pictures.slice(0, 4), folder(en ? "Photos" : "Fotos", -2));
      } else {
        files(samples.desktop.slice(0, 3), folder(en ? "Archive" : "Archiv", -90));
      }
      changed = true;
    }
    return changed;
  });
}

function emit() {
  const list = current();
  for (const l of [...listeners]) l(list);
  seed();
}

export function demoDrives(): DrivesApi {
  if (typeof window !== "undefined") {
    (window as unknown as { __bergworkDrives?: unknown }).__bergworkDrives = {
      unplug: (volume = "DEMO0E03") => (unplugged.add(volume), emit()),
      plug: (volume = "DEMO0E03") => (unplugged.delete(volume), emit()),
    };
  }
  return {
    async list() {
      setTimeout(seed, 0);
      return current();
    },
    async onChange(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    async eject(path) {
      const d = current().find((x) => x.path === path);
      if (d) unplugged.add(d.volume);
      emit();
    },
  };
}
