' 🏛️ Pharma Sentinel Pro — Silent VBS Launcher (Zero Black Window)
Set WshShell = CreateObject("WScript.Shell")
Set fso = CreateObject("Scripting.FileSystemObject")

On Error Resume Next
WshShell.Environment("PROCESS").Remove("ELECTRON_RUN_AS_NODE")
On Error GoTo 0

sentinelDir = fso.GetParentFolderName(WScript.ScriptFullName)
toolsDir = fso.GetParentFolderName(sentinelDir)
rootDir = fso.GetParentFolderName(toolsDir)

electronExe = rootDir & "\node_modules\electron\dist\electron.exe"

args = ""
For i = 0 To WScript.Arguments.Count - 1
    args = args & " " & WScript.Arguments(i)
Next

cmd = """" & electronExe & """ """ & sentinelDir & """" & args
WshShell.Run cmd, 0, False
