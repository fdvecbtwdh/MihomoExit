!include "LogicLib.nsh"

Var /GLOBAL customCheckSelfPid
Var /GLOBAL customCheckRetry

# 只匹配 MihomoExit 自己安装目录（$INSTDIR）下的进程：主程序 MihomoExit.exe、
# resources\sidecar\mihomo*.exe 内核、resources\files\TrafficMonitor\TrafficMonitor.exe。
# 不要按映像名全局匹配：上游（0f561175）按映像名查找 MihomoExit.exe / mihomo*.exe /
# TrafficMonitor.exe 并 taskkill，只要本机同时跑着原版 Clash Party 的 mihomo 内核（同名且会被
# 重启），安装器就会误判“MihomoExit 正在运行”（静默安装退出码 2、交互安装弹窗后中止），
# 还会把 Clash Party 的内核一起杀掉。
# 细节：
# - 路径通过环境变量传给 PowerShell，避免 $INSTDIR 里的引号/反斜杠破坏脚本；
# - @(...) 包住结果：Windows PowerShell 5.1 下单个对象的 .Count 为空，直接 .Count -gt 0 会漏判；
# - -NoProfile -NonInteractive：防止用户 PowerShell 配置里的交互命令卡住安装器；
# - 排除安装器/卸载器自身 PID；PowerShell 不可用或超时则只按 MihomoExit.exe 映像名兜底。
!macro CUSTOM_SET_PROCESS_FILTER_ENV
  System::Call 'kernel32::SetEnvironmentVariable(t "MIHOMOEXIT_INSTALL_DIR", t "$INSTDIR") i'
  System::Call 'kernel32::SetEnvironmentVariable(t "MIHOMOEXIT_SELF_PID", t "$customCheckSelfPid") i'
!macroend

!macro CUSTOM_FIND_APP_PROCESSES _RETURN
  !insertmacro CUSTOM_SET_PROCESS_FILTER_ENV
  nsExec::Exec /TIMEOUT=30000 `"$PowerShellPath" -NoProfile -NonInteractive -C "$$d = $$env:MIHOMOEXIT_INSTALL_DIR.TrimEnd('\') + '\'; if (@(Get-CimInstance -ClassName Win32_Process | ? {$$_.Path -and $$_.ProcessId -ne [int]$$env:MIHOMOEXIT_SELF_PID -and $$_.Path.StartsWith($$d, 'CurrentCultureIgnoreCase')}).Count -gt 0) { exit 0 } else { exit 1 }"`
  Pop ${_RETURN}
  ${If} ${_RETURN} != 0
  ${AndIf} ${_RETURN} != 1
    # 查询失败（PowerShell 不可用/超时）：只按唯一的 MihomoExit.exe 映像名兜底
    nsExec::Exec `"$CmdPath" /C tasklist /FI "IMAGENAME eq ${APP_EXECUTABLE_FILENAME}" /FO CSV /NH | "$SYSDIR\findstr.exe" /B /I /C:"\"${APP_EXECUTABLE_FILENAME}\""`
    Pop ${_RETURN}
  ${EndIf}
!macroend

# 正常关闭：taskkill 不带 /F，发 WM_CLOSE 让应用自己收尾并停掉内核
!macro CUSTOM_CLOSE_APP_PROCESSES
  !insertmacro CUSTOM_SET_PROCESS_FILTER_ENV
  nsExec::Exec /TIMEOUT=30000 `"$PowerShellPath" -NoProfile -NonInteractive -C "$$d = $$env:MIHOMOEXIT_INSTALL_DIR.TrimEnd('\') + '\'; Get-CimInstance -ClassName Win32_Process | ? {$$_.Path -and $$_.ProcessId -ne [int]$$env:MIHOMOEXIT_SELF_PID -and $$_.Path.StartsWith($$d, 'CurrentCultureIgnoreCase')} | % { & ($$env:SystemRoot + '\System32\taskkill.exe') /PID $$_.ProcessId 2>$$null }"`
  Pop $R0
!macroend

# 强制结束：只结束 $INSTDIR 下的进程，绝不按映像名全局结束 mihomo*.exe
!macro CUSTOM_KILL_APP_PROCESSES
  !insertmacro CUSTOM_SET_PROCESS_FILTER_ENV
  nsExec::Exec /TIMEOUT=30000 `"$PowerShellPath" -NoProfile -NonInteractive -C "$$d = $$env:MIHOMOEXIT_INSTALL_DIR.TrimEnd('\') + '\'; Get-CimInstance -ClassName Win32_Process | ? {$$_.Path -and $$_.ProcessId -ne [int]$$env:MIHOMOEXIT_SELF_PID -and $$_.Path.StartsWith($$d, 'CurrentCultureIgnoreCase')} | % { Stop-Process -Id $$_.ProcessId -Force -ErrorAction SilentlyContinue }"`
  Pop $R0
!macroend

!macro customCheckAppRunning
  Push $R0
  Push $R1
  System::Call 'kernel32::GetCurrentProcessId() i.s'
  Pop $customCheckSelfPid
  StrCpy $customCheckRetry 0

  !insertmacro CUSTOM_FIND_APP_PROCESSES $R0
  ${If} $R0 != 0
    Goto customCheckExit
  ${EndIf}

  ${If} ${isUpdated}
    # 自动更新：应用已在退出，先等它自己关掉（最多约 6 秒）
    StrCpy $R1 0
    ${Do}
      Sleep 500
      !insertmacro CUSTOM_FIND_APP_PROCESSES $R0
      ${If} $R0 != 0
        ${ExitDo}
      ${EndIf}
      IntOp $R1 $R1 + 1
    ${LoopUntil} $R1 >= 12
    ${If} $R0 != 0
      Goto customCheckHitDone
    ${EndIf}
  ${Else}
    MessageBox MB_OKCANCEL|MB_ICONEXCLAMATION "$(appRunning)" /SD IDOK IDOK customDoStopProcess
    Quit
  ${EndIf}

  customDoStopProcess:
  DetailPrint "$(appClosing)"

  !insertmacro CUSTOM_CLOSE_APP_PROCESSES
  Sleep 500
  !insertmacro CUSTOM_FIND_APP_PROCESSES $R0
  ${If} $R0 != 0
    Goto customCheckHitDone
  ${EndIf}

  StrCpy $customCheckRetry 0
  customForceLoop:
  IntOp $customCheckRetry $customCheckRetry + 1
  !insertmacro CUSTOM_KILL_APP_PROCESSES
  Sleep 1000
  !insertmacro CUSTOM_FIND_APP_PROCESSES $R0
  ${If} $R0 != 0
    Goto customCheckHitDone
  ${EndIf}

  ${If} $customCheckRetry >= 2
    MessageBox MB_RETRYCANCEL|MB_ICONEXCLAMATION "$(appCannotBeClosed)" /SD IDCANCEL IDRETRY customRetryForce
    Quit
    customRetryForce:
    StrCpy $customCheckRetry 0
  ${EndIf}
  Goto customForceLoop

  customCheckHitDone:
  Sleep 300

  customCheckExit:
  Pop $R1
  Pop $R0
!macroend

!ifdef BUILD_UNINSTALLER
  !include "nsDialogs.nsh"
  !include "WinMessages.nsh"

Var /GLOBAL deleteUserData
Var /GLOBAL deleteUserDataCheckbox

!macro customUnWelcomePage
  !insertmacro MUI_UNPAGE_WELCOME
  UninstPage custom un.DeleteUserDataPage un.DeleteUserDataPageLeave
!macroend

!macro customUnInit
  StrCpy $deleteUserData "0"
!macroend

Function un.DeleteUserDataPage
  ${If} $LANGUAGE == 2052
    StrCpy $R3 "选择卸载时要保留或删除的数据。"
    StrCpy $R1 "同时删除用户数据（设置、订阅、日志等）"
    StrCpy $R2 "此操作无法撤销。默认情况下会保留用户数据。"
  ${ElseIf} $LANGUAGE == 1028
    StrCpy $R3 "選擇解除安裝時要保留或刪除的資料。"
    StrCpy $R1 "同時刪除使用者資料（設定、訂閱、記錄等）"
    StrCpy $R2 "此操作無法復原。預設情況下會保留使用者資料。"
  ${Else}
    StrCpy $R3 "Choose whether to keep or delete application data."
    StrCpy $R1 "Delete user data (settings, profiles, logs, etc.)"
    StrCpy $R2 "This cannot be undone. User data is kept by default."
  ${EndIf}

  GetDlgItem $R4 $HWNDPARENT 1037
  SendMessage $R4 ${WM_SETTEXT} 0 "STR:$(chooseUninstallationOptions)"
  GetDlgItem $R4 $HWNDPARENT 1038
  SendMessage $R4 ${WM_SETTEXT} 0 "STR:$R3"

  nsDialogs::Create 1018
  Pop $R0
  ${If} $R0 == error
    Abort
  ${EndIf}

  ${NSD_CreateCheckbox} 0 18u 100% 14u "$R1"
  Pop $deleteUserDataCheckbox
  ${If} $deleteUserData == "1"
    ${NSD_Check} $deleteUserDataCheckbox
  ${EndIf}

  ${NSD_CreateLabel} 0 44u 100% 28u "$R2"
  Pop $R0

  nsDialogs::Show
FunctionEnd

Function un.DeleteUserDataPageLeave
  ${NSD_GetState} $deleteUserDataCheckbox $R0
  ${If} $R0 == ${BST_CHECKED}
    StrCpy $deleteUserData "1"
  ${Else}
    StrCpy $deleteUserData "0"
  ${EndIf}
FunctionEnd

!macro customUnInstall
  ${If} $deleteUserData == "1"
    # Electron user data is always stored for the current user.
    ${If} $installMode == "all"
      SetShellVarContext current
    ${EndIf}

    RMDir /r "$APPDATA\${APP_FILENAME}"
    !ifdef APP_PRODUCT_FILENAME
      RMDir /r "$APPDATA\${APP_PRODUCT_FILENAME}"
    !endif
    !ifdef APP_PACKAGE_NAME
      RMDir /r "$APPDATA\${APP_PACKAGE_NAME}"
    !endif

    ${If} $installMode == "all"
      SetShellVarContext all
    ${EndIf}
  ${EndIf}
!macroend
!endif
