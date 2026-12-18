# Windows verification. Run fetch-rg.ps1 once before running this script.
[CmdletBinding()]
param()
$ErrorActionPreference = 'Stop'
$names = 'PATH','CGO_ENABLED','GOFLAGS','GOOS','GOARCH','ZCODE_CLONE_BIN','ZCODE_ASSETS_DIR'
$previous = @{}
foreach ($name in $names) { $previous[$name] = [Environment]::GetEnvironmentVariable($name) }
Push-Location (Join-Path $PSScriptRoot '..')
try {
    $go = (Get-Command go.exe).Source
    $env:CGO_ENABLED = '0'
    $env:GOFLAGS = '-buildvcs=false'
    $env:GOOS = 'windows'
    $env:GOARCH = 'amd64'
    if (!$env:ZCODE_ASSETS_DIR) { $env:ZCODE_ASSETS_DIR = (Resolve-Path .build/rg).Path }
    New-Item -ItemType Directory -Path .build -Force | Out-Null
    ./scripts/build-standalone.ps1
    $env:ZCODE_CLONE_BIN = (Resolve-Path bin/slim-zcode.exe).Path
    foreach ($mode in 'default','restricted') {
        if ($mode -eq 'restricted') {
            $env:PATH = "$env:SystemRoot\System32;$env:SystemRoot\System32\WindowsPowerShell\v1.0"
        }
        $path = ".build/$mode.log"
        & $go test -count=1 -v ./... *> $path
        $code = $LASTEXITCODE
        $lines = Get-Content $path
        $passes = @($lines -match '^\s*--- PASS:').Count
        $skips = @($lines -match '^\s*--- SKIP:').Count
        $lines | Select-String 'mutations'
        Write-Output "$mode exit=$code passed=$passes skipped=$skips"
        if ($code -or $skips -or !$passes) { Get-Content $path; throw "Incomplete test run in $path" }
    }
    $env:PATH = $previous['PATH']
    foreach ($target in 'windows-amd64','linux-amd64','linux-arm64','darwin-amd64','darwin-arm64') {
        $env:GOOS,$env:GOARCH = $target.Split('-')
        & $go vet ./...
        if ($LASTEXITCODE) { throw "vet failed for $target" }
        Write-Output "vet OK $target"
        if ($env:GOOS -eq 'windows') { continue }
        $dir = ".build/$target"
        New-Item -ItemType Directory -Force -Path $dir | Out-Null
        & $go test -c -o "$dir/" ./...
        if ($LASTEXITCODE) { throw "Test compilation failed for $target" }
        & $go build -trimpath -ldflags="-s -w" -o "$dir/slim-zcode" ./cmd/slim-zcode
        if ($LASTEXITCODE) { throw "Build failed for $target" }
        Write-Output "$target $((Get-Item "$dir/slim-zcode").Length) B"
    }
} finally {
    foreach ($name in $names) { [Environment]::SetEnvironmentVariable($name,$previous[$name]) }
    Pop-Location
}
