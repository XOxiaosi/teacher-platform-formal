import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { assertCompletedPreview, assertLocalPreviewEnvironment, assertPreviewPassword, PREVIEW_EMAIL } from '../deploy/seed-local-preview.mjs';

const root = new URL('../', import.meta.url);
const read = path => readFileSync(new URL(path, root), 'utf8').replaceAll('\r\n', '\n');
const compose = read('deploy/compose.preview.yaml');
const launcher = read('scripts/start-docker-preview.ps1');
const postgres = 'postgres@sha256:b0f9560a2de083e2cc7382e75f808c7381a32852a7ec49117deedb300e552b24';
const windows = process.platform === 'win32';
const linuxRoot = process.platform === 'linux' && process.getuid() === 0;
const wslArgs = ['-d', 'Ubuntu-24.04', '-u', 'root', '--', 'bash'];
const wslReady = windows && spawnSync('wsl.exe', [...wslArgs, '-c', 'true'], { timeout: 5_000 }).status === 0;
const privateGuardUnavailable = !wslReady && !linuxRoot;
const privateGuardRequirement = 'Docker preview private guard requires WSL Ubuntu-24.04 or Linux with UID 0';
if (privateGuardUnavailable && process.argv.includes('--require-linux')) throw new Error(privateGuardRequirement);
const privateGuardOptions = { skip: privateGuardUnavailable && privateGuardRequirement };

function service(name) {
  const start = compose.indexOf(`\n  ${name}:\n`); assert.notEqual(start, -1);
  const tail = compose.slice(start + 1); const next = tail.slice(1).search(/\n  [a-z][\w-]*:\n|\nnetworks:\n/u);
  return next === -1 ? tail : tail.slice(0, next + 1);
}

test('preview publishes only loopback web, keeps db/backend internal and uses independent persistent volumes', () => {
  assert.equal((compose.match(/^    ports:/gmu) || []).length, 1);
  assert.match(service('web'), /"127\.0\.0\.1:17824:8080"/u);
  for (const name of ['db', 'backend', 'init']) assert.doesNotMatch(service(name), /\bports:/u);
  assert.match(service('backend'), /expose: \["3001"\]/u);
  assert.match(compose, /name: teacher-platform-preview-db/u);
  assert.match(compose, /name: teacher-platform-preview-files/u);
  assert.doesNotMatch(compose, /teacher-platform-public-|teacher-platform-db|teacher-platform-files|\/var\/run\/docker\.sock|type: bind/u);
  assert.match(compose, /internal: true/u);
  assert.match(service('web'), /preview-entry: \{\}/u);
  for (const name of ['db', 'backend', 'init']) assert.doesNotMatch(service(name), /preview-entry/u);
  assert.match(compose, /preview-entry:\n    name: teacher-platform-preview-entry\n    driver: bridge\n  preview-private:/u);
  assert.match(compose, /subnet: 172\.31\.25\.0\/24/u);
  assert.match(compose, /TRUSTED_PROXY_CIDRS: 172\.31\.25\.3\/32/u);
  assert.match(service('web'), /ipv4_address: 172\.31\.25\.3/u);
});

test('preview initialization migrates before guarded seed and backend waits for successful initialization', () => {
  assert.ok(service('db').includes(postgres));
  for (const name of ['db', 'init', 'backend', 'web']) assert.match(service(name), /pull_policy: never/u);
  assert.match(service('init'), /prisma migrate deploy --schema=packages\/contracts\/prisma && node deploy\/seed-local-preview\.mjs/u);
  assert.match(service('init'), /restart: "no"/u);
  assert.match(service('init'), /db: \{condition: service_healthy\}/u);
  assert.match(service('backend'), /init: \{condition: service_completed_successfully\}/u);
  assert.match(service('web'), /backend: \{condition: service_healthy\}/u);
  assert.match(service('init'), /DATABASE_URL: postgresql:\/\/teacher_platform_preview:\$\{POSTGRES_PASSWORD:\?[^}]+\}@db:5432\/teacher_platform\n/u);
  for (const name of ['db', 'backend', 'web']) { assert.match(service(name), /healthcheck:/u); assert.match(service(name), /restart: unless-stopped/u); assert.match(service(name), /logging:/u); }
  assert.match(compose, /options: \{max-size: "10m", max-file: "3"\}/u);
});

test('preview cannot enable models, platform services or WeChat through inherited environment', () => {
  for (const key of ['PLATFORM_SERVICES_ENABLED', 'DSH_RUNTIME_ENABLED', 'WECHAT_ILINK_ENABLED']) assert.match(service('init'), new RegExp(`${key}: "false"`, 'u'));
  for (const key of ['LOCAL_SAFE_MODE', 'TEACHER_PLATFORM_LOCAL_PREVIEW']) assert.match(service('init'), new RegExp(`${key}: "true"`, 'u'));
  assert.match(service('backend'), /environment: \*preview-backend-environment/u);
  for (const key of ['POSTGRES_PASSWORD', 'ACTION_TOKEN_SECRET', 'ENCRYPTION_KEY', 'MEDIA_ENCRYPTION_KEY', 'PROVIDER_KEY_ENCRYPTION_KEY', 'PREVIEW_PASSWORD']) assert.ok(compose.includes(`\${${key}:?`));
  assert.doesNotMatch(compose, /DEEPSEEK_API_KEY|WECHAT.*TOKEN|ADMIN_PASSWORD_HASH|env_file:/u);
});

test('launcher never changes global Docker context, deletes volumes, prints private config or builds implicitly', () => {
  assert.match(launcher, /@\('-d', 'Ubuntu-24\.04', '-u', 'root', '--'\)/u);
  assert.match(launcher, /@\('docker', '--host', 'unix:\/\/\/var\/run\/docker\.sock'\)/u);
  assert.doesNotMatch(launcher, /context\s+use|docker\s+prune|down(?:[\s'",]+)-v|volume\s+(?:rm|remove)|Get-Content.*preview\.env|source\s+"\$env_file"/u);
  assert.match(launcher, /\/var\/lib\/teacher-platform-preview/u);
  assert.match(launcher, /if \(\$Build\) \{/u);
  assert.match(launcher, /'--target', 'backend'/u);
  assert.match(launcher, /'--target', 'web-preview'/u);
  assert.match(launcher, /'config', '--quiet'/u);
  assert.match(launcher, /'up', '--detach', '--wait', '--wait-timeout', '240', '--pull', 'never'/u);
  assert.match(read('启动Docker测试工作台.cmd'), /scripts\\start-docker-preview\.ps1/u);
});

function powerShellScenario(scenario, build = false, noOpen = true) {
  const source = fileURLToPath(new URL('scripts/start-docker-preview.ps1', root)).replaceAll("'", "''");
  const program = `
. '${source}'
$script:calls = [Collections.Generic.List[object]]::new()
$script:opened = @()
$script:started = [Collections.Generic.List[object]]::new()
$script:http = [Collections.Generic.List[object]]::new()
$script:scenario = '${scenario}'
function Resolve-Path { param([string]$LiteralPath) return @{Path='D:\\synthetic source\\teacher platform'} }
function Test-Path { param([string]$LiteralPath, [string]$PathType) return $true }
function Invoke-PreviewWsl {
  param([string[]]$Arguments, [string]$InputText)
  $script:calls.Add(@{arguments=$Arguments; hasInput=$PSBoundParameters.ContainsKey('InputText')})
  if ($Arguments[0] -eq 'wslpath') { return '/synthetic/source' }
  if ($Arguments[0] -eq 'bash' -and $script:scenario -eq 'private-failure') { throw 'synthetic private guard rejected' }
  if ($Arguments -contains 'inspect' -and $script:scenario -eq 'missing-image') { throw 'synthetic image absent' }
  if ($Arguments -contains 'up' -and $script:scenario -eq 'up-failure') { throw 'synthetic start rejected' }
}
function Start-Process { param([string]$FilePath, [string[]]$ArgumentList, [string]$WindowStyle) $script:started.Add(@{file=$FilePath;arguments=$ArgumentList;style=$WindowStyle;afterCalls=$script:calls.Count}); if ($FilePath.StartsWith('http')) { $script:opened += $FilePath } }
function Invoke-RestMethod {
  param([string]$Uri, [int]$TimeoutSec)
  $script:http.Add(@{uri=$Uri;timeout=$TimeoutSec;started=$script:started.Count})
  if ($script:scenario -eq 'web-failure' -or ($script:scenario -eq 'web-retry' -and $script:http.Count -lt 3)) { throw 'synthetic Windows loopback unavailable' }
  if ($script:scenario -eq 'web-unhealthy') { return @{ok=$false;data=@{status='starting'}} }
  return @{ok=$true;data=@{status='ready'}}
}
function Start-Sleep { param([int]$Milliseconds) }
try { $output = @(Start-DockerPreview -Build:$${build} -NoOpen:$${noOpen}); $status='ready' }
catch { $output=@($_.Exception.Message); $status='failed' }
@{status=$status;output=$output;calls=@($script:calls.ToArray());opened=$script:opened;started=@($script:started.ToArray());http=@($script:http.ToArray())} | ConvertTo-Json -Depth 8 -Compress
`;
  const result = spawnSync('powershell.exe', ['-NoLogo', '-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-EncodedCommand', Buffer.from(program, 'utf16le').toString('base64')], { encoding: 'utf8', timeout: 20_000 });
  assert.equal(result.status, 0, result.stderr); assert.ok(result.stdout.trim(), result.stderr); return JSON.parse(result.stdout.trim());
}
test('launcher control flow uses only the explicit local daemon and waits before reporting ready', { skip: !windows }, () => {
  const result = powerShellScenario('success'); assert.equal(result.status, 'ready');
  const commands = result.calls.filter(call => call.arguments[0] === 'docker').map(call => call.arguments);
  for (const args of commands) assert.deepEqual(args.slice(0, 3), ['docker', '--host', 'unix:///var/run/docker.sock']);
  assert.equal(commands.some(args => args.includes('build')), false);
  assert.equal(commands.filter(args => args.includes('inspect')).length, 3);
  const up = commands.find(args => args.includes('up')); assert.ok(up.includes('--wait')); assert.ok(up.includes('--detach'));
  assert.ok(up.includes('/var/lib/teacher-platform-preview/preview.env')); assert.ok(up.includes('/synthetic/source/deploy/compose.preview.yaml'));
  assert.equal(result.calls.filter(call => call.hasInput).length, 1); assert.deepEqual(result.opened, []);
  assert.equal(result.calls.find(call => call.arguments[0] === 'wslpath').arguments[3], 'D:/synthetic source/teacher platform');
  assert.equal(result.started.length, 1); assert.equal(result.started[0].file, 'wsl.exe'); assert.equal(result.started[0].style, 'Hidden');
  assert.deepEqual(result.started[0].arguments, ['-d', 'Ubuntu-24.04', '-u', 'root', '--', 'flock', '-n', '/run/teacher-platform-preview-host.lock', 'sleep', 'infinity']);
  assert.ok(result.started[0].afterCalls > result.calls.findIndex(call => call.arguments.includes('up')));
  assert.deepEqual(result.http, [{ uri: 'http://127.0.0.1:17824/api/v1/health/ready', timeout: 1, started: 1 }]);
  assert.ok(result.output.some(line => line.includes('http://127.0.0.1:17824/#/resources')));
});
test('explicit Build selects only backend and web-preview; default browser opens only after readiness', { skip: !windows }, () => {
  const result = powerShellScenario('success', true, false); assert.equal(result.status, 'ready');
  const builds = result.calls.filter(call => call.arguments.includes('build')).map(call => call.arguments);
  assert.deepEqual(builds.map(args => args[args.indexOf('--target') + 1]), ['backend', 'web-preview']);
  assert.deepEqual(result.opened, ['http://127.0.0.1:17824/#/resources']);
  assert.deepEqual(result.started.map(process => process.file), ['wsl.exe', 'http://127.0.0.1:17824/#/resources']);
});
for (const scenario of ['missing-image', 'private-failure', 'up-failure']) test(`launcher fails closed on ${scenario} without announcing ready or opening a browser`, { skip: !windows }, () => {
  const result = powerShellScenario(scenario); assert.equal(result.status, 'failed'); assert.deepEqual(result.opened, []);
  assert.deepEqual(result.started, []);
  assert.equal(result.output.some(line => line.includes('is ready:')), false);
  if (scenario !== 'up-failure') assert.equal(result.calls.some(call => call.arguments.includes('up')), false);
  if (scenario === 'missing-image') assert.equal(result.calls.some(call => call.hasInput), false);
});
for (const scenario of ['web-failure', 'web-unhealthy']) test(`Windows reachability ${scenario} keeps the host alive but never reports ready or opens a browser`, { skip: !windows }, () => {
  const result = powerShellScenario(scenario, false, false); assert.equal(result.status, 'failed'); assert.deepEqual(result.opened, []);
  assert.equal(result.started.length, 1); assert.equal(result.started[0].file, 'wsl.exe'); assert.equal(result.http.length, 5);
  assert.equal(result.output.some(line => line.includes('is ready:')), false); assert.ok(result.output.some(line => line.includes('not reachable')));
});
test('Windows reachability retries briefly and announces ready only after a later healthy response', { skip: !windows }, () => {
  const result = powerShellScenario('web-retry'); assert.equal(result.status, 'ready'); assert.equal(result.http.length, 3); assert.deepEqual(result.opened, []);
});

const privateBody = launcher.match(/\$privateEnvironmentScript = @'\n([\s\S]*?)\n'@/u)?.[1];
assert.ok(privateBody, 'test must execute the launcher’s actual private-env guard');
function privateScenario(before, verify, fakeVolumes = '') {
  const body = privateBody.replace("private_dir='/var/lib/teacher-platform-preview'", 'private_dir="$preview_test_root/state"');
  assert.notEqual(body, privateBody);
  const program = `set -eu
preview_test_root=$(mktemp -d /tmp/teacher-preview-test.XXXXXX)
trap 'case "$preview_test_root" in /tmp/teacher-preview-test.*) rm -rf "$preview_test_root";; *) exit 99;; esac' EXIT
fake_volumes='${fakeVolumes}'
docker() { [ "$1" = --host ] && [ "$2" = unix:///var/run/docker.sock ] && [ "$3" = volume ] && [ "$4" = ls ] || return 91; if [ "$fake_volumes" = unavailable ]; then return 92; fi; printf '%s\\n' "$fake_volumes"; }
run_private() ( ${body} )
${before}
${verify}
printf '%s\\n' 'synthetic-private-guard-passed'
`;
  const command = windows ? 'wsl.exe' : 'bash';
  const args = windows ? [...wslArgs, '-s'] : ['-s'];
  const result = spawnSync(command, args, { input: program, encoding: 'utf8', timeout: 20_000 });
  assert.ifError(result.error);
  assert.equal(result.status, 0, `${result.stdout}\n${result.stderr}`);
  assert.match(result.stdout, /synthetic-private-guard-passed/u);
}
test('private guard creates protected keys once, reuses them on repeated starts and preserves valid volume pairs', privateGuardOptions, () => {
  privateScenario('', `
run_private >/dev/null
[ "$(stat -c %a "$preview_test_root/state")" = 700 ]
[ "$(stat -c %a "$preview_test_root/state/preview.env")" = 600 ]
first=$(sha256sum "$preview_test_root/state/preview.env")
fake_volumes=$(printf '%s\\n' teacher-platform-preview-db teacher-platform-preview-files)
run_private >/dev/null
[ "$first" = "$(sha256sum "$preview_test_root/state/preview.env")" ]
[ "$(grep -Ec '^(ENCRYPTION_KEY|MEDIA_ENCRYPTION_KEY|PROVIDER_KEY_ENCRYPTION_KEY)=[a-f0-9]{64}$' "$preview_test_root/state/preview.env")" = 3 ]
`);
});
for (const volume of ['teacher-platform-preview-db', 'teacher-platform-preview-files', 'teacher-platform-preview-db\nteacher-platform-preview-files']) test(`missing env with existing ${volume.replaceAll('\n', '+')} blocks before generating replacement keys`, privateGuardOptions, () => {
  privateScenario('', `if run_private >/dev/null 2>&1; then exit 94; fi
[ ! -e "$preview_test_root/state/preview.env" ]`, volume);
});
test('partial volume loss and invalid existing keys are never repaired by silently creating data or changing keys', privateGuardOptions, () => {
  privateScenario('', `
run_private >/dev/null
first=$(sha256sum "$preview_test_root/state/preview.env")
fake_volumes=teacher-platform-preview-files
if run_private >/dev/null 2>&1; then exit 94; fi
[ "$first" = "$(sha256sum "$preview_test_root/state/preview.env")" ]
fake_volumes=''
sed -i 's/^ENCRYPTION_KEY=.*/ENCRYPTION_KEY=invalid/' "$preview_test_root/state/preview.env"
invalid=$(sha256sum "$preview_test_root/state/preview.env")
if run_private >/dev/null 2>&1; then exit 95; fi
[ "$invalid" = "$(sha256sum "$preview_test_root/state/preview.env")" ]
`);
});
test('a failed volume inventory or env symlink cannot trigger secret generation', privateGuardOptions, () => {
  privateScenario('', `if run_private >/dev/null 2>&1; then exit 94; fi
[ ! -e "$preview_test_root/state/preview.env" ]`, 'unavailable');
  privateScenario('mkdir -p "$preview_test_root/state"; printf keep > "$preview_test_root/original"; ln -s "$preview_test_root/original" "$preview_test_root/state/preview.env"', `if run_private >/dev/null 2>&1; then exit 94; fi
[ "$(cat "$preview_test_root/original")" = keep ]`);
});

const previewEnv = { TEACHER_PLATFORM_LOCAL_PREVIEW: 'true', LOCAL_SAFE_MODE: 'true', PLATFORM_SERVICES_ENABLED: 'false', DSH_RUNTIME_ENABLED: 'false', WECHAT_ILINK_ENABLED: 'false', DATABASE_URL: 'postgresql://teacher_platform_preview:synthetic-password@db:5432/teacher_platform' };
test('seed pure guard accepts only explicit preview switches and its exact dedicated database route', () => {
  assert.equal(assertLocalPreviewEnvironment(previewEnv).hostname, 'db');
  for (const patch of [
    { TEACHER_PLATFORM_LOCAL_PREVIEW: undefined }, { LOCAL_SAFE_MODE: 'false' }, { PLATFORM_SERVICES_ENABLED: 'true' }, { DSH_RUNTIME_ENABLED: 'true' }, { WECHAT_ILINK_ENABLED: 'true' },
    { DATABASE_URL: 'postgresql://preview:synthetic@127.0.0.1:5432/teacher_platform' },
    { DATABASE_URL: 'postgresql://preview:synthetic@db:5432/other' },
    { DATABASE_URL: 'postgresql://preview:synthetic@db:5432/teacher_platform?schema=public' },
    { DATABASE_URL: 'postgresql://preview:synthetic@db:5432/teacher_platform#unexpected' },
  ]) assert.throws(() => assertLocalPreviewEnvironment({ ...previewEnv, ...patch }), /SAFETY_BLOCK/u);
});
test('seed pure initial-password guard rejects absent or invalid credentials without a database', () => {
  assert.doesNotThrow(() => assertPreviewPassword('SyntheticPreviewOnly2026'));
  for (const password of [undefined, '', 'short', 'x'.repeat(129), 12345678]) assert.throws(() => assertPreviewPassword(password), /SAFETY_BLOCK/u);
});
test('completed preview marker must match the active account identity and current database', () => {
  const marker = { version: 'local-preview-v1', email: PREVIEW_EMAIL, teacherId: 'synthetic-preview-teacher' };
  const account = { id: marker.teacherId, email: PREVIEW_EMAIL, databaseName: 'teacher_platform', status: 'active' };
  assert.doesNotThrow(() => assertCompletedPreview(marker, account));
  for (const changed of [null, { ...account, id: 'different-teacher' }, { ...account, status: 'disabled' }, { ...account, email: 'different@example.invalid' }, { ...account, databaseName: 'another_database' }]) assert.throws(() => assertCompletedPreview(marker, changed), /SAFETY_BLOCK/u);
  for (const changed of [null, { ...marker, version: 'other' }, { ...marker, teacherId: '' }, { ...marker, email: 'other@example.invalid' }]) assert.throws(() => assertCompletedPreview(changed, account), /SAFETY_BLOCK/u);
});
