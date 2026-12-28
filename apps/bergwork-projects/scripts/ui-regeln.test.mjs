// Prüfregel „Anfängerfehler“ (Punkt 51, Rückmeldung 20.11.2026): Bedienregeln hängen an gemeinsamen Bausteinen. Diese Prüfung
// verhindert, dass neue Stellen sie umgehen. Verhalten im Fenster prüft tests/anfaengerfehler.spec.ts.
//
//   1. Popups schließen beim 2. Klick auf ihren Auslöser: nur über useMenu/usePopover (ui/menu.tsx, ui/popover.tsx,
//      features/tasks/pickers.tsx) – eigene „Klick daneben“-Zuhörer nur mit Begründung in der Liste unten.
//   2. Ansichten fragen „ist etwas darüber offen?“ nur über ui/keys.ts (overlayOpen), nicht mit eigenen Selektorlisten.
//   3. Rückgängig im Hinweis nimmt seinen eigenen Schritt zurück (undoThis), nicht den jeweils letzten (undo).
//   4. Fehler im Hinweis in Alltagssprache (userError), nie toast(String(e)).
//   5. Knöpfe mit asynchroner Aktion geben das Versprechen zurück (Btn sperrt sich selbst), nicht `() => void …`.
//   6. role="button": Enter und Leertaste über onActivate.
//   7. Modale Ebenen (aria-modal) halten Tab (ui/focusTrap.ts) – sonst landet der Fokus in der Liste dahinter.
//   8. Umschaltgruppen als role="radiogroup"/"tablist" (Pfeiltasten über ui/roving.ts), nicht als aria-pressed-Reihe.
//   9. Köpfe von Fenstern, Popups, Seitenflächen und Vorschauen nur über PopupHead (ui/primitives.tsx): Schließen ganz
//      rechts, Vergrößern direkt links daneben (Rückmeldung 24.11.2026). Reihenfolge selbst prüft src/ui/popupHead.test.ts.
//  10. Links öffnen nur über die eine Stelle (#297, Rückmeldung 03.12.2026: Links aus der App heraus öffnen sich nicht): platform/external-link.ts mit zwei Listen (domain/external-url.ts) – `openContentUrl` (eng: Web,
//      Mail, Telefon, OneNote) für fremden Inhalt, `openAppLink` (weit, dazu Office/Teams/OneDrive) nur für Adressen,
//      die die App selbst baut. Links in Inhalten über `openContentLink`/`followLink`/`installLinkRouter`
//      (features/locate/looks.ts). Kein window.open, platform.openUrl, invoke("open_url") und kein eigener Klick-
//      Zuhörer auf Links an anderer Stelle; Inhaltsdarstellungen nie mit der weiten Liste (Rückmeldung 03.12.:
//      ein fremder Absender startet nie per Klick Word mit fremder Datei oder den OneDrive-Abgleich).

import test from "node:test";
import assert from "node:assert/strict";
import { readdir, readFile } from "node:fs/promises";
import { join, relative } from "node:path";
import { fileURLToPath } from "node:url";

const src = fileURLToPath(new URL("../src/", import.meta.url));

async function sources(dir = src) {
  const out = [];
  for (const entry of await readdir(dir, { withFileTypes: true })) {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) out.push(...(await sources(path)));
    else if (/\.(ts|tsx)$/.test(entry.name) && !/\.test\.tsx?$/.test(entry.name)) out.push(path);
  }
  return out;
}
const files = await Promise.all((await sources()).map(async (path) => ({ path: relative(src, path).replaceAll("\\", "/"), text: await readFile(path, "utf8") })));
const hits = (re, allowed = []) =>
  files.flatMap(({ path, text }) =>
    allowed.includes(path) ? [] : text.split("\n").flatMap((line, i) => (re.test(line) ? [`${path}:${i + 1}: ${line.trim().slice(0, 140)}`] : [])),
  );

test("1 · eigene Klick-daneben-Zuhörer nur in den gemeinsamen Bausteinen (sonst toggelt der Auslöser nicht)", () => {
  const allowed = [
    "ui/popover.tsx", // gemeinsames Popover (übergeht den eigenen Auslöser)
    "ui/trigger.ts", // merkt sich den letzten Druck (Auslöser erkennen)
    "features/tasks/pickers.tsx", // gemeinsames Inline-Popover (übergeht den Anker)
    "shell/Overlays.tsx", // Tooltip ausblenden
    "features/mail/MailView.tsx", // Sync-Popover: Zuhörer übergeht den Wrapper samt Knopf (Knopf toggelt)
    "App.tsx", // erste Berührung erkennen (Handy-Bausteine nachladen), kein Klick daneben
    "ui/primitives.tsx", // Pfeiltasten-Gruppen (ui/roving.ts): merkt sich nur, ob zuletzt Tab gedrückt wurde
    "ui/dnd.ts", // nach dem Ziehen: ein neuer Druck beendet das Verschlucken des Loslass-Klicks, kein Klick daneben
    "shell/tabs/TabArea.tsx", // Tabs: Seite mit Fokus merken (Hauptansicht bzw. Tab rechts), kein Klick daneben
    "shell/SidebarRail.tsx", // eingeblendete Projektleiste (volle Höhe, kein Popover): Zuhörer übergeht den Knopf (Knopf schaltet um, #320)
  ];
  assert.deepEqual(hits(/addEventListener\(\s*["'](pointerdown|mousedown)["']/, allowed), []);
});

test("2 · „Overlay offen?“ nur über overlayOpen() (ui/keys.ts)", () => {
  assert.deepEqual(hits(/querySelector\([^)]*\.(ui-menu|tk-popover|app-popover)[^)]*,/, ["ui/keys.ts"]), []);
});

test("3 · Rückgängig im Hinweis: undoThis() statt undo()", () => {
  assert.deepEqual(hits(/run:\s*\(\)\s*=>\s*(void\s+)?undo\(\)/), []);
});

test("4 · keine rohen Fehlertexte im Hinweis", () => {
  assert.deepEqual(hits(/toast\(\s*String\(|toast\(\s*\w+\.message\b|toast\([^)]*errorText\(/), []);
});

test("5 · Btn mit asynchroner Aktion gibt das Versprechen zurück (Doppelklick-Schutz)", () => {
  assert.deepEqual(hits(/<Btn\b[^>]*onClick=\{\(\)\s*=>\s*void\s/), []);
});

test("6 · role=\"button\" mit Enter allein → onActivate (Enter + Leertaste, nicht aus Knöpfen darin)", () => {
  assert.deepEqual(hits(/role="button"[^>]*onKeyDown=\{\(e\)\s*=>\s*e\.key === "Enter"/), []);
  // mehrzeilige Elemente: onKeyDown mit Enter allein direkt nach role="button"
  const multi = files.flatMap(({ path, text }) =>
    [...text.matchAll(/role="button"[\s\S]{0,400}?onKeyDown=\{\(e\)\s*=>\s*e\.key === "Enter" &&/g)].map((m) => `${path}: ${m[0].slice(0, 80)}`),
  );
  assert.deepEqual(multi, []);
});

test("7 · modale Ebenen (aria-modal) halten Tab (trapTab/useTabTrap)", () => {
  // nicht modale Popover (role="dialog" ohne aria-modal) schließen, wenn der Fokus sie verlässt – keine Falle
  const missing = files.filter(({ text }) => /aria-modal="true"/.test(text) && !/trapTab|useTabTrap/.test(text)).map(({ path }) => path);
  assert.deepEqual(missing, []);
});

test("8 · Auswahl aus mehreren Knöpfen (eine gilt) als Optionsgruppe, nicht als aria-pressed-Reihe", () => {
  // aria-pressed={x === "…"}: ein Wert aus mehreren → role="radio" in role="radiogroup" (Pfeiltasten, ein Tab-Stopp)
  assert.deepEqual(hits(/aria-pressed=\{\w+ === ["'][^"']+["']\}/), []);
});

test("9 · Schließen und Vergrößern nur im gemeinsamen Kopf (PopupHead): nie links, keine eigenen Kopf-Layouts", () => {
  // Knöpfe mit diesen Beschriftungen zeichnet nur PopupHead (als Daten `close`/`expand` übergeben, nicht als Knopf)
  const WINDOW_BUTTON = /(label|aria-label)=\{t?r?\(\s*["'](common\.close|chat\.closeThread|files\.closePreview|ui\.fullScreen|common\.restoreDown|files\.fullView|fenster\.open|fenster\.showInMain)["']/;
  const allowed = [
    "ui/primitives.tsx", // PopupHead selbst
    "shell/WindowControls.tsx", // Fensterknöpfe des Systems (Minimieren, Maximieren, Schließen), schon in Windows-Reihenfolge
    "shell/TitleBar.tsx", // Titelleiste eines Projektfensters: „Im Hauptfenster zeigen“ direkt vor den Fensterknöpfen
    "shell/PageHeader.tsx", // Reiterleiste: „In eigenem Fenster“ rechts, kein Popup
    "shell/tabs/TabArea.tsx", // Reiterleiste eines Tabs (PageHeader): „In eigenem Fenster“ und × rechts, kein Popup
    "shell/Overlays.tsx", // Hinweis (Toast): × am Ende der Zeile
    "features/onboarding/firstrun/Layer.tsx", // Tipp-Karte: × in der rechten Spalte
    "features/automations/AutomationsDialog.tsx", // Abschnitt „Vorschau“ im Fenster: ✓ am Ende der Überschrift
    "features/mail/Composer.tsx", // Antwort im Lesebereich: × am Ende der Werkzeugzeile (der Kopf darüber ist der des Lesers)
    // Handy (Android-Regeln der Etappe, docs/DESIGN-SCHLIFF.md): Blätter mit × rechts, Termin-Blatt mit × links wie
    // Google Kalender, Vollbild-Ansicht mit Zurück links, Schublade
    "features/calendar/MobileCal.tsx",
    "features/files/MobileFiles.tsx",
    "shell/MobileDrawer.tsx",
  ];
  assert.deepEqual(hits(WINDOW_BUTTON, allowed), []);
  // eigene Kopf-Layouts: die Kopf-Klassen der Fenster und Seitenflächen nur über PopupHead (dort als className)
  assert.deepEqual(hits(/<(div|header)\b[^>]*className=\{?["'`][^"'`]*\b(app-dialog-head|app-peek-head|fx-full-bar|ml-reader-bar|cht-thread-head|ins-seg-head|pv-live-bar)\b/), []);
  // Vollbild-Schalter (⤢) nur über PeekHead bzw. `expand`
  assert.deepEqual(hits(/<(Maximize2|Minimize2)\b/, ["ui/centerPeek.tsx", "shell/WindowControls.tsx"]), []);
});

test("10 · Links öffnen nur über die eine Stelle (openContentUrl/openAppLink), Inhalte nur mit der engen Liste", () => {
  // Fenster bzw. Browser öffnen: nur die Plattform der Browser-Vorschau (hinter der Positivliste)
  assert.deepEqual(hits(/\bwindow\.open\s*\(/, ["platform/web.ts"]), []);
  // Betriebssystem öffnen: nur die eine Stelle; der Rust-Befehl nur über die Plattform
  assert.deepEqual(hits(/\.openUrl\s*\(/, ["platform/external-link.ts"]), []);
  assert.deepEqual(hits(/["'`]open_url["'`]/, ["platform/tauri.ts"]), []);
  // keine zweite Öffnen-Funktion
  assert.deepEqual(hits(/(function|const|let)\s+(openAppLink|openContentUrl|openExternal|openOrSay|externalUrl)\b/, ["platform/external-link.ts"]), []);
  // Darstellungen fremden Inhalts: nie die weite Liste (Office-, Teams-, OneDrive-Schemata)
  const content = [
    "domain/mail-html.ts", // empfangene Mails (HTML)
    "domain/link-text.ts", // Links im Fließtext (Chat, Notiz, Aufgabe, Termin, Kontakt, Eigenschaft, Mailtext)
    "domain/chat-links.ts", // Chat-Links mit eigenem Text
    "features/locate/LocLinks.tsx",
    "features/locate/looks.ts",
    "features/mail/MailBody.tsx",
    "features/mail/verlauf/Inhalt.tsx",
    "features/chat/Message.tsx",
    "features/chat/Cards.tsx",
    "features/notes/PageView.tsx",
    "features/tasks/planner.tsx",
    "ui/Hinweis.tsx",
  ];
  const wide = files.filter((f) => content.includes(f.path)).flatMap(({ path, text }) => text.split("\n").flatMap((line, i) => (/\b(appUrl|APP_SCHEMES|openAppLink)\b/.test(line) ? [`${path}:${i + 1}: ${line.trim().slice(0, 140)}`] : [])));
  assert.deepEqual(wide, []);
  assert.equal(content.filter((p) => !files.some((f) => f.path === p)).length, 0, "Liste der Inhaltsdarstellungen veraltet");
  // eigene Klick-Zuhörer, die sich den Link selbst suchen (so fehlte er im Shadow-DOM der Mail und im Dunkelmodus)
  const allowed = [
    "features/locate/looks.ts", // followLink/installLinkRouter selbst
    "features/mail/verlauf/Formatleiste.tsx", // Link bearbeiten im Mail-Editor (Markierung), öffnet nichts
  ];
  assert.deepEqual(hits(/closest\??\.?\(\s*["'`]a(\[href\])?["'`]\s*\)/, allowed), []);
});
