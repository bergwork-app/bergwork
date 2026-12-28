import { afterEach, describe, expect, it } from "vitest";
import { getHinweise, resetHinweise } from "./hinweise";
import { meldeHinausziehen } from "./hinweis-melden";
import { t } from "../i18n";

afterEach(resetHinweise);

// Rückmeldung 21.12.2026: „Hinausziehen hat nicht geklappt – unerwarteter Fehler“ bei Dateien, die noch nicht auf dem PC lagen
describe("#379 Meldung beim Hinausziehen", () => {
  it("Datei nicht auf dem PC bzw. Windows fand keinen Pfad: eigener Grund statt „unerwarteter Fehler“", () => {
    for (const error of [new Error("not-loaded"), "no files"]) {
      resetHinweise();
      meldeHinausziehen(error);
      const [h] = getHinweise();
      expect(h?.was).toBe(t("hw.dragOut.failed"));
      expect(h?.warum).toBe(t("hw.dragOut.notOnPc"));
      expect(h?.warum).not.toBe(t("hw.warum.unknown"));
    }
  });

  it("andere Fehler behalten ihren Grund", () => {
    meldeHinausziehen(new Error("Zugriff verweigert (os error 5)"));
    expect(getHinweise()[0]?.warum).toBe(t("hw.warum.denied"));
  });
});
