' 🏛️ تشغيل حارس البصمة التلقائي بدون شاشات سوداء نهائياً
Set WshShell = CreateObject("WScript.Shell")
Set fso = CreateObject("Scripting.FileSystemObject")
currentDir = fso.GetParentFolderName(WScript.ScriptFullName)
sentinelVbs = currentDir & "\tools\biometric-sentinel\launch-silent.vbs"
WshShell.Run """" & sentinelVbs & """", 0, False
