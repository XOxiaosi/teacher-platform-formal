function Get-TeacherPlatformSupportPath {
    param(
        [Parameter(Mandatory = $true)][string]$ProjectRoot,
        [Parameter(Mandatory = $true)]
        [ValidateSet('Runtime', 'NativeData', 'Docker', 'AcceptanceArchive')][string]$Kind
    )

    # Linked worktrees share the main checkout's external support directory.
    $commonDirectory = & git -C $ProjectRoot rev-parse --path-format=absolute --git-common-dir
    if ($LASTEXITCODE -ne 0 -or -not $commonDirectory) {
        throw 'Cannot locate the teacher platform Git repository; no data directory was created.'
    }
    $mainProjectRoot = Split-Path -Parent ([string]$commonDirectory).Trim()
    $workspaceRoot = Split-Path -Parent $mainProjectRoot
    $supportRoot = Join-Path $workspaceRoot '.local\teacher-platform'
    $locations = @{
        Runtime = 'runtime\dsh'
        NativeData = 'data\native'
        Docker = 'docker'
        AcceptanceArchive = 'archive\ui013-acceptance'
    }
    return Join-Path $supportRoot $locations[$Kind]
}
