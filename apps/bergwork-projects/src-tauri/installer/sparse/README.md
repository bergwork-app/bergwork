# Windows-11-Kontextmenü (neues, oberes Menü) – vorbereitet, nicht aktiv (#248)

Das neue Explorer-Menü von Windows 11 zeigt nur Befehle von Programmen **mit Paket-Identität**. Für eine klassische
Win32-App wie berg:work heißt das: ein *Sparse Package* (dieses `AppxManifest.xml`, verweist auf den
Installationsordner) mit der DLL aus `../../explorer-command` als COM-Server (`IExplorerCommand`).

Bis das aktiv ist, gilt das klassische Menü („Weitere Optionen anzeigen“), das der Installer einträgt
(`../hooks.nsh`): „In berg:work öffnen“ und – auf Klick in der App – „Im Projekt öffnen“.

## Was am Code-Signing-Zertifikat hängt (#83 B3)

1. **Registrieren geht nur signiert.** `Add-AppxPackage -Path bergwork-sparse.msix -ExternalLocation <Installationsordner>`
   nimmt nur ein Paket, dessen Signatur Windows vertraut. Ein selbst signiertes Zertifikat ginge nur, wenn es auf jedem
   PC unter „Vertrauenswürdige Personen“ (Lokaler Computer, Adminrechte) eingetragen wird – für Kunden-PCs keine Lösung.
2. **Publisher = Zertifikat.** `Identity/@Publisher` im Manifest muss genau dem Betreff des Zertifikats entsprechen;
   derselbe Wert steht im Manifest der exe (unten).
3. **Die exe braucht die Identität im eigenen Manifest** (`<msix xmlns="urn:schemas-microsoft-com:msix.v1"
   publisher="CN=…" packageName="bergwork.Projects" applicationId="Projects" />` im Anwendungsmanifest der exe,
   `tauri_build::WindowsAttributes::app_manifest` in `build.rs`). Mit falschem Publisher startet die exe nicht im Paket.
4. **Signieren im Release** (`scripts/release.mjs`): `MakeAppx pack` → `SignTool sign` des Pakets, der exe und der DLL.

Ohne Zertifikat ist nichts davon aktiv: Der Installer trägt das Paket nicht ein, die DLL wird nicht mitgeliefert, die
exe hat kein Paket-Manifest. Mit Zertifikat: DLL bauen (`cargo build --release` in `explorer-command`), ins
Installationsverzeichnis legen, Paket packen/signieren, im NSIS-Hook `Add-AppxPackage … -ExternalLocation $INSTDIR`,
bei der Deinstallation `Remove-AppxPackage`. Dann erscheinen „In berg:work öffnen“ und „Im Projekt öffnen“ oben im
Menü (letzteres nur unter den Projektordnern aus `HKCU\Software\bergwork\Projects\ProjectRoots`, die die App auf Klick
schreibt); die klassischen Einträge können dann entfallen.
