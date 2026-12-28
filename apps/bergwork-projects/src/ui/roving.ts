// Pfeiltasten in Gruppen (WAI-ARIA Authoring Practices: Radio Group, Tabs, Grid): ein Tab-Stopp je Gruppe, ←/→/↑/↓,
// Pos1/Ende darin. Gilt für jede `[role=radiogroup]` und `[role=tablist]` sowie für Raster mit `data-roving="grid"`
// (Symbolwahl) – einzelne Stellen müssen dafür nichts tun. Abschalten: `data-roving="off"` an der Gruppe; nur den Fokus
// bewegen (Enter/Leertaste wählt), wo eine Wahl ein Popup schließt oder etwas speichert: `data-roving="focus"`.
//
//   Optionsgruppe (Segmente, Farbwahl, Auswahlkarten): Auswahl folgt dem Fokus (wie Windows-Optionsfelder).
//   Reiterleiste: Fokus wandert, Enter/Leertaste öffnet (manuelle Aktivierung, weil ein Reiterwechsel eine Ansicht
//   aufbaut). Raster: Fokus wandert zeilen- und spaltenweise, Enter wählt.
//   Tab springt aus der Gruppe heraus; Tab in die Gruppe hinein landet auf dem gewählten Eintrag.

const GROUP = "[role='radiogroup'], [role='tablist'], [data-roving]";
const ITEM = "[role='radio'], [role='tab'], [role='option'], [data-roving-item]";

export type RovingKey = "ArrowLeft" | "ArrowRight" | "ArrowUp" | "ArrowDown" | "Home" | "End";
const KEYS = new Set<string>(["ArrowLeft", "ArrowRight", "ArrowUp", "ArrowDown", "Home", "End"]);

/**
 * Ziel-Index in einer Gruppe aus `count` Einträgen. `columns` > 1: Raster (↑/↓ springen eine Zeile, am Rand stehen
 * bleiben); sonst Liste (alle Pfeile, am Ende rundum wie bei Optionsfeldern und Reitern).
 */
export function rovingTarget(count: number, current: number, key: RovingKey, columns = 1): number {
  if (count <= 0) return -1;
  const at = current < 0 ? 0 : current;
  if (key === "Home") return 0;
  if (key === "End") return count - 1;
  if (columns > 1) {
    const step = key === "ArrowLeft" ? -1 : key === "ArrowRight" ? 1 : key === "ArrowUp" ? -columns : columns;
    const next = at + step;
    return next < 0 || next >= count ? at : next;
  }
  const step = key === "ArrowLeft" || key === "ArrowUp" ? -1 : 1;
  return (at + step + count) % count;
}

function itemsOf(group: Element): HTMLElement[] {
  return Array.from(group.querySelectorAll<HTMLElement>(ITEM)).filter(
    (el) => el.closest(GROUP) === group && !el.hasAttribute("disabled") && el.getAttribute("aria-disabled") !== "true" && el.getClientRects().length > 0,
  );
}

const isChosen = (el: Element) => el.getAttribute("aria-checked") === "true" || el.getAttribute("aria-selected") === "true";

/** Spalten eines Rasters: Einträge in der ersten Zeile (gleiche Oberkante) */
function columnsOf(items: HTMLElement[]): number {
  const top = items[0]?.getBoundingClientRect().top;
  if (top === undefined) return 1;
  let n = 0;
  for (const el of items) {
    if (Math.abs(el.getBoundingClientRect().top - top) > 2) break;
    n += 1;
  }
  return Math.max(1, n);
}

function groupOf(el: EventTarget | null): { group: HTMLElement; item: HTMLElement } | null {
  if (!(el instanceof HTMLElement) || el.closest("input, textarea, select, [contenteditable='true']")) return null;
  const item = el.closest<HTMLElement>(ITEM);
  const group = item?.closest<HTMLElement>(GROUP);
  if (!item || !group || group.dataset.roving === "off") return null;
  // Eintrag und Gruppe passen zusammen (eine Vorschlagsliste in einer Optionsgruppe bleibt deren eigene Sache)
  const role = item.getAttribute("role");
  const fits = group.dataset.roving ? role === "option" || item.hasAttribute("data-roving-item") || role === "radio" || role === "tab" : role === (group.getAttribute("role") === "tablist" ? "tab" : "radio");
  return fits ? { group, item } : null;
}

let lastKeyWasTab = false;

function onKey(e: KeyboardEvent) {
  lastKeyWasTab = e.key === "Tab";
  if (e.defaultPrevented || e.isComposing || e.ctrlKey || e.metaKey || e.altKey) return;
  const hit = groupOf(e.target);
  if (!hit) return;
  const { group, item } = hit;
  const items = itemsOf(group);
  if (e.key === "Tab") {
    // Aus der Gruppe heraus: vom letzten (vorwärts) bzw. ersten Eintrag aus weiter – der Browser macht den Rest
    const edge = e.shiftKey ? items[0] : items.at(-1);
    if (edge && edge !== item) edge.focus({ preventScroll: true });
    return;
  }
  if (!KEYS.has(e.key)) return;
  const grid = group.dataset.roving === "grid";
  const vertical = group.getAttribute("aria-orientation") === "vertical";
  // Waagerechte Reiter: ↑/↓ gehören der Seite (scrollen), senkrechte entsprechend ←/→
  if (!grid && group.getAttribute("role") === "tablist" && (vertical ? e.key === "ArrowLeft" || e.key === "ArrowRight" : e.key === "ArrowUp" || e.key === "ArrowDown")) return;
  const next = items[rovingTarget(items.length, items.indexOf(item), e.key as RovingKey, grid ? columnsOf(items) : 1)];
  e.preventDefault();
  // auch vor später angemeldeten Zuhörern am Fenster (Center Peek blättert sonst mit ←/→)
  e.stopImmediatePropagation();
  if (!next || next === item) return;
  next.focus();
  next.scrollIntoView?.({ block: "nearest", inline: "nearest" });
  // Optionsfelder: Auswahl folgt dem Fokus – außer die Wahl schließt ein Popup oder speichert (`data-roving="focus"`)
  if (next.getAttribute("role") === "radio" && group.dataset.roving !== "focus") next.click();
}

/** Per Tab in die Gruppe: auf den gewählten Eintrag statt auf den ersten bzw. letzten */
function onFocusIn(e: FocusEvent) {
  if (!lastKeyWasTab) return;
  const hit = groupOf(e.target);
  if (!hit || isChosen(hit.item)) return;
  if (e.relatedTarget instanceof Node && hit.group.contains(e.relatedTarget)) return;
  const chosen = itemsOf(hit.group).find(isChosen);
  if (chosen) chosen.focus({ preventScroll: true });
}

// Angemeldet werden die Zuhörer in ui/primitives.tsx (Capture, früh: vor den Kürzeln der Ansichten – Mail ↓, Center
// Peek ←/→, Kalender blättert); dieses Modul selbst lädt im Leerlauf nach dem Start (Startpfad, scripts/bundle-budget.mjs).
export const rovingHandlers = {
  keydown: onKey,
  pointerdown: () => void (lastKeyWasTab = false),
  focusin: onFocusIn,
};
