' 🏛️ Pharma Sentinel Pro — Silent VBS Launcher (Zero Black Window)
' يضمن إطلاق التطبيق في بيئة ويندوز الرسومية بدون ظهور أي شاشة سوداء إطلاقاً

Set WshShell = CreateObject("WScript.Shell")
Set fso = CreateObject("Scripting.FileSystemObject")

currentDir = fso.GetParentFolderName(WScript.ScriptFullName)
rootDir = fso.GetParentFolderName(fso.GetParentFolderName(currentDir))
electronExe = rootDir & "\node_modules\electron\dist\electron.exe"

If Not fso.FileExists(electronExe) Then
    electronExe = "npx electron"
End If

args = ""
For i = 0 To WScript.Arguments.Count - 1
    args = args & " " & WScript.Arguments(i)
Next

cmd = """" & electronExe & """ """ & currentDir & """" & args
WshShell.Run cmd, 0, False
