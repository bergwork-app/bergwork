// Flüchtiger UI-Zustand: Dialoge, Hinweise, Befehlspalette, mobile Navigation.

import { useSyncExternalStore } from "react";
import type { ID } from "../domain/types";
import { accountPrefs } from "../domain/account-prefs";

export type DialogRequest =
  | { type: "new-project"; templateId?: ID; /** Neues Projekt aus Mail (Konversation) */ fromConversation?: ID }
  | { type: "save-template"; projectId: ID }
  | { type: "delete-project"; projectId: ID }
  | { type: "project-settings"; projectId: ID; section?: "general" | "statuses" | "variables" | "roles" | "links" | "automations" }
  | { type: "confirm"; title: string; body?: string; /** Aufzählung unter dem Text (z. B. was an Projekten hängt) */ items?: string[]; confirm: string; danger?: boolean; onConfirm: () => void; cancel?: string; onCancel?: () => void; /** Schließen ohne Wahl (X, Esc); fehlt = nur schließen */ onDismiss?: () => void; parent?: DialogRequest }
  | { type: "account" }
  | { type: string; [key: string]: unknown };

export interface Toast {
  id: number;
  text: string;
  action?: { label: string; run: () => void };
  /** zweite Aktion (z. B. „Nur für mich“ neben „Rückgängig“) */
  second?: { label: string; run: () => void };
  /** Download fertig (shell/Transfers.tsx): weicht als erster, verdrängt nie einen Hinweis mit Aktion (#298) */
  kind?: "download";
}

interface UIState {
  dialog: DialogRequest | null;
  toasts: Toast[];
  palette: boolean;
  drawer: boolean;
  /** Projekteigenschaften (Variablen, Rollen, Verknüpfungen) als Side-Peek rechts – nur auf Abruf */
  propsPeek: boolean;
  /** Updates der Desktop-App für Titelleiste und Kontomenü (Spiegel von platform/update-state.ts, nachgeladen) */
  appUpdate: AppUpdateBadge | null;
  /**
   * Nach der Anmeldung: noch nicht entschieden, ob die Einrichtung kommt (firstrun/Connect.tsx `afterSignIn`) – bis dahin
   * bleibt die Verbindungsseite (App.tsx), sonst stünde kurz die App da und die Einrichtung spränge darüber
   */
  firstRunPending: boolean;
}

export interface AppUpdateBadge {
  phase: string;
  /** geladene neue Version */
  version?: string;
  current: string;
  channel: string;
}

const PEEK_KEY = "bergwork:props-peek";
const savedPeek = accountPrefs().get(PEEK_KEY) === true;

let ui: UIState = { dialog: null, toasts: [], palette: false, drawer: false, propsPeek: savedPeek, appUpdate: null, firstRunPending: false };
const listeners = new Set<() => void>();
const set = (patch: Partial<UIState>) => {
  ui = { ...ui, ...patch };
  for (const l of listeners) l();
};

const subscribe = (l: () => void) => {
  listeners.add(l);
  return () => void listeners.delete(l);
};

/** Ganzer UI-Zustand (zeichnet bei jedem Hinweis, Dialog, Menü neu) */
export function useUI(): UIState {
  return useSyncExternalStore(subscribe, () => ui, () => ui);
}

/** Ein Feld des UI-Zustands: zeichnet nur neu, wenn es sich ändert (Hülle, Kopfzeile – nicht bei jedem Hinweis) */
export function useUIValue<K extends keyof UIState>(key: K): UIState[K] {
  return useSyncExternalStore(subscribe, () => ui[key], () => ui[key]);
}

/** Wartende Rückfragen (`confirmAction`): erscheinen nacheinander, keine verdrängt die andere (#427 J) */
type Rueckfrage = Omit<Extract<DialogRequest, { type: "confirm" }>, "parent">;
const rueckfragen: Rueckfrage[] = [];
export const openDialog = (dialog: DialogRequest) => {
  // ein anderes Fenster über einer offenen Rückfrage: die Rückfrage geht nicht verloren, sie kommt danach wieder (#427 J)
  if (ui.dialog?.type === "confirm" && dialog.type !== "confirm") {
    const { parent: _p, ...frage } = ui.dialog as Extract<DialogRequest, { type: "confirm" }>;
    void _p;
    rueckfragen.unshift(frage);
  }
  set({ dialog, drawer: false, palette: false });
};
export const closeDialog = () => {
  // Der Rückruf der vorigen Bestätigung schließt sein Fenster. Die nächste Frage liegt schon darüber.
  if (ui.dialog?.type === "confirm" && ui.dialog.parent) {
    set({ dialog: { ...ui.dialog, parent: undefined } });
    return;
  }
  set({ dialog: null });
  // eine wartende Rückfrage kommt dran, sobald nichts mehr offen ist (auch nach einem anderen Fenster, #427 J)
  naechsteRueckfrage();
};
/** Aktueller UI-Zustand außerhalb von React (Tests, Ereignisse) */
export const getUI = (): Readonly<UIState> => ui;
export const setAppUpdate = (appUpdate: AppUpdateBadge) => set({ appUpdate });
export const setFirstRunPending = (firstRunPending: boolean) => ui.firstRunPending !== firstRunPending && set({ firstRunPending });
export const setPalette = (palette: boolean) => set({ palette });
export const setDrawer = (drawer: boolean) => {
  if (ui.drawer !== drawer) set({ drawer });
};
export const setPropsPeek = (propsPeek: boolean) => {
  accountPrefs().set(PEEK_KEY, propsPeek);
  set({ propsPeek, drawer: false });
};

let toastId = 0;
/** Höchstens so viele Hinweise gleichzeitig */
const MAX_TOASTS = 3;

/**
 * Kurzer Hinweis unten; optional mit Aktion (z. B. Rückgängig). Voll: es weicht zuerst ein Download-Hinweis, dann einer
 * ohne Aktion, erst dann der älteste – ein Hinweis mit Aktion (Rückgängig …) weicht nie einem Download-Hinweis; findet
 * ein Download-Hinweis keinen Platz, entfällt er (der Punkt am Aktivitäten-Knopf bleibt, #298). `replace`: diesen
 * Hinweis ersetzen (zusammengefasste Downloads). Ergebnis: Kennung, 0 = nicht gezeigt.
 */
export function toast(text: string, action?: Toast["action"], second?: Toast["second"], opts: { kind?: Toast["kind"]; replace?: number } = {}): void {
  showToast(text, action, second, opts);
}

/** Wie `toast`, mit der Kennung des Hinweises (0 = nicht gezeigt) */
export function showToast(text: string, action?: Toast["action"], second?: Toast["second"], opts: { kind?: Toast["kind"]; replace?: number } = {}): number {
  let rest = opts.replace ? ui.toasts.filter((t) => t.id !== opts.replace) : ui.toasts;
  if (rest.length >= MAX_TOASTS) {
    const victim = rest.find((t) => t.kind === "download") ?? rest.find((t) => !t.action) ?? (opts.kind === "download" ? undefined : rest[0]);
    if (!victim) return 0;
    rest = rest.filter((t) => t !== victim);
  }
  toastId += 1;
  const id = toastId;
  set({ toasts: [...rest, { id, text, action, second, ...(opts.kind ? { kind: opts.kind } : {}) }] });
  // Solange Maus oder Fokus auf den Hinweisen stehen, bleiben sie (Rückgängig nicht unter der Hand weg, WCAG 2.2.1)
  const expire = () => (toastsHeld ? setTimeout(expire, 1000) : set({ toasts: ui.toasts.filter((t) => t.id !== id) }));
  setTimeout(expire, action || opts.kind === "download" ? 6000 : 3200);
  return id;
}

/** Steht dieser Hinweis noch? */
export const toastShown = (id: number) => ui.toasts.some((t) => t.id === id);
let toastsHeld = false;
/** Hinweise anhalten (Maus darüber, Fokus darin) bzw. weiterlaufen lassen */
export const holdToasts = (held: boolean) => {
  toastsHeld = held;
};
export const dismissToast = (id: number) => {
  set({ toasts: ui.toasts.filter((t) => t.id !== id) });
  // letzter Hinweis weg: die leere Leiste meldet kein Verlassen mehr
  if (!ui.toasts.length) toastsHeld = false;
};

/** Bestätigung (ersetzt window.confirm) */
/** `cancel`/`onCancel`: zweite Wahl statt „Abbrechen“ (z. B. „Anhang hinzufügen“); Esc schließt nur */
export function confirmAction(title: string, confirm: string, onConfirm: () => void, options: { body?: string; items?: string[]; danger?: boolean; cancel?: string; onCancel?: () => void; onDismiss?: () => void } = {}) {
  const frage = { type: "confirm" as const, title, confirm, onConfirm, ...options };
  // Ist schon eine Rückfrage offen (z. B. die Serienwarnung, dann kommt die Frage wegen der Gäste), wartet die neue und
  // erscheint danach. Keine verdrängt die andere (#427 J). Eine gleiche (der Abgleich fragt wiederholt) stapelt sich
  // nicht: Sie ersetzt die offene bzw. die wartende gleiche
  const offen = ui.dialog?.type === "confirm" ? (ui.dialog as Rueckfrage) : undefined;
  if (offen && gleicheFrage(offen, frage)) return zeigeRueckfrage(frage);
  const i = rueckfragen.findIndex((x) => gleicheFrage(x, frage));
  if (i >= 0) rueckfragen[i] = frage;
  else if (offen) rueckfragen.push(frage);
  else zeigeRueckfrage(frage);
}
const gleicheFrage = (a: Pick<Rueckfrage, "title" | "body" | "items" | "confirm" | "cancel">, b: Pick<Rueckfrage, "title" | "body" | "items" | "confirm" | "cancel">) =>
  a.title === b.title && a.body === b.body && a.confirm === b.confirm && a.cancel === b.cancel && JSON.stringify(a.items ?? []) === JSON.stringify(b.items ?? []);
function zeigeRueckfrage(frage: Rueckfrage) {
  // Rückfrage aus einem Fenster heraus (Automationen „Löschen“, Einrichtung „Ordner entfernen“): legt sich darüber,
  // statt das Fenster zu ersetzen – nach „Abbrechen“ steht man wieder im Fenster, nicht in der Hauptansicht. Ersetzt sie
  // eine gleiche offene, behält sie deren Fenster darunter
  const unter = ui.dialog?.type === "confirm" ? (ui.dialog as Extract<DialogRequest, { type: "confirm" }>).parent : ui.dialog;
  const parent = unter ?? undefined;
  openDialog({ ...frage, parent });
}
function naechsteRueckfrage() {
  const next = rueckfragen.shift();
  if (next) zeigeRueckfrage(next);
}
/** Rückfrage schließen; ein Fenster darunter bleibt offen, eine wartende Rückfrage kommt dran */
export function closeConfirm() {
  const d = ui.dialog;
  set({ dialog: d && d.type === "confirm" ? ((d as Extract<DialogRequest, { type: "confirm" }>).parent ?? null) : d });
  if (d?.type === "confirm") naechsteRueckfrage();
}
