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
$publisher = Join-Path $repo "scripts\publish_to_supabase.py"

& $python $exporter
if ($LASTEXITCODE -ne 0) {
    throw "Dashboard export failed with exit code $LASTEXITCODE."
}

& $python $publisher
if ($LASTEXITCODE -ne 0) {
    throw "Supabase publish failed with exit code $LASTEXITCODE."
}

Write-Host "Published: https://weige582818.github.io/duanxianlianban/"
Write-Host "Members can refresh the dashboard to see the latest data."
