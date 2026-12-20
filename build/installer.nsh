!include LogicLib.nsh
!include nsDialogs.nsh

; Wait for this install's StepForge to close. electron-builder's own check uses
; PowerShell, which security software reports, or else closes every
; StepForge.exe by name. That would include a running portable copy, which
; loses its guides. Windows refuses to open a running .exe for writing
; (ERROR_SHARING_VIOLATION, 32), so no process needs to be listed or closed.
!macro customCheckAppRunning
  StrCpy $R1 0
  ${Do}
    System::Call 'kernel32::CreateFile(t "$INSTDIR\${APP_EXECUTABLE_FILENAME}", i 0x40000000, i 7, p 0, i 3, i 0, p 0) p .r0 ?e'
    Pop $R0
    ${If} $0 != -1
      System::Call 'kernel32::CloseHandle(p r0)'
      ${ExitDo}
    ${EndIf}
    ${If} $R0 != 32
      ${ExitDo}
    ${EndIf}
    IntOp $R1 $R1 + 1
    ${If} $R1 < 20
      Sleep 500
    ${ElseIf} ${Cmd} `MessageBox MB_RETRYCANCEL|MB_ICONEXCLAMATION "$(appCannotBeClosed)" /SD IDCANCEL IDCANCEL`
      SetErrorLevel 2
      Quit
    ${EndIf}
  ${Loop}
!macroend

!ifndef BUILD_UNINSTALLER
  Var StepForgeDesktopShortcutCheckbox
  Var StepForgeDesktopShortcutState

  ; Assisted installer page for the desktop shortcut choice.
  !macro customInit
    StrCpy $StepForgeDesktopShortcutState "true"
    ${If} ${isNoDesktopShortcut}
      StrCpy $StepForgeDesktopShortcutState "false"
    ${EndIf}
  !macroend

  !macro customHeader
    Function StepForgeDesktopShortcutPagePre
      !insertmacro MUI_PAGE_FUNCTION_CUSTOM PRE
      !insertmacro MUI_HEADER_TEXT "Desktop Icon" "Choose whether StepForge creates a desktop icon."

      nsDialogs::Create 1018
      Pop $0
      ${If} $0 == error
        Abort
      ${EndIf}

      ${NSD_CreateLabel} 0u 0u 280u 24u "StepForge can create a desktop icon for quick access from the desktop."
      Pop $0

      ${NSD_CreateCheckbox} 0u 34u 280u 12u "Create a desktop icon"
      Pop $StepForgeDesktopShortcutCheckbox

      StrCpy $StepForgeDesktopShortcutState "true"
      ${If} ${isNoDesktopShortcut}
        StrCpy $StepForgeDesktopShortcutState "false"
        EnableWindow $StepForgeDesktopShortcutCheckbox 0
      ${Else}
        ReadRegStr $0 SHELL_CONTEXT "${INSTALL_REGISTRY_KEY}" CreateDesktopShortcut
        ${If} $0 == "false"
          StrCpy $StepForgeDesktopShortcutState "false"
        ${Else}
          ReadRegStr $1 SHELL_CONTEXT "${INSTALL_REGISTRY_KEY}" ShortcutName
          ${If} $1 == ""
            StrCpy $1 "${SHORTCUT_NAME}"
          ${EndIf}

          ${If} ${FileExists} "$DESKTOP\$1.lnk"
            StrCpy $StepForgeDesktopShortcutState "true"
          ${ElseIf} ${FileExists} "$INSTDIR\${APP_EXECUTABLE_FILENAME}"
            StrCpy $StepForgeDesktopShortcutState "false"
          ${EndIf}
        ${EndIf}
      ${EndIf}

      ${If} $StepForgeDesktopShortcutState == "false"
        SendMessage $StepForgeDesktopShortcutCheckbox ${BM_SETCHECK} ${BST_UNCHECKED} 0
      ${Else}
        SendMessage $StepForgeDesktopShortcutCheckbox ${BM_SETCHECK} ${BST_CHECKED} 0
      ${EndIf}

      !insertmacro MUI_PAGE_FUNCTION_CUSTOM SHOW
      nsDialogs::Show
    FunctionEnd

    Function StepForgeDesktopShortcutPageLeave
      !insertmacro MUI_PAGE_FUNCTION_CUSTOM LEAVE

      SendMessage $StepForgeDesktopShortcutCheckbox ${BM_GETCHECK} 0 0 $StepForgeDesktopShortcutState
      ${If} $StepForgeDesktopShortcutState == ${BST_UNCHECKED}
        StrCpy $StepForgeDesktopShortcutState "false"
      ${Else}
        StrCpy $StepForgeDesktopShortcutState "true"
      ${EndIf}
    FunctionEnd
  !macroend

  !macro customPageAfterChangeDir
    !insertmacro MUI_PAGE_INIT
    PageEx custom
      PageCallbacks StepForgeDesktopShortcutPagePre StepForgeDesktopShortcutPageLeave
      Caption " "
    PageExEnd
  !macroend

  !macro customInstall
    ; Reconcile the desktop shortcut after the default installer logic runs.
    ${If} ${isNoDesktopShortcut}
      StrCpy $StepForgeDesktopShortcutState "false"
    ${EndIf}

    WriteRegStr SHELL_CONTEXT "${INSTALL_REGISTRY_KEY}" CreateDesktopShortcut "$StepForgeDesktopShortcutState"

    ${If} $StepForgeDesktopShortcutState == "false"
      Delete "$newDesktopLink"
      Delete "$oldDesktopLink"
    ${Else}
      ${IfNot} ${FileExists} "$newDesktopLink"
        ${If} ${FileExists} "$oldDesktopLink"
          Rename "$oldDesktopLink" "$newDesktopLink"
        ${Else}
          CreateShortCut "$newDesktopLink" "$appExe" "" "$appExe" 0 "" "" "${APP_DESCRIPTION}"
        ${EndIf}
        ClearErrors
        WinShell::SetLnkAUMI "$newDesktopLink" "${APP_ID}"
      ${EndIf}
    ${EndIf}

    System::Call 'shell32::SHChangeNotify(i 0x08000000, i 0, i 0, i 0)'
  !macroend
!endif

!ifdef BUILD_UNINSTALLER
  ; Uninstalling from Apps & Features unregisters StepForge from Chocolatey, so
  ; "choco upgrade" does not bring it back. Not for upgrades (--updated), silent
  ; uninstalls, or when Chocolatey itself is uninstalling the package. It runs
  ; only if Chocolatey has StepForge registered, found through the machine-wide
  ; ChocolateyInstall variable that only administrators can set, so there is
  ; no UAC prompt for everyone else. choco.exe is started directly, without
  ; PowerShell. The skipped scripts would start this uninstaller again.
  !macro customUnInstall
    StrCpy $0 "true"
    ${If} ${Silent}
    ${OrIf} ${isUpdated}
      StrCpy $0 "false"
    ${EndIf}
    ReadEnvStr $1 ChocolateyPackageName
    ${If} $1 != ""
      StrCpy $0 "false"
    ${EndIf}
    ReadEnvStr $1 ChocolateyPackageFolder
    ${If} $1 != ""
      StrCpy $0 "false"
    ${EndIf}
    ReadEnvStr $1 ChocolateyPackageVersion
    ${If} $1 != ""
      StrCpy $0 "false"
    ${EndIf}

    ReadRegStr $1 HKLM "SYSTEM\CurrentControlSet\Control\Session Manager\Environment" ChocolateyInstall
    ${If} $0 == "true"
    ${AndIf} $1 != ""
    ${AndIf} ${FileExists} "$1\lib\stepforge\stepforge.nuspec"
      DetailPrint "Removing StepForge from Chocolatey..."
      ClearErrors
      ExecShellWait "runas" "$1\bin\choco.exe" "uninstall stepforge -y --skip-automation-scripts --skip-autouninstaller" SW_SHOWNORMAL
      ClearErrors
      ${If} ${FileExists} "$1\lib\stepforge\stepforge.nuspec"
        DetailPrint "StepForge is still registered with Chocolatey. To remove it, run: choco uninstall stepforge --skip-automation-scripts"
      ${EndIf}
    ${EndIf}
  !macroend
!endif
