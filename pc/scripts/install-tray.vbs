Option Explicit
'
' NoteDrop desktop app installer (double-click from Explorer).
'
' Consolidation rule: everything lives inside the project folder.
'   program  : <project>\pc\scripts\bin\NoteDropTray.exe   (used in place, no copy)
'   data     : <project>\data                              (archive / config / logs)
'   backups  : <project>\data\startup-backups
'
' Only versioned shortcut icons are cached in %LOCALAPPDATA%\NoteDrop\icons.
' Program binaries and user data stay in the project folder.
'
' Usage:
'   wscript install-tray.vbs                  install / refresh shortcuts
'   wscript install-tray.vbs --check          verify the exe exists, no writes
'   wscript install-tray.vbs 18788            custom port
'

Dim fso, shell, baseDir, exePath, dataRoot, backupDir, port, stamp
Dim shortcutPath, shortcut, shortcutBackup, trayArgs
Dim startupPath, startupLink, oldReceiverLink
Dim iconRoot, iconDir, iconPath, iconSource, iconVersion, iconBuildFile

Set fso = CreateObject("Scripting.FileSystemObject")
Set shell = CreateObject("WScript.Shell")

baseDir = fso.GetParentFolderName(WScript.ScriptFullName)
exePath = fso.BuildPath(baseDir, "bin\NoteDropTray.exe")
dataRoot = fso.BuildPath(fso.GetParentFolderName(fso.GetParentFolderName(baseDir)), "data")
backupDir = fso.BuildPath(dataRoot, "startup-backups")

If WScript.Arguments.Count > 0 Then
    If WScript.Arguments(0) = "--check" Then
        If Not fso.FileExists(exePath) Then WScript.Quit 3
        WScript.Echo "installer-check=ok"
        WScript.Echo "  exe  = " & exePath
        WScript.Echo "  data = " & dataRoot
        WScript.Quit 0
    End If
End If

If Not fso.FileExists(exePath) Then
    MsgBox "NoteDropTray.exe not found:" & vbCrLf & exePath & vbCrLf & vbCrLf & _
           "Run pc\scripts\start-tray.ps1 -CompileOnly first.", 16, "NoteDrop"
    WScript.Quit 1
End If

port = "18788"
If WScript.Arguments.Count > 0 Then port = WScript.Arguments(0)
If Not IsNumeric(port) Then WScript.Quit 2

On Error Resume Next
If Not fso.FolderExists(dataRoot) Then fso.CreateFolder dataRoot
If Not fso.FolderExists(backupDir) Then fso.CreateFolder backupDir
If Err.Number <> 0 Then
    MsgBox "Cannot create data folder:" & vbCrLf & dataRoot & vbCrLf & Err.Description, 16, "NoteDrop"
    WScript.Quit 1
End If
On Error GoTo 0

trayArgs = "--port " & port & " --root """ & dataRoot & """ --scripts """ & baseDir & """"
stamp = Replace(Replace(Replace(CStr(Now), "/", "-"), ":", "-"), " ", "_")

 ' Cache the shortcut icon outside the workspace with a version-specific name.
iconPath = exePath
iconSource = fso.BuildPath(baseDir, "bin\notedrop-sakura.ico")
If fso.FileExists(iconSource) Then
    iconVersion = "sakura-v1"
    If fso.FileExists(fso.BuildPath(baseDir, "bin\tray-build.txt")) Then
        Set iconBuildFile = fso.OpenTextFile(fso.BuildPath(baseDir, "bin\tray-build.txt"), 1)
        iconVersion = Trim(iconBuildFile.ReadLine)
        iconBuildFile.Close
    End If
    iconRoot = fso.BuildPath(shell.ExpandEnvironmentStrings("%LOCALAPPDATA%"), "NoteDrop")
    iconDir = fso.BuildPath(iconRoot, "icons")
    If Not fso.FolderExists(iconRoot) Then fso.CreateFolder iconRoot
    If Not fso.FolderExists(iconDir) Then fso.CreateFolder iconDir
    iconPath = fso.BuildPath(iconDir, "notedrop-" & iconVersion & ".ico")
    fso.CopyFile iconSource, iconPath, True
End If

' ---------- desktop shortcut ----------
shortcutPath = fso.BuildPath(shell.SpecialFolders("Desktop"), ChrW(&H968F) & ChrW(&H8BB0) & ".lnk")
If fso.FileExists(shortcutPath) Then
    Set shortcut = shell.CreateShortcut(shortcutPath)
    If LCase(shortcut.TargetPath) <> LCase(exePath) Then
        shortcutBackup = fso.BuildPath(backupDir, "desktop-shortcut-" & stamp & ".lnk.backup")
        fso.CopyFile shortcutPath, shortcutBackup, False
        WScript.Echo "backed up old desktop shortcut -> " & shortcutBackup
    End If
End If
Set shortcut = shell.CreateShortcut(shortcutPath)
shortcut.TargetPath = exePath
shortcut.Arguments = trayArgs
shortcut.WorkingDirectory = baseDir
shortcut.IconLocation = iconPath & ",0"
shortcut.Description = "NoteDrop - quick notes and phone transfer"
shortcut.Save
WScript.Echo "desktop shortcut -> " & exePath

' ---------- startup shortcut (silent) ----------
startupPath = fso.BuildPath(shell.SpecialFolders("Startup"), "NoteDrop " & ChrW(&H6258) & ChrW(&H76D8) & ".lnk")
Set startupLink = shell.CreateShortcut(startupPath)
startupLink.TargetPath = exePath
startupLink.Arguments = trayArgs & " --silent"
startupLink.WorkingDirectory = baseDir
startupLink.IconLocation = iconPath & ",0"
startupLink.Description = "NoteDrop - start receiver at sign-in (tray only)"
startupLink.Save
WScript.Echo "startup shortcut -> " & startupPath

' ---------- retire the old standalone receiver entry ----------
oldReceiverLink = fso.BuildPath(shell.SpecialFolders("Startup"), "NoteDrop " & ChrW(&H968F) & ChrW(&H8BB0) & ChrW(&H63A5) & ChrW(&H6536) & ".lnk")
If fso.FileExists(oldReceiverLink) Then
    fso.MoveFile oldReceiverLink, fso.BuildPath(backupDir, "receiver-" & stamp & ".lnk.backup")
    WScript.Echo "retired old receiver startup entry"
End If

' ---------- launch ----------
shell.Run """" & exePath & """ " & trayArgs, 1, False
