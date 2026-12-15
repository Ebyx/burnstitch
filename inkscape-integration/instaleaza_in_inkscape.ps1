# BurnStitch — Instalare automata in Inkscape 1.4.x (Profil Adobe Illustrator + Extensii Laser/Elna + Sablon 600x600mm)
$ErrorActionPreference = 'Stop'
$SrcDir = Split-Path -Parent $MyInvocation.MyCommand.Path

# Detect all Inkscape user profile directories (Windows ARM64 Microsoft Store MSIX + classic desktop install)
$Targets = @()
$MsixPkgs = Get-ChildItem "$env:LOCALAPPDATA\Packages\*Inkscape*" -ErrorAction SilentlyContinue
foreach ($pkg in $MsixPkgs) {
    $roam = Join-Path $pkg.FullName "LocalCache\Roaming\inkscape"
    if (Test-Path $roam) { $Targets += $roam }
}
$Classic = Join-Path $env:APPDATA "inkscape"
if (Test-Path $Classic) { $Targets += $Classic }

if ($Targets.Count -eq 0) {
    Write-Host "Profilul Inkscape nu exista inca — creez automat $Classic ..." -ForegroundColor Yellow
    New-Item -ItemType Directory -Force -Path $Classic | Out-Null
    $Targets += $Classic
}

foreach ($T in $Targets) {
    Write-Host "`n=== Instalare BurnStitch & Profil Adobe Illustrator in: $T ===" -ForegroundColor Cyan

    # 1. Backup + Install Adobe Illustrator keymap + Shift/Alt/Ctrl constraints (keys/default.xml)
    $KeysDir = Join-Path $T "keys"
    New-Item -ItemType Directory -Force -Path $KeysDir | Out-Null
    $DstKeys = Join-Path $KeysDir "default.xml"
    if ((Test-Path $DstKeys) -and -not (Test-Path "$DstKeys.bak")) {
        Copy-Item $DstKeys "$DstKeys.bak" -Force
    }
    Copy-Item (Join-Path $SrcDir "keys\default.xml") $DstKeys -Force
    Write-Host "  [OK] Scurtaturi & modificatori Adobe Illustrator (Shift/Alt/Ctrl + Zoom) -> $DstKeys" -ForegroundColor Green

    # 2. Backup + Install 600x600 mm Mecpow X5 Pro default template (templates/default.svg)
    $TplDir = Join-Path $T "templates"
    New-Item -ItemType Directory -Force -Path $TplDir | Out-Null
    $DstTpl = Join-Path $TplDir "default.svg"
    if ((Test-Path $DstTpl) -and -not (Test-Path "$DstTpl.bak")) {
        Copy-Item $DstTpl "$DstTpl.bak" -Force
    }
    Copy-Item (Join-Path $SrcDir "templates\default.svg") $DstTpl -Force
    Write-Host "  [OK] Sablon implicit 600x600 mm (straturi Gravare + Taiere) -> $DstTpl" -ForegroundColor Green

    # 3. Install BurnStitch Laser (Auto-Sync Ctrl+S), Pull from BurnStitch, .lburn File->Open & Elna EmbroideryEditor extensions
    $ExtDir = Join-Path $T "extensions"
    New-Item -ItemType Directory -Force -Path $ExtDir | Out-Null
    foreach ($f in @(
        "burnstitch_laser.inx", "burnstitch_laser.py",
        "burnstitch_pull.inx", "burnstitch_pull.py",
        "burnstitch_lburn_input.inx", "burnstitch_lburn_input.py",
        "burnstitch_elna.inx", "burnstitch_elna.py"
    )) {
        Copy-Item (Join-Path $SrcDir "extensions\$f") (Join-Path $ExtDir $f) -Force
    }
    $BurnStitchRoot = Split-Path -Parent $SrcDir
    $Utf8NoBom = New-Object System.Text.UTF8Encoding($false)
    [System.IO.File]::WriteAllText((Join-Path $ExtDir "burnstitch_path.txt"), $BurnStitchRoot, $Utf8NoBom)
    Write-Host "  [OK] Extensii BurnStitch (Laser Auto-Sync + Pull din BurnStitch + Open .lburn + Elna) -> $ExtDir" -ForegroundColor Green

    # 4. Update Inkscape preferences.xml to activate keys/default.xml cleanly (with backup)
    $PrefsPath = Join-Path $T "preferences.xml"
    if (Test-Path $PrefsPath) {
        if (-not (Test-Path "$PrefsPath.burnstitch.bak")) {
            Copy-Item $PrefsPath "$PrefsPath.burnstitch.bak" -Force
        }
        [xml]$xml = Get-Content $PrefsPath -Encoding UTF8
        $opts = $xml.SelectSingleNode("//group[@id='options']")
        if ($opts) {
            $kb = $opts.SelectSingleNode("group[@id='kbshortcuts']")
            if (-not $kb) {
                $kb = $xml.CreateElement("group")
                $kb.SetAttribute("id", "kbshortcuts")
                $opts.AppendChild($kb) | Out-Null
            }
            $kb.SetAttribute("shortcutfile", "default.xml")
            $kb.SetAttribute("modifiers", "1")

            # Touchpad-friendly scrolling: 2-finger swipe = smooth Pan (X & Y), Pinch (Ctrl+Scroll) = Zoom!
            $scr = $opts.SelectSingleNode("group[@id='scrolling']")
            if (-not $scr) {
                $scr = $xml.CreateElement("group")
                $scr.SetAttribute("id", "scrolling")
                $opts.AppendChild($scr) | Out-Null
            }
            $scr.SetAttribute("wheelzooms", "0")
        }
        $xml.Save($PrefsPath)
        Write-Host "  [OK] Activat profilul default.xml + navigare Touchpad (2 degete = Pan, Pinch = Zoom) in preferences.xml" -ForegroundColor Green
    }
}

# 5. Run Ink/Stitch beginner-friendly Romanian tooltips patcher if Ink/Stitch is installed
$Py = Get-Command python -ErrorAction SilentlyContinue
if ($Py) {
    Write-Host "`n=== Verificare Ink/Stitch Tooltips RO ===" -ForegroundColor Cyan
    & $Py.Source (Join-Path $SrcDir "actualizeaza_explicatii_inkstitch.py")
}

Write-Host "`nINSTALARE COMPLETA! Reporneste Inkscape ca sa activezi profilul Illustrator si meniul Extensions -> BurnStitch." -ForegroundColor Yellow
