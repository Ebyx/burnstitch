# Packages BurnStitch into a clean, Windows-Defender-friendly portable ZIP (BurnStitch_Portable.zip)
$ErrorActionPreference = 'Stop'

$InkDir = Split-Path -Parent $MyInvocation.MyCommand.Path
$BurnStitchRoot = Split-Path -Parent $InkDir
$OutZip = Join-Path $BurnStitchRoot "BurnStitch_Portable.zip"
$StageRoot = Join-Path $env:TEMP ("burnstitch_zip_" + [Guid]::NewGuid().ToString("N"))
$StageDir = Join-Path $StageRoot "BurnStitch"

Write-Host "=== Impachetare BurnStitch_Portable.zip ===" -ForegroundColor Cyan

New-Item -ItemType Directory -Force -Path $StageDir | Out-Null
$TopFiles = @("INSTALEAZA_INKSCAPE.bat", "start.bat", "index.html", "styles.css", "server.js", "server.py", "server.ps1", "README.md")
foreach ($f in $TopFiles) {
    $src = Join-Path $BurnStitchRoot $f
    if (Test-Path $src) { Copy-Item $src (Join-Path $StageDir $f) -Force }
}

Copy-Item (Join-Path $BurnStitchRoot "src") (Join-Path $StageDir "src") -Recurse -Force

$InkStage = Join-Path $StageDir "inkscape-integration"
New-Item -ItemType Directory -Force -Path $InkStage | Out-Null
foreach ($sub in @("extensions", "keys", "templates")) {
    Copy-Item (Join-Path $BurnStitchRoot "inkscape-integration\$sub") (Join-Path $InkStage $sub) -Recurse -Force
}
foreach ($f in @("instaleaza_in_inkscape.ps1", "actualizeaza_explicatii_inkstitch.py", "actualizeaza_explicatii_inkstitch.bat")) {
    $src = Join-Path $BurnStitchRoot "inkscape-integration\$f"
    if (Test-Path $src) { Copy-Item $src (Join-Path $InkStage $f) -Force }
}

# Remove any __pycache__ or .pyc from staging
Get-ChildItem $StageDir -Recurse -Directory -Filter "__pycache__" -ErrorAction SilentlyContinue | Remove-Item -Recurse -Force
Get-ChildItem $StageDir -Recurse -File -Filter "*.pyc" -ErrorAction SilentlyContinue | Remove-Item -Force

Add-Type -AssemblyName System.IO.Compression.FileSystem
if (Test-Path $OutZip) { Remove-Item $OutZip -Force }
[System.IO.Compression.ZipFile]::CreateFromDirectory($StageRoot, $OutZip, [System.IO.Compression.CompressionLevel]::Optimal, $false)

Remove-Item $StageRoot -Recurse -Force -ErrorAction SilentlyContinue

$ZipKB = [Math]::Round((Get-Item $OutZip).Length / 1024, 1)
Write-Host "  [OK] Creat: $OutZip ($ZipKB KB)" -ForegroundColor Green
