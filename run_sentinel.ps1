$rootDir = Split-Path -Parent $MyInvocation.MyCommand.Definition
Remove-Item Env:\ELECTRON_RUN_AS_NODE -ErrorAction SilentlyContinue
$electronExe = Join-Path $rootDir "node_modules\electron\dist\electron.exe"
$appPath = Join-Path $rootDir "tools\biometric-sentinel"

Start-Process -FilePath $electronExe -ArgumentList "`"$appPath`""
