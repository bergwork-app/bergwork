// Abmelden – ein Weg für Kontomenü (TitleBar) und Meine Einstellungen › Konto (Prüfung An-/Abmeldung 20.11.2026,
// Befund 3: dort setzte der Knopf nur `signedIn = false`, der nächste Abgleich meldete wieder an).
// Im echten Betrieb: vorher Ausstehendes senden, dann fragen – „Abmelden“ (Stand + Ausstehendes als Sicherung behalten,
// beim nächsten Anmelden desselben Kontos wieder angeboten) oder „Abmelden und Daten löschen“ (Befund 5).

import { getMode, mutate } from "../store/store";
import { openDialog, toast } from "../store/ui";
import { t } from "../i18n";

export type SignOutChoice = "keep" | "wipe";

export async function signOut(): Promise<void> {
  const { graphSync } = await import("../graph/boot");
  const sync = graphSync();
  if (getMode() !== "real" || !sync?.status().account) {
    mutate(t("common.signOut"), (d) => void (d.signedIn = false), { undoable: false });
    return;
  }
  // still: Abmelden geht weiter; Ausstehendes wird beiseitegelegt
  await sync.flush().catch(() => null);
  const status = sync.status();
  const choice = await new Promise<SignOutChoice | null>((resolve) => openDialog({ type: "sign-out", email: status.account!.email, pending: status.pending, resolve }));
  if (!choice) return;
  try {
    await sync.logout({ wipe: choice === "wipe" });
  } catch {
    toast(t("hw.save.failed"));
    return;
  }
  const { resetSignedOut } = await import("../store/store");
  resetSignedOut();
}
