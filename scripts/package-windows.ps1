$ErrorActionPreference = 'Stop'

$Root = Split-Path -Parent $PSScriptRoot
node (Join-Path $Root 'scripts/build-windows-helpers.js')
if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }
node (Join-Path $Root 'scripts/package-windows.js') @args
exit $LASTEXITCODE
