$ErrorActionPreference = 'Continue'

Write-Host "=========================================================="
Write-Host "STEP 1: Testing Silent Installation of PharmaPOS..."
Write-Host "=========================================================="

$posSetup = "i:\Project\HR last\HR New\dist-windows\PharmaPOS_Setup_v1.0.0.0.exe"
$posProc = Start-Process -FilePath $posSetup -ArgumentList "/silent" -PassThru -Wait
Write-Host "PharmaPOS Installer ExitCode: $($posProc.ExitCode)"

Write-Host "=========================================================="
Write-Host "STEP 2: Testing Silent Installation of PharmaSystem..."
Write-Host "=========================================================="

$sysSetup = "i:\Project\HR last\HR New\dist-windows\PharmaSystem_Setup_v1.0.0.0.exe"
$sysProc = Start-Process -FilePath $sysSetup -ArgumentList "/silent" -PassThru -Wait
Write-Host "PharmaSystem Installer ExitCode: $($sysProc.ExitCode)"

Write-Host "=========================================================="
Write-Host "STEP 3: Inspecting Installed File Hierarchies..."
Write-Host "=========================================================="

$posDir = Join-Path $env:LOCALAPPDATA "Programs\PharmaPOS"
$sysDir = Join-Path $env:LOCALAPPDATA "Programs\PharmaSystem"

$posFiles = (Get-ChildItem -Path $posDir -Recurse -File).Count
$sysFiles = (Get-ChildItem -Path $sysDir -Recurse -File).Count

Write-Host "PharmaPOS installed files in $posDir : $posFiles files"
Write-Host "PharmaSystem installed files in $sysDir : $sysFiles files"

$posExe = Join-Path $posDir "PharmaPOS.App.exe"
$sysExe = Join-Path $sysDir "PharmaSystem.App.exe"

Write-Host "PharmaPOS.App.exe exists: $(Test-Path $posExe)"
Write-Host "PharmaSystem.App.exe exists: $(Test-Path $sysExe)"

Write-Host "=========================================================="
Write-Host "STEP 4: Inspecting Desktop Shortcuts & Registry Uninstall..."
Write-Host "=========================================================="

$desktop = [Environment]::GetFolderPath('DesktopDirectory')
Write-Host "PharmaPOS Desktop Shortcut: $(Test-Path (Join-Path $desktop 'PharmaPOS Enterprise.lnk'))"
Write-Host "PharmaSystem Desktop Shortcut: $(Test-Path (Join-Path $desktop 'PharmaSystem Enterprise.lnk'))"

$regPos = Get-ItemProperty -Path "HKCU:\Software\Microsoft\Windows\CurrentVersion\Uninstall\PharmaPOS" -ErrorAction SilentlyContinue
$regSys = Get-ItemProperty -Path "HKCU:\Software\Microsoft\Windows\CurrentVersion\Uninstall\PharmaSystem" -ErrorAction SilentlyContinue

Write-Host "Registry PharmaPOS DisplayName: $($regPos.DisplayName)"
Write-Host "Registry PharmaSystem DisplayName: $($regSys.DisplayName)"

Write-Host "=========================================================="
Write-Host "STEP 5: Launching Both Native Desktop Applications Concurrently..."
Write-Host "=========================================================="

# Kill any existing instances first
Get-Process -Name "PharmaPOS.App" -ErrorAction SilentlyContinue | Stop-Process -Force
Get-Process -Name "PharmaSystem.App" -ErrorAction SilentlyContinue | Stop-Process -Force
Start-Sleep -Seconds 1

$runningPos = Start-Process -FilePath $posExe -WorkingDirectory $posDir -PassThru
$runningSys = Start-Process -FilePath $sysExe -WorkingDirectory $sysDir -PassThru

Write-Host "PharmaPOS launched with PID: $($runningPos.Id)"
Write-Host "PharmaSystem launched with PID: $($runningSys.Id)"

Write-Host "Waiting 12 seconds for UI initialization, database bootstrap, and IPC handshake..."
Start-Sleep -Seconds 12

Write-Host "=========================================================="
Write-Host "STEP 6: Evaluating Live Runtime Telemetry & Process Health..."
Write-Host "=========================================================="

$p1 = Get-Process -Id $runningPos.Id -ErrorAction SilentlyContinue
$p2 = Get-Process -Id $runningSys.Id -ErrorAction SilentlyContinue

if ($p1 -ne $null) {
    $p1.Refresh()
    Write-Host "[PharmaPOS HEALTH CHECK]"
    Write-Host "  Process: $($p1.ProcessName)"
    Write-Host "  PID: $($p1.Id)"
    Write-Host "  Responding: $($p1.Responding)"
    Write-Host "  MainWindowTitle: $($p1.MainWindowTitle)"
    Write-Host "  MainWindowHandle: 0x$($p1.MainWindowHandle.ToString('X'))"
    Write-Host "  Threads: $($p1.Threads.Count)"
    Write-Host "  WorkingSet: $([math]::Round($p1.WorkingSet64 / 1MB, 2)) MB"
} else {
    Write-Host "[ERROR] PharmaPOS exited prematurely!"
}

if ($p2 -ne $null) {
    $p2.Refresh()
    Write-Host "[PharmaSystem HEALTH CHECK]"
    Write-Host "  Process: $($p2.ProcessName)"
    Write-Host "  PID: $($p2.Id)"
    Write-Host "  Responding: $($p2.Responding)"
    Write-Host "  MainWindowTitle: $($p2.MainWindowTitle)"
    Write-Host "  MainWindowHandle: 0x$($p2.MainWindowHandle.ToString('X'))"
    Write-Host "  Threads: $($p2.Threads.Count)"
    Write-Host "  WorkingSet: $([math]::Round($p2.WorkingSet64 / 1MB, 2)) MB"
} else {
    Write-Host "[ERROR] PharmaSystem exited prematurely!"
}

Write-Host "=========================================================="
Write-Host "STEP 7: Inspecting Diagnostic Life-Cycle Logs..."
Write-Host "=========================================================="

$posLog = Join-Path $env:LOCALAPPDATA "PharmaPOS\pos_crash.log"
$sysLog = Join-Path $env:LOCALAPPDATA "PharmaSystem\app_crash.log"

if (Test-Path $posLog) {
    Write-Host "--- Tail of PharmaPOS Log ($posLog) ---"
    Get-Content $posLog -Tail 15
}

if (Test-Path $sysLog) {
    Write-Host "--- Tail of PharmaSystem Log ($sysLog) ---"
    Get-Content $sysLog -Tail 15
}

# Clean shutdown
Write-Host "=========================================================="
Write-Host "Clean test shutdown of test processes..."
if ($p1 -ne $null -and !$p1.HasExited) { $p1.Kill() }
if ($p2 -ne $null -and !$p2.HasExited) { $p2.Kill() }
Write-Host "Test execution complete."
