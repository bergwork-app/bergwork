// #427 J: Rückfragen erscheinen nacheinander, keine verdrängt die andere. Gleiche stapeln sich nicht (der Abgleich fragt
// wiederholt), und ein anderes Fenster lässt weder offene noch wartende Rückfragen verloren gehen.
import { beforeEach, describe, expect, it, vi } from "vitest";

type Ui = typeof import("./ui");
let ui: Ui;
beforeEach(async () => {
  vi.resetModules();
  ui = await import("./ui");
});
const titel = () => (ui.getUI().dialog as { title?: string; type?: string } | null);
const alleZeigen = () => {
  const out: string[] = [];
  for (let i = 0; i < 10 && ui.getUI().dialog; i += 1) {
    out.push(titel()!.type === "confirm" ? titel()!.title! : `[${titel()!.type}]`);
    if (titel()!.type === "confirm") ui.closeConfirm();
    else ui.closeDialog();
  }
  return out;
};

describe("Rückfragen nacheinander", () => {
  it("zweite wartet hinter der ersten", () => {
    ui.confirmAction("Serie", "Ganze Serie ändern", () => {});
    ui.confirmAction("Gäste", "Senden", () => {});
    expect(alleZeigen()).toEqual(["Serie", "Gäste"]);
  });

  it("gleiche wartende Rückfrage stapelt sich nicht, die neue ersetzt sie", () => {
    const erste = vi.fn(), zweite = vi.fn();
    ui.confirmAction("Serie", "Ganze Serie ändern", () => {});
    ui.confirmAction("Gäste", "Senden", erste, { items: ["Aktualisierung an Gast"] });
    ui.confirmAction("Gäste", "Senden", zweite, { items: ["Aktualisierung an Gast"] });
    ui.closeConfirm();
    expect(titel()?.title).toBe("Gäste");
    (ui.getUI().dialog as unknown as { onConfirm: () => void }).onConfirm();
    expect(zweite).toHaveBeenCalledOnce();
    expect(erste).not.toHaveBeenCalled();
    ui.closeConfirm();
    expect(ui.getUI().dialog).toBeNull();
  });

  it("gleiche wie die offene: ersetzt sie, nichts wartet danach", () => {
    ui.confirmAction("Gäste", "Senden", () => {});
    ui.confirmAction("Gäste", "Senden", () => {});
    expect(alleZeigen()).toEqual(["Gäste"]);
  });

  it("andere Fenster über einer offenen Rückfrage: offene und wartende kommen danach, in ihrer Reihenfolge", () => {
    ui.confirmAction("Serie", "Ganze Serie ändern", () => {});
    ui.confirmAction("Gäste", "Senden", () => {});
    ui.openDialog({ type: "account" });
    expect(alleZeigen()).toEqual(["[account]", "Serie", "Gäste"]);
  });
});

it("Bestätigung schließt ihr Mutterfenster, die wartende Frage bleibt genau einmal bedienbar", () => {
  const senden = vi.fn();
  ui.openDialog({ type: "delete-project", projectId: "p" });
  ui.confirmAction("Projekt löschen", "Löschen", ui.closeDialog);
  ui.confirmAction("Gäste", "Senden", senden);
  const erste = ui.getUI().dialog as { onConfirm: () => void };
  ui.closeConfirm();
  erste.onConfirm();
  expect(titel()?.title).toBe("Gäste");
  expect(senden).not.toHaveBeenCalled();
  const zweite = ui.getUI().dialog as { onConfirm: () => void };
  ui.closeConfirm();
  zweite.onConfirm();
  expect(senden).toHaveBeenCalledOnce();
  expect(ui.getUI().dialog).toBeNull();
});

it("Eine wiederholte Frage wartet auch hinter einem anderen Fenster nur einmal", () => {
  const alt = vi.fn(), neu = vi.fn();
  ui.confirmAction("Gäste", "Senden", alt);
  ui.openDialog({ type: "account" });
  ui.confirmAction("Gäste", "Senden", neu);
  expect(titel()?.type).toBe("account");
  ui.closeDialog();
  const frage = ui.getUI().dialog as { onConfirm: () => void };
  ui.closeConfirm();
  frage.onConfirm();
  expect(neu).toHaveBeenCalledOnce();
  expect(alt).not.toHaveBeenCalled();
  expect(ui.getUI().dialog).toBeNull();
});
