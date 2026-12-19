!ifndef RDTS_HOOKS_DIR
  !define RDTS_HOOKS_DIR "${__FILEDIR__}"
!endif

!macro NSIS_HOOK_POSTINSTALL
  File /oname=$INSTDIR\uninstall-companions.ps1 "${RDTS_HOOKS_DIR}\uninstall-companions.ps1"
!macroend

!macro NSIS_HOOK_PREUNINSTALL
  IfSilent rdts_skip_companions
  IfFileExists "$INSTDIR\uninstall-companions.ps1" 0 rdts_skip_companions
  ExecWait '"$SYSDIR\WindowsPowerShell\v1.0\powershell.exe" -NoProfile -ExecutionPolicy Bypass -WindowStyle Hidden -File "$INSTDIR\uninstall-companions.ps1" -CmdLine "$CMDLINE"'
  rdts_skip_companions:
  Delete "$INSTDIR\uninstall-companions.ps1"
!macroend
