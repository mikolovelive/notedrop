' ============================================================
'  NoteDrop receiver - hidden-window launcher
'
'  Why VBScript: it is the one scripting host present on every
'  Windows install that can start a process with NO console window
'  and NO extra runtime. The receiver is a console app; without
'  this it would leave a black window open all day.
'
'  Usage:  wscript.exe start-receiver.vbs [archiveRoot] [port]
'  Stop:   use stop-receiver.cmd, or the tray menu "exit"
' ============================================================
Option Explicit

Dim root, port, here, pcDir, cliPath, logDir, stamp, logPath, cmd, sh, fso

Set fso = CreateObject("Scripting.FileSystemObject")
Set sh = CreateObject("WScript.Shell")

here = fso.GetParentFolderName(WScript.ScriptFullName)
pcDir = fso.GetParentFolderName(here)
cliPath = fso.BuildPath(fso.BuildPath(pcDir, "src"), "cli.mjs")

If WScript.Arguments.Count >= 1 Then
  root = WScript.Arguments(0)
Else
  root = fso.GetAbsolutePathName(fso.BuildPath(fso.GetParentFolderName(WScript.ScriptFullName), "..\..\data"))
End If

' 端口可选：默认 8788。留出参数是为了「端口被占用」或「想同时开一份测试实例」时不用改脚本。
If WScript.Arguments.Count >= 2 Then
  port = WScript.Arguments(1)
Else
  port = "18788"   ' 旧默认 8788 落在 Windows 保留段（8781-8880）里，绑不上
End If

If Not fso.FileExists(cliPath) Then
  MsgBox "找不到 cli.mjs：" & cliPath, 16, "NoteDrop"
  WScript.Quit 1
End If

' 日志目录：接收端自己也会写 logs\receiver-*.log，这里再留一份 stdout，
' 方便「接收端起不来」时能看到错误（否则静默退出，什么都没留下）。
logDir = fso.BuildPath(root, "logs")
If Not fso.FolderExists(logDir) Then fso.CreateFolder(logDir)
stamp = Year(Now) & "-" & Right("0" & Month(Now), 2) & "-" & Right("0" & Day(Now), 2)
logPath = fso.BuildPath(logDir, "receiver-stdout-" & stamp & "-" & port & ".log")

' 0 = hidden window, False = do not wait
cmd = "cmd.exe /c node """ & cliPath & """ --root """ & root & """ --port " & port & " >> """ & logPath & """ 2>&1"
sh.Run cmd, 0, False