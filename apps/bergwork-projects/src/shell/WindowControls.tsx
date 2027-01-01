// Fensterknöpfe für die App-Fenster ohne Systemleiste (Tauri, Windows/Linux): Minimieren, Maximieren, Schließen
// rechts in der Titelleiste, dazu Ziehen und Doppelklick-Maximieren auf freien Stellen der Leiste.

import { useEffect, useState } from "react";
import { followsMainWindow, isNative, platform } from "../platform";
import "./window-controls.css";
import { t } from "../i18n";
import { isMac } from "../i18n/keys";

const win = platform.window;
// Mac-App: Platz für die Fensterknöpfe des Systems (window-controls.css)
if (isNative && isMac) document.documentElement.dataset.os = "mac";

function call(fn: () => Promise<unknown>) {
  fn().catch((error) => console.warn("Fenster", error));
}

/** Ziehen/Doppelklick auf freie Stellen der Leiste (nicht auf Knöpfe, Links, Eingaben) */
export function useWindowDrag(): ((e: React.MouseEvent) => void) | undefined {
  if (!win) return undefined;
  return (e) => {
    if (e.button !== 0 || (e.target as Element).closest("button, a, input, textarea, select, [role='menu']")) return;
    // Nach dem Start des Ziehens gehört die Maus dem Fenstermanager; der zweite Klick kommt als mousedown mit detail 2
    call(e.detail === 2 ? win.toggleMaximize : win.startDragging);
    // eigenes Fenster: über die Tab-Leiste des Hauptfensters gezogen und losgelassen = wieder ein Tab
    if (e.detail !== 2 && followsMainWindow) void import("../store/fenster-andocken").then((m) => m.watchDock()).catch(() => undefined);
  };
}

/** Fenstermenü (Rechtsklick auf die Titelleiste, wie das Systemmenü unter Windows); leer im Browser */
export async function windowMenuEntries(): Promise<{ label: string; shortcut?: string; onSelect: () => void }[]> {
  if (!win) return [];
  // still: Fensterknopf zeigt dann „Maximieren“
  const max = await win.isMaximized().catch(() => false);
  return [
    { label: max ? t("common.restore") : t("shell.maximize"), onSelect: () => call(win.toggleMaximize) },
    { label: t("shell.minimize"), onSelect: () => call(win.minimize) },
    { label: t("common.close"), shortcut: isMac ? "⌘ W" : "Alt F4", onSelect: () => call(win.close) },
  ];
}

export function WindowControls({ floating }: { floating?: boolean }) {
  const [maximized, setMaximized] = useState(false);
  useEffect(() => {
    if (!win) return;
    let stop: (() => void) | undefined;
    const refresh = () => void win.isMaximized().then(setMaximized, () => undefined);
    refresh();
    void win.onResized(refresh).then((s) => (stop = s));
    return () => stop?.();
  }, []);
  // Mac: Das System zeichnet seine Knöpfe links in die Titelleiste (tauri.macos.conf.json)
  if (!win || !platform.caps.windowControls) return null;
  return (
    <div className={`winctl${floating ? " is-floating" : ""}`} role="group" aria-label={t("shell.window")}>
      <button type="button" className="winctl-btn" aria-label={t("shell.minimize")} data-tip={t("shell.minimize")} onClick={() => call(win.minimize)}>
        <svg width="10" height="10" viewBox="0 0 10 10" aria-hidden>
          <path d="M0 5.5h10" stroke="currentColor" />
        </svg>
      </button>
      <button type="button" className="winctl-btn" aria-label={maximized ? t("common.restoreDown") : t("shell.maximize")} onClick={() => call(win.toggleMaximize)}>
        {maximized ? (
          <svg width="10" height="10" viewBox="0 0 10 10" aria-hidden fill="none" stroke="currentColor">
            <path d="M2.5 2.5V.5h7v7h-2" />
            <rect x=".5" y="2.5" width="7" height="7" />
          </svg>
        ) : (
          <svg width="10" height="10" viewBox="0 0 10 10" aria-hidden fill="none" stroke="currentColor">
            <rect x=".5" y=".5" width="9" height="9" />
          </svg>
        )}
      </button>
      <button type="button" className="winctl-btn is-close" aria-label={t("common.close")} data-tip={t("common.close")} onClick={() => call(win.close)}>
        <svg width="10" height="10" viewBox="0 0 10 10" aria-hidden stroke="currentColor">
          <path d="M.5.5l9 9M9.5.5l-9 9" />
        </svg>
      </button>
    </div>
  );
}
