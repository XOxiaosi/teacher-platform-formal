param(
    [string]$PrivateRoot = (Join-Path $env:USERPROFILE '.codex\local-data\teacher-platform-octop-20261203'),
    [string]$DeepSeekKeyFile
)
$ErrorActionPreference = 'Stop'
$project = (Resolve-Path -LiteralPath (Join-Path $PSScriptRoot '..')).Path
$nodeDirectory = Join-Path $project '.data\tools\node-v22.19.0-win-x64'
$postgresDirectory = Join-Path $project '.data\tools\postgresql17\pgsql\bin'
$node = Join-Path $nodeDirectory 'node.exe'
$python = Join-Path $PrivateRoot 'octop-runtime\Scripts\python.exe'
$data = Join-Path $PrivateRoot 'teacher-data'
$config = Join-Path $PrivateRoot 'octop-local.json'
$workspace = Join-Path $PrivateRoot 'runtime-workspace'
. (Join-Path $PSScriptRoot 'Start-IndependentProcess.ps1')

if (!(Test-Path -LiteralPath $node -PathType Leaf) -or !(Test-Path -LiteralPath (Join-Path $postgresDirectory 'pg_ctl.exe') -PathType Leaf)) {
    throw '找不到本项目现有的 Node 22 或 PostgreSQL 17 工具。'
}
if (!$DeepSeekKeyFile -and !(Test-Path -LiteralPath $config -PathType Leaf)) {
    throw '首次启动请通过 DeepSeekKeyFile 指定仓库外的凭据文件。'
}
if (!(Test-Path -LiteralPath $PrivateRoot)) { New-Item -ItemType Directory -Path $PrivateRoot | Out-Null }
$PrivateRoot = Resolve-IndependentDirectoryPath -Path $PrivateRoot
if ($PrivateRoot -eq $project -or $PrivateRoot.StartsWith(($project + '\'), [StringComparison]::OrdinalIgnoreCase)) {
    throw 'Octop 配置和数据必须保存在源码目录之外。'
}
if (!(Test-Path -LiteralPath $workspace)) { New-Item -ItemType Directory -Path $workspace | Out-Null }
if (!(Test-Path -LiteralPath $python -PathType Leaf)) {
    python -m venv (Join-Path $PrivateRoot 'octop-runtime')
    if ($LASTEXITCODE) { throw 'Octop Python 环境创建失败。' }
}
& $python -c 'from importlib.metadata import version; assert version("octop-harness") == "1.0.14"' 2>$null
if ($LASTEXITCODE) {
    & $python -m pip install 'octop==1.0.3b8' 'octop-harness==1.0.14'
    if ($LASTEXITCODE) { throw 'Octop 安装失败。' }
}
if ($DeepSeekKeyFile) {
    if (Get-NetTCPConnection -State Listen -LocalPort 17828 -ErrorAction SilentlyContinue) {
        throw '请从启动入口停止现有 Octop 后端，再修改凭据文件引用。'
    }
    $keyPath = Resolve-IndependentPhysicalPath -Path $DeepSeekKeyFile
    if ($keyPath.StartsWith(($project + '\'), [StringComparison]::OrdinalIgnoreCase)) { throw '凭据文件必须在源码目录之外。' }
    @{ python = $python; keyFile = $keyPath; workspace = $workspace } | ConvertTo-Json | Set-Content -LiteralPath $config -Encoding utf8NoBOM
}

function Start-LocalPart([int]$Port, [string]$Script, [string[]]$Arguments, [string]$LogName) {
    $listeners = @(Get-NetTCPConnection -State Listen -LocalPort $Port -ErrorAction SilentlyContinue)
    if ($listeners.Count) {
        $process = Get-CimInstance Win32_Process -Filter ('ProcessId=' + $listeners[0].OwningProcess)
        $launcher = if ($Port -eq 17828) { Get-CimInstance Win32_Process -Filter ('ProcessId=' + $process.ParentProcessId) } else { $process }
        if ($listeners.Count -ne 1 -or $listeners[0].LocalAddress -ne '127.0.0.1' -or $launcher.ExecutablePath -ne $node -or
            !$launcher.CommandLine.Contains($Script) -or !$launcher.CommandLine.Contains('--octop') -or
            ($Port -eq 17828 -and !$launcher.CommandLine.Contains($data))) {
            throw "端口 $Port 被其他服务占用。"
        }
        return
    }
    $nodeArguments = @(('"' + $Script + '"')) + $Arguments
    $null = Start-Process -FilePath $node -ArgumentList $nodeArguments -WorkingDirectory $project -WindowStyle Hidden `
        -RedirectStandardOutput (Join-Path $PrivateRoot "$LogName.out.log") `
        -RedirectStandardError (Join-Path $PrivateRoot "$LogName.err.log")
}

function Wait-LocalPart([int]$Port) {
    for ($attempt = 0; $attempt -lt 90; $attempt++) {
        try {
            $ready = Invoke-RestMethod -Uri "http://127.0.0.1:$Port/api/v1/health/ready" -TimeoutSec 2
            if ($ready.ok -and $ready.data.status -eq 'ready') { return }
        } catch {}
        Start-Sleep -Milliseconds 750
    }
    throw "端口 $Port 的本地服务没有就绪，请检查独立运行目录内的日志。"
}

$previousPath = $env:Path
try {
    $env:Path = "$nodeDirectory;$postgresDirectory;$previousPath"
    Start-LocalPart 17828 (Join-Path $PSScriptRoot 'start-connected-local.mjs') @(('"' + $data + '"'), '--octop') 'teacher-backend'
    Wait-LocalPart 17828
    Start-LocalPart 17829 (Join-Path $PSScriptRoot 'serve-local-desktop.mjs') @('--octop') 'teacher-web'
    Wait-LocalPart 17829
    Write-Output 'Octop 教师工作台已打开服务：http://127.0.0.1:17829/#/agent'
} finally { $env:Path = $previousPath }
