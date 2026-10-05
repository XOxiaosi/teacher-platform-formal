param(
    [string]$DataDirectory = (Join-Path $env:USERPROFILE '.codex\local-data\teacher-platform-a04-20261003'),
    [string]$RuntimeRoot = 'D:\xiaosi\teacher-platform-formal\.data\tools',
    [string]$ProcessHelper = 'D:\xiaosi\personal-health\scripts\Start-IndependentProcess.ps1'
)
$ErrorActionPreference = 'Stop'
$projectRoot = (Resolve-Path -LiteralPath (Join-Path $PSScriptRoot '..')).Path
$nodeDirectory = Join-Path $RuntimeRoot 'node-v22.19.0-win-x64'
$postgresDirectory = Join-Path $RuntimeRoot 'postgresql17\pgsql\bin'
$nodeExe = Join-Path $nodeDirectory 'node.exe'
foreach ($path in @($nodeExe, (Join-Path $postgresDirectory 'pg_ctl.exe'), $ProcessHelper)) {
    if (-not (Test-Path -LiteralPath $path -PathType Leaf)) { throw 'Existing local runtime unavailable; no replacement was created.' }
}
. $ProcessHelper
$DataDirectory = (Resolve-Path -LiteralPath $DataDirectory).Path
$marker = Get-Content -LiteralPath (Join-Path $DataDirectory 'connected-local.json') -Raw | ConvertFrom-Json
if ($marker.kind -ne 'teacher-platform-connected-local/v1' -or
    -not [string]::Equals($marker.directory, $DataDirectory, [StringComparison]::OrdinalIgnoreCase)) { throw 'Local data marker mismatch.' }
foreach ($path in @('packages\backend\dist\index.js', 'packages\frontend\dist\index.html', 'packages\admin\dist\index.html')) {
    if (-not (Test-Path -LiteralPath (Join-Path $projectRoot $path) -PathType Leaf)) { throw 'Build the current release before starting.' }
}

function Get-OwnedListener {
    param([int]$Port, [string]$Expected)
    $listeners = @(Get-NetTCPConnection -State Listen -LocalPort $Port -ErrorAction SilentlyContinue)
    if (-not $listeners.Count) { return $null }
    if ($listeners.Count -ne 1 -or $listeners[0].LocalAddress -ne '127.0.0.1') { throw "Port $Port is owned by another service." }
    $process = Get-CimInstance Win32_Process -Filter "ProcessId=$($listeners[0].OwningProcess)"
    if ($process.ExecutablePath -ne $nodeExe -or -not $process.CommandLine.Contains($Expected)) { throw "Port $Port is owned by another service." }
    return $process
}
function Wait-LocalReady {
    param([string]$Url, [int]$Attempts = 60)
    for ($attempt = 0; $attempt -lt $Attempts; $attempt++) {
        try {
            $reply = Invoke-RestMethod -Uri $Url -TimeoutSec 2
            if ($reply.ok -eq $true -and $reply.data.status -eq 'ready') { return }
        } catch {}
        Start-Sleep -Milliseconds 500
    }
    throw 'Local teacher service did not become ready; data was preserved.'
}
function Assert-BackendDataOwner {
    param($Backend)
    $launcher = Get-CimInstance Win32_Process -Filter "ProcessId=$($Backend.ParentProcessId)" -ErrorAction SilentlyContinue
    $launcherPath = Join-Path $projectRoot 'scripts\start-connected-local.mjs'
    if (-not $launcher -or $launcher.ExecutablePath -ne $nodeExe -or
        -not $launcher.CommandLine.Replace('/', '\').Contains(('"'+$launcherPath+'"')) -or
        -not $launcher.CommandLine.Replace('/', '\').Contains(('"'+$DataDirectory+'"'))) {
        throw 'Existing backend belongs to a different data launcher; no process was stopped.'
    }
}
$oldPath = $env:Path
try {
    $env:Path = "$nodeDirectory;$postgresDirectory;$oldPath"
    $backend = Get-OwnedListener -Port 3001 -Expected (Join-Path $projectRoot 'packages\backend\dist\index.js')
    if ($backend) { Assert-BackendDataOwner -Backend $backend }
    if (-not $backend) {
        if (Get-NetTCPConnection -State Listen -LocalPort $marker.port -ErrorAction SilentlyContinue) { throw 'Local database is still owned by an earlier launcher; no process was stopped.' }
        $child = Start-IndependentProcess -FilePath $nodeExe -ArgumentList @(('"'+(Join-Path $projectRoot 'scripts\start-connected-local.mjs')+'"'), ('"'+$DataDirectory+'"')) -WorkingDirectory $projectRoot -RedirectStandardOutput (Join-Path $DataDirectory 'desktop-backend.out.log') -RedirectStandardError (Join-Path $DataDirectory 'desktop-backend.err.log')
        @{pid=$child.Id;source=$projectRoot;data=$DataDirectory} | ConvertTo-Json | Set-Content -LiteralPath (Join-Path $DataDirectory 'desktop-backend-process.json') -Encoding UTF8
    }
    Wait-LocalReady -Url 'http://127.0.0.1:3001/api/v1/health/ready'
    $web = Get-OwnedListener -Port 7513 -Expected (Join-Path $projectRoot 'scripts\serve-local-desktop.mjs')
    if (-not $web) {
        $child = Start-IndependentProcess -FilePath $nodeExe -ArgumentList @(('"'+(Join-Path $projectRoot 'scripts\serve-local-desktop.mjs')+'"')) -WorkingDirectory $projectRoot -RedirectStandardOutput (Join-Path $DataDirectory 'desktop-web.out.log') -RedirectStandardError (Join-Path $DataDirectory 'desktop-web.err.log')
        @{pid=$child.Id;source=$projectRoot} | ConvertTo-Json | Set-Content -LiteralPath (Join-Path $DataDirectory 'desktop-web-process.json') -Encoding UTF8
    }
    Wait-LocalReady -Url 'http://127.0.0.1:7513/api/v1/health/ready'
    Write-Output 'Teacher desktop is ready at http://127.0.0.1:7513/#/agent. Existing local data preserved.'
} finally { $env:Path = $oldPath }
