; FUSION ONE — NSIS installer hooks.
;
; Desktop shortcut: Tauri's wizard exposes a "create desktop shortcut" checkbox
; only on the NSIS finish page, and the MSI (WiX) has no such option at all.
; This hook guarantees the shortcut exists after a GUI install too, while
; leaving an already-created one (checkbox ticked, or silent/passive install)
; untouched. The uninstaller removes it.

!macro NSIS_HOOK_POSTINSTALL
  ${IfNot} ${FileExists} "$DESKTOP\${PRODUCTNAME}.lnk"
    CreateShortcut "$DESKTOP\${PRODUCTNAME}.lnk" "$INSTDIR\${MAINBINARYNAME}.exe"
    !ifmacrodef SetLnkAppUserModelId
      !insertmacro SetLnkAppUserModelId "$DESKTOP\${PRODUCTNAME}.lnk"
    !endif
  ${EndIf}
!macroend

!macro NSIS_HOOK_POSTUNINSTALL
  Delete "$DESKTOP\${PRODUCTNAME}.lnk"
!macroend
