// #319 (Windows-Abnahme U, 0.1.72): Senden scheitert endgültig (Mail mit Grund zurück in Entwürfe) – „Wird gesendet …
// Rückgängig“ darf nicht stehen bleiben; sichtbar wird „… ließ sich nicht senden“ mit dem Grund.
import { beforeAll, describe, expect, it, vi } from "vitest";
import { getState, mutate, startDemo } from "../../store/store";
import { getUI } from "../../store/ui";
import { getHinweise } from "../../platform/hinweise";
import { toastSending } from "./send-toast";
import { t } from "../../i18n";

beforeAll(async () => {
  await startDemo();
});

/** eine Mail des Bestands, gerade abgeschickt (wie sendMail: nicht mehr Entwurf, ohne Fehler) */
const used = new Set<string>();
function sentMail(): string {
  const m = getState().mails.find((x) => x.direction === "out" && !used.has(x.id))!;
  used.add(m.id);
  mutate("senden", (d) => {
    const y = d.mails.find((x) => x.id === m.id)!;
    y.isDraft = false;
    delete y.sendError;
  });
  return m.id;
}
const sending = () => getUI().toasts.filter((x) => x.text === t("mail.sending", { join: "Jana" }));

describe("„Wird gesendet“ endet, wenn das Senden scheitert", () => {
  it("Senden gescheitert: Hinweis weg, sichtbar „… ließ sich nicht senden“ mit Grund, an der Mail markiert", () => {
    const id = sentMail();
    const subject = getState().mails.find((x) => x.id === id)!.subject;
    toastSending(id, "Jana", vi.fn());
    expect(sending()).toHaveLength(1);
    mutate("zurück in Entwürfe", (d) => {
      const y = d.mails.find((x) => x.id === id)!;
      y.isDraft = true;
      y.sendError = { at: new Date().toISOString(), text: "„Plan.bin“ ließ sich nicht hochladen." };
    });
    expect(sending()).toHaveLength(0);
    const h = getHinweise().find((x) => x.key === `mail:senden:${id}`);
    expect(h).toMatchObject({ bereich: "mail", was: t("mail.notSentSubject", { subject }), warum: "„Plan.bin“ ließ sich nicht hochladen.", refs: [id] });
  });

  it("Rückgängig (zurück in Entwürfe ohne Fehler): kein Hinweis", () => {
    const id = sentMail();
    toastSending(id, "Jana", vi.fn());
    mutate("zurückgenommen", (d) => void (d.mails.find((x) => x.id === id)!.isDraft = true));
    mutate("später Fehler an anderer Stelle", (d) => void (d.mails.find((x) => x.id === id)!.sendError = { at: new Date().toISOString(), text: "x" }));
    expect(getHinweise().some((x) => x.key === `mail:senden:${id}`)).toBe(false);
  });
});
