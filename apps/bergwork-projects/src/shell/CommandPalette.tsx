// Suche über alles (Strg K). Die Palette selbst (Suche, Index, Treffer) wird nachgeladen – beim ersten Öffnen bzw.
// vorher im Leerlauf, damit Strg K sofort reagiert; im Startpfad bleiben nur Kürzel und Hülle (scripts/bundle-budget.mjs).

import { useEffect, useState } from "react";
import { ShortcutHelp } from "./ShortcutHelp";
import { getUI, setPalette, useUI } from "../store/ui";
import { useBackLayer } from "@bergwork/schliff/touch/backStack";
import { closeProjectPick, useProjectPick } from "../store/projectPick";
import { startTyped, stopTyped } from "./paletteTyped";

let paletteModule: typeof import("./Palette") | null = null;
const loadPalette = () => import("./Palette").then((m) => (paletteModule = m));

export function CommandPalette() {
  const { palette } = useUI();
  const [mod, setMod] = useState(paletteModule);
  // Handy: Suche im Zurück-Stapel (Zurück schließt sie)
  useBackLayer(palette, () => setPalette(false));
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "k") {
        e.preventDefault();
        // was direkt danach getippt wird, gehört der Palette, auch solange sie noch lädt
        if (!getUI().palette) startTyped();
        setPalette(true);
      }
    };
    window.addEventListener("keydown", onKey);
    // im Leerlauf vorladen: das erste Strg K wartet nicht auf das Netz/die Platte
    const idle = setTimeout(() => void loadPalette().then(setMod), 1500);
    return () => {
      window.removeEventListener("keydown", onKey);
      clearTimeout(idle);
    };
  }, []);
  useEffect(() => {
    if (!palette) stopTyped();
    else if (!mod) void loadPalette().then(setMod);
  }, [palette, mod]);
  return (
    <>
      <ShortcutHelp />
      {palette && mod && <mod.default />}
      <ProjectPickHost />
    </>
  );
}

/** Gemeinsame Projektwahl (store/projectPick.ts), nachgeladen beim ersten Öffnen */
let pickModule: typeof import("../ui/projectPick") | null = null;
const pickKeys = new WeakMap<object, number>();
let pickSeq = 0;
const pickKey = (r: object) => pickKeys.get(r) ?? (pickKeys.set(r, (pickSeq += 1)), pickSeq);
function ProjectPickHost() {
  const request = useProjectPick();
  const [mod, setMod] = useState(pickModule);
  useBackLayer(!!request, closeProjectPick);
  useEffect(() => {
    if (request && !mod) void import("../ui/projectPick").then((m) => setMod((pickModule = m)));
  }, [request, mod]);
  return request && mod ? <mod.ProjectPickDialog key={pickKey(request)} request={request} onClose={closeProjectPick} /> : null;
}
