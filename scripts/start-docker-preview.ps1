param([switch]$Build, [switch]$NoOpen)
$ErrorActionPreference = 'Stop'

function Invoke-PreviewWsl {
    param([string[]]$Arguments, [string]$InputText)
    $wslArguments = @('-d', 'Ubuntu-24.04', '-u', 'root', '--') + $Arguments
    if ($PSBoundParameters.ContainsKey('InputText')) {
        $InputText.Replace("`r`n", "`n") | & wsl.exe @wslArguments
    } else {
        & wsl.exe @wslArguments
    }
    if ($LASTEXITCODE -ne 0) { throw 'Local WSL preview command failed. Existing data and keys were preserved.' }
}

function Invoke-PreviewDocker {
    param([string[]]$Arguments)
    Invoke-PreviewWsl -Arguments (@('docker', '--host', 'unix:///var/run/docker.sock') + $Arguments)
}

function Initialize-PreviewEnvironment {
    # Executed only inside the selected local WSL. Secret values never enter stdout
    # or the Windows repository. Tests exercise this exact script with a fake Docker.
    $privateEnvironmentScript = @'
set -eu
umask 077
private_dir='/var/lib/teacher-platform-preview'
env_file="$private_dir/preview.env"
docker_local() { docker --host unix:///var/run/docker.sock "$@"; }
fail() { printf '%s\n' "$1" >&2; exit 1; }
[ ! -L "$private_dir" ] || fail 'Preview private directory cannot be a symlink.'
install -d -m 700 "$private_dir"
[ "$(stat -c %u "$private_dir")" = 0 ] || fail 'Preview private directory must belong to root.'
exec 9>"$private_dir/preview.lock"
flock -x 9
[ ! -L "$env_file" ] || fail 'Preview env cannot be a symlink.'
volumes=$(docker_local volume ls --format '{{.Name}}') || fail 'Cannot verify preview volumes; no keys were generated.'
db_present=0
files_present=0
if printf '%s\n' "$volumes" | grep -Fxq teacher-platform-preview-db; then db_present=1; fi
if printf '%s\n' "$volumes" | grep -Fxq teacher-platform-preview-files; then files_present=1; fi
[ "$db_present" = "$files_present" ] || fail 'Only one preview volume exists. Restore the original database/files pair; nothing was started.'
if [ ! -e "$env_file" ]; then
    for volume in teacher-platform-preview-db teacher-platform-preview-files; do
        if printf '%s\n' "$volumes" | grep -Fxq "$volume"; then
            fail 'Preview env is missing while persistent volumes exist. Restore the original private env; keys were not regenerated.'
        fi
    done
    temporary=$(mktemp "$private_dir/.preview.env.XXXXXX")
    trap 'rm -f "$temporary"' EXIT
    postgres_password=$(openssl rand -hex 32)
    action_secret=$(openssl rand -hex 32)
    field_key=$(openssl rand -hex 32)
    media_key=$(openssl rand -hex 32)
    provider_key=$(openssl rand -hex 32)
    printf '%s\n' 'PREVIEW_CONFIG_VERSION=teacher-platform-preview/v1' \
        "POSTGRES_PASSWORD=$postgres_password" "ACTION_TOKEN_SECRET=$action_secret" \
        "ENCRYPTION_KEY=$field_key" "MEDIA_ENCRYPTION_KEY=$media_key" \
        "PROVIDER_KEY_ENCRYPTION_KEY=$provider_key" 'PREVIEW_PASSWORD=A22ReviewOnly2026' > "$temporary"
    chmod 600 "$temporary"
    mv "$temporary" "$env_file"
    trap - EXIT
fi
[ -f "$env_file" ] || fail 'Preview env must be a regular file.'
[ "$(stat -c %u "$env_file")" = 0 ] || fail 'Preview env must belong to root.'
[ "$(stat -c %a "$env_file")" = 600 ] || fail 'Preview env must have mode 600.'
for key in PREVIEW_CONFIG_VERSION POSTGRES_PASSWORD ACTION_TOKEN_SECRET ENCRYPTION_KEY MEDIA_ENCRYPTION_KEY PROVIDER_KEY_ENCRYPTION_KEY PREVIEW_PASSWORD; do
    [ "$(grep -c "^$key=" "$env_file" || true)" = 1 ] || fail 'Preview env has missing or duplicate settings; no values were changed.'
done
grep -Fxq 'PREVIEW_CONFIG_VERSION=teacher-platform-preview/v1' "$env_file" || fail 'Preview env marker mismatch.'
for key in POSTGRES_PASSWORD ACTION_TOKEN_SECRET ENCRYPTION_KEY MEDIA_ENCRYPTION_KEY PROVIDER_KEY_ENCRYPTION_KEY; do
    grep -Eq "^$key=[0-9a-f]{64}$" "$env_file" || fail 'Preview secret is invalid. Restore the original private env; nothing was regenerated.'
done
grep -Eq '^PREVIEW_PASSWORD=[A-Za-z0-9._~-]{12,128}$' "$env_file" || fail 'Preview login password format is invalid.'
printf '%s\n' 'Private preview configuration verified; values are not displayed.'
'@
    Invoke-PreviewWsl -Arguments @('bash', '-s') -InputText $privateEnvironmentScript
}

function Wait-PreviewWeb {
    # Container health is insufficient: verify Windows -> WSL published-port routing.
    for ($attempt = 0; $attempt -lt 5; $attempt++) {
        try {
            $reply = Invoke-RestMethod -Uri 'http://127.0.0.1:17824/api/v1/health/ready' -TimeoutSec 1
            if ($reply.ok -eq $true -and $reply.data.status -eq 'ready') { return }
        } catch {}
        if ($attempt -lt 4) { Start-Sleep -Milliseconds 500 }
    }
    throw 'Preview containers started, but Windows http://127.0.0.1:17824 is not reachable. Data and keys were preserved; no ready result was reported.'
}

function Start-DockerPreview {
    param([switch]$Build, [switch]$NoOpen)
    $projectRoot = (Resolve-Path -LiteralPath (Join-Path $PSScriptRoot '..')).Path
    if (-not (Test-Path -LiteralPath (Join-Path $projectRoot 'deploy\compose.preview.yaml') -PathType Leaf)) { throw 'Preview Compose file is missing.' }
    Invoke-PreviewDocker -Arguments @('info', '--format', '{{.ServerVersion}}') | Out-Null
    $linuxRoot = ((Invoke-PreviewWsl -Arguments @('wslpath', '-a', '-u', $projectRoot.Replace('\', '/'))) -join "`n").Trim()
    if (-not $linuxRoot.StartsWith('/')) { throw 'Cannot resolve the preview source path inside WSL.' }
    if ($Build) {
        Invoke-PreviewDocker -Arguments @('build', '--file', "$linuxRoot/deploy/Dockerfile", '--target', 'backend', '--tag', 'teacher-platform-preview-backend:b24a1b3', '--build-arg', 'VITE_PUBLIC_DEPLOYMENT=false', $linuxRoot)
        Invoke-PreviewDocker -Arguments @('build', '--file', "$linuxRoot/deploy/Dockerfile", '--target', 'web-preview', '--tag', 'teacher-platform-preview-web:b24a1b3', '--build-arg', 'VITE_PUBLIC_DEPLOYMENT=false', $linuxRoot)
    }
    foreach ($image in @('teacher-platform-preview-backend:b24a1b3', 'teacher-platform-preview-web:b24a1b3', 'postgres@sha256:b0f9560a2de083e2cc7382e75f808c7381a32852a7ec49117deedb300e552b24')) {
        try { Invoke-PreviewDocker -Arguments @('image', 'inspect', '--format', '{{.Id}}', $image) | Out-Null }
        catch { throw "Preview image $image is unavailable. Prepare the verified images, or explicitly use -Build. Nothing was started." }
    }
    Initialize-PreviewEnvironment | Out-Null
    $compose = @('compose', '--project-name', 'teacher-platform-preview', '--env-file', '/var/lib/teacher-platform-preview/preview.env', '--file', "$linuxRoot/deploy/compose.preview.yaml")
    Invoke-PreviewDocker -Arguments ($compose + @('config', '--quiet'))
    Invoke-PreviewDocker -Arguments ($compose + @('up', '--detach', '--wait', '--wait-timeout', '240', '--pull', 'never'))
    Start-Process -FilePath 'wsl.exe' -WindowStyle Hidden -ArgumentList @('-d', 'Ubuntu-24.04', '-u', 'root', '--', 'flock', '-n', '/run/teacher-platform-preview-host.lock', 'sleep', 'infinity')
    Wait-PreviewWeb
    Write-Output 'Docker test workbench is ready: http://127.0.0.1:17824/#/resources'
    Write-Output 'Synthetic local preview only. Model and WeChat connections are disabled; persistent preview data is preserved.'
    if (-not $NoOpen) { Start-Process 'http://127.0.0.1:17824/#/resources' }
}

if ($MyInvocation.InvocationName -ne '.') { Start-DockerPreview -Build:$Build -NoOpen:$NoOpen }
