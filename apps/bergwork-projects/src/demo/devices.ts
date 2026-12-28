// Web-Vorschau: tragbares Gerät ohne Laufwerksbuchstaben unter „Dieser PC“ (wie ein Trimble-Controller per USB,
// src-tauri/src/devices.rs). Inhalt fest erfunden; Prüfungen stecken es über `window.__bergworkDevices` ein und aus.

import type { DeviceEntry, DevicesApi, PortableDevice } from "../platform/types";

const ID = "::{20D04FE0-3AEA-1069-A2D8-08002B30309D}\\\\?\\usb#vid_0000&pid_0000#demo#{6ac27878-a6fa-4155-ba85-f98f491d4f33}";
const DEVICE: PortableDevice = { id: ID, name: "TSC5" };

interface Node {
  name: string;
  /** relativer Name in der Shell, wenn er vom Anzeigenamen abweicht (Speicher eines Handys: `SID-{10001,,…}`) */
  key?: string;
  folder?: Node[];
  text?: string;
  /** gemeldete Größe, wenn sie vom Inhalt abweicht (große Datei: Vorschau erst auf Klick, #263) */
  size?: number;
  days: number;
}

const at = (days: number) => Date.now() + days * 86_400_000;

function tree(): Node[] {
  return [
    {
      name: "Interner Speicher",
      key: "SID-{10001,,63711051776}",
      days: -1,
      folder: [
        {
          name: "Trimble Data",
          days: -1,
          folder: [
            {
              name: "Projects",
              days: -1,
              folder: [
                {
                  name: "Musterstraße",
                  days: -1,
                  folder: [
                    { name: "Absteckung.job", days: -1, text: "JOB demo\n" },
                    { name: "Aufnahme.csv", days: -1, text: "1,3512345.123,5401234.567,512.300,GP\n2,3512350.000,5401240.000,512.410,GP\n" },
                    { name: "Scan.las", days: -1, text: "LASF", size: 85 * 1024 * 1024 },
                  ],
                },
              ],
            },
          ],
        },
        { name: "Documents", days: -9, folder: [{ name: "Messprotokoll.txt", days: -9, text: "Messprotokoll\n" }] },
      ],
    },
  ];
}

let root = tree();
let plugged = true;
/** Prüfungen: nächster Ebenen-Aufruf scheitert mit diesem Fehler (wie Rust: `device:<schritt>:<ebene>:0x<hr>`) */
let failNext: string | null = null;
/** Prüfungen (#263): Lesen einer Datei dauert so lange (Ladezustand der Vorschau); Zahl der Lesevorgänge */
let readDelay = 0;
let reads = 0;
const listeners = new Set<(d: PortableDevice[]) => void>();
const current = () => (plugged ? [DEVICE] : []);

const keyOf = (n: Node) => n.key ?? n.name;

/** Ordnerinhalt bzw. Knoten zu Gerät + Pfad (relative Namen wie in src-tauri/src/devices.rs) */
function find(device: string, path: string[]): Node[] | Node | null {
  if (!plugged || device !== ID) return null;
  let list: Node[] = root;
  let node: Node | null = null;
  for (const p of path) {
    node = list.find((n) => keyOf(n) === p) ?? null;
    if (!node) return null;
    if (node.folder) list = node.folder;
  }
  return node ?? root;
}

/** Fehler wie aus Rust: Gerät weg bzw. Pfad nicht gefunden */
const fail = (step: string, level: number, hr: string) => new Error(`device:${step}:${level}:${hr}`);

const entry = (n: Node): DeviceEntry => ({ key: keyOf(n), name: n.name, folder: !!n.folder, ...(n.folder ? {} : { size: n.size ?? new TextEncoder().encode(n.text ?? "").length }), modified: at(n.days) });

function free(list: Node[], name: string): string {
  const taken = new Set(list.map((n) => n.name.toLowerCase()));
  if (!taken.has(name.toLowerCase())) return name;
  const i = name.lastIndexOf(".");
  const [stem, ext] = i > 0 ? [name.slice(0, i), name.slice(i)] : [name, ""];
  for (let n = 2; ; n += 1) if (!taken.has(`${stem} (${n})${ext}`.toLowerCase())) return `${stem} (${n})${ext}`;
}

function emit() {
  for (const l of [...listeners]) l(current());
}

export function demoDevices(): DevicesApi {
  if (typeof window !== "undefined") {
    (window as unknown as { __bergworkDevices?: unknown }).__bergworkDevices = {
      unplug: () => ((plugged = false), emit()),
      plug: () => ((plugged = true), (root = tree()), emit()),
      failNext: (wire: string) => void (failNext = wire),
      slowRead: (ms: number) => void (readDelay = ms),
      reads: () => reads,
    };
  }
  return {
    async list() {
      return current();
    },
    async onChange(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    async children(device, path) {
      if (failNext) {
        const wire = failNext;
        failNext = null;
        throw new Error(wire);
      }
      if (device !== ID || !plugged) throw fail("gone", 0, "0x8007048F");
      const hit = find(device, path);
      const list = hit && (Array.isArray(hit) ? hit : hit.folder);
      if (!list) throw fail("parse", path.length, "0x80070002");
      return list.map(entry);
    },
    async read(device, path) {
      reads += 1;
      if (readDelay) await new Promise((r) => setTimeout(r, readDelay));
      const hit = find(device, path);
      if (!hit || Array.isArray(hit) || hit.folder) throw fail("parse", path.length, "0x80070002");
      return new TextEncoder().encode(hit.text ?? "");
    },
    async put(device, folder, files) {
      const hit = find(device, folder);
      const list = folder.length && hit && (Array.isArray(hit) ? hit : hit.folder);
      if (!list) throw fail("parse", folder.length, "0x80070002");
      return files.map((f) => {
        const name = free(list, f.name);
        list.push({ name, days: 0, text: "x".repeat(Math.min(f.size, 64)) });
        return name;
      });
    },
  };
}
