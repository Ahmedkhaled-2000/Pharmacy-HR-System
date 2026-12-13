<#
.SYNOPSIS
    Automated Build & Packaging Script for PharmaSystem Windows Desktop (MSIX x64)
#>

param(
    [string]$Configuration = "Release",
    [string]$Platform = "x64",
    [string]$Version = "1.0.0.0"
)

$ErrorActionPreference = "Stop"

Write-Host "=================================================================" -ForegroundColor Cyan
Write-Host " 🚀 BUILDING PHARMASYSTEM WINDOWS ENTERPRISE MSIX PACKAGE " -ForegroundColor Cyan
Write-Host " Configuration: $Configuration | Platform: $Platform | Version: $Version" -ForegroundColor Cyan
Write-Host "=================================================================" -ForegroundColor Cyan

$RepoRoot = Split-Path -Parent $PSScriptRoot
$DotNet = "C:\Users\Ahmed Khaled\AppData\Local\Microsoft\dotnet\dotnet.exe"
if (-not (Test-Path $DotNet)) {
    $DotNet = "dotnet"
}

$SolutionPath = Join-Path $RepoRoot "src-windows\PharmaSystem.sln"
$AppProjPath = Join-Path $RepoRoot "src-windows\src\PharmaSystem.App\PharmaSystem.App.csproj"
$OutputDir = Join-Path $RepoRoot "dist-windows"
$PublishDir = Join-Path $OutputDir "publish"
$StagingDir = Join-Path $OutputDir "staging"

if (!(Test-Path $OutputDir)) {
    New-Item -ItemType Directory -Path $OutputDir -Force | Out-Null
}

Write-Host "`n📦 [1/5] Restoring and Compiling Solution Projects..." -ForegroundColor Yellow
& $DotNet build $SolutionPath -c $Configuration
if ($LASTEXITCODE -ne 0) { throw "Solution build failed with exit code $LASTEXITCODE" }

Write-Host "`n🧪 [2/5] Running Automated Rigor Test Suites..." -ForegroundColor Yellow
& $DotNet test $SolutionPath -c $Configuration --no-build
if ($LASTEXITCODE -ne 0) { throw "Test suites failed with exit code $LASTEXITCODE" }

Write-Host "`n🚀 [3/5] Publishing WinUI 3 Desktop App..." -ForegroundColor Yellow
& $DotNet publish $AppProjPath -c $Configuration -r win-$Platform --self-contained false -o $PublishDir
if ($LASTEXITCODE -ne 0) { throw "Publish failed with exit code $LASTEXITCODE" }

Write-Host "`n📂 [4/5] Preparing Staging Layout..." -ForegroundColor Yellow
if (Test-Path $StagingDir) { Remove-Item -Path $StagingDir -Recurse -Force }
New-Item -ItemType Directory -Path $StagingDir -Force | Out-Null
Copy-Item -Path "$PublishDir\*" -Destination $StagingDir -Recurse -Force
Copy-Item -Path "$RepoRoot\src-windows\src\PharmaSystem.App\Assets" -Destination "$StagingDir\Assets" -Recurse -Force

# Ensure asset naming aliases exist
Copy-Item "$StagingDir\Assets\Square150x150Logo.scale-200.png" "$StagingDir\Assets\Square150x150Logo.png" -Force
Copy-Item "$StagingDir\Assets\Square44x44Logo.scale-200.png" "$StagingDir\Assets\Square44x44Logo.png" -Force
Copy-Item "$StagingDir\Assets\Wide310x150Logo.scale-200.png" "$StagingDir\Assets\Wide310x150Logo.png" -Force
Copy-Item "$StagingDir\Assets\SplashScreen.scale-200.png" "$StagingDir\Assets\SplashScreen.png" -Force

$manifestContent = @'
<?xml version="1.0" encoding="utf-8"?>
<Package
  xmlns="http://schemas.microsoft.com/appx/manifest/foundation/windows10"
  xmlns:uap="http://schemas.microsoft.com/appx/manifest/uap/windows10"
  xmlns:rescap="http://schemas.microsoft.com/appx/manifest/foundation/windows10/restrictedcapabilities"
  IgnorableNamespaces="uap rescap">

  <Identity
    Name="PharmaSystem.Windows.Enterprise"
    Publisher="CN=PharmaSystem Development"
    Version="1.0.0.0"
    ProcessorArchitecture="x64" />

  <Properties>
    <DisplayName>PharmaSystem Enterprise</DisplayName>
    <PublisherDisplayName>PharmaSystem Healthcare Solutions</PublisherDisplayName>
    <Logo>Assets\StoreLogo.png</Logo>
    <Description>منظومة إدارة الصيدليات والموارد البشرية والمخازن ونقاط البيع والنواقص</Description>
  </Properties>

  <Dependencies>
    <TargetDeviceFamily Name="Windows.Desktop" MinVersion="10.0.17763.0" MaxVersionTested="10.0.26100.0" />
    <PackageDependency Name="Microsoft.WindowsAppRuntime.1.6" MinVersion="6000.311.13.0" Publisher="CN=Microsoft Corporation, O=Microsoft Corporation, L=Redmond, S=Washington, C=US" />
  </Dependencies>

  <Resources>
    <Resource Language="ar-EG" />
    <Resource Language="en-US" />
  </Resources>

  <Applications>
    <Application Id="App"
      Executable="PharmaSystem.App.exe"
      EntryPoint="Windows.FullTrustApplication">
      <uap:VisualElements
        DisplayName="PharmaSystem Enterprise"
        Description="منظومة إدارة الصيدليات الموحدة"
        BackgroundColor="transparent"
        Square150x150Logo="Assets\Square150x150Logo.png"
        Square44x44Logo="Assets\Square44x44Logo.png">
        <uap:DefaultTile ShortName="PharmaSystem" Wide310x150Logo="Assets\Wide310x150Logo.png" />
        <uap:SplashScreen Image="Assets\SplashScreen.png" />
      </uap:VisualElements>
    </Application>
  </Applications>

  <Capabilities>
    <rescap:Capability Name="runFullTrust" />
    <Capability Name="internetClient" />
    <Capability Name="privateNetworkClientServer" />
    <DeviceCapability Name="webcam" />
    <DeviceCapability Name="pointOfService" />
  </Capabilities>
</Package>
'@
Set-Content -Path "$StagingDir\AppxManifest.xml" -Value $manifestContent -Encoding UTF8

Write-Host "`n📦 [5/5] Creating and Signing MSIX Distribution Package..." -ForegroundColor Yellow
$MakeAppx = "C:\Program Files (x86)\Windows Kits\10\bin\10.0.26100.0\x64\makeappx.exe"
$SignTool = "C:\Program Files (x86)\Windows Kits\10\bin\10.0.26100.0\x64\signtool.exe"
$MsixOutput = Join-Path $OutputDir "PharmaSystem_v$Version`_$Platform.msix"

& $MakeAppx pack /v /o /h SHA256 /d $StagingDir /p $MsixOutput
if ($LASTEXITCODE -ne 0) { throw "MakeAppx failed with exit code $LASTEXITCODE" }

# Certificate & Sign
$certSubject = "CN=PharmaSystem Development"
$cert = Get-ChildItem -Path Cert:\CurrentUser\My | Where-Object { $_.Subject -eq $certSubject } | Select-Object -First 1
if (-not $cert) {
    $cert = New-SelfSignedCertificate -Type Custom `
        -Subject $certSubject `
        -KeyUsage DigitalSignature `
        -FriendlyName "PharmaSystem Development Certificate" `
        -CertStoreLocation "Cert:\CurrentUser\My" `
        -TextExtension @("2.5.29.37={text}1.3.6.1.5.5.7.3.3")
}

$CerOutput = Join-Path $OutputDir "PharmaSystem_v$Version.cer"
Export-Certificate -Cert $cert -FilePath $CerOutput -Force | Out-Null
& $SignTool sign /fd SHA256 /a /sha1 $cert.Thumbprint $MsixOutput

Write-Host "`n✅ BUILD & PACKAGING COMPLETED SUCCESSFULLY!" -ForegroundColor Green
Write-Host "   -> MSIX Package: $MsixOutput" -ForegroundColor Cyan
Write-Host "   -> Public Certificate: $CerOutput" -ForegroundColor Cyan
Write-Host "=================================================================" -ForegroundColor Cyan
