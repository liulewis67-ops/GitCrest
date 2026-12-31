; GitCrest Native Desktop (NSH + GPUI) Windows NSIS Installer
; Preserves com.lewis.gitcrest registry keys and %APPDATA%\GitCrest\gitcrest.sqlite
; when upgrading from Electron v0.1.13 to NSH v0.2.0+.

Unicode True
SetCompressor /SOLID lzma
SetCompressorDictSize 32

!include "MUI2.nsh"
!include "LogicLib.nsh"
!include "FileFunc.nsh"
!include "..\..\build\installer.nsh"

!ifndef PRODUCT_VERSION
  !define PRODUCT_VERSION "0.2.4"
!endif
!ifndef SOURCE_DIR
  !define SOURCE_DIR "..\..\dist\win-unpacked"
!endif
!ifndef OUT_FILE
  !define OUT_FILE "..\..\dist\GitCrest-Setup-${PRODUCT_VERSION}.exe"
!endif
!ifndef ICON_FILE
  !define ICON_FILE "..\..\build\icon.ico"
!endif

!define PRODUCT_NAME "GitCrest"
!define PRODUCT_APP_ID "com.lewis.gitcrest"
!define PRODUCT_PUBLISHER "GitCrest"
!define PRODUCT_WEB_SITE "https://liulewis67-ops.github.io/GitCrest/"
!define UNINST_REG_KEY "Software\Microsoft\Windows\CurrentVersion\Uninstall\${PRODUCT_APP_ID}"
!define LEGACY_ELECTRON_UNINST_KEY "Software\Microsoft\Windows\CurrentVersion\Uninstall\com.lewis.gitcrest"

Name "${PRODUCT_NAME} ${PRODUCT_VERSION}"
OutFile "${OUT_FILE}"
InstallDir "$LOCALAPPDATA\Programs\${PRODUCT_NAME}"
InstallDirRegKey HKCU "${UNINST_REG_KEY}" "InstallLocation"
RequestExecutionLevel user
ShowInstDetails show
ShowUnInstDetails show

!define MUI_ABORTWARNING
!if /FileExists "${ICON_FILE}"
  !define MUI_ICON "${ICON_FILE}"
  !define MUI_UNICON "${ICON_FILE}"
!endif

!define MUI_PAGE_CUSTOMFUNCTION_PRE SkipDirectoryForExistingInstall
!insertmacro MUI_PAGE_DIRECTORY
!insertmacro MUI_PAGE_INSTFILES
!define MUI_FINISHPAGE_RUN "$INSTDIR\GitCrest.exe"
!insertmacro MUI_PAGE_FINISH

!insertmacro MUI_UNPAGE_CONFIRM
!insertmacro MUI_UNPAGE_INSTFILES

!insertmacro MUI_LANGUAGE "English"
!insertmacro MUI_LANGUAGE "SimpChinese"

Var LegacyElectronUninstKey
Var ShouldRelaunchAfterInstall
Var UpdateStage

Function .onInit
  ; Native in-app updates only extract into a private staging directory.
  ; Never run the normal installer (taskkill, shortcuts or registry) on this path.
  ReadEnvStr $UpdateStage "GITCREST_UPDATE_STAGE"
  ${GetParameters} $R0
  ClearErrors
  ${GetOptions} $R0 "--gitcrest-stage" $R1
  ${IfNot} ${Errors}
    ${If} $UpdateStage == ""
      Abort
    ${EndIf}
    SetSilent silent
    StrCpy $INSTDIR $UpdateStage
    Return
  ${ElseIf} $UpdateStage != ""
    Abort
  ${EndIf}

  StrCpy $LegacyElectronUninstKey ""
  StrCpy $ShouldRelaunchAfterInstall "0"

  ; Handle electron-updater auto-update flags (--updated / --force-run)
  ${GetParameters} $R0
  ClearErrors
  ${GetOptions} $R0 "--updated" $R1
  ${IfNot} ${Errors}
    StrCpy $ShouldRelaunchAfterInstall "1"
  ${EndIf}
  ClearErrors
  ${GetOptions} $R0 "--force-run" $R1
  ${IfNot} ${Errors}
    StrCpy $ShouldRelaunchAfterInstall "1"
  ${EndIf}

  ; Detect existing install location: first check our canonical key, then scan HKCU Uninstall\*
  ; to locate electron-builder v26 UUIDv5 uninstall keys for GitCrest v0.1.13 in-place upgrades.
  ReadRegStr $0 HKCU "${UNINST_REG_KEY}" "InstallLocation"
  ${If} $0 == ""
    StrCpy $1 0
    ${Do}
      EnumRegKey $2 HKCU "Software\Microsoft\Windows\CurrentVersion\Uninstall" $1
      ${If} $2 == ""
        ${ExitDo}
      ${EndIf}
      ReadRegStr $3 HKCU "Software\Microsoft\Windows\CurrentVersion\Uninstall\$2" "DisplayName"
      ${If} $3 == "${PRODUCT_NAME}"
        ReadRegStr $4 HKCU "Software\Microsoft\Windows\CurrentVersion\Uninstall\$2" "InstallLocation"
        ${If} $4 != ""
          StrCpy $INSTDIR $4
          StrCpy $LegacyElectronUninstKey "Software\Microsoft\Windows\CurrentVersion\Uninstall\$2"
          ${ExitDo}
        ${EndIf}
      ${EndIf}
      IntOp $1 $1 + 1
    ${Loop}
  ${EndIf}
FunctionEnd

Function SkipDirectoryForExistingInstall
  ReadRegStr $0 HKCU "${UNINST_REG_KEY}" "InstallLocation"
  ${If} $0 != ""
  ${OrIf} $LegacyElectronUninstKey != ""
    Abort
  ${EndIf}
FunctionEnd

Section "Install"
  SetShellVarContext current
  SetOutPath "$INSTDIR"
  ${If} $UpdateStage != ""
    Goto extract
  ${EndIf}

  ; Gracefully terminate running GitCrest / legacy gitcrest-core sidecar before replacing files.
  nsExec::ExecToStack 'taskkill /F /IM GitCrest.exe /T'
  Pop $0
  Pop $1
  nsExec::ExecToStack 'taskkill /F /IM gitcrest-core.exe /T'
  Pop $0
  Pop $1
  Sleep 400

  ; Clean up legacy Electron v0.1.13 runtime files if upgrading in place.
  ; User data under %APPDATA%\GitCrest\gitcrest.sqlite is strictly preserved.
  !insertmacro customCleanupLegacyElectronInstall

  extract:
  File "${SOURCE_DIR}\GitCrest.exe"
  ${If} $UpdateStage != ""
    Return
  ${EndIf}

  ; Remove legacy electron-builder UUIDv5 uninstall entry to prevent duplicate Apps & Features entries.
  ${If} $LegacyElectronUninstKey != ""
  ${AndIf} $LegacyElectronUninstKey != "${UNINST_REG_KEY}"
    DeleteRegKey HKCU "$LegacyElectronUninstKey"
  ${EndIf}

  ; Write uninstaller and Add/Remove Programs metadata
  WriteUninstaller "$INSTDIR\Uninstall GitCrest.exe"
  WriteRegStr HKCU "${UNINST_REG_KEY}" "DisplayName" "${PRODUCT_NAME}"
  WriteRegStr HKCU "${UNINST_REG_KEY}" "DisplayVersion" "${PRODUCT_VERSION}"
  WriteRegStr HKCU "${UNINST_REG_KEY}" "Publisher" "${PRODUCT_PUBLISHER}"
  WriteRegStr HKCU "${UNINST_REG_KEY}" "URLInfoAbout" "${PRODUCT_WEB_SITE}"
  WriteRegStr HKCU "${UNINST_REG_KEY}" "InstallLocation" "$INSTDIR"
  WriteRegStr HKCU "${UNINST_REG_KEY}" "DisplayIcon" "$INSTDIR\GitCrest.exe,0"
  WriteRegStr HKCU "${UNINST_REG_KEY}" "UninstallString" '"$INSTDIR\Uninstall GitCrest.exe"'
  WriteRegStr HKCU "${UNINST_REG_KEY}" "QuietUninstallString" '"$INSTDIR\Uninstall GitCrest.exe" /S'
  WriteRegDWORD HKCU "${UNINST_REG_KEY}" "NoModify" 1
  WriteRegDWORD HKCU "${UNINST_REG_KEY}" "NoRepair" 1

  ${GetSize} "$INSTDIR" "/S=0K" $0 $1 $2
  IntFmt $0 "0x%08X" $0
  WriteRegDWORD HKCU "${UNINST_REG_KEY}" "EstimatedSize" "$0"

  ; Shortcuts
  CreateDirectory "$SMPROGRAMS\${PRODUCT_NAME}"
  CreateShortCut "$SMPROGRAMS\${PRODUCT_NAME}\${PRODUCT_NAME}.lnk" "$INSTDIR\GitCrest.exe"
  CreateShortCut "$DESKTOP\${PRODUCT_NAME}.lnk" "$INSTDIR\GitCrest.exe"

  ; Support silent auto-update relaunch (e.g. v0.1.13 electron-updater --updated / --force-run).
  ${If} $ShouldRelaunchAfterInstall == "1"
    Exec '"$INSTDIR\GitCrest.exe"'
  ${EndIf}
SectionEnd

Section "Uninstall"
  SetShellVarContext current
  Delete "$SMPROGRAMS\${PRODUCT_NAME}\${PRODUCT_NAME}.lnk"
  RMDir "$SMPROGRAMS\${PRODUCT_NAME}"
  Delete "$DESKTOP\${PRODUCT_NAME}.lnk"

  Delete "$INSTDIR\GitCrest.exe"
  Delete "$INSTDIR\GitCrest.exe.previous"
  Delete "$INSTDIR\Uninstall GitCrest.exe"
  RMDir "$INSTDIR"

  DeleteRegKey HKCU "${UNINST_REG_KEY}"
SectionEnd
