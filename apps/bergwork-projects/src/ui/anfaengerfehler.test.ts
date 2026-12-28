// Punkt 51 (Rückmeldung 20.11.2026: „Anfängerfehler“): Regeln, die nicht wieder kaputtgehen sollen – Logik-Teil.
// Verhalten im Fenster: tests/anfaengerfehler.spec.ts; Quelltext-Regeln: scripts/ui-regeln.test.mjs.

import { describe, expect, it } from "vitest";
import { getState, mutate, startDemo, undo, undoThis } from "../store/store";
import { userError } from "./errors";
import { onActivate, webviewAction } from "./keys";
import { rovingTarget } from "./roving";
import { createShareLink } from "../domain/files-share";

const title = (id: string) => getState().tasks.find((t) => t.id === id)?.title;

describe("Rückgängig im Hinweis nimmt genau seinen Schritt zurück", () => {
  it("auch wenn danach schon etwas anderes geschah", () => {
    startDemo();
    const [a, b] = getState().tasks;
    const oldA = a!.title;
    mutate("A", (d) => void (d.tasks.find((t) => t.id === a!.id)!.title = "A neu"));
    const undoA = undoThis();
    mutate("B", (d) => void (d.tasks.find((t) => t.id === b!.id)!.title = "B neu"));
    undoA();
    expect(title(a!.id)).toBe(oldA);
    expect(title(b!.id)).toBe("B neu");
  });

  it("zweimal oder nach Strg Z: tut nichts statt etwas anderes zurückzunehmen", () => {
    startDemo();
    const [a, b] = getState().tasks;
    mutate("B", (d) => void (d.tasks.find((t) => t.id === b!.id)!.title = "B neu"));
    mutate("A", (d) => void (d.tasks.find((t) => t.id === a!.id)!.title = "A neu"));
    const undoA = undoThis();
    undo();
    undoA();
    expect(title(b!.id)).toBe("B neu");
  });

  it("oberster Schritt: wie Strg Z (Wiederholen bleibt möglich)", () => {
    startDemo();
    const a = getState().tasks[0]!;
    mutate("A", (d) => void (d.tasks.find((t) => t.id === a.id)!.title = "A neu"));
    undoThis()();
    expect(title(a.id)).toBe(a.title);
  });
});

describe("Fehler in Alltagssprache", () => {
  it("übersetzt typische Systemfehler, zeigt nie Stacktrace oder os error", () => {
    expect(userError("Der Prozess kann nicht auf die Datei zugreifen (os error 32)")).not.toMatch(/os error/);
    expect(userError(new Error("ENOENT: no such file or directory, open 'C:\\x'"))).not.toMatch(/ENOENT/);
    expect(userError(new TypeError("Failed to fetch"))).not.toMatch(/fetch/i);
    const weird = new Error("Unexpected token < in JSON at position 0");
    expect(userError(weird)).not.toContain("JSON");
  });
  it("lässt schon menschliche Meldungen stehen", () => {
    expect(userError("online: Die Datei liegt nur in der Cloud.")).toBe("online: Die Datei liegt nur in der Cloud.");
    // hängende Windows-Shell (#310, src-tauri/src/shellcall.rs): Meldung kommt wörtlich an
    expect(userError("Windows reagiert nicht.")).toBe("Windows reagiert nicht.");
    expect(userError("Windows is not responding.")).toBe("Windows is not responding.");
  });
});

describe("role=button: Enter und Leertaste, nur das Element selbst", () => {
  const ev = (key: string, inner = false) => {
    const el = new EventTarget();
    return { key, target: inner ? new EventTarget() : el, currentTarget: el, preventDefault: () => undefined };
  };
  it("Enter und Leertaste lösen aus, ein Knopf darin nicht", () => {
    let n = 0;
    const handler = onActivate(() => (n += 1));
    handler(ev("Enter"));
    handler(ev(" "));
    handler(ev("Enter", true));
    handler(ev("a"));
    expect(n).toBe(2);
  });
});

describe("Rückfrage aus einem Fenster legt sich darüber", () => {
  it("Abbrechen und Bestätigen lassen das Fenster darunter offen", async () => {
    const ui = await import("../store/ui");
    ui.openDialog({ type: "automations" });
    let done = 0;
    ui.confirmAction("Löschen?", "Löschen", () => (done += 1));
    expect(ui.getUI().dialog?.type).toBe("confirm");
    ui.closeConfirm();
    expect(ui.getUI().dialog?.type).toBe("automations");
    ui.confirmAction("Löschen?", "Löschen", () => (done += 1));
    ui.closeConfirm();
    expect(ui.getUI().dialog?.type).toBe("automations");
    ui.closeDialog();
    ui.confirmAction("Allein?", "OK", () => undefined);
    ui.closeConfirm();
    expect(ui.getUI().dialog).toBeNull();
  });
});

// Etappe 2 (0.1.18): Pfeiltasten in Gruppen, Browser-Tasten der Desktop-App, Freigabelink wiederverwenden

describe("Pfeiltasten in Options-, Reiter- und Symbolgruppen (WAI-ARIA)", () => {
  it("Liste: rundum, Pos1/Ende", () => {
    expect(rovingTarget(4, 0, "ArrowRight")).toBe(1);
    expect(rovingTarget(4, 3, "ArrowRight")).toBe(0);
    expect(rovingTarget(4, 0, "ArrowLeft")).toBe(3);
    expect(rovingTarget(4, 2, "ArrowUp")).toBe(1);
    expect(rovingTarget(4, 2, "ArrowDown")).toBe(3);
    expect(rovingTarget(4, 2, "Home")).toBe(0);
    expect(rovingTarget(4, 1, "End")).toBe(3);
    expect(rovingTarget(4, -1, "ArrowRight")).toBe(1);
    expect(rovingTarget(0, 0, "ArrowRight")).toBe(-1);
  });
  it("Raster: ↑/↓ eine Zeile, am Rand stehen bleiben", () => {
    // 10 Symbole, 4 je Zeile
    expect(rovingTarget(10, 1, "ArrowDown", 4)).toBe(5);
    expect(rovingTarget(10, 5, "ArrowUp", 4)).toBe(1);
    expect(rovingTarget(10, 1, "ArrowUp", 4)).toBe(1);
    expect(rovingTarget(10, 7, "ArrowDown", 4)).toBe(7);
    expect(rovingTarget(10, 3, "ArrowRight", 4)).toBe(4);
    expect(rovingTarget(10, 9, "ArrowRight", 4)).toBe(9);
  });
});

describe("Desktop: F5/Strg R laden nicht neu, Strg P druckt nicht die Oberfläche", () => {
  const k = (key: string, mods: Partial<{ ctrlKey: boolean; metaKey: boolean; altKey: boolean }> = {}) => ({ key, ctrlKey: false, metaKey: false, altKey: false, ...mods });
  it("erkennt Neuladen und Drucken, lässt Einzeltasten und Alt-Kombinationen", () => {
    expect(webviewAction(k("F5"))).toBe("reload");
    expect(webviewAction(k("F5", { ctrlKey: true }))).toBe("reload");
    expect(webviewAction(k("r", { ctrlKey: true }))).toBe("reload");
    expect(webviewAction(k("R", { ctrlKey: true }))).toBe("reload");
    expect(webviewAction(k("r", { metaKey: true }))).toBe("reload");
    expect(webviewAction(k("p", { ctrlKey: true }))).toBe("print");
    expect(webviewAction(k("r"))).toBeNull();
    expect(webviewAction(k("p"))).toBeNull();
    expect(webviewAction(k("r", { ctrlKey: true, altKey: true }))).toBeNull();
  });
});

describe("„Link kopieren“ verwendet einen vorhandenen Freigabelink wieder", () => {
  it("gleiche Einstellungen: derselbe Link; andere: ein neuer", () => {
    startDemo();
    const file = getState().files.find((f) => f.kind === "file" && !f.trashedAt)!;
    const others = getState().people.filter((p) => p.id !== getState().me).map((p) => p.id);
    let a = "", b = "", c = "", d1 = "", d2 = "";
    mutate("x", (d) => void (a = createShareLink(d, file.id, { scope: "org", edit: true })!.id));
    mutate("x", (d) => void (b = createShareLink(d, file.id, { scope: "org", edit: true })!.id));
    mutate("x", (d) => void (c = createShareLink(d, file.id, { scope: "org", edit: false })!.id));
    mutate("x", (d) => void (d1 = createShareLink(d, file.id, { scope: "people", edit: true, peopleIds: [others[0]!, others[1]!] })!.id));
    mutate("x", (d) => void (d2 = createShareLink(d, file.id, { scope: "people", edit: true, peopleIds: [others[1]!, others[0]!] })!.id));
    expect(b).toBe(a);
    expect(c).not.toBe(a);
    expect(d2).toBe(d1);
    const shares = getState().files.find((f) => f.id === file.id)!.shares!;
    expect(shares.length - (file.shares?.length ?? 0)).toBe(3);
  });
});
