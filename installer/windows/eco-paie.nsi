; Built by build.sh. One installer with everything inside: no internet needed.
Unicode true
!include MUI2.nsh
!include LogicLib.nsh
!include WinVer.nsh
!include x64.nsh
Name "ECO Paie"
OutFile "${OUT}"
InstallDir "$PROGRAMFILES64\ECO Paie"
InstallDirRegKey HKLM "Software\ECO Paie" "Dossier"
RequestExecutionLevel admin
SetCompressor /SOLID lzma
BrandingText "ECO Paie ${VERSION}"
VIProductVersion "${VERSION}.0"
VIAddVersionKey ProductName "ECO Paie"
VIAddVersionKey FileDescription "Installation d’ECO Paie"
VIAddVersionKey FileVersion "${VERSION}"
VIAddVersionKey ProductVersion "${VERSION}"
VIAddVersionKey LegalCopyright ""
!define KEY "Software\Microsoft\Windows\CurrentVersion\Uninstall\ECO Paie"
!define MUI_ICON "${STAGE}\ECO-Paie.ico"
!define MUI_UNICON "${STAGE}\ECO-Paie.ico"
!define MUI_WELCOMEPAGE_TEXT "Ce programme installe ECO Paie sur cet ordinateur, ou le met à jour.$\r$\n$\r$\nLors d’une mise à jour, les données sont gardées et une sauvegarde est faite avant tout changement de la base."
!define MUI_FINISHPAGE_TEXT "ECO Paie est prêt. Ouvrez-le avec l’icône du Bureau."
!define MUI_FINISHPAGE_RUN
!define MUI_FINISHPAGE_RUN_TEXT "Ouvrir ECO Paie"
!define MUI_FINISHPAGE_RUN_FUNCTION OpenApp
!define MUI_UNCONFIRMPAGE_TEXT_TOP "Le programme sera retiré. Les données et les sauvegardes resteront sur cet ordinateur."
!insertmacro MUI_PAGE_WELCOME
!insertmacro MUI_PAGE_INSTFILES
!insertmacro MUI_PAGE_FINISH
!insertmacro MUI_UNPAGE_CONFIRM
!insertmacro MUI_UNPAGE_INSTFILES
!insertmacro MUI_LANGUAGE "French"
ShowInstDetails show
ShowUninstDetails show

Function OpenApp
  ; Explorer opens it as the normal user, not as administrator.
  Exec '"$WINDIR\explorer.exe" "$INSTDIR\ECO Paie.url"'
FunctionEnd

!macro Fail text
  DetailPrint "${text}"
  SetErrorLevel 2
  MessageBox MB_ICONSTOP|MB_OK "${text}" /SD IDOK
  Abort
!macroend

; Renaming fails while a file is in use: nothing is deleted from a program that still runs.
!macro Remove dir
  RMDir /r "$INSTDIR\${dir}-ancien"
  ${If} ${FileExists} "$INSTDIR\${dir}\*.*"
    ClearErrors
    Rename "$INSTDIR\${dir}" "$INSTDIR\${dir}-ancien"
    ${If} ${Errors}
      !insertmacro Fail "Des fichiers d’ECO Paie sont encore utilisés. Redémarrez l’ordinateur, puis recommencez."
    ${EndIf}
    RMDir /r "$INSTDIR\${dir}-ancien"
  ${EndIf}
!macroend

Function .onInit
  ${IfNot} ${AtLeastWin10}
    !insertmacro Fail "ECO Paie demande Windows 10 ou plus récent."
  ${EndIf}
  ${IfNot} ${RunningX64}
    !insertmacro Fail "ECO Paie demande un Windows 64 bits."
  ${EndIf}
  SetShellVarContext all
  SetRegView 64
FunctionEnd
Function un.onInit
  SetShellVarContext all
  SetRegView 64
FunctionEnd

Section
  ${If} ${FileExists} "$INSTDIR\app\setup.mjs"
    DetailPrint "Arrêt de la version actuelle"
    nsExec::ExecToLog /OEM '"$INSTDIR\node\node.exe" "$INSTDIR\app\setup.mjs" stop'
    Pop $0
    ${If} $0 != 0
      !insertmacro Fail "La version actuelle ne s’arrête pas. Redémarrez l’ordinateur, puis relancez l’installation."
    ${EndIf}
    !insertmacro Remove pgsql
    !insertmacro Remove node
    !insertmacro Remove app
  ${EndIf}
  SetOutPath "$INSTDIR"
  File /r "${STAGE}/*"
  WriteUninstaller "$INSTDIR\Desinstaller.exe"
  WriteRegStr HKLM "Software\ECO Paie" "Dossier" "$INSTDIR"
  WriteRegStr HKLM "${KEY}" "DisplayName" "ECO Paie"
  WriteRegStr HKLM "${KEY}" "DisplayVersion" "${VERSION}"
  WriteRegStr HKLM "${KEY}" "DisplayIcon" "$INSTDIR\ECO-Paie.ico"
  WriteRegStr HKLM "${KEY}" "UninstallString" '"$INSTDIR\Desinstaller.exe"'
  WriteRegStr HKLM "${KEY}" "QuietUninstallString" '"$INSTDIR\Desinstaller.exe" /S'
  WriteRegDWORD HKLM "${KEY}" "NoModify" 1
  WriteRegDWORD HKLM "${KEY}" "NoRepair" 1

  DetailPrint "Composants Microsoft"
  File "/oname=$PLUGINSDIR\vc.exe" "${VCREDIST}"
  ExecWait '"$PLUGINSDIR\vc.exe" /install /quiet /norestart' $0
  ; 0 done, 1638 newer already there, 3010 done but a restart is advised
  ${If} $0 != 0
  ${AndIf} $0 != 1638
  ${AndIf} $0 != 3010
    !insertmacro Fail "Les composants Microsoft ne s’installent pas (code $0). Installez les mises à jour de Windows, puis relancez l’installation."
  ${EndIf}

  nsExec::ExecToLog /OEM '"$INSTDIR\node\node.exe" "$INSTDIR\app\setup.mjs" install'
  Pop $0
  ${If} $0 != 0
    !insertmacro Fail "L’installation n’est pas terminée. Le message ci-dessus dans la liste explique pourquoi. Les données existantes sont gardées."
  ${EndIf}
  FileOpen $1 "$INSTDIR\port.txt" r
  FileRead $1 $2
  FileClose $1
  WriteINIStr "$INSTDIR\ECO Paie.url" "InternetShortcut" "URL" "http://127.0.0.1:$2/"
  WriteINIStr "$INSTDIR\ECO Paie.url" "InternetShortcut" "IconFile" "$INSTDIR\ECO-Paie.ico"
  WriteINIStr "$INSTDIR\ECO Paie.url" "InternetShortcut" "IconIndex" "0"
  CopyFiles /SILENT "$INSTDIR\ECO Paie.url" "$DESKTOP\ECO Paie.url"
  CopyFiles /SILENT "$INSTDIR\ECO Paie.url" "$SMPROGRAMS\ECO Paie.url"
SectionEnd

Section Uninstall
  nsExec::ExecToLog /OEM '"$INSTDIR\node\node.exe" "$INSTDIR\app\setup.mjs" uninstall'
  Pop $0
  ${If} $0 != 0
    !insertmacro Fail "ECO Paie ne s’arrête pas. Redémarrez l’ordinateur, puis recommencez."
  ${EndIf}
  Delete "$DESKTOP\ECO Paie.url"
  Delete "$SMPROGRAMS\ECO Paie.url"
  !insertmacro Remove pgsql
  !insertmacro Remove node
  !insertmacro Remove app
  RMDir /r "$INSTDIR\licences"
  Delete "$INSTDIR\ECO-Paie.ico"
  Delete "$INSTDIR\ECO Paie.url"
  Delete "$INSTDIR\eco-paie.cmd"
  Delete "$INSTDIR\port.txt"
  Delete "$INSTDIR\Desinstaller.exe"
  RMDir "$INSTDIR"
  DeleteRegKey HKLM "${KEY}"
  DeleteRegKey HKLM "Software\ECO Paie"
SectionEnd
