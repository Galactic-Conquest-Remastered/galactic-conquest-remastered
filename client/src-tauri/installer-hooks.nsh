; NSIS installer hooks: stop the Maxima background service so its running program can be replaced or removed.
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

; Before an install or update copies files.
!macro NSIS_HOOK_PREINSTALL
  !insertmacro GC_STOP_MAXIMA_SERVICE
!macroend

; Before an uninstall removes files.
!macro NSIS_HOOK_PREUNINSTALL
  !insertmacro GC_STOP_MAXIMA_SERVICE
!macroend
