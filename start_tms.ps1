param(
    [switch]$Stop,
    [switch]$NoBrowser,
    [switch]$Build
)
$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = [System.Text.UTF8Encoding]::new()
$taskRoot = $PSScriptRoot
$taskEnv = Join-Path $taskRoot 'backend/.env'
$taskCompose = Join-Path $taskRoot 'compose.yaml'
$taskComposeArgs = @('compose', '--env-file', $taskEnv, '-f', $taskCompose)
$taskLocalImages = @('tms-backend:local', 'tms-frontend:local', 'tms-optimizer:local')

try {
    if (-not (Test-Path -LiteralPath $taskEnv)) { throw 'Missing backend/.env: this is the main configuration file.' }
    if (-not (Get-Command docker -ErrorAction SilentlyContinue)) { throw 'Install and open Docker Desktop first.' }
    docker info --format '{{.ServerVersion}}' 2>$null | Out-Null
    if ($LASTEXITCODE -ne 0) { throw 'Docker Engine is not ready. Open Docker Desktop and try again.' }

    if ($Stop) {
        & docker @taskComposeArgs stop
        if ($LASTEXITCODE -ne 0) { throw 'Could not stop all services.' }
        Write-Host 'Main services stopped. Containers and data are preserved.' -ForegroundColor Green
        exit 0
    }

    & docker @taskComposeArgs config --quiet
    if ($LASTEXITCODE -ne 0) { throw 'Invalid compose.yaml or backend/.env configuration.' }

    $missingImages = @()
    foreach ($img in $taskLocalImages) {
        & docker image inspect $img *> $null
        if ($LASTEXITCODE -ne 0) {
            $missingImages += $img
        }
    }
    $shouldBuild = $Build.IsPresent -or ($missingImages.Count -gt 0)

    Write-Host 'Starting main application: project-logictists in Docker Desktop.' -ForegroundColor Cyan
    if ($shouldBuild) {
        if ($Build) {
            Write-Host 'Building Docker images (-Build requested)...' -ForegroundColor Yellow
        } else {
            Write-Host ("Building missing Docker images: " + ($missingImages -join ', ')) -ForegroundColor Yellow
        }
        $taskPreviousParallel = $env:COMPOSE_PARALLEL_LIMIT
        try {
            $env:COMPOSE_PARALLEL_LIMIT = '1'
            & docker @taskComposeArgs build
            if ($LASTEXITCODE -ne 0) { throw 'Build failed. See the error above. No migration or seed was run.' }
        } finally {
            $env:COMPOSE_PARALLEL_LIMIT = $taskPreviousParallel
        }
        & docker @taskComposeArgs up -d --wait --wait-timeout 180
    } else {
        Write-Host 'Reusing existing Docker images (pass -Build to rebuild after code changes).' -ForegroundColor Green
        & docker @taskComposeArgs up -d --no-build --wait --wait-timeout 180
    }
    if ($LASTEXITCODE -ne 0) { throw 'A service is not ready. Check docker compose logs as described in README.' }
    & docker @taskComposeArgs ps
    Write-Host 'Main web: http://localhost:5173' -ForegroundColor Green
    Write-Host 'Configuration: backend/.env. No automatic migration or test-account seed.'
    Write-Host 'Rebuild after pulling/editing code: .\start_tms.ps1 -Build'
    Write-Host 'Stop: powershell -ExecutionPolicy Bypass -File .\start_tms.ps1 -Stop'
    if (-not $NoBrowser) { Start-Process 'http://localhost:5173' }
} catch {
    Write-Host ('Error: ' + $_.Exception.Message) -ForegroundColor Red
    exit 1
}
