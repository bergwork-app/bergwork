; berg:work Projects – Ergänzungen zur NSIS-Vorlage von Tauri (tauri.conf.json › bundle.windows.nsis.installerHooks).
;
; Die Vorlage (tauri-bundler 2.9.x, installer.nsi) bindet diese Datei gleich nach den !include-Zeilen ein, also vor
; ihren eigenen !define und vor allen Seiten. Darum gehen hier Dinge, die MUI2 beim Anlegen der Seiten liest (Texte,
; Kopfzeilen-Bild rechts, Farben der Kopfzeile), und die Hook-Makros der Vorlage. Kein eigenes Template.
;
; Nur Anzeige: PRODUCTNAME bleibt „bergwork Projects“ (Installationsordner %LOCALAPPDATA%\bergwork Projects,
; Uninstall-Schlüssel, Startmenü, Verknüpfungen, Name/^Name) – ein Doppelpunkt geht in Windows-Pfaden nicht, und ein
; neuer Name würde bestehende 0.1.x-Installationen beim Update daneben installieren (docs/RELEASE.md §7).
; Bilder: scripts/installer-art.mjs.

; Wartet vor dem Ersetzen, bis kein anderes Programm eine Datei der bisherigen Version benutzt (wie bei PDF und Image)
!include "${__FILEDIR__}/../../../../packages/desktop-release/nsis/wait-for-files.nsh"

; ---------------------------------------------------------------- Texte (1031 Deutsch, 1033 Englisch)
; LANG_GERMAN/LANG_ENGLISH definiert MUI erst bei MUI_LANGUAGE weiter unten, daher die Nummern.

LangString bwCaption 1031 "berg:work Projects installieren"
LangString bwCaption 1033 "Install berg:work Projects"
LangString bwUnCaption 1031 "berg:work Projects deinstallieren"
LangString bwUnCaption 1033 "Uninstall berg:work Projects"

LangString bwWelcomeTitle 1031 "Willkommen bei berg:work Projects"
LangString bwWelcomeTitle 1033 "Welcome to berg:work Projects"
LangString bwWelcomeText 1031 "Projekte als Hauptebene über Microsoft 365: Dateien, Mail, Aufgaben, Chat und Kalender je Projekt.$\r$\n$\r$\nDie Installation gilt für dieses Windows-Konto und braucht keine Adminrechte. Updates kommen danach direkt aus der App."
LangString bwWelcomeText 1033 "Projects as the main level over Microsoft 365: files, mail, tasks, chat and calendar per project.$\r$\n$\r$\nThe installation is for this Windows account and needs no admin rights. Updates then come straight from the app."

LangString bwDirSub 1031 "Ordner für berg:work Projects wählen."
LangString bwDirSub 1033 "Choose the folder for berg:work Projects."
LangString bwDirText 1031 "berg:work Projects wird in diesen Ordner installiert. Für einen anderen Ordner „Durchsuchen“ wählen."
LangString bwDirText 1033 "berg:work Projects will be installed in this folder. To use a different one, choose Browse."
LangString bwInstalling 1031 "berg:work Projects wird installiert …"
LangString bwInstalling 1033 "Installing berg:work Projects …"

LangString bwFinishTitle 1031 "berg:work Projects ist installiert"
LangString bwFinishTitle 1033 "berg:work Projects is installed"
LangString bwFinishText 1031 "Updates kommen ab jetzt direkt aus der App."
LangString bwFinishText 1033 "From now on, updates come straight from the app."
LangString bwRun 1031 "berg:work Projects starten"
LangString bwRun 1033 "Start berg:work Projects"

; Die deutsche Sprachdatei der Vorlage nennt diese beiden Schlüssel „älter“/„unbekannt“, die Vorlage fragt aber
; $(older)/$(unknown) ab – ohne diese Zeilen stünde auf der Seite „Bereits installiert“ das englische Wort. Der Satz
; dort lautet fest „Eine $R4-Version von …“, darum ein Wort, das mit Bindestrich trägt („Eine Vorgänger-Version“;
; „ältere“ ergäbe „ältere-Version“, auf Windows gesehen 24.11.2026). Unbekannt heißt: Version nicht lesbar, also
; eine sehr alte Installation.
LangString older 1031 "Vorgänger"
LangString unknown 1031 "Vorgänger"

Caption "$(bwCaption)"
UninstallCaption "$(bwUnCaption)"

!define MUI_WELCOMEPAGE_TITLE "$(bwWelcomeTitle)"
!define MUI_WELCOMEPAGE_TEXT "$(bwWelcomeText)"
!define MUI_DIRECTORYPAGE_TEXT_TOP "$(bwDirText)"
; Untertitel gilt für die erste Seite mit Standard-Kopf: die Ordnerwahl (Lizenz- und Modus-Seite gibt es hier nicht)
!define MUI_PAGE_HEADER_SUBTEXT "$(bwDirSub)"
!define MUI_FINISHPAGE_TITLE "$(bwFinishTitle)"
!define MUI_FINISHPAGE_TEXT "$(bwFinishText)"
!define MUI_FINISHPAGE_RUN_TEXT "$(bwRun)"

; ---------------------------------------------------------------- Kopfzeile dunkel wie die Titelleiste der App
; Willkommen/Fertig behalten den hellen Grund: auf dunklem Grund zeichnet Windows die Texte der Kästchen
; („Desktop-Verknüpfung erstellen“, „… starten“) trotz Farbe schwarz (NSIS-Fehler #443). Dunkel sind dort die
; Seitenleiste (Bild) und auf den übrigen Seiten der Kopf: Fläche Schliff `--ui-bg-chrome`, Titel `--app-fg-strong`,
; Untertitel `--ui-fg-secondary`.

!define MUI_HEADERIMAGE_RIGHT
!define MUI_CUSTOMFUNCTION_GUIINIT bwGuiInit
!define MUI_CUSTOMFUNCTION_UNGUIINIT un.bwGuiInit

!macro bwDarkHeader
  Push $0
  GetDlgItem $0 $HWNDPARENT 1034 ; Fläche
  SetCtlColors $0 "" "151514"
  GetDlgItem $0 $HWNDPARENT 1037 ; Titel
  SetCtlColors $0 "F4F3F0" "151514"
  GetDlgItem $0 $HWNDPARENT 1038 ; Untertitel
  SetCtlColors $0 "B2B0AB" "151514"
  GetDlgItem $0 $HWNDPARENT 1046 ; Bild
  SetCtlColors $0 "" "151514"
  Pop $0
!macroend

Function bwGuiInit
  !insertmacro bwDarkHeader
FunctionEnd

Function un.bwGuiInit
  !insertmacro bwDarkHeader
FunctionEnd

; ---------------------------------------------------------------- Fortschritt
; Läuft am Anfang des Installationsabschnitts, während die Fortschrittsseite steht (auch beim Update mit /P);
; ohne Fenster (/S) gehen die Nachrichten ins Leere.

!macro NSIS_HOOK_PREINSTALL
  !insertmacro MUI_HEADER_TEXT "$(MUI_TEXT_INSTALLING_TITLE)" "$(bwInstalling)"
  !insertmacro bwWaitForFiles "berg:work Projects" "$(bwFilesBusy)"
!macroend

; ---------------------------------------------------------------- Autostart aufräumen (#249)
; „Mit Windows starten“ trägt die App selbst unter HKCU\…\Run ein (src-tauri/src/background.rs, Name wie dort). Nach
; dem Deinstallieren darf der Eintrag nicht auf eine fehlende Datei zeigen. Läuft das auch bei einem Update, trägt die
; App den Eintrag beim nächsten Start wieder ein (Schalter an).

!macro bwAutostartCleanup
  DeleteRegValue HKCU "Software\Microsoft\Windows\CurrentVersion\Run" "berg:work Projects"
!macroend
; ================================================================ #248 Anfang: Standard-App und Explorer-Rechtsklick
; Eigener Block (Spur Q); andere Änderungen an NSIS_HOOK_POSTINSTALL/POSTUNINSTALL bitte als eigenes Makro außerhalb und
; hier nur einen !insertmacro-Aufruf ergänzen.
; Rückmeldung 27.11.2026: die App als Standardprogramm für Dateien, Mail und Kalender anbieten
; Nur HKCU (Installation je Benutzer). Windows lässt die Wahl der Standard-App nur den Nutzer treffen: hier wird
; berg:work als *mögliche* App eingetragen (Capabilities + RegisteredApplications); „Als Standard festlegen“ in der App
; öffnet ms-settings:defaultapps (src-tauri/src/explorer.rs). Befehlszeilen mit eigenem Kennzeichen
; (src-tauri/src/shellopen.rs). Die Deinstallation räumt alles wieder ab, auch den Eintrag „Im Projekt öffnen“, den die
; App auf Klick schreibt.

LangString bwOpenIn 1031 "In berg:work öffnen"
LangString bwOpenIn 1033 "Open in berg:work"
LangString bwAppDesc 1031 "Projekte, Mail, Kalender und Kontakte über Microsoft 365"
LangString bwAppDesc 1033 "Projects, mail, calendar and contacts over Microsoft 365"

!define BW_CAPS "Software\bergwork\Projects\Capabilities"

!macro bwProgId ID NAME FLAG
  WriteRegStr HKCU "Software\Classes\${ID}" "" "${NAME}"
  WriteRegStr HKCU "Software\Classes\${ID}\DefaultIcon" "" '"$INSTDIR\${MAINBINARYNAME}.exe",0'
  WriteRegStr HKCU "Software\Classes\${ID}\shell\open\command" "" '"$INSTDIR\${MAINBINARYNAME}.exe" ${FLAG} "%1"'
!macroend

!macro bwOpenVerb KIND PLACEHOLDER
  WriteRegStr HKCU "Software\Classes\${KIND}\shell\bergwork.open" "MUIVerb" "$(bwOpenIn)"
  WriteRegStr HKCU "Software\Classes\${KIND}\shell\bergwork.open" "Icon" '"$INSTDIR\${MAINBINARYNAME}.exe",0'
  WriteRegStr HKCU "Software\Classes\${KIND}\shell\bergwork.open" "MultiSelectModel" "Single"
  WriteRegStr HKCU "Software\Classes\${KIND}\shell\bergwork.open\command" "" '"$INSTDIR\${MAINBINARYNAME}.exe" --bw-open "${PLACEHOLDER}"'
!macroend

!macro NSIS_HOOK_POSTINSTALL
  ; Programm-Kennungen (ProgIDs)
  !insertmacro bwProgId "bergwork.mailto" "URL:MailTo (berg:work)" "--bw-url"
  WriteRegStr HKCU "Software\Classes\bergwork.mailto" "URL Protocol" ""
  !insertmacro bwProgId "bergwork.webcal" "URL:Webcal (berg:work)" "--bw-url"
  WriteRegStr HKCU "Software\Classes\bergwork.webcal" "URL Protocol" ""
  !insertmacro bwProgId "bergwork.ics" "Termin (berg:work)" "--bw-file"
  !insertmacro bwProgId "bergwork.vcf" "Kontakt (berg:work)" "--bw-file"
  !insertmacro bwProgId "bergwork.mailfile" "E-Mail (berg:work)" "--bw-file"
  ; Fähigkeiten für „Standard-Apps“
  WriteRegStr HKCU "${BW_CAPS}" "ApplicationName" "berg:work Projects"
  WriteRegStr HKCU "${BW_CAPS}" "ApplicationDescription" "$(bwAppDesc)"
  WriteRegStr HKCU "${BW_CAPS}" "ApplicationIcon" '"$INSTDIR\${MAINBINARYNAME}.exe",0'
  WriteRegStr HKCU "${BW_CAPS}\URLAssociations" "mailto" "bergwork.mailto"
  WriteRegStr HKCU "${BW_CAPS}\URLAssociations" "webcal" "bergwork.webcal"
  WriteRegStr HKCU "${BW_CAPS}\URLAssociations" "webcals" "bergwork.webcal"
  WriteRegStr HKCU "${BW_CAPS}\FileAssociations" ".ics" "bergwork.ics"
  WriteRegStr HKCU "${BW_CAPS}\FileAssociations" ".vcf" "bergwork.vcf"
  WriteRegStr HKCU "Software\RegisteredApplications" "bergwork Projects" "${BW_CAPS}"
  ; Programmpfad für das (noch nicht aktive) Windows-11-Menü (explorer-command/)
  WriteRegStr HKCU "Software\bergwork\Projects" "Exe" "$INSTDIR\${MAINBINARYNAME}.exe"
  ; „Öffnen mit“ (ändert keine Standard-App)
  WriteRegStr HKCU "Software\Classes\.ics\OpenWithProgids" "bergwork.ics" ""
  WriteRegStr HKCU "Software\Classes\.vcf\OpenWithProgids" "bergwork.vcf" ""
  WriteRegStr HKCU "Software\Classes\.eml\OpenWithProgids" "bergwork.mailfile" ""
  WriteRegStr HKCU "Software\Classes\.msg\OpenWithProgids" "bergwork.mailfile" ""
  ; Explorer-Rechtsklick „In berg:work öffnen“ (klassisches Menü; Windows 11: „Weitere Optionen anzeigen“)
  !insertmacro bwOpenVerb "Directory" "%1"
  !insertmacro bwOpenVerb "Directory\Background" "%V"
  !insertmacro bwOpenVerb "Drive" "%1"
  !insertmacro bwOpenVerb "*" "%1"
  System::Call 'shell32::SHChangeNotify(i 0x08000000, i 0, p 0, p 0)'
!macroend

!macro NSIS_HOOK_POSTUNINSTALL
  ; Update (die alte Deinstallation läuft mit /UPDATE vor der neuen Installation): nichts entfernen – die neue
  ; Installation schreibt ihre Einträge neu, und „Im Projekt öffnen“ (Wahl des Nutzers) bleibt
  ${If} $UpdateMode <> 1
  ; #249: Autostart-Eintrag nur beim echten Deinstallieren entfernen (beim Update bleibt er, sonst fehlte er bis zum
  ; nächsten Handstart, wenn der Installer die App nicht selbst startet)
  !insertmacro bwAutostartCleanup
  DeleteRegKey HKCU "Software\Classes\bergwork.mailto"
  DeleteRegKey HKCU "Software\Classes\bergwork.webcal"
  DeleteRegKey HKCU "Software\Classes\bergwork.ics"
  DeleteRegKey HKCU "Software\Classes\bergwork.vcf"
  DeleteRegKey HKCU "Software\Classes\bergwork.mailfile"
  DeleteRegValue HKCU "Software\RegisteredApplications" "bergwork Projects"
  DeleteRegKey HKCU "Software\bergwork\Projects"
  DeleteRegKey /ifempty HKCU "Software\bergwork"
  DeleteRegValue HKCU "Software\Classes\.ics\OpenWithProgids" "bergwork.ics"
  DeleteRegValue HKCU "Software\Classes\.vcf\OpenWithProgids" "bergwork.vcf"
  DeleteRegValue HKCU "Software\Classes\.eml\OpenWithProgids" "bergwork.mailfile"
  DeleteRegValue HKCU "Software\Classes\.msg\OpenWithProgids" "bergwork.mailfile"
  DeleteRegKey HKCU "Software\Classes\Directory\shell\bergwork.open"
  DeleteRegKey HKCU "Software\Classes\Directory\Background\shell\bergwork.open"
  DeleteRegKey HKCU "Software\Classes\Drive\shell\bergwork.open"
  DeleteRegKey HKCU "Software\Classes\*\shell\bergwork.open"
  ; „Im Projekt öffnen“ schreibt die App auf Klick (src-tauri/src/explorer.rs)
  DeleteRegKey HKCU "Software\Classes\Directory\shell\bergwork.project"
  DeleteRegKey HKCU "Software\Classes\Directory\Background\shell\bergwork.project"
  DeleteRegKey HKCU "Software\Classes\*\shell\bergwork.project"
  ; von der Installation angelegte Elternschlüssel, nur wenn nichts anderes mehr darin steht (auf win: ohne das blieben
  ; fünf leere Schlüssel zurück). Nicht bei den Dateiendungen: deren leere OpenWithProgids legt auch Windows an
  DeleteRegKey /ifempty /ifnovalues HKCU "Software\Classes\Directory\Background\shell"
  DeleteRegKey /ifempty /ifnovalues HKCU "Software\Classes\Directory\shell"
  DeleteRegKey /ifempty /ifnovalues HKCU "Software\Classes\Drive\shell"
  DeleteRegKey /ifempty /ifnovalues HKCU "Software\Classes\Drive"
  DeleteRegKey /ifempty /ifnovalues HKCU "Software\Classes\*\shell"
  DeleteRegKey /ifempty /ifnovalues HKCU "Software\Classes\Directory\Background"
  DeleteRegKey /ifempty /ifnovalues HKCU "Software\Classes\Directory"
  System::Call 'shell32::SHChangeNotify(i 0x08000000, i 0, p 0, p 0)'
  ${EndIf}
!macroend
; ================================================================ #248 Ende
