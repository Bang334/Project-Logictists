param([switch]$Stop)
$ErrorActionPreference = 'Stop'
$root = Join-Path $PSScriptRoot 'optimizer'
$python = Join-Path $root '.venv\Scripts\python.exe'
$logs = Join-Path $PSScriptRoot 'logs'
$state = Join-Path $logs 'optimizer-windows.json'
$url = 'http://127.0.0.1:18000/health'
$server = $null
if (Test-Path -LiteralPath $state) {
    $saved = Get-Content -LiteralPath $state -Raw | ConvertFrom-Json
    $server = Get-Process -Id $saved.id -ErrorAction SilentlyContinue
    if ($server -and ($server.StartTime.ToFileTimeUtc() -ne $saved.started -or $server.Path -ne $python)) {
        $server = $null
    }
}
if ($Stop) {
    if ($server) {
        & taskkill.exe /PID $server.Id /T /F
        if ($LASTEXITCODE -ne 0) { throw 'Could not stop Windows optimizer.' }
    }
    if (Test-Path -LiteralPath $state) { Remove-Item -LiteralPath $state }
    return
}
if (-not $server) {
    if (-not (Test-Path -LiteralPath $python)) { throw 'Missing optimizer\.venv. See README.md.' }
    New-Item -ItemType Directory -Force -Path $logs | Out-Null
    $server = Start-Process -FilePath $python -WorkingDirectory $root -WindowStyle Hidden -PassThru `
        -ArgumentList '-m uvicorn app.main:app --host 127.0.0.1 --port 18000 --timeout-keep-alive 75 --no-access-log' `
        -RedirectStandardError (Join-Path $logs 'optimizer-windows.log')
    @{id=$server.Id; started=$server.StartTime.ToFileTimeUtc()} | ConvertTo-Json | Set-Content -LiteralPath $state
}
for ($i = 0; $i -lt 60; $i++) {
    if ($server.HasExited) { throw 'Windows optimizer exited. Check logs/optimizer-windows.log.' }
    try {
        $health = Invoke-RestMethod -Uri $url -TimeoutSec 2
        if ($health.service -eq 'optimizer' -and $health.status -eq 'ok' -and -not $server.HasExited) {
            Write-Host "Windows optimizer ready at $url (PID $($server.Id))"
            return
        }
    } catch { Write-Verbose $_.Exception.Message }
    Start-Sleep -Seconds 1
}
throw 'Windows optimizer did not become ready.'
