// #305 (Leitstand 06:12): die Drop-Nachricht `"bergwork-drop:<id>"` ist für Tauri kein Aufruf; Tauri antwortet mit
// `console.error("invalid type: string \"bergwork-drop:…\", expected struct Message …")`. Das ist kein Fehler der App und
// darf nicht als Fehlerzeile ins Protokoll – jeder andere Konsolenfehler schon.
import { describe, expect, it, vi } from "vitest";
import { installAppLog, onAppLog } from "./applog";

describe("Protokoll: Tauris Antwort auf die eigene Drop-Nachricht (#305)", () => {
  it("bleibt draußen, andere Konsolenfehler kommen hinein", () => {
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    // installAppLog hängt sich nur mit `window` ein (Testumgebung node)
    vi.stubGlobal("window", Object.assign(globalThis, { addEventListener: () => undefined }));
    installAppLog();
    const lines: string[] = [];
    const off = onAppLog((level, text) => void lines.push(`${level} ${text}`));
    console.error('invalid type: string "bergwork-drop:drop-mx8iork5-1", expected struct Message at line 1 column 31');
    console.error('invalid type: string "etwas anderes", expected struct Message at line 1 column 15');
    console.error("Fehler im Abgleich");
    off();
    expect(lines).toEqual(['error [console] invalid type: string "etwas anderes", expected struct Message at line 1 column 15', "error [console] Fehler im Abgleich"]);
  });
});
