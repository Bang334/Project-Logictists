# ========================================================================
#          HỆ THỐNG QUẢN TRỊ & ĐIỀU PHỐI VẬN TẢI (TMS LOGISTICS)
# ========================================================================
[Console]::OutputEncoding = [System.Text.Encoding]::UTF8
try {
    $host.UI.RawUI.WindowTitle = "[TMS Logistics] Trình Quản Lý Dịch Vụ"
} catch {}

Write-Host "========================================================================" -ForegroundColor Cyan
Write-Host "       HỆ THỐNG QUẢN TRỊ & ĐIỀU PHỐI VẬN TẢI - TMS LOGISTICS            " -ForegroundColor Yellow
Write-Host "========================================================================" -ForegroundColor Cyan
Write-Host ""

$ROOT_DIR = if ($PSScriptRoot) { $PSScriptRoot } else { "e:\Projects\Coursework\Project-Logictists" }
$optimizerPort = 8000
$optimizerUrl = $env:OPTIMIZER_URL
$backendEnv = Join-Path $ROOT_DIR 'backend/.env'
if (-not $optimizerUrl -and (Test-Path -LiteralPath $backendEnv)) {
    $optimizerSetting = Select-String -LiteralPath $backendEnv -Pattern '^\s*OPTIMIZER_URL\s*=\s*(.*)$' | Select-Object -First 1
    if ($optimizerSetting) {
        $optimizerUrl = $optimizerSetting.Matches[0].Groups[1].Value.Trim().Trim('"', "'")
    }
}
$optimizerEndpoint = $null
if ($optimizerUrl -and [Uri]::TryCreate($optimizerUrl, [UriKind]::Absolute, [ref]$optimizerEndpoint) -and $optimizerEndpoint.IsLoopback) {
    $optimizerPort = $optimizerEndpoint.Port
}
$PORTS = @(4000, 5173, $optimizerPort)

function Start-TMSDependencies {
    $services = @('redis')
    $routingUrl = $env:VALHALLA_URL
    if (-not $routingUrl -and (Test-Path -LiteralPath $backendEnv)) {
        $routingSetting = Select-String -LiteralPath $backendEnv -Pattern '^\s*VALHALLA_URL\s*=\s*(.*)$' | Select-Object -First 1
        if ($routingSetting) {
            $routingUrl = $routingSetting.Matches[0].Groups[1].Value.Trim().Trim('"', "'")
        }
    }
    $routingEndpoint = $null
    if ($routingUrl -and [Uri]::TryCreate($routingUrl, [UriKind]::Absolute, [ref]$routingEndpoint) -and
        $routingEndpoint.IsLoopback -and $routingEndpoint.Port -eq 8002) {
        $services += 'valhalla'
    }
    docker compose -f "$ROOT_DIR\compose.yaml" up -d @services
    if ($LASTEXITCODE -ne 0) {
        throw "Không khởi động được dịch vụ TMS qua Docker Compose."
    }
}

function Stop-TMSPorts {
    Write-Host "  -> Đang quét và giải phóng các dịch vụ TMS..." -ForegroundColor Yellow

    # 1. Tắt theo cổng 4000, 5173, 8000
    foreach ($port in $PORTS) {
        try {
            $connections = Get-NetTCPConnection -LocalPort $port -ErrorAction SilentlyContinue
            if ($connections) {
                $pids = $connections | Select-Object -ExpandProperty OwningProcess -Unique
                foreach ($procId in $pids) {
                    if ($procId -and $procId -ne 0 -and $procId -ne $PID) {
                        $proc = Get-Process -Id $procId -ErrorAction SilentlyContinue
                        $procName = if ($proc) { $proc.ProcessName } else { "Unknown" }
                        Write-Host "     * Ngắt tiến trình [$procName] (PID: $procId) trên cổng $port..." -ForegroundColor Yellow
                        Stop-Process -Id $procId -Force -ErrorAction SilentlyContinue
                    }
                }
            }
        } catch {}
        try {
            $netstatOutput = netstat -ano | Select-String ":$port\s+"
            foreach ($line in $netstatOutput) {
                $parts = $line.ToString().Trim() -split '\s+'
                $pidToKill = $parts[-1]
                if ($pidToKill -and $pidToKill -match '^\d+$' -and [int]$pidToKill -ne 0 -and [int]$pidToKill -ne $PID) {
                    taskkill /F /PID $pidToKill 2>$null
                }
            }
        } catch {}
    }

    # 2. Tắt triệt để các tiến trình Node/Python ngầm thuộc dự án TMS
    try {
        $tmsProcs = Get-CimInstance Win32_Process -ErrorAction SilentlyContinue | Where-Object {
            $_.ProcessId -ne $PID -and (
                ($_.Name -in @('node.exe', 'python.exe') -and $_.CommandLine -like "*Project-Logictists*") -or
                ($_.Name -eq 'powershell.exe' -and $_.CommandLine -like "*[TMS]*" -and $_.ProcessId -ne $PID)
            )
        }
        foreach ($p in $tmsProcs) {
            Write-Host "     * Dọn tiến trình ngầm [$($p.Name)] (PID: $($p.ProcessId))..." -ForegroundColor Yellow
            Stop-Process -Id $p.ProcessId -Force -ErrorAction SilentlyContinue
        }
    } catch {}
}

try {
    $optimizerScript = Join-Path $ROOT_DIR 'start_optimizer.ps1'
    & $optimizerScript -Check

    # ------------------------------------------------------------------------
    # BƯỚC 1: GIẢI PHÓNG CÁC CỔNG MẠNG VÀ TIẾN TRÌNH CŨ
    # ------------------------------------------------------------------------
    Write-Host "[1/4] Đang kiểm tra và giải phóng các cổng mạng (4000, 5173, $optimizerPort)..." -ForegroundColor Cyan
    Stop-TMSPorts
    Start-Sleep -Seconds 1
    Start-TMSDependencies
    Write-Host "  [OK] Các cổng mạng đã sẵn sàng!" -ForegroundColor Green
    Write-Host ""

    # ------------------------------------------------------------------------
    # BƯỚC 2: KHỞI ĐỘNG PYTHON OPTIMIZATION ENGINE (PORT 8000)
    # ------------------------------------------------------------------------
    Write-Host "[2/4] Khởi động Python Optimization Engine (Port $optimizerPort)..." -ForegroundColor Cyan
    Start-Process powershell.exe -ArgumentList "-NoProfile", "-ExecutionPolicy", "Bypass", "-File", "`"$optimizerScript`"", "-Port", $optimizerPort -WindowStyle Hidden

    # ------------------------------------------------------------------------
    # BƯỚC 3: KHỞI ĐỘNG BACKEND NESTJS (PORT 4000)
    # ------------------------------------------------------------------------
    Write-Host "[3/4] Khởi động TMS Backend NestJS (Port 4000)..." -ForegroundColor Cyan
    $backendCmd = "cd '$ROOT_DIR\backend'; `$host.UI.RawUI.WindowTitle='[TMS] Backend API - Port 4000'; npm run start:dev"
    Start-Process powershell.exe -ArgumentList "-NoProfile", "-ExecutionPolicy", "Bypass", "-NoExit", "-Command", $backendCmd -WindowStyle Normal

    # ------------------------------------------------------------------------
    # BƯỚC 4: KHỞI ĐỘNG FRONTEND VITE + REACT (PORT 5173)
    # ------------------------------------------------------------------------
    Write-Host "[4/4] Khởi động TMS Frontend Vite + React (Port 5173)..." -ForegroundColor Cyan
    $frontendCmd = "cd '$ROOT_DIR\frontend'; `$host.UI.RawUI.WindowTitle='[TMS] Frontend Web - Port 5173'; npm run dev"
    Start-Process powershell.exe -ArgumentList "-NoProfile", "-ExecutionPolicy", "Bypass", "-NoExit", "-Command", $frontendCmd -WindowStyle Normal

    # ------------------------------------------------------------------------
    # CHỜ CÁC DỊCH VỤ KHỞI ĐỘNG
    # ------------------------------------------------------------------------
    Write-Host ""
    Write-Host "Đang kiểm tra kết nối các dịch vụ..." -ForegroundColor Yellow

    $services = @(
        @{ Name = "Redis Queue";      Port = 6379; Ready = $false },
        @{ Name = "Python Optimizer"; Port = $optimizerPort; Ready = $false },
        @{ Name = "Backend API";     Port = 4000; Ready = $false },
        @{ Name = "Frontend Web";    Port = 5173; Ready = $false }
    )

    $maxWaitSec = 45
    $startTime = Get-Date

    while (((Get-Date) - $startTime).TotalSeconds -lt $maxWaitSec) {
        $allReady = $true
        foreach ($s in $services) {
            if (-not $s.Ready) {
                try {
                    $tcp = Test-NetConnection -ComputerName 127.0.0.1 -Port $s.Port -InformationLevel Quiet -WarningAction SilentlyContinue
                    if ($tcp) {
                        $s.Ready = $true
                        Write-Host ("`n  [OK] " + $s.Name + " (Port " + $s.Port + ") đã sẵn sàng!") -ForegroundColor Green
                    } else {
                        $allReady = $false
                    }
                } catch {
                    $allReady = $false
                }
            }
        }

        if ($allReady) {
            break
        }
        Write-Host -NoNewline "."
        Start-Sleep -Seconds 1
    }

    Write-Host ""
    Write-Host ""
    Write-Host "========================================================================" -ForegroundColor Green
    Write-Host "       TẤT CẢ CÁC DỊCH VỤ ĐÃ KHỞI ĐỘNG XONG!                           " -ForegroundColor Green
    Write-Host "========================================================================" -ForegroundColor Green
    Write-Host "  - Frontend:   http://localhost:5173" -ForegroundColor White
    Write-Host "  - Backend:    http://localhost:4000" -ForegroundColor White
    Write-Host "  - Optimizer:  http://localhost:${optimizerPort}" -ForegroundColor White
    Write-Host "========================================================================" -ForegroundColor Green
    Write-Host "Đang tự động mở trình duyệt..." -ForegroundColor Cyan

    Start-Process "http://localhost:5173"

    Write-Host ""
    Write-Host "Hệ thống đang hoạt động trong các cửa sổ riêng biệt." -ForegroundColor Green
    Write-Host "Nhấn phím [Q] tại đây để tắt toàn bộ hệ thống khi làm việc xong." -ForegroundColor Yellow
    Write-Host "========================================================================" -ForegroundColor Cyan

    while ($true) {
        try {
            if (-not [Console]::IsInputRedirected -and [Console]::KeyAvailable) {
                $key = [Console]::ReadKey($true)
                if ($key.Key -eq [ConsoleKey]::Q) {
                    Write-Host ""
                    Write-Host "Đang dừng các cổng mạng và dịch vụ TMS..." -ForegroundColor Yellow
                    Stop-TMSPorts
                    Write-Host "Đã dừng toàn bộ dịch vụ! Tạm biệt." -ForegroundColor Green
                    Start-Sleep -Seconds 2
                    break
                }
            }
        } catch {}
        Start-Sleep -Milliseconds 500
    }

} catch {
    Write-Host ""
    Write-Host "[LỖI KHỞI ĐỘNG] $_" -ForegroundColor Red
    Write-Host "Chi tiết lỗi:" -ForegroundColor Red
    Write-Host $_.ScriptStackTrace -ForegroundColor Red
    Write-Host ""
    Write-Host "Nhấn phím bất kỳ để đóng cửa sổ..." -ForegroundColor Yellow
    try {
        if (-not [Console]::IsInputRedirected) {
            $null = [Console]::ReadKey($true)
        } else {
            Start-Sleep -Seconds 15
        }
    } catch {
        Start-Sleep -Seconds 15
    }
}
