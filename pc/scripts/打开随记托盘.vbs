Option Explicit
Dim fso, shell, installer
Set fso = CreateObject("Scripting.FileSystemObject")
Set shell = CreateObject("WScript.Shell")
installer = fso.BuildPath(fso.GetParentFolderName(WScript.ScriptFullName), "install-tray.vbs")
shell.Run "wscript.exe """ & installer & """", 0, False