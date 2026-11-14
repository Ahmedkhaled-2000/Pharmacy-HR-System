
$WshShell = New-Object -ComObject WScript.Shell
$Shortcut = $WshShell.CreateShortcut("C:\\Users\\Ahmed Khaled\\Desktop\\حارس البصمة التلقائي - Pharma Sentinel.lnk")
$Shortcut.TargetPath = "wscript.exe"
$Shortcut.Arguments = "\"I:\\Project\\HR last\\HR New\\tools\\biometric-sentinel\\launch-silent.vbs\""
$Shortcut.WorkingDirectory = "I:\\Project\\HR last\\HR New\\tools\\biometric-sentinel"
$Shortcut.Description = "حارس ماكينة البصمة والإنعاش التلقائي للفرع"
$Shortcut.WindowStyle = 7 # Minimized / Silent
$Shortcut.Save()
