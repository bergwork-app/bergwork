; Shared by the Windows installers of the berg:work apps: before anything is replaced, wait until no other program uses the
; files of the installed version. Without this, NSIS stops at "Error opening file for writing … Abort, Retry, Ignore" as soon as
; a virus scanner or a backup reads the old .exe for a moment. It never goes on by itself, and "Ignore" registers the new version
; although the old program is still there (measured on Windows with berg:work Image, 2026-12-27; five seconds are enough).
;
; PDF and Image use it through hooks.nsh next to this file. An app with a hook file of its own:
;
;   !include "${__FILEDIR__}/<way to>/packages/desktop-release/nsis/wait-for-files.nsh"
;   !macro NSIS_HOOK_PREINSTALL
;     !insertmacro bwWaitForFiles "berg:work Projects" "$(bwFilesBusy)"
;   !macroend
;
; Tauri includes hook files before MUI_LANGUAGE, so the languages go by number: 1031 German, 1033 English.

Var bwAppName ; the name the message shows; "$bwAppName" also works in an app's own message

LangString bwWaiting 1031 "Ein anderes Programm benutzt noch eine Datei der bisherigen Version. Bitte kurz warten …"
LangString bwWaiting 1033 "Another program is still using a file of the current version. Please wait a moment …"
LangString bwFilesBusy 1031 "$bwAppName konnte nicht aktualisiert werden, weil ein anderes Programm eine Datei benutzt.$\r$\n$\r$\nDie bisherige Version bleibt erhalten. Versuch es in ein paar Minuten noch einmal."
LangString bwFilesBusy 1033 "$bwAppName could not be updated because another program is using one of its files.$\r$\n$\r$\nThe current version stays as it is. Please try again in a few minutes."

!define BW_WAIT_STEP 250 ; milliseconds
!define BW_WAIT_STEPS 120 ; 30 seconds

; Opens every matching file of the installed version for writing, as the installer will, without changing it. $R9: one that is in use.
!macro bwFindBusyFile PATTERN
  FindFirst $R7 $R8 "$INSTDIR\${PATTERN}"
  ${DoWhile} $R8 != ""
    ClearErrors
    FileOpen $R6 "$INSTDIR\$R8" a
    ${If} ${Errors}
      StrCpy $R9 $R8
      SetFileAttributes "$INSTDIR\$R8" NORMAL ; write protection is no reason to wait: the installer lifts it as well
    ${Else}
      FileClose $R6
    ${EndIf}
    FindNext $R7 $R8
  ${Loop}
  ${If} $R7 != ""
    FindClose $R7
  ${EndIf}
  ClearErrors
!macroend

; NAME: the app as people know it. MESSAGE: what to say when a file stays in use, normally "$(bwFilesBusy)".
!macro bwWaitForFiles NAME MESSAGE
  ; A running app comes first and goes exactly as in Tauri's template, which looks for it only after this hook: started by hand,
  ; the installer asks before it ends the app. The template finds nothing left to do then.
  !insertmacro CheckIfAppIsRunning "${MAINBINARYNAME}.exe" "${NAME}"
  Push $R5
  Push $R6
  Push $R7
  Push $R8
  Push $R9
  StrCpy $R5 0
  ${Do}
    StrCpy $R9 ""
    !insertmacro bwFindBusyFile "*.exe"
    !insertmacro bwFindBusyFile "*.dll"
    ${If} $R9 == "" ; also at once when nothing is installed yet
      ${ExitDo}
    ${EndIf}
    ${If} $R5 = 0
      DetailPrint "$(bwWaiting)"
    ${EndIf}
    ${If} $R5 >= ${BW_WAIT_STEPS}
      ; Nothing has been touched so far: the installed version stays, and it offers the update again at its next start.
      StrCpy $bwAppName "${NAME}"
      DetailPrint "$R9"
      MessageBox MB_OK|MB_ICONEXCLAMATION "${MESSAGE}" /SD IDOK
      SetErrorLevel 2
      Quit
    ${EndIf}
    IntOp $R5 $R5 + 1
    Sleep ${BW_WAIT_STEP}
  ${Loop}
  Pop $R9
  Pop $R8
  Pop $R7
  Pop $R6
  Pop $R5
  ; Should a program take the file in the instant in between, NSIS still asks, but offers only Retry and Cancel.
  AllowSkipFiles off
!macroend
