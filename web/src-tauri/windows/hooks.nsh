; Copyright (c) 2026 developerasaad
; All rights reserved.

; FUSION ONE — NSIS installer hooks.
;
; Header layout: by default MUI draws the header bitmap on the LEFT and shifts
; the page title right against it, which overlapped the title text. Defining
; MUI_HEADERIMAGE_RIGHT moves the bitmap to the far right so the title keeps
; the left side. This file is !include'd before Tauri's own header-image
; defines, so the flag is in effect for every page (installer + uninstaller).
;
; Desktop shortcut: Tauri's wizard exposes a "create desktop shortcut" checkbox
; only on the NSIS finish page, and the MSI (WiX) has no such option at all.
; This hook guarantees the shortcut exists after a GUI install too, while
; leaving an already-created one (checkbox ticked, or silent/passive install)
; untouched. The uninstaller removes it.

!define MUI_HEADERIMAGE_RIGHT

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
