# Schliff – die berg:work-UI-Core

Schliff ist die Gestaltung von berg:work Projects (von Rückmeldung am 11.11.2026 in vier Runden abgenommen) und wird hier zur
geteilten UI-Core für alle berg:work-Werkzeuge ausgebaut: Projects sieht danach gleich aus, PDF und Image setzen dieselben
Bausteine auf ihre Logik aus `packages/pdf-editor` und `packages/image-editor`.

- `fonts.css` + `fonts/` – League Spartan 800 (Wortmarke, Überschriften; OFL, Auszug). Inter bindet jede App selbst ein.
- `brand/` – die Marke in den Programmen: das eigene Zeichen von Projects, PDF oder Image, „berg:work“ und Programmname
  (`Brand.tsx`). Logo A ist das Zeichen der Dachmarke und steht nur auf der Webseite.
- `tokens.css` – Rollen der Library neu belegt (`--ui-*`), App-Rollen (`--app-*`), Notion-Palette (`--tc-*`), hell und
  dunkel, darüber die Schliff-Stufe „Kontrast“.
- `components.css` – Grundregeln und Bausteine `.app-*` (Schaltflächen, Felder, Häkchen, Tags, Zähler, Callouts,
  Tooltips) samt ihrer Schliff-Stufe.
- `bw.css` + `look.css` – Schliff für Apps auf `@bergwork/ui` (PDF, Image): belegt die `--bw-*`-Tokens mit den
  Schliff-Rollen. Einschalten: `import '@bergwork/ui/schliff/look.css'` nach den `@bergwork/ui`-Styles und
  `html[data-look="schliff"]`. Ohne das Attribut bleibt alles wie bisher.
- `tinte.css` – die Oberfläche nach Studie 8 (Rückmeldung 18.12.2026, `interne Notiz decision-ui-tinte-studie8`):
  einfarbig, Tinte + Strich statt Hinterlegung, zwei Flächen, Radien 8/6/5/4/3, Titelleiste 48 px. Eine Schicht nach
  den Schliff-Tokens (PDF/Image: nach `look.css`); jede App schaltet sie selbst ein. Bilder der Demo:
  `node scripts/demo-shots.mjs <ordner> [--compare <baseline>]` im Paket.
- `nachladen.tsx` – Dialoge, Leisten und Ansichten erst beim ersten Gebrauch laden. Statt `React.lazy` und `Suspense`,
  die neben laufenden Aktualisierungen ausbleiben können (`interne Notiz lazy-parts-starve`); der Test daneben
  weist neue Stellen ab.
- `scroll/` – Springen in langen Listen: Knopf „Nach oben“ nach zwei Bildschirmhöhen, Pos1/Ende, Tippen auf die
  Kopfleiste am Handy, die Pille „Zu den neuesten“ des Chats (`scrollJump.tsx`; Entscheidung
  `interne Notiz decision-scroll-jump`).
- `library/` – die Bausteine der HimmelCAD-Builder-UI-Library (Button, Field, List, Menu, Pick, Surface, Tokens),
  **unverändert**; SHA-256 je Datei in `library/manifest.json`, geprüft von `apps/bergwork-projects/scripts/verify-ui.mjs`.
  Abweichung vom Original (21.11.2026, Projects 0.1.16, Windows-Prüfung 800 × 600): Menüs und Untermenüs bleiben im
  Fenster – zu hohe Menüs bekommen `max-height` und scrollen, Untermenüs stehen `position: fixed` neben ihrer Zeile
  (`placement.ts`, `submenu.ts`, `Menu.tsx`, `menu.css`). Ins Builder-Original übernehmen.
  Abweichung (19.12.2026, Projects 0.1.83, Windows-Abnahme #360): ein Klick auf eine Untermenü-Zeile öffnet (vorher
  schaltete er um und klappte das schon beim Überfahren geöffnete Untermenü wieder zu); per Klick schließt nur, was ein
  Klick geöffnet hat; Finger und Stift öffnen nicht beim Überfahren, ihr Tippen öffnet; Enter/Leertaste führen hinein
  (`submenu.ts`, `Menu.tsx`). Ins Builder-Original übernehmen.

Reihenfolge: `library/tokens.css`, Inter, `fonts.css`, `tokens.css`, `components.css`, dann die Regeln der App.
Einbinden (Projects hat ein eigenes Lockfile): Alias `@bergwork/schliff` → dieser Ordner in `vite.config.ts`, gleicher Pfad
in `tsconfig.json`; React und lucide kommen aus der App (`resolve.dedupe`). Jeder Umbau hier muss `npm run test:visual`
in `apps/bergwork-projects` gegen die Baseline bestehen.
