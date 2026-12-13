param(
    [string]$SourceDir,
    [string]$PayloadZip,
    [string]$PortableZip
)

Add-Type -AssemblyName System.IO.Compression.FileSystem

Write-Host "Compressing from $SourceDir to $PayloadZip ..."
if (Test-Path $PayloadZip) { Remove-Item $PayloadZip -Force }
if (Test-Path $PortableZip) { Remove-Item $PortableZip -Force }

[System.IO.Compression.ZipFile]::CreateFromDirectory($SourceDir, $PayloadZip, [System.IO.Compression.CompressionLevel]::Fastest, $false)
Copy-Item $PayloadZip $PortableZip -Force

$payloadSize = (Get-Item $PayloadZip).Length
$portableSize = (Get-Item $PortableZip).Length
Write-Host "Payload size: $payloadSize bytes"
Write-Host "Portable size: $portableSize bytes"
