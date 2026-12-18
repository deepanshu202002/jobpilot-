# Start the hardened MyPiAgent gateway in the foreground on Windows.
# Uses untracked local config from %USERPROFILE%\.inkbox-pi\config.json and environment variables.
$ErrorActionPreference = 'Stop'

$repoRoot = Split-Path -Parent $PSScriptRoot
Push-Location $repoRoot
try {
  Write-Host "Running hardened startup self-check..."
  node packages/mypi-gateway/dist/cli.js self-check
  if ($LASTEXITCODE -ne 0) {
    throw "Hardened startup self-check failed."
  }

  Write-Host "Starting hardened MyPiAgent gateway (Ctrl+C to stop)..."
  node packages/mypi-gateway/dist/cli.js run
} finally {
  Pop-Location
}
