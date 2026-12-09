param([switch]$ConfirmPilot)
$ErrorActionPreference = 'Stop'
if (-not $ConfirmPilot) { throw 'This builds a draft-only test installer, not a production ERP. Supply -ConfirmPilot.' }
$desktop = Split-Path -Parent $PSScriptRoot
Push-Location $desktop
try {
    if (-not (Test-Path 'package-lock.json')) { throw 'Generate and review the desktop package-lock.json first.' }
    & npm.cmd ci
    if ($LASTEXITCODE -ne 0) { throw 'npm ci failed' }
    & npm.cmd test
    if ($LASTEXITCODE -ne 0) { throw 'Desktop tests failed' }
    # Do not modify dependencies automatically or ignore advisories.
    & npm.cmd audit --audit-level=high
    if ($LASTEXITCODE -ne 0) { throw 'High/critical audit gate failed or registry unavailable. Review advisory report before packaging.' }
    & npm.cmd run package:win
    if ($LASTEXITCODE -ne 0) { throw 'Windows packaging failed' }
    $files = @(Get-ChildItem -Path '.\release' -Filter '*.exe' -File)
    if ($files.Count -eq 0) { throw 'No installer was produced' }
    foreach ($file in $files) {
        $signature = Get-AuthenticodeSignature -FilePath $file.FullName
        [PSCustomObject]@{ Installer=$file.Name; SHA256=(Get-FileHash $file.FullName -Algorithm SHA256).Hash; Signature=$signature.Status }
        if ($signature.Status -ne 'Valid') { Write-Warning 'Unsigned or invalid signature: local testing only. Do not distribute this installer.' }
    }
    Write-Host 'Draft-only pilot artifact. Not approved for production deployment.'
} finally { Pop-Location }
