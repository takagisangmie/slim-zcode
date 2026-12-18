param([string]$Assets = $env:ZCODE_ASSETS_DIR)
$ErrorActionPreference = 'Stop'
$old = $env:CGO_ENABLED
Push-Location (Join-Path $PSScriptRoot '..')
try {
    if (!$Assets) { $Assets = Join-Path $PWD.Path '.build/rg' }
    $env:CGO_ENABLED = '0'
    New-Item -ItemType Directory -Force -Path bin | Out-Null
    $raw = Join-Path $PWD.Path ('bin\base-' + [guid]::NewGuid() + '.exe')
    go version
    go build -buildvcs=false -trimpath -ldflags="-s -w" -o $raw ./cmd/slim-zcode
    if ($LASTEXITCODE) { throw 'Compilation failed' }
    go run -buildvcs=false ./cmd/pack-overlay -in $raw -assets $Assets -out bin/slim-zcode.exe
    if ($LASTEXITCODE) { throw 'Packing failed' }
    $exe = Get-Item -LiteralPath bin/slim-zcode.exe
    $digest = (Get-FileHash -LiteralPath $exe.FullName).Hash
    Set-Content -LiteralPath bin/SHA256SUMS.txt -Encoding ascii -Value "$($digest.ToLowerInvariant())  $($exe.Name)"
    Write-Output "$($exe.Name) $($exe.Length) B SHA256 $digest"
} finally {
    if ($raw -and (Test-Path -LiteralPath $raw)) { Remove-Item -LiteralPath $raw }
    $env:CGO_ENABLED = $old
    Pop-Location
}
