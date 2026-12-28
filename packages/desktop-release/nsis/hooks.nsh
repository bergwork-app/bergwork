; Hooks into Tauri's NSIS template for berg:work PDF and Image (tauri.conf.json, bundle.windows.nsis.installerHooks names pdf.nsh
; or image.nsh, which set BW_APP). Text and waiting only: PRODUCTNAME stays "bergwork …", it is the program folder and the registry
; key, where Windows allows no colon. Pages whose text comes from the template itself (Already installed, the folder page's
; subtitle) still show that name. That text says "Sie", the app says "du", so the texts here avoid both.

!include "${__FILEDIR__}/wait-for-files.nsh"

; Tauri's German file calls these two "älter"/"unbekannt", its page asks for $(older)/$(unknown): the word was missing in "Eine
; …-Version von … ist auf Ihrem System installiert". Same words as in berg:work Projects.
LangString older 1031 "Vorgänger"
LangString unknown 1031 "Vorgänger"

LangString bwCaption 1031 "${BW_APP} installieren"
LangString bwCaption 1033 "Install ${BW_APP}"
LangString bwUnCaption 1031 "${BW_APP} deinstallieren"
LangString bwUnCaption 1033 "Uninstall ${BW_APP}"
LangString bwWelcomeTitle 1031 "Willkommen bei ${BW_APP}"
LangString bwWelcomeTitle 1033 "Welcome to ${BW_APP}"
LangString bwWelcomeText 1031 "${BW_APP} wird für dieses Windows-Konto installiert.$\r$\n$\r$\nLäuft ${BW_APP} schon, bitte vorher alles speichern und das Programm schließen."
LangString bwWelcomeText 1033 "${BW_APP} will be installed for this Windows account.$\r$\n$\r$\nIf ${BW_APP} is already running, please save everything and close it first."
LangString bwLicenseText 1031 "Mit „Annehmen“ gelten die Bedingungen als akzeptiert. Das ist nötig, um ${BW_APP} zu installieren."
LangString bwLicenseText 1033 "Choose I Agree if you accept the terms. This is required to install ${BW_APP}."
LangString bwDirText 1031 "${BW_APP} wird in diesen Ordner installiert. Für einen anderen Ordner „Durchsuchen“ wählen."
LangString bwDirText 1033 "${BW_APP} will be installed in this folder. To use a different one, choose Browse."
LangString bwInstalling 1031 "${BW_APP} wird installiert …"
LangString bwInstalling 1033 "Installing ${BW_APP} …"
LangString bwFinishTitle 1031 "${BW_APP} ist installiert"
LangString bwFinishTitle 1033 "${BW_APP} is installed"
LangString bwFinishText 1031 "Updates kommen ab jetzt direkt aus der App."
LangString bwFinishText 1033 "From now on, updates come straight from the app."
LangString bwRun 1031 "${BW_APP} starten"
LangString bwRun 1033 "Start ${BW_APP}"
LangString bwUnText 1031 "${BW_APP} wird von diesem Computer entfernt. Gespeicherte Dokumente bleiben erhalten."
LangString bwUnText 1033 "${BW_APP} will be removed from this computer. Saved documents stay."

Caption "$(bwCaption)"
UninstallCaption "$(bwUnCaption)"
!define MUI_WELCOMEPAGE_TITLE "$(bwWelcomeTitle)"
!define MUI_WELCOMEPAGE_TEXT "$(bwWelcomeText)"
!define MUI_LICENSEPAGE_TEXT_BOTTOM "$(bwLicenseText)"
!define MUI_DIRECTORYPAGE_TEXT_TOP "$(bwDirText)"
!define MUI_FINISHPAGE_TITLE "$(bwFinishTitle)"
!define MUI_FINISHPAGE_TEXT "$(bwFinishText)"
!define MUI_FINISHPAGE_RUN_TEXT "$(bwRun)"
!define MUI_UNCONFIRMPAGE_TEXT_TOP "$(bwUnText)"

!macro NSIS_HOOK_PREINSTALL
  !insertmacro MUI_HEADER_TEXT "$(MUI_TEXT_INSTALLING_TITLE)" "$(bwInstalling)"
  !insertmacro bwWaitForFiles "${BW_APP}" "$(bwFilesBusy)"
!macroend

; The template never tells Windows that icons have changed: files and shortcuts could keep the previous version's icon after an update.
; 0x08000000 is SHCNE_ASSOCCHANGED. As in berg:work Projects.
!macro NSIS_HOOK_POSTINSTALL
  System::Call 'shell32::SHChangeNotify(i 0x08000000, i 0, p 0, p 0)'
!macroend
