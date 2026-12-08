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

$Listener = New-Object System.Net.Sockets.TcpListener([System.Net.IPAddress]::Loopback, $Port)
$Listener.Start()

Write-Host "LaserBurn Studio ruleaza la $Url (Windows PowerShell — fara instalari)" -ForegroundColor Cyan
Write-Host "Deschide adresa in Google Chrome sau Microsoft Edge pentru conectare USB GRBL." -ForegroundColor Gray
Write-Host "Apasa Ctrl+C pentru a opri serverul." -ForegroundColor Yellow

if (-not $env:NO_OPEN) {
    Start-Process $Url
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
            $Stream.ReadTimeout = 3000
            $Reader = New-Object System.IO.StreamReader($Stream, [System.Text.Encoding]::ASCII, $false, 4096, $true)
            $RequestLine = $Reader.ReadLine()
            if (-not $RequestLine) { $Client.Close(); continue }
            while (($HeaderLine = $Reader.ReadLine()) -and $HeaderLine.Length -gt 0) { }

            $Parts = $RequestLine.Split(' ')
            $RawUrl = if ($Parts.Length -ge 2) { $Parts[1] } else { "/" }
            $PathOnly = ($RawUrl.Split('?')[0])
            if ($PathOnly -eq "/") { $PathOnly = "/index.html" }
            $RelPath = ([System.Uri]::UnescapeDataString($PathOnly.TrimStart('/')) -replace '/', '\')
            $FullPath = [System.IO.Path]::GetFullPath((Join-Path $Root $RelPath))

            if (-not $FullPath.StartsWith($Root, [System.StringComparison]::OrdinalIgnoreCase)) {
                $Body = [System.Text.Encoding]::UTF8.GetBytes("Forbidden")
                $Head = "HTTP/1.1 403 Forbidden`r`nContent-Length: $($Body.Length)`r`nConnection: close`r`n`r`n"
                $HeadBytes = [System.Text.Encoding]::ASCII.GetBytes($Head)
                $Stream.Write($HeadBytes, 0, $HeadBytes.Length)
                $Stream.Write($Body, 0, $Body.Length)
            } elseif (Test-Path $FullPath -PathType Leaf) {
                $Ext = [System.IO.Path]::GetExtension($FullPath).ToLowerInvariant()
                $Mime = if ($MimeTypes.ContainsKey($Ext)) { $MimeTypes[$Ext] } else { "application/octet-stream" }
                $Body = [System.IO.File]::ReadAllBytes($FullPath)
                $Head = "HTTP/1.1 200 OK`r`nContent-Type: $Mime`r`nCache-Control: no-cache`r`nContent-Length: $($Body.Length)`r`nConnection: close`r`n`r`n"
                $HeadBytes = [System.Text.Encoding]::ASCII.GetBytes($Head)
                $Stream.Write($HeadBytes, 0, $HeadBytes.Length)
                $Stream.Write($Body, 0, $Body.Length)
            } else {
                $Body = [System.Text.Encoding]::UTF8.GetBytes("Not Found")
                $Head = "HTTP/1.1 404 Not Found`r`nContent-Type: text/plain`r`nContent-Length: $($Body.Length)`r`nConnection: close`r`n`r`n"
                $HeadBytes = [System.Text.Encoding]::ASCII.GetBytes($Head)
                $Stream.Write($HeadBytes, 0, $HeadBytes.Length)
                $Stream.Write($Body, 0, $Body.Length)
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
