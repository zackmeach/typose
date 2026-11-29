; electron-builder's NSIS include (its default path, build/installer.nsh). The installer registers Typose as an
; "Open with" choice for the types below and never as their default app. electron-builder's own `fileAssociations`
; can't do that: its APP_ASSOCIATE writes each extension's default value. Per user, in HKCU: the install is per-user
; and never elevates. .github/scripts/install-check.ps1 holds the same list and checks the installed result against it.
;
; The types the core reads by name: Markdown (core/typose-core/src/md.rs:74), CSV and TSV
; (core/typose-node/src/csv.rs:6), JSON, JSONL and YAML (core/typose-node/src/structured.rs:8); and plain text and
; logs, which open as text (core/typose-node/src/lib.rs:852) and which the folder sidebar lists
; (core/typose-core/src/local/folder.rs:207).

!define TYPOSE_PROGID "Typose.File"

!macro typoseTypes MACRO
  !insertmacro ${MACRO} md
  !insertmacro ${MACRO} markdown
  !insertmacro ${MACRO} txt
  !insertmacro ${MACRO} log
  !insertmacro ${MACRO} csv
  !insertmacro ${MACRO} tsv
  !insertmacro ${MACRO} json
  !insertmacro ${MACRO} jsonc
  !insertmacro ${MACRO} jsonl
  !insertmacro ${MACRO} ndjson
  !insertmacro ${MACRO} yaml
  !insertmacro ${MACRO} yml
!macroend

!macro typoseOpenWith EXT
  WriteRegNone HKCU "Software\Classes\.${EXT}\OpenWithProgids" "${TYPOSE_PROGID}"
!macroend

; Only what Typose wrote: its value, then the OpenWithProgids key and the extension's key if that leaves them holding
; nothing, as when the install created them. Their default and other apps' entries stay as they were.
!macro typoseNoOpenWith EXT
  DeleteRegValue HKCU "Software\Classes\.${EXT}\OpenWithProgids" "${TYPOSE_PROGID}"
  !insertmacro typoseDeleteIfEmpty "Software\Classes\.${EXT}\OpenWithProgids"
  !insertmacro typoseDeleteIfEmpty "Software\Classes\.${EXT}"
!macroend

; Deletes HKCU\KEY only if it has no subkey, no named value and no default value.
!macro typoseDeleteIfEmpty KEY
  Push $R0
  Push $R1
  EnumRegKey $R0 HKCU "${KEY}" 0
  EnumRegValue $R1 HKCU "${KEY}" 0
  StrCpy $R0 "$R0$R1"
  ClearErrors
  ReadRegStr $R1 HKCU "${KEY}" "" ; sets the error flag when there's no default value
  ${If} $R0 == ""
  ${AndIf} ${Errors}
    DeleteRegKey HKCU "${KEY}"
  ${EndIf}
  Pop $R1
  Pop $R0
!macroend

!macro customInstall
  WriteRegStr HKCU "Software\Classes\${TYPOSE_PROGID}\DefaultIcon" "" "$appExe,0"
  WriteRegStr HKCU "Software\Classes\${TYPOSE_PROGID}\shell\open\command" "" '"$appExe" "%1"'
  !insertmacro typoseTypes typoseOpenWith
  System::Call 'shell32::SHChangeNotify(i 0x08000000, i 0, p 0, p 0)' ; SHCNE_ASSOCCHANGED
  ; Before this macro, electron-builder's install copies the installer to $LOCALAPPDATA\${APP_INSTALLER_STORE_FILE}
  ; (typose-updater\installer.exe) for its auto-updater, and no option turns that off
  ; (templates/nsis/include/installer.nsh, installApplicationFiles). Typose has no updater, so the copy goes, and its
  ; folder too if that leaves it empty. An earlier version's copy goes with it: this install has just written over it.
  Push $R0
  Delete "$LOCALAPPDATA\${APP_INSTALLER_STORE_FILE}"
  ${GetParent} "$LOCALAPPDATA\${APP_INSTALLER_STORE_FILE}" $R0
  RMDir $R0 ; not /r: only an empty folder
  Pop $R0
!macroend

; Also runs, from the old version, when a newer one installs over it; the new installer then registers again. No
; SHChangeNotify here: it runs before the app's files are removed, and electron-builder's uninstaller sends
; SHCNE_ASSOCCHANGED itself once they are (templates/nsis/uninstaller.nsh, "refresh the desktop").
!macro customUnInstall
  !insertmacro typoseTypes typoseNoOpenWith
  DeleteRegKey HKCU "Software\Classes\${TYPOSE_PROGID}"
!macroend

; electron-builder's uninstaller deletes the install directory once (templates/nsis/uninstaller.nsh, RMDir /r $INSTDIR,
; with no retry), so a file something still holds at that moment, a Typose.exe whose process is still exiting or a
; scanner's handle, stays for good (issue 115). While the directory is there, this deletes it again every 500 ms, for
; up to 10 s, then leaves what's left. It deletes only what the template's own RMDir /r $INSTDIR does.
; The hook: the template inserts unregisterFileAssociations after that delete and the shortcuts', before it deletes
; the uninstall entry, in a silent uninstall and in the old version's uninstaller a newer installer runs (there the
; template has moved every file out first, and fails the uninstall if one won't move, which the installer runs again).
; customUnInstallSection would never run: the one-click uninstaller's section ends in Quit. electron-builder defines
; unregisterFileAssociations itself only for build.fileAssociations, which Typose doesn't use (see the top of this
; file); adding them would fail the build on the macro defined twice.
!macro unregisterFileAssociations
  Push $R0
  ${For} $R0 1 20
    ${IfNot} ${FileExists} "$INSTDIR\*.*"
      ${Break}
    ${EndIf}
    Sleep 500
    RMDir /r $INSTDIR
  ${Next}
  Pop $R0
!macroend
