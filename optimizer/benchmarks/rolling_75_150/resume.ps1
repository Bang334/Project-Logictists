param([switch]$Check, [ValidateRange(1,2)][int]$Workers=1)
$ErrorActionPreference = 'Stop'
$root = (Resolve-Path "$PSScriptRoot/../..").Path
$python = Join-Path $root '.venv/Scripts/python.exe'
if (!(Test-Path -LiteralPath $python)) {
    py -3.12 -m venv "$root/.venv"
    if ($LASTEXITCODE) { throw 'Python 3.12 required' }
    & $python -m pip install -r "$root/requirements.txt"
    if ($LASTEXITCODE) { throw 'Could not install requirements' }
}
$env:PYTHONPATH = $root
$env:PYTHONHASHSEED = '0'
$env:OPENBLAS_NUM_THREADS = '1'
$env:OMP_NUM_THREADS = '1'
$env:BENCH_WORKERS = "$Workers"
$runnerArgs = @('-X','utf8','-u',"$PSScriptRoot/bench.py")
if ($Check) { $runnerArgs += '--check' }
$null = New-Item -ItemType Directory -Force -Path "$PSScriptRoot/work"
$guard = [IO.File]::Open("$PSScriptRoot/work/running.lock",'OpenOrCreate','ReadWrite','None')
try {
    & $python @runnerArgs
    if ($LASTEXITCODE) { throw 'Check the benchmark logs in work/' }
} finally { $guard.Dispose() }
