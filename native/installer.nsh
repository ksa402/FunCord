; Up to 3.2 the program was called "Shoof 2". The new one takes its place; settings are kept and carried over.
!macro NSIS_HOOK_POSTINSTALL
  ReadRegStr $R8 HKCU "Software\Microsoft\Windows\CurrentVersion\Uninstall\Shoof 2" "UninstallString"
  ${If} $R8 != ""
    ExecWait '$R8 /S'
  ${EndIf}
!macroend
