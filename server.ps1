param(
    [int]$Port = 8765
)

$ErrorActionPreference = "Stop"
$Root = [System.IO.Path]::GetFullPath((Split-Path -Parent $MyInvocation.MyCommand.Path))
$Url = "http://localhost:$Port/"

$MimeTypes = @{
    ".html"  = "text/html; charset=utf-8"
    ".css"   = "text/css; charset=utf-8"
    ".js"    = "application/javascript; charset=utf-8"
    ".mjs"   = "application/javascript; charset=utf-8"
    ".json"  = "application/json; charset=utf-8"
    ".svg"   = "image/svg+xml"
    ".png"   = "image/png"
    ".jpg"   = "image/jpeg"
    ".jpeg"  = "image/jpeg"
    ".ico"   = "image/x-icon"
    ".woff2" = "font/woff2"
}

function Find-EmbroideryEditor {
    $Candidates = @(
        "C:\Program Files (x86)\elna\EmbroideryEditor\EmbroideryEditor.exe",
        "C:\Program Files\elna\EmbroideryEditor\EmbroideryEditor.exe",
        "C:\Program Files (x86)\elna\Embroidery Editor\EmbroideryEditor.exe",
        "C:\Program Files (x86)\Janome\EmbroideryEditor\EmbroideryEditor.exe",
        "C:\Program Files\Janome\EmbroideryEditor\EmbroideryEditor.exe",
        "C:\Program Files (x86)\Janome\Embroidery Editor\EmbroideryEditor.exe"
    )
    foreach ($p in $Candidates) {
        if (Test-Path $p -PathType Leaf) { return $p }
    }
    return $null
}

$Listener = New-Object System.Net.Sockets.TcpListener([System.Net.IPAddress]::Loopback, $Port)
$Listener.Start()

Write-Host "LaserBurn Studio ruleaza la $Url (Windows PowerShell — fara instalari)" -ForegroundColor Cyan
Write-Host "Deschide adresa in Google Chrome sau Microsoft Edge pentru conectare USB GRBL & Elna EmbroideryEditor." -ForegroundColor Gray
Write-Host "Apasa Ctrl+C pentru a opri serverul." -ForegroundColor Yellow

if (-not $env:NO_OPEN) {
    Start-Process $Url
}

function Send-HttpResponse($Stream, [string]$Status, [string]$ContentType, [byte[]]$Body) {
    $Head = "HTTP/1.1 $Status`r`nContent-Type: $ContentType`r`nCache-Control: no-cache`r`nContent-Length: $($Body.Length)`r`nConnection: close`r`n`r`n"
    $HeadBytes = [System.Text.Encoding]::ASCII.GetBytes($Head)
    $Stream.Write($HeadBytes, 0, $HeadBytes.Length)
    if ($Body.Length -gt 0) { $Stream.Write($Body, 0, $Body.Length) }
}

try {
    while ($true) {
        if (-not $Listener.Pending()) {
            Start-Sleep -Milliseconds 30
            continue
        }
        $Client = $Listener.AcceptTcpClient()
        try {
            $Stream = $Client.GetStream()
            $Stream.ReadTimeout = 4000
            $Buf = New-Object byte[] 4096
            $Mem = New-Object System.IO.MemoryStream
            $HeaderEnd = -1

            while ($HeaderEnd -lt 0) {
                $Read = $Stream.Read($Buf, 0, $Buf.Length)
                if ($Read -le 0) { break }
                $Mem.Write($Buf, 0, $Read)
                $Arr = $Mem.ToArray()
                for ($i = 0; $i -le $Arr.Length - 4; $i++) {
                    if ($Arr[$i] -eq 13 -and $Arr[$i+1] -eq 10 -and $Arr[$i+2] -eq 13 -and $Arr[$i+3] -eq 10) {
                        $HeaderEnd = $i
                        break
                    }
                }
                if ($Arr.Length -gt 65536) { break }
            }
            if ($HeaderEnd -lt 0) { $Client.Close(); continue }

            $AllBytes = $Mem.ToArray()
            $HeaderText = [System.Text.Encoding]::ASCII.GetString($AllBytes, 0, $HeaderEnd)
            $HeaderLines = $HeaderText -split "`r`n"
            $Parts = $HeaderLines[0].Split(' ')
            $Method = $Parts[0].ToUpperInvariant()
            $RawUrl = if ($Parts.Length -ge 2) { $Parts[1] } else { "/" }
            $PathOnly = ($RawUrl.Split('?')[0])

            $Headers = @{}
            for ($h = 1; $h -lt $HeaderLines.Length; $h++) {
                $idx = $HeaderLines[$h].IndexOf(':')
                if ($idx -gt 0) {
                    $Headers[$HeaderLines[$h].Substring(0, $idx).Trim().ToLowerInvariant()] = $HeaderLines[$h].Substring($idx + 1).Trim()
                }
            }

            if ($Method -eq "GET" -and $PathOnly -eq "/api/local-capabilities") {
                $Exe = Find-EmbroideryEditor
                $Json = @{ localServer = $true; embroideryEditorFound = [bool]$Exe; embroideryEditorPath = $Exe } | ConvertTo-Json -Compress
                Send-HttpResponse $Stream "200 OK" "application/json; charset=utf-8" ([System.Text.Encoding]::UTF8.GetBytes($Json))
                $Stream.Flush()
                continue
            }

            if ($Method -eq "POST" -and $PathOnly -eq "/api/open-embroidery-editor") {
                $ContentLen = if ($Headers.ContainsKey("content-length")) { [int]$Headers["content-length"] } else { 0 }
                $BodyStart = $HeaderEnd + 4
                $BodyMem = New-Object System.IO.MemoryStream
                if ($AllBytes.Length -gt $BodyStart) {
                    $BodyMem.Write($AllBytes, $BodyStart, $AllBytes.Length - $BodyStart)
                }
                while ($BodyMem.Length -lt $ContentLen) {
                    $Read = $Stream.Read($Buf, 0, [Math]::Min($Buf.Length, $ContentLen - [int]$BodyMem.Length))
                    if ($Read -le 0) { break }
                    $BodyMem.Write($Buf, 0, $Read)
                }
                $RawName = if ($Headers.ContainsKey("x-filename")) { $Headers["x-filename"] } else { "broderie.jef" }
                $SafeName = (($RawName -replace '[^a-zA-Z0-9_-]', '_') -replace '_jef$', '') + ".jef"
                $OutDir = Join-Path ([System.IO.Path]::GetTempPath()) "LaserBurn_Elna"
                if (-not (Test-Path $OutDir)) { New-Item -ItemType Directory -Path $OutDir | Out-Null }
                $OutPath = Join-Path $OutDir $SafeName
                [System.IO.File]::WriteAllBytes($OutPath, $BodyMem.ToArray())

                $Exe = Find-EmbroideryEditor
                if ($Exe) {
                    Start-Process -FilePath $Exe -ArgumentList "`"$OutPath`""
                } else {
                    Start-Process -FilePath $OutPath
                }

                $Json = @{ ok = $true; path = $OutPath; launchedVia = $(if ($Exe) { "EmbroideryEditor" } else { "default" }) } | ConvertTo-Json -Compress
                Send-HttpResponse $Stream "200 OK" "application/json; charset=utf-8" ([System.Text.Encoding]::UTF8.GetBytes($Json))
                $Stream.Flush()
                continue
            }

            if ($PathOnly -eq "/") { $PathOnly = "/index.html" }
            $RelPath = ([System.Uri]::UnescapeDataString($PathOnly.TrimStart('/')) -replace '/', '\')
            $FullPath = [System.IO.Path]::GetFullPath((Join-Path $Root $RelPath))

            if (-not $FullPath.StartsWith($Root, [System.StringComparison]::OrdinalIgnoreCase)) {
                Send-HttpResponse $Stream "403 Forbidden" "text/plain" ([System.Text.Encoding]::UTF8.GetBytes("Forbidden"))
            } elseif (Test-Path $FullPath -PathType Leaf) {
                $Ext = [System.IO.Path]::GetExtension($FullPath).ToLowerInvariant()
                $Mime = if ($MimeTypes.ContainsKey($Ext)) { $MimeTypes[$Ext] } else { "application/octet-stream" }
                Send-HttpResponse $Stream "200 OK" $Mime ([System.IO.File]::ReadAllBytes($FullPath))
            } else {
                Send-HttpResponse $Stream "404 Not Found" "text/plain" ([System.Text.Encoding]::UTF8.GetBytes("Not Found"))
            }
            $Stream.Flush()
        } catch {
            # Ignore client abort / broken pipe
        } finally {
            $Client.Close()
        }
    }
} finally {
    $Listener.Stop()
}
