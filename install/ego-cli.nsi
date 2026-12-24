Unicode True
!include "MUI2.nsh"

!define APP_NAME "ego CLI"
!define APP_VERSION "0.1.0"

Name "${APP_NAME} ${APP_VERSION}"
OutFile "..\release\ego-cli-setup-${APP_VERSION}.exe"
InstallDir "$LOCALAPPDATA\Programs\ego\bin"
InstallDirRegKey HKCU "Software\ego\cli" "InstallDir"
RequestExecutionLevel user
SetCompressor /SOLID lzma

!define MUI_ICON "..\desktop\build\icon.ico"
!define MUI_UNICON "..\desktop\build\icon.ico"
!define MUI_ABORTWARNING
!insertmacro MUI_PAGE_WELCOME
!insertmacro MUI_PAGE_DIRECTORY
!insertmacro MUI_PAGE_INSTFILES
!insertmacro MUI_PAGE_FINISH
!insertmacro MUI_UNPAGE_CONFIRM
!insertmacro MUI_UNPAGE_INSTFILES
!insertmacro MUI_LANGUAGE "SimpChinese"
!insertmacro MUI_LANGUAGE "English"

Section "ego CLI (required)" SecMain
  SectionIn RO
  SetOutPath "$INSTDIR"
  File "..\dist\ego.exe"
  File "path-helper.ps1"

  nsExec::ExecToLog '"$SYSDIR\WindowsPowerShell\v1.0\powershell.exe" -NoProfile -ExecutionPolicy Bypass -File "$INSTDIR\path-helper.ps1" add "$INSTDIR"'
  Pop $0

  WriteUninstaller "$INSTDIR\uninstall.exe"

  WriteRegStr HKCU "Software\ego\cli" "InstallDir" "$INSTDIR"
  WriteRegStr HKCU "Software\Microsoft\Windows\CurrentVersion\Uninstall\ego-cli" "DisplayName" "ego CLI"
  WriteRegStr HKCU "Software\Microsoft\Windows\CurrentVersion\Uninstall\ego-cli" "DisplayVersion" "${APP_VERSION}"
  WriteRegStr HKCU "Software\Microsoft\Windows\CurrentVersion\Uninstall\ego-cli" "Publisher" "ego"
  WriteRegStr HKCU "Software\Microsoft\Windows\CurrentVersion\Uninstall\ego-cli" "InstallLocation" "$INSTDIR"
  WriteRegStr HKCU "Software\Microsoft\Windows\CurrentVersion\Uninstall\ego-cli" "UninstallString" '"$INSTDIR\uninstall.exe"'
  WriteRegStr HKCU "Software\Microsoft\Windows\CurrentVersion\Uninstall\ego-cli" "DisplayIcon" "$INSTDIR\ego.exe"
  WriteRegDWORD HKCU "Software\Microsoft\Windows\CurrentVersion\Uninstall\ego-cli" "NoModify" 1
  WriteRegDWORD HKCU "Software\Microsoft\Windows\CurrentVersion\Uninstall\ego-cli" "NoRepair" 1
SectionEnd

Section "Uninstall"
  nsExec::ExecToLog '"$SYSDIR\WindowsPowerShell\v1.0\powershell.exe" -NoProfile -ExecutionPolicy Bypass -File "$INSTDIR\path-helper.ps1" remove "$INSTDIR"'
  Pop $0
  Delete "$INSTDIR\ego.exe"
  Delete "$INSTDIR\path-helper.ps1"
  Delete "$INSTDIR\uninstall.exe"
  RMDir "$INSTDIR"
  RMDir "$LOCALAPPDATA\Programs\ego"
  DeleteRegKey HKCU "Software\Microsoft\Windows\CurrentVersion\Uninstall\ego-cli"
  DeleteRegKey HKCU "Software\ego\cli"
SectionEnd
