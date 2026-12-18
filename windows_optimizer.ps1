param([switch]$Stop, [ValidateRange(1024,65535)][int]$Port = 18000)
$ErrorActionPreference = 'Stop'
$root = Join-Path $PSScriptRoot 'optimizer'
$python = Join-Path $root '.venv\Scripts\python.exe'
$supervisor = Join-Path $root 'scripts\windows_optimizer_host.py'
$logs = Join-Path $PSScriptRoot 'logs'
$name = if ($Port -eq 18000) { 'optimizer-windows' } else { "optimizer-windows-$Port" }
$state = Join-Path $logs "$name.json"
$log = Join-Path $logs "$name.log"
$url = "http://127.0.0.1:$Port/health"

function Get-OptimizerListener {
    $listener = [System.Net.NetworkInformation.IPGlobalProperties]::GetIPGlobalProperties().GetActiveTcpListeners() |
        Where-Object { $_.Port -eq $Port -and $_.Address.ToString() -in @('127.0.0.1','0.0.0.0','::') }
    if ($listener) {
        return (Get-NetTCPConnection -State Listen -LocalPort $Port |
            Where-Object LocalAddress -in '127.0.0.1','0.0.0.0','::' | Select-Object -First 1).OwningProcess
    }
}

function Test-OptimizerOwner([int]$ListenerId, [int]$RootId) {
    # Both the venv launcher and Uvicorn can have their own python.exe PID.
    for ($depth = 0; $depth -lt 5 -and $ListenerId; $depth++) {
        if ($ListenerId -eq $RootId) { return $true }
        $ListenerId = (Get-CimInstance Win32_Process -Filter "ProcessId=$ListenerId").ParentProcessId
    }
    return $false
}

$mutex = [System.Threading.Mutex]::new($false, "Local\TmsOptimizerLauncher$Port")
$locked = $false
try {
    try { $locked = $mutex.WaitOne(65000) }
    catch [System.Threading.AbandonedMutexException] { $locked = $true }
    if (-not $locked) { throw 'Another optimizer launcher is still running.' }
    $server = $null
    if (Test-Path -LiteralPath $state) {
        $saved = Get-Content -LiteralPath $state -Raw | ConvertFrom-Json
        $server = Get-Process -Id $saved.id -ErrorAction SilentlyContinue
        if ($server -and ($server.StartTime.ToFileTimeUtc() -ne $saved.started -or $server.Path -ne $python)) {
            $server = $null
        }
    }
    if ($Stop -and $server -and ([System.Net.NetworkInformation.IPGlobalProperties]::GetIPGlobalProperties().GetActiveTcpListeners().Port -contains $Port)) {
        $health = Invoke-RestMethod -Uri $url -TimeoutSec 5
        if ($health.active_jobs -gt 0) { throw 'Optimizer is busy. Wait for running jobs before stopping or rebuilding.' }
    }
    $listenerId = Get-OptimizerListener
    if ($listenerId -and (!$server -or !(Test-OptimizerOwner $listenerId $server.Id))) {
        throw "Port $Port belongs to an unmanaged process (PID $listenerId). Close that instance before starting TMS."
    }
    if ($Stop) {
        if ($server) {
            if ($listenerId) {
                $health = Invoke-RestMethod -Uri $url -TimeoutSec 5
                if ($health.active_jobs -gt 0) { throw 'Optimizer is busy. Wait for running jobs before stopping or rebuilding.' }
            }
            Add-Content -LiteralPath $log -Value "$([DateTime]::UtcNow.ToString('o')) stop requested pid=$($server.Id)"
            & taskkill.exe /PID $server.Id /T /F
            if ($LASTEXITCODE -ne 0) { throw 'Could not stop Windows optimizer.' }
        }
        if (Test-Path -LiteralPath $state) { Remove-Item -LiteralPath $state }
        return
    }
    if (-not $server) {
        if (-not (Test-Path -LiteralPath $python)) { throw 'Missing optimizer\.venv. See README.md.' }
        New-Item -ItemType Directory -Force -Path $logs | Out-Null
        # WMI starts a hidden process outside the terminal's process tree.
        $startup = New-CimInstance -ClassName Win32_ProcessStartup -ClientOnly -Property @{ShowWindow=[uint16]0}
        $created = Invoke-CimMethod -ClassName Win32_Process -MethodName Create -Arguments @{
            CommandLine = ('"{0}" "{1}" {2} "{3}"' -f $python, $supervisor, $Port, $log)
            CurrentDirectory = $root
            ProcessStartupInformation = $startup
        }
        if ($created.ReturnValue -ne 0) { throw "Cannot start optimizer host (WMI $($created.ReturnValue))." }
        $server = Get-Process -Id $created.ProcessId
        @{id=$server.Id; started=$server.StartTime.ToFileTimeUtc()} | ConvertTo-Json | Set-Content -LiteralPath $state
    }
    for ($i = 0; $i -lt 60; $i++) {
        if ($server.HasExited) { throw "Optimizer host exited. Check $log" }
        try { $health = Invoke-RestMethod -Uri $url -TimeoutSec 2 }
        catch { Start-Sleep -Seconds 1; continue }
        if ($health.service -eq 'optimizer' -and $health.status -eq 'ok' -and !$server.HasExited -and
            (Test-OptimizerOwner (Get-OptimizerListener) $server.Id)) {
            Write-Host "Windows optimizer ready at $url (host PID $($server.Id))"
            return
        }
        throw "Unexpected service on port $Port."
    }
    throw 'Windows optimizer did not become ready.'
} finally {
    if ($locked) { $mutex.ReleaseMutex() }
    $mutex.Dispose()
}
