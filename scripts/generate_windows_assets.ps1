# scripts/generate_windows_assets.ps1
Add-Type -AssemblyName System.Drawing

$sourcePath = "public\assets\icon.png"
if (-not (Test-Path $sourcePath)) {
    $sourcePath = "public\icons\logo_512x512.png"
}

$destDir = "src-windows\src\PharmaSystem.App\Assets"
if (-not (Test-Path $destDir)) {
    New-Item -ItemType Directory -Path $destDir -Force | Out-Null
}

$sourceImg = [System.Drawing.Image]::FromFile((Resolve-Path $sourcePath).Path)

function Resize-SquareImage($targetWidth, $targetHeight, $destFile) {
    $bmp = New-Object System.Drawing.Bitmap($targetWidth, $targetHeight)
    $g = [System.Drawing.Graphics]::FromImage($bmp)
    $g.InterpolationMode = [System.Drawing.Drawing2D.InterpolationMode]::HighQualityBicubic
    $g.SmoothingMode = [System.Drawing.Drawing2D.SmoothingMode]::HighQuality
    $g.PixelOffsetMode = [System.Drawing.Drawing2D.PixelOffsetMode]::HighQuality
    $g.Clear([System.Drawing.Color]::Transparent)
    $g.DrawImage($sourceImg, 0, 0, $targetWidth, $targetHeight)
    $bmp.Save($destFile, [System.Drawing.Imaging.ImageFormat]::Png)
    $g.Dispose()
    $bmp.Dispose()
    Write-Host "Generated $destFile ($targetWidth x $targetHeight)"
}

function Create-SplashScreen($width, $height, $destFile) {
    $bmp = New-Object System.Drawing.Bitmap($width, $height)
    $g = [System.Drawing.Graphics]::FromImage($bmp)
    $g.InterpolationMode = [System.Drawing.Drawing2D.InterpolationMode]::HighQualityBicubic
    $g.SmoothingMode = [System.Drawing.Drawing2D.SmoothingMode]::HighQuality
    $bgColor = [System.Drawing.ColorTranslator]::FromHtml("#0F172A")
    $g.Clear($bgColor)
    
    # Draw centered icon with padding
    $iconSize = [Math]::Min($height / 2, 240)
    $x = ($width - $iconSize) / 2
    $y = ($height - $iconSize) / 2
    $g.DrawImage($sourceImg, [int]$x, [int]$y, [int]$iconSize, [int]$iconSize)
    
    $bmp.Save($destFile, [System.Drawing.Imaging.ImageFormat]::Png)
    $g.Dispose()
    $bmp.Dispose()
    Write-Host "Generated SplashScreen $destFile ($width x $height)"
}

function Create-WideLogo($width, $height, $destFile) {
    $bmp = New-Object System.Drawing.Bitmap($width, $height)
    $g = [System.Drawing.Graphics]::FromImage($bmp)
    $g.InterpolationMode = [System.Drawing.Drawing2D.InterpolationMode]::HighQualityBicubic
    $g.SmoothingMode = [System.Drawing.Drawing2D.SmoothingMode]::HighQuality
    $g.Clear([System.Drawing.Color]::Transparent)
    
    # Draw centered icon with height padding
    $iconSize = [int]($height * 0.8)
    $x = [int](($width - $iconSize) / 2)
    $y = [int](($height - $iconSize) / 2)
    $g.DrawImage($sourceImg, $x, $y, $iconSize, $iconSize)
    
    $bmp.Save($destFile, [System.Drawing.Imaging.ImageFormat]::Png)
    $g.Dispose()
    $bmp.Dispose()
    Write-Host "Generated WideLogo $destFile ($width x $height)"
}

Resize-SquareImage 48 48 "$destDir\LockScreenLogo.scale-200.png"
Resize-SquareImage 88 88 "$destDir\Square44x44Logo.scale-200.png"
Resize-SquareImage 24 24 "$destDir\Square44x44Logo.targetsize-24_altform-unplated.png"
Resize-SquareImage 300 300 "$destDir\Square150x150Logo.scale-200.png"
Resize-SquareImage 50 50 "$destDir\StoreLogo.png"
Create-SplashScreen 1240 600 "$destDir\SplashScreen.scale-200.png"
Create-WideLogo 620 300 "$destDir\Wide310x150Logo.scale-200.png"

$sourceImg.Dispose()
Write-Host "All Windows App assets generated successfully."
