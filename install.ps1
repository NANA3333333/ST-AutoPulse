param([Parameter(Mandatory=$true)][string]$Root)
$ErrorActionPreference = "Stop"
& node (Join-Path $PSScriptRoot 'scripts/install.cjs') $Root
exit $LASTEXITCODE
