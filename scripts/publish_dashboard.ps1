$ErrorActionPreference = "Stop"

$repo = (Resolve-Path (Join-Path $PSScriptRoot "..")).Path
$safeRepo = $repo.Replace("\", "/")
$pythonCandidates = @(
    "C:\Users\Administrator\AppData\Local\hermes\hermes-agent\venv\Scripts\python.exe",
    (Get-Command python -ErrorAction SilentlyContinue | Select-Object -ExpandProperty Source -First 1)
) | Where-Object { $_ -and (Test-Path -LiteralPath $_) }

if (-not $pythonCandidates) {
    throw "Python was not found. Set up the Hermes Python environment first."
}

$python = $pythonCandidates[0]
$exporter = Join-Path $repo "scripts\export_dashboard.py"
$dataFile = Join-Path $repo "data\dashboard.json"

& $python $exporter
if ($LASTEXITCODE -ne 0) {
    throw "Dashboard export failed with exit code $LASTEXITCODE."
}

Push-Location $repo
try {
    & git -c "safe.directory=$safeRepo" add "data/dashboard.json"
    & git -c "safe.directory=$safeRepo" diff --cached --quiet
    if ($LASTEXITCODE -eq 0) {
        Write-Host "Dashboard data has not changed; nothing to publish."
        exit 0
    }

    $stamp = Get-Date -Format "yyyy-MM-dd HH:mm"
    & git -c "safe.directory=$safeRepo" commit -m "data: refresh dashboard $stamp"
    if ($LASTEXITCODE -ne 0) {
        throw "Git commit failed with exit code $LASTEXITCODE."
    }

    & git -c "safe.directory=$safeRepo" push
    if ($LASTEXITCODE -ne 0) {
        throw "Git push failed with exit code $LASTEXITCODE."
    }

    Write-Host "Published: https://weige582818.github.io/duanxianlianban/"
    Write-Host "GitHub Pages usually refreshes within one minute."
}
finally {
    Pop-Location
}
