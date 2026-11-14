' 🏛️ تشغيل حارس البصمة التلقائي بدون شاشات سوداء نهائياً (Pharma Sentinel Pro)
Set WshShell = CreateObject("WScript.Shell")
Set fso = CreateObject("Scripting.FileSystemObject")

On Error Resume Next
WshShell.Environment("PROCESS").Remove("ELECTRON_RUN_AS_NODE")
On Error GoTo 0

scriptDir = fso.GetParentFolderName(WScript.ScriptFullName)
electronExe = scriptDir & "\node_modules\electron\dist\electron.exe"
appDir = scriptDir & "\tools\biometric-sentinel"

cmd = """" & electronExe & """ """ & appDir & """"
WshShell.Run cmd, 0, False
