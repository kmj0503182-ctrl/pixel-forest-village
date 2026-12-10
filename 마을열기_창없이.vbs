' Pixel Forest Village - start the server hidden (no console window)
' Double-click: start (if not running) and open the browser
' With /quiet argument (used by auto start): start only, no browser
Option Explicit
Dim fso, sh, dir, quiet
Set fso = CreateObject("Scripting.FileSystemObject")
Set sh = CreateObject("WScript.Shell")
dir = fso.GetParentFolderName(WScript.ScriptFullName)
sh.CurrentDirectory = dir
quiet = (WScript.Arguments.Count > 0)

If Not fso.FolderExists(dir & "\data") Then fso.CreateFolder(dir & "\data")
If Not fso.FolderExists(dir & "\node_modules") Then
  sh.Run "cmd /c npm install --no-fund --no-audit >> data\install.log 2>&1", 0, True
End If

' If already running, the server prints a notice and exits by itself
sh.Run "cmd /c node server\index.js >> data\server.log 2>&1", 0, False

If Not quiet Then
  WScript.Sleep 2500
  sh.Run "http://localhost:5173"
End If
