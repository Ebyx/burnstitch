# Compiles a standalone, self-contained Windows AnyCPU GUI installer (BurnStitch_Setup.exe)
# Works natively on Windows 10/11 x64, x86, and ARM64 with ZERO external dependencies!
$ErrorActionPreference = 'Stop'

$InstallerDir = Split-Path -Parent $MyInvocation.MyCommand.Path
$BurnStitchRoot = Split-Path -Parent (Split-Path -Parent $InstallerDir)
$OutExe = Join-Path $BurnStitchRoot "BurnStitch_Setup.exe"
$StageDir = Join-Path $env:TEMP ("burnstitch_stage_" + [Guid]::NewGuid().ToString("N"))
$PayloadZip = Join-Path $env:TEMP ("burnstitch_payload_" + [Guid]::NewGuid().ToString("N") + ".zip")

Write-Host "=== Construire BurnStitch_Setup.exe ===" -ForegroundColor Cyan

# 1. Stage clean runtime files (no .git, no tests, no __pycache__, no previous .exe)
New-Item -ItemType Directory -Force -Path $StageDir | Out-Null
$TopFiles = @("index.html", "styles.css", "server.js", "server.py", "server.ps1", "start.bat", "README.md")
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

# 2. Pack into ZIP using .NET ZipFile (ensures standard forward-slash compatible entries)
Add-Type -AssemblyName System.IO.Compression.FileSystem
if (Test-Path $PayloadZip) { Remove-Item $PayloadZip -Force }
[System.IO.Compression.ZipFile]::CreateFromDirectory($StageDir, $PayloadZip, [System.IO.Compression.CompressionLevel]::Optimal, $false)
$ZipKB = [Math]::Round((Get-Item $PayloadZip).Length / 1024, 1)
Write-Host "  [OK] Payload impachetat: $ZipKB KB" -ForegroundColor Green

# 3. Locate .NET Framework 4.x csc.exe
$Csc = @(
    "C:\Windows\Microsoft.NET\Framework64\v4.0.30319\csc.exe",
    "C:\Windows\Microsoft.NET\FrameworkArm64\v4.0.30319\csc.exe",
    "C:\Windows\Microsoft.NET\Framework\v4.0.30319\csc.exe"
) | Where-Object { Test-Path $_ } | Select-Object -First 1

if (-not $Csc) {
    throw "Nu am gasit compilatorul .NET csc.exe pe sistem."
}

$CsFile = Join-Path $InstallerDir "Installer.cs"
$Args = @(
    "/nologo",
    "/optimize+",
    "/platform:anycpu",
    "/target:winexe",
    "/out:$OutExe",
    "/r:System.dll",
    "/r:System.Drawing.dll",
    "/r:System.Windows.Forms.dll",
    "/r:System.Xml.dll",
    "/r:System.IO.Compression.dll",
    "/r:System.IO.Compression.FileSystem.dll",
    "/resource:$PayloadZip,burnstitch_payload.zip",
    $CsFile
)

& $Csc @Args
if ($LASTEXITCODE -ne 0) {
    throw "Compilarea BurnStitch_Setup.exe a esuat (cod $LASTEXITCODE)."
}

# Cleanup temp files
Remove-Item $StageDir -Recurse -Force -ErrorAction SilentlyContinue
Remove-Item $PayloadZip -Force -ErrorAction SilentlyContinue

$ExeKB = [Math]::Round((Get-Item $OutExe).Length / 1024, 1)
Write-Host "  [OK] Compilat: $OutExe ($ExeKB KB, AnyCPU x64/ARM64)" -ForegroundColor Green

# 4. Self-verify embedded payload
& $OutExe --verify
if ($LASTEXITCODE -ne 0) {
    throw "Verificarea BurnStitch_Setup.exe --verify a esuat (cod $LASTEXITCODE)."
}
Write-Host "  [OK] Verificare integritate pachet intern reusita!" -ForegroundColor Green
