param([string]$RequestFile)

# WMI creates this worker outside the invoking desktop application's job.
# ArgumentList deliberately follows Start-Process's already-quoted array contract.
# Secrets and argument values travel only in the WMI environment, never in the request.
function Resolve-IndependentPhysicalPath {
    param([Parameter(Mandatory = $true)][string]$Path)
    $ErrorActionPreference = 'Stop'
    if (-not ('IndependentProcessPathNative' -as [type])) {
        Add-Type -TypeDefinition @'
using System;
using System.ComponentModel;
using System.Runtime.InteropServices;
using System.Text;
using Microsoft.Win32.SafeHandles;
public static class IndependentProcessPathNative {
    [DllImport("kernel32.dll", CharSet=CharSet.Unicode, SetLastError=true)]
    static extern SafeFileHandle CreateFileW(string path, uint access, uint share, IntPtr security, uint disposition, uint flags, IntPtr template);
    [DllImport("kernel32.dll", CharSet=CharSet.Unicode, SetLastError=true)]
    static extern uint GetFinalPathNameByHandleW(SafeFileHandle handle, StringBuilder name, uint size, uint flags);
    public static string Resolve(string path) {
        using (var handle = CreateFileW(path, 0, 7, IntPtr.Zero, 3, 0x02000000, IntPtr.Zero)) {
            if (handle.IsInvalid) throw new Win32Exception(Marshal.GetLastWin32Error());
            var text = new StringBuilder(512);
            uint size = GetFinalPathNameByHandleW(handle, text, (uint)text.Capacity, 0);
            if (size == 0) throw new Win32Exception(Marshal.GetLastWin32Error());
            if (size >= text.Capacity) {
                text = new StringBuilder(checked((int)size + 1));
                size = GetFinalPathNameByHandleW(handle, text, (uint)text.Capacity, 0);
                if (size == 0 || size >= text.Capacity) throw new Win32Exception(Marshal.GetLastWin32Error());
            }
            var result = text.ToString();
            if (result.StartsWith(@"\\?\UNC\", StringComparison.OrdinalIgnoreCase)) return @"\\" + result.Substring(8);
            if (result.StartsWith(@"\\?\", StringComparison.Ordinal)) return result.Substring(4);
            return result;
        }
    }
}
'@
    }
    return [IndependentProcessPathNative]::Resolve([IO.Path]::GetFullPath($Path))
}

function Resolve-IndependentDirectoryPath {
    param([Parameter(Mandatory = $true)][string]$Path)
    if (-not [IO.Path]::IsPathRooted($Path) -or -not [IO.Directory]::Exists($Path)) { throw 'Existing absolute directory required.' }
    return Resolve-IndependentPhysicalPath -Path $Path
}

function Get-IndependentProcessIdentity {
    param([System.Diagnostics.Process]$Process, [string]$ExpectedSid, [string]$ExpectedImage)
    $ErrorActionPreference = 'Stop'
    $null = $Process.Handle # Retain an OS handle before validating identity / PID reuse.
    $Process.Refresh()
    if ($Process.HasExited) { throw 'Process unavailable.' }
    $row = Get-CimInstance -ClassName Win32_Process -Filter ('ProcessId=' + $Process.Id) -OperationTimeoutSec 5
    if (-not $row) { throw 'Process unavailable.' }
    $owner = Invoke-CimMethod -InputObject $row -MethodName GetOwnerSid -OperationTimeoutSec 5
    if ($owner.ReturnValue -ne 0 -or $owner.Sid -ne $ExpectedSid) { throw 'Unexpected process owner.' }
    $image = [IO.Path]::GetFullPath([string]$row.ExecutablePath)
    if (-not [string]::Equals($image, $ExpectedImage, [StringComparison]::OrdinalIgnoreCase)) {
        throw 'Unexpected process image.'
    }
    $Process.Refresh()
    if ($Process.HasExited) { throw 'Process unavailable.' }
    return @{ processId = $Process.Id; startTicks = [string]$Process.StartTime.ToUniversalTime().Ticks; image = $image; ownerSid = $owner.Sid }
}

function Get-IndependentLaunchRoot {
    $localData = [Environment]::GetEnvironmentVariable('LOCALAPPDATA', 'Process')
    if (-not $localData -or -not [IO.Path]::IsPathRooted($localData)) { throw 'Absolute local data path required.' }
    $root = [IO.Path]::GetFullPath([IO.Path]::Combine($localData, 'ClawChatCodexHealth', 'process-launch'))
    $ancestor = $root
    while ($ancestor) {
        if ([IO.Directory]::Exists($ancestor) -and ([IO.File]::GetAttributes($ancestor) -band [IO.FileAttributes]::ReparsePoint)) { throw 'Linked launch directory is not allowed.' }
        $ancestor = [IO.Path]::GetDirectoryName($ancestor)
    }
    return $root
}

function Assert-IndependentPrivateDirectory {
    param([string]$Path, [string]$Sid)
    $ErrorActionPreference = 'Stop'
    $item = Get-Item -LiteralPath $Path -Force
    if (-not $item.PSIsContainer -or ($item.Attributes -band [IO.FileAttributes]::ReparsePoint)) { throw 'Invalid launch directory.' }
    $info = New-Object IO.DirectoryInfo($Path)
    if ($PSVersionTable.PSEdition -eq 'Core') { $acl = [IO.FileSystemAclExtensions]::GetAccessControl($info) }
    else { $acl = $info.GetAccessControl() }
    if (-not $acl.AreAccessRulesProtected -or $acl.GetOwner([Security.Principal.SecurityIdentifier]).Value -ne $Sid) { throw 'Invalid launch permissions.' }
    foreach ($rule in $acl.GetAccessRules($true, $true, [Security.Principal.SecurityIdentifier])) {
        if ($rule.AccessControlType -eq [Security.AccessControl.AccessControlType]::Allow -and $rule.IdentityReference.Value -notin @($Sid, 'S-1-5-18')) {
            throw 'Invalid launch permissions.'
        }
    }
}

function New-IndependentPrivateDirectory {
    param([string]$Path, [string]$Sid)
    $ErrorActionPreference = 'Stop'
    $security = New-Object Security.AccessControl.DirectorySecurity
    $security.SetAccessRuleProtection($true, $false)
    $security.SetOwner((New-Object Security.Principal.SecurityIdentifier($Sid)))
    foreach ($identity in @($Sid, 'S-1-5-18')) {
        $rule = New-Object Security.AccessControl.FileSystemAccessRule(
            (New-Object Security.Principal.SecurityIdentifier($identity)),
            [Security.AccessControl.FileSystemRights]::FullControl,
            ([Security.AccessControl.InheritanceFlags]::ContainerInherit -bor [Security.AccessControl.InheritanceFlags]::ObjectInherit),
            [Security.AccessControl.PropagationFlags]::None,
            [Security.AccessControl.AccessControlType]::Allow)
        $security.AddAccessRule($rule)
    }
    if ($PSVersionTable.PSEdition -eq 'Core') { $null = [IO.FileSystemAclExtensions]::CreateDirectory($security, $Path) }
    else { $null = [IO.Directory]::CreateDirectory($Path, $security) }
    Assert-IndependentPrivateDirectory -Path $Path -Sid $Sid
}

function Write-IndependentLaunchJson {
    param([string]$Path, $Value)
    $temporary = $Path + '.tmp'
    [IO.File]::WriteAllText($temporary, ($Value | ConvertTo-Json -Depth 5 -Compress), (New-Object Text.UTF8Encoding($false)))
    [IO.File]::Move($temporary, $Path)
}

function Write-IndependentLaunchAcknowledgement {
    param([string]$Directory, [string]$Value)
    $temporary = Join-Path $Directory ('ack-' + [guid]::NewGuid().ToString('N') + '.tmp')
    try {
        [IO.File]::WriteAllText($temporary, $Value, (New-Object Text.UTF8Encoding($false)))
        [IO.File]::Move($temporary, (Join-Path $Directory 'accepted'))
    } finally {
        if ([IO.File]::Exists($temporary)) { [IO.File]::Delete($temporary) }
    }
}

function Stop-IndependentOwnedProcessTree {
    param([System.Diagnostics.Process]$Process, [string]$StartTicks)
    # Only called for the exact process created by this worker, whose handle has
    # remained open. Recheck its birth time before taskkill uses the numeric PID.
    $ErrorActionPreference = 'Stop'
    # A dead parent can leave living descendants. Without a live root identity
    # taskkill cannot confirm that tree, so retain a conservative failure record.
    if ($Process.HasExited) { return $false }
    if ([string]$Process.StartTime.ToUniversalTime().Ticks -ne $StartTicks) { return $false }
    $killer = $null
    try {
        $start = New-Object Diagnostics.ProcessStartInfo
        $start.FileName = Join-Path ([Environment]::GetFolderPath([Environment+SpecialFolder]::System)) 'taskkill.exe'
        $start.Arguments = '/PID ' + [string]$Process.Id + ' /T /F'
        $start.UseShellExecute = $false
        $start.CreateNoWindow = $true
        $start.RedirectStandardOutput = $true
        $start.RedirectStandardError = $true
        $killer = [Diagnostics.Process]::Start($start)
        $null = $killer.Handle
        $stdoutTask = $killer.StandardOutput.ReadToEndAsync()
        $stderrTask = $killer.StandardError.ReadToEndAsync()
        if (-not $killer.WaitForExit(5000)) { $killer.Kill(); return $false }
        $Process.Refresh()
        return ($killer.ExitCode -eq 0 -and $Process.HasExited)
    } catch { return $false }
    finally { if ($killer) { $killer.Dispose() } }
}

function Invoke-IndependentProcessWorker {
    param([string]$Path)
    $ErrorActionPreference = 'Stop'
    $child = $null
    $ownsChildHandle = $false
    $ownedChildStartTicks = $null
    $accepted = $false
    $resultPath = $null
    try {
        $sid = [Security.Principal.WindowsIdentity]::GetCurrent().User.Value
        $launchRoot = Get-IndependentLaunchRoot
        $fullPath = [IO.Path]::GetFullPath($Path)
        $directory = [IO.Path]::GetDirectoryName($fullPath)
        $nonce = [IO.Path]::GetFileName($directory)
        if ($nonce -notmatch '^[a-f0-9]{32}$' -or [IO.Path]::GetFileName($fullPath) -ne 'request.json' -or
            -not [string]::Equals([IO.Path]::GetDirectoryName($directory), $launchRoot, [StringComparison]::OrdinalIgnoreCase)) { throw 'Invalid request.' }
        Assert-IndependentPrivateDirectory -Path $launchRoot -Sid $sid
        Assert-IndependentPrivateDirectory -Path $directory -Sid $sid
        $file = Get-Item -LiteralPath $fullPath -Force
        if (($file.Attributes -band [IO.FileAttributes]::ReparsePoint) -or $file.Length -gt 32768) { throw 'Invalid request.' }
        $request = [IO.File]::ReadAllText($fullPath) | ConvertFrom-Json
        if ($request.nonce -ne $nonce -or $request.ownerSid -ne $sid) { throw 'Invalid request.' }
        $deadline = [datetime]::Parse($request.deadlineUtc).ToUniversalTime()
        if ($deadline -lt [datetime]::UtcNow -or $deadline -gt [datetime]::UtcNow.AddSeconds(65)) { throw 'Expired request.' }
        $resultPath = Join-Path $directory 'result.json'
        $argumentJson = [Environment]::GetEnvironmentVariable('HEALTH_LAUNCH_ARGUMENTS', 'Process')
        [Environment]::SetEnvironmentVariable('HEALTH_LAUNCH_ARGUMENTS', $null, 'Process')
        if ($null -eq $argumentJson) { throw 'Missing launch arguments.' }
        $arguments = @($argumentJson | ConvertFrom-Json)
        $launch = @{ FilePath = [string]$request.filePath; WorkingDirectory = [string]$request.workingDirectory; WindowStyle = 'Hidden'; PassThru = $true; ErrorAction = 'Stop' }
        if ($arguments.Count -gt 0) { $launch.ArgumentList = [string[]]$arguments }
        if ($request.stdout) { $launch.RedirectStandardOutput = [string]$request.stdout }
        if ($request.stderr) { $launch.RedirectStandardError = [string]$request.stderr }
        $child = Start-Process @launch
        $null = $child.Handle
        $ownsChildHandle = $true
        $ownedChildStartTicks = [string]$child.StartTime.ToUniversalTime().Ticks
        $identity = Get-IndependentProcessIdentity -Process $child -ExpectedSid $sid -ExpectedImage $request.filePath
        Start-Sleep -Milliseconds 500
        $identity = Get-IndependentProcessIdentity -Process $child -ExpectedSid $sid -ExpectedImage $request.filePath
        Write-IndependentLaunchJson -Path $resultPath -Value @{ ok = $true; nonce = $nonce; child = $identity }
        $acknowledgement = Join-Path $directory 'accepted'
        while ([datetime]::UtcNow -lt $deadline) {
            if ([IO.File]::Exists($acknowledgement)) {
                $accepted = [IO.File]::ReadAllText($acknowledgement) -eq $nonce
                if ($accepted) { return }
                break
            }
            Start-Sleep -Milliseconds 50
        }
    } catch {
        # Never serialize exception text: executable arguments or environment may be secret.
        if ($resultPath -and -not [IO.File]::Exists($resultPath)) {
            try { Write-IndependentLaunchJson -Path $resultPath -Value @{ ok = $false; error = 'START_FAILED' } } catch { }
        }
    } finally {
        if ($child -and $ownsChildHandle -and -not $accepted) {
            $stopped = Stop-IndependentOwnedProcessTree -Process $child -StartTicks $ownedChildStartTicks
            try {
                Write-IndependentLaunchJson -Path (Join-Path $directory 'failure.json') -Value @{
                    error = 'START_FAILED'; processId = $child.Id; startTicks = $ownedChildStartTicks; cleanupConfirmed = $stopped
                }
            } catch { }
        }
        if ($accepted) {
            # The caller has accepted the live child. Finish without needing the
            # caller to remain alive; never recursively remove this directory.
            foreach ($name in @('request.json', 'result.json', 'accepted')) {
                try { [IO.File]::Delete((Join-Path $directory $name)) } catch { }
            }
            try { [IO.Directory]::Delete($directory, $false) } catch { }
        }
        if ($child) { $child.Dispose() }
    }
}

function Start-IndependentProcess {
    [CmdletBinding()]
    param(
        [Parameter(Mandatory = $true)][string]$FilePath,
        [string[]]$ArgumentList = @(),
        [Parameter(Mandatory = $true)][string]$WorkingDirectory,
        [string]$RedirectStandardOutput,
        [string]$RedirectStandardError
    )
    $ErrorActionPreference = 'Stop'
    $worker = $null
    $child = $null
    $completed = $false
    $launchDirectory = $null
    try {
        $scriptPath = $MyInvocation.MyCommand.ScriptBlock.File
        foreach ($path in @($FilePath, $WorkingDirectory, $scriptPath)) {
            if (-not [IO.Path]::IsPathRooted($path)) { throw 'Absolute path required.' }
        }
        $executable = Get-Item -LiteralPath $FilePath -Force
        if ($executable.PSIsContainer -or $executable.Extension -ne '.exe') { throw 'Executable required.' }
        $imagePath = Resolve-IndependentPhysicalPath -Path $executable.FullName
        $working = Get-Item -LiteralPath $WorkingDirectory -Force
        if (-not $working.PSIsContainer) { throw 'Directory required.' }
        $workingPath = Resolve-IndependentDirectoryPath -Path $working.FullName
        foreach ($logPath in @($RedirectStandardOutput, $RedirectStandardError)) {
            if ($logPath -and -not [IO.Path]::IsPathRooted($logPath)) { throw 'Absolute log path required.' }
        }
        if ($RedirectStandardOutput -and $RedirectStandardError -and $RedirectStandardOutput -eq $RedirectStandardError) { throw 'Separate output files required.' }
        if ($RedirectStandardOutput) {
            $RedirectStandardOutput = Join-Path (Resolve-IndependentDirectoryPath -Path ([IO.Path]::GetDirectoryName($RedirectStandardOutput))) ([IO.Path]::GetFileName($RedirectStandardOutput))
        }
        if ($RedirectStandardError) {
            $RedirectStandardError = Join-Path (Resolve-IndependentDirectoryPath -Path ([IO.Path]::GetDirectoryName($RedirectStandardError))) ([IO.Path]::GetFileName($RedirectStandardError))
        }
        $sid = [Security.Principal.WindowsIdentity]::GetCurrent().User.Value
        $root = Get-IndependentLaunchRoot
        New-IndependentPrivateDirectory -Path $root -Sid $sid
        # Packaged desktop applications can see a redirected LOCALAPPDATA. Pass
        # actual filesystem paths to the non-packaged WMI worker, not virtual ones.
        $root = Resolve-IndependentDirectoryPath -Path $root
        $workerLocalData = [IO.Path]::GetDirectoryName([IO.Path]::GetDirectoryName($root))
        $nonce = [guid]::NewGuid().ToString('N')
        $launchDirectory = Join-Path $root $nonce
        New-IndependentPrivateDirectory -Path $launchDirectory -Sid $sid
        $requestPath = Join-Path $launchDirectory 'request.json'
        $resultPath = Join-Path $launchDirectory 'result.json'
        $deadline = [datetime]::UtcNow.AddSeconds(30)
        Write-IndependentLaunchJson -Path $requestPath -Value @{
            nonce = $nonce; ownerSid = $sid; deadlineUtc = $deadline.ToString('o');
            filePath = $imagePath; workingDirectory = $workingPath;
            stdout = $RedirectStandardOutput; stderr = $RedirectStandardError
        }
        $environment = New-Object 'Collections.Generic.List[string]'
        foreach ($entry in [Environment]::GetEnvironmentVariables('Process').GetEnumerator()) {
            $name = [string]$entry.Key
            # Windows PowerShell builds its own system module path. A PowerShell 7
            # module path inherited from the desktop can break the fixed PS5 worker.
            if (($name.StartsWith('CODEX_', [StringComparison]::OrdinalIgnoreCase) -and $name -ine 'CODEX_HOME') -or $name -iin @('HEALTH_LAUNCH_ARGUMENTS', 'PSModulePath', 'LOCALAPPDATA')) { continue }
            $environment.Add($name + '=' + [string]$entry.Value)
        }
        $environment.Add('LOCALAPPDATA=' + $workerLocalData)
        $environment.Add('HEALTH_LAUNCH_ARGUMENTS=' + (ConvertTo-Json -InputObject ([string[]]$ArgumentList) -Compress))
        $startup = New-CimInstance -ClassName Win32_ProcessStartup -ClientOnly -Property @{
            ShowWindow = [uint16]0; CreateFlags = [uint32]134218752; EnvironmentVariables = $environment.ToArray()
        }
        $powerShell = Join-Path ([Environment]::GetFolderPath([Environment+SpecialFolder]::System)) 'WindowsPowerShell\v1.0\powershell.exe'
        # These arguments contain only fixed program/script paths and the private request path.
        $command = '"' + $powerShell + '" -NoLogo -NoProfile -NonInteractive -WindowStyle Hidden -File "' + $scriptPath + '" -RequestFile "' + $requestPath + '"'
        $createdAt = [datetime]::UtcNow
        $result = Invoke-CimMethod -Namespace root/cimv2 -ClassName Win32_Process -MethodName Create -OperationTimeoutSec 5 -Arguments @{
            CommandLine = $command; CurrentDirectory = $workingPath; ProcessStartupInformation = $startup
        }
        if ($result.ReturnValue -ne 0 -or $result.ProcessId -le 0) { throw 'Worker creation failed.' }
        $worker = [Diagnostics.Process]::GetProcessById([int]$result.ProcessId)
        $workerIdentity = Get-IndependentProcessIdentity -Process $worker -ExpectedSid $sid -ExpectedImage $powerShell
        if ([long]$workerIdentity.startTicks -lt $createdAt.AddSeconds(-1).Ticks) { throw 'Unexpected worker lifetime.' }
        while (-not [IO.File]::Exists($resultPath) -and [datetime]::UtcNow -lt $deadline) {
            if ($worker.HasExited) { throw 'Worker exited.' }
            Start-Sleep -Milliseconds 50
        }
        if (-not [IO.File]::Exists($resultPath)) { throw 'Worker timed out.' }
        $response = [IO.File]::ReadAllText($resultPath) | ConvertFrom-Json
        if ($response.ok -ne $true -or $response.nonce -ne $nonce) { throw 'Service startup failed.' }
        $child = [Diagnostics.Process]::GetProcessById([int]$response.child.processId)
        $identity = Get-IndependentProcessIdentity -Process $child -ExpectedSid $sid -ExpectedImage $imagePath
        if ($identity.startTicks -ne $response.child.startTicks -or $response.child.ownerSid -ne $sid -or
            -not [string]::Equals($response.child.image, $imagePath, [StringComparison]::OrdinalIgnoreCase) -or
            [long]$identity.startTicks -lt [long]$workerIdentity.startTicks) { throw 'Unexpected service lifetime.' }
        $child.Refresh()
        if ($child.HasExited) { throw 'Service exited during startup.' }
        if ([datetime]::UtcNow -ge $deadline) { throw 'Worker timed out.' }
        # Do not introduce a new failure after acceptance: the worker owns cleanup
        # before this point; the caller owns the returned live process afterward.
        Write-IndependentLaunchAcknowledgement -Directory $launchDirectory -Value $nonce
        $completed = $true
        return $child
    } catch {
        throw [InvalidOperationException]::new('Independent process startup failed; service readiness was not confirmed.')
    } finally {
        if (-not $completed -and $launchDirectory) {
            # Request rollback; the worker alone owns the newly created child
            # handle. Never kill an unvalidated PID reported by WMI or disk.
            try { Write-IndependentLaunchAcknowledgement -Directory $launchDirectory -Value 'rejected' } catch { }
        }
        if ($worker) { try { $worker.Dispose() } catch { } }
        if ($child -and -not $completed) { try { $child.Dispose() } catch { } }
    }
}

if ($RequestFile) {
    Invoke-IndependentProcessWorker -Path $RequestFile
}
