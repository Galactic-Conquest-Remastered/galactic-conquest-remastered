; NSIS installer hooks: stop the Maxima background service before its program changes, and remove the old per-user install.
!include "LogicLib.nsh"

; Stops MaximaBackgroundService (Maxima lets any user stop it) and waits up to 10 s for its program to be released.
!macro GC_STOP_MAXIMA_SERVICE
  Push $0
  Push $1
  Push $2
  nsExec::Exec 'sc.exe stop MaximaBackgroundService'
  Pop $0
  ${If} ${FileExists} "$INSTDIR\kyber-cli\maxima-service.exe"
    StrCpy $1 0
    ${Do}
      ClearErrors
      FileOpen $2 "$INSTDIR\kyber-cli\maxima-service.exe" a
      ${IfNot} ${Errors}
        FileClose $2
        ${Break}
      ${EndIf}
      IntOp $1 $1 + 1
      ${If} $1 >= 20
        ${Break}
      ${EndIf}
      Sleep 500
    ${Loop}
  ${EndIf}
  Pop $2
  Pop $1
  Pop $0
!macroend

; Points the service at this install when it is still registered to a per-user copy. That folder is writable by any
; program, and the service runs it with system rights. $0 is the per-user install folder.
!macro GC_REPOINT_MAXIMA_SERVICE
  Push $2
  Push $3
  ReadRegStr $2 HKLM "SYSTEM\CurrentControlSet\Services\MaximaBackgroundService" "ImagePath"
  StrCpy $3 $2 1
  ${If} $3 == '"'
    StrCpy $2 $2 -1 1
  ${EndIf}
  ${If} $2 == "$0\kyber-cli\maxima-service.exe"
    nsExec::Exec 'sc.exe config MaximaBackgroundService binPath= "\"$INSTDIR\kyber-cli\maxima-service.exe\""'
    Pop $3
  ${EndIf}
  Pop $3
  Pop $2
!macroend

; Removes a copy installed for the current user by an older installer. Its uninstaller sits in a folder any program can
; write to, so it runs without this installer's admin rights. It keeps campaigns and settings.
!macro GC_REMOVE_PER_USER_INSTALL
  Push $0
  Push $1
  ReadRegStr $0 HKCU "${UNINSTKEY}" "InstallLocation"
  ; The value is stored in quotes.
  StrCpy $1 $0 1
  ${If} $1 == '"'
    StrCpy $0 $0 -1 1
  ${EndIf}
  ${If} $0 == ""
    ; Already uninstalled: the service may still point at the default per-user folder.
    StrCpy $0 "$PROFILE\AppData\Local\Galactic Conquest Remastered"
  ${EndIf}
  !insertmacro GC_REPOINT_MAXIMA_SERVICE
  ${If} ${FileExists} "$0\uninstall.exe"
    nsis_tauri_utils::RunAsUser "$0\uninstall.exe" "/S"
  ${EndIf}
  Pop $1
  Pop $0
!macroend

; Before an install or update copies files.
!macro NSIS_HOOK_PREINSTALL
  !insertmacro GC_STOP_MAXIMA_SERVICE
  !insertmacro GC_REMOVE_PER_USER_INSTALL
!macroend

; Before an uninstall removes files.
!macro NSIS_HOOK_PREUNINSTALL
  !insertmacro GC_STOP_MAXIMA_SERVICE
!macroend
