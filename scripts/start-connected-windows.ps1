$ErrorActionPreference = 'Stop'
$projectRoot = Split-Path -Parent $PSScriptRoot
$nodeDirectory = Join-Path $projectRoot '.data\tools\node-v22.19.0-win-x64'
$postgresDirectory = Join-Path $projectRoot '.data\tools\postgresql17\pgsql\bin'
if (-not (Test-Path -LiteralPath (Join-Path $nodeDirectory 'node.exe'))) { throw 'Project Node 22 runtime is missing.' }
if (-not (Test-Path -LiteralPath (Join-Path $postgresDirectory 'pg_ctl.exe'))) { throw 'Project PostgreSQL 17 runtime is missing.' }
$env:Path = "$nodeDirectory;$postgresDirectory;$env:Path"
. (Join-Path $PSScriptRoot 'teacher-platform-support-paths.ps1')
$dataDirectory = Get-TeacherPlatformSupportPath -ProjectRoot $projectRoot -Kind NativeData
Push-Location $projectRoot
try {
    & (Join-Path $nodeDirectory 'node.exe') 'scripts/start-connected-local.mjs' $dataDirectory
    exit $LASTEXITCODE
} finally {
    Pop-Location
}
