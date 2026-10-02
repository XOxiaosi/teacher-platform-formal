param(
  [string]$OutputDirectory = $env:HEIC_NATIVE_OUTPUT
)

$ErrorActionPreference = 'Stop'
$repoRoot = [IO.Path]::GetFullPath((Join-Path $PSScriptRoot '..\..\..\..'))
$nativeRoot = $PSScriptRoot
$workRoot = Join-Path $repoRoot '.local\heic-native'
$sourceRoot = Join-Path $workRoot 'sources'
$libheifCommit = '413e2a87e6a70b3eccc3a3adc5801179dd2d9e00'
$vcpkgCommit = '3aea538b2bb21a586502c67b00eb474fdd2e3098'
$libheifHash = 'c36d802bdeab3019c158836b4b33bcd758e6d3db79a02531d8964570125b902a'
$vcpkgHash = '756952655a0b1d9af4d34d273247a8675d94fcf2add34228797e5d66cc76410c'
$libheifZip = Join-Path $sourceRoot "libheif-$libheifCommit.zip"
$vcpkgZip = Join-Path $sourceRoot "vcpkg-$vcpkgCommit.zip"
$libheifParent = Join-Path $sourceRoot 'libheif-src'
$vcpkgParent = Join-Path $sourceRoot 'vcpkg-src'

function Ensure-Archive([string]$Path, [string]$Url, [string]$ExpectedHash) {
  if (-not (Test-Path -LiteralPath $Path)) {
    Invoke-WebRequest -Uri $Url -OutFile $Path
  }
  $actualHash = (Get-FileHash -LiteralPath $Path -Algorithm SHA256).Hash.ToLowerInvariant()
  if ($actualHash -ne $ExpectedHash) {
    throw "Source archive hash mismatch: $([IO.Path]::GetFileName($Path))"
  }
}

function Ensure-Source([string]$Archive, [string]$ParentDirectory, [string]$Marker) {
  New-Item -ItemType Directory -Force -Path $ParentDirectory | Out-Null
  $source = Get-ChildItem -LiteralPath $ParentDirectory -Directory | Where-Object {
    Test-Path -LiteralPath (Join-Path $_.FullName $Marker)
  } | Select-Object -First 1
  if ($null -eq $source) {
    New-Item -ItemType Directory -Force -Path $ParentDirectory | Out-Null
    Expand-Archive -LiteralPath $Archive -DestinationPath $ParentDirectory
    $source = Get-ChildItem -LiteralPath $ParentDirectory -Directory | Where-Object {
      Test-Path -LiteralPath (Join-Path $_.FullName $Marker)
    } | Select-Object -First 1
  }
  if ($null -eq $source) {
    throw "Pinned source archive did not contain the expected marker: $Marker"
  }
  return $source.FullName
}

New-Item -ItemType Directory -Force -Path $sourceRoot | Out-Null
Ensure-Archive $libheifZip "https://codeload.github.com/strukturag/libheif/zip/v1.23.5" $libheifHash
Ensure-Archive $vcpkgZip "https://codeload.github.com/microsoft/vcpkg/zip/$vcpkgCommit" $vcpkgHash
$libheifSource = Ensure-Source $libheifZip $libheifParent 'CMakeLists.txt'
$vcpkgSource = Ensure-Source $vcpkgZip $vcpkgParent 'bootstrap-vcpkg.bat'

$cmake = Join-Path ${env:ProgramFiles(x86)} 'Microsoft Visual Studio\18\BuildTools\Common7\IDE\CommonExtensions\Microsoft\CMake\CMake\bin\cmake.exe'
if (-not (Test-Path -LiteralPath $cmake)) {
  $cmakeCommand = Get-Command cmake -ErrorAction SilentlyContinue
  if ($null -eq $cmakeCommand) { throw 'CMake is required to build the pinned HEIC decoder.' }
  $cmake = $cmakeCommand.Source
}

$triplet = 'x64-windows-dynamic'
$installedRoot = Join-Path $workRoot 'vcpkg-installed'
$buildtreesRoot = Join-Path $workRoot 'bt'
$packagesRoot = Join-Path $workRoot 'pkgs'
$buildRoot = Join-Path $workRoot 'build-windows'
if ([string]::IsNullOrWhiteSpace($OutputDirectory)) {
  $OutputDirectory = Join-Path $workRoot 'out\windows-x64'
}
$OutputDirectory = [IO.Path]::GetFullPath($OutputDirectory)

$env:VCPKG_DISABLE_METRICS = '1'
$vcpkgExe = Join-Path $vcpkgSource 'vcpkg.exe'
if (-not (Test-Path -LiteralPath $vcpkgExe)) {
  & cmd.exe /d /c "`"$(Join-Path $vcpkgSource 'bootstrap-vcpkg.bat')`" -disableMetrics"
  if ($LASTEXITCODE -ne 0) { throw "vcpkg bootstrap failed with exit code $LASTEXITCODE" }
}

Push-Location $nativeRoot
try {
  & $vcpkgExe install libde265 libpng zlib --classic --triplet $triplet "--overlay-triplets=$(Join-Path $nativeRoot 'triplets')" "--x-install-root=$installedRoot" "--x-buildtrees-root=$buildtreesRoot" "--x-packages-root=$packagesRoot"
  if ($LASTEXITCODE -ne 0) { throw "Pinned HEIC dependencies failed with exit code $LASTEXITCODE" }
} finally {
  Pop-Location
}

$libheifBuild = Join-Path $buildRoot 'libheif'
$libheifConfigure = @(
  '-S', $libheifSource, '-B', $libheifBuild,
  '-G', 'Visual Studio 18 2026', '-A', 'x64',
  "-DCMAKE_TOOLCHAIN_FILE=$vcpkgSource/scripts/buildsystems/vcpkg.cmake",
  "-DVCPKG_TARGET_TRIPLET=$triplet",
  "-DVCPKG_OVERLAY_TRIPLETS=$($nativeRoot)\triplets",
  "-DVCPKG_INSTALLED_DIR=$installedRoot",
  '-DVCPKG_MANIFEST_MODE=OFF',
  '-DBUILD_SHARED_LIBS=ON',
  '-DWITH_LIBDE265=ON', '-DWITH_LIBDE265_PLUGIN=OFF',
  '-DWITH_X265=OFF', '-DWITH_X265_PLUGIN=OFF',
  '-DENABLE_PLUGIN_LOADING=OFF',
  '-DWITH_EXAMPLES=ON', '-DWITH_EXAMPLE_HEIF_THUMB=OFF', '-DWITH_EXAMPLE_HEIF_VIEW=OFF',
  '-DWITH_GDK_PIXBUF=OFF', '-DBUILD_TESTING=OFF', '-DBUILD_DOCUMENTATION=OFF',
  '-DWITH_AOM_DECODER=OFF', '-DWITH_AOM_ENCODER=OFF', '-DWITH_DAV1D=OFF',
  '-DWITH_KVAZAAR=OFF', '-DWITH_UVG266=OFF', '-DWITH_X264=OFF',
  '-DWITH_OpenH264_DECODER=OFF',
  '-DWITH_JPEG_DECODER=OFF', '-DWITH_JPEG_ENCODER=OFF',
  '-DWITH_OpenJPEG_DECODER=OFF', '-DWITH_OpenJPEG_ENCODER=OFF'
)
& $cmake @libheifConfigure
if ($LASTEXITCODE -ne 0) { throw "libheif configuration failed with exit code $LASTEXITCODE" }
& $cmake --build $libheifBuild --config Release --target heif-dec --parallel
if ($LASTEXITCODE -ne 0) { throw "libheif decoder build failed with exit code $LASTEXITCODE" }

$probeBuild = Join-Path $buildRoot 'probe'
$libheifBinaryDir = Join-Path $libheifBuild 'libheif'
$libheifReleaseDir = Join-Path $libheifBinaryDir 'Release'
$probeConfigure = @(
  '-S', $nativeRoot, '-B', $probeBuild,
  '-G', 'Visual Studio 18 2026', '-A', 'x64',
  "-DCMAKE_TOOLCHAIN_FILE=$vcpkgSource/scripts/buildsystems/vcpkg.cmake",
  "-DVCPKG_TARGET_TRIPLET=$triplet",
  "-DVCPKG_OVERLAY_TRIPLETS=$($nativeRoot)\triplets",
  "-DVCPKG_INSTALLED_DIR=$installedRoot",
  '-DVCPKG_MANIFEST_MODE=OFF',
  "-DLIBHEIF_INCLUDE_DIR=$(Join-Path $libheifSource 'libheif\api')",
  "-DLIBHEIF_GENERATED_INCLUDE_DIR=$libheifBuild",
  "-DLIBHEIF_RUNTIME_LIBRARY=$(Join-Path $libheifReleaseDir 'heif.dll')",
  "-DLIBHEIF_IMPORT_LIBRARY=$(Join-Path $libheifReleaseDir 'heif.lib')"
)
& $cmake @probeConfigure
if ($LASTEXITCODE -ne 0) { throw "HEIC probe configuration failed with exit code $LASTEXITCODE" }
& $cmake --build $probeBuild --config Release --target heic-probe --parallel
if ($LASTEXITCODE -ne 0) { throw "HEIC probe build failed with exit code $LASTEXITCODE" }

$dependencyBin = Join-Path $installedRoot "$triplet\bin"
$targetBin = Join-Path $OutputDirectory 'bin'
New-Item -ItemType Directory -Force -Path $targetBin | Out-Null
Copy-Item -LiteralPath (Join-Path $libheifBuild 'examples\Release\heif-dec.exe') -Destination $targetBin -Force
Copy-Item -LiteralPath (Join-Path $probeBuild 'bin\Release\heic-probe.exe') -Destination $targetBin -Force
Get-ChildItem -LiteralPath $libheifReleaseDir -Filter '*.dll' -File | Copy-Item -Destination $targetBin -Force
Get-ChildItem -LiteralPath $dependencyBin -Filter '*.dll' -File | Copy-Item -Destination $targetBin -Force

$licenseRoot = Join-Path $OutputDirectory 'licenses'
New-Item -ItemType Directory -Force -Path $licenseRoot | Out-Null
Copy-Item -LiteralPath (Join-Path $libheifSource 'COPYING') -Destination (Join-Path $licenseRoot 'libheif-COPYING') -Force
$decoderSource = [IO.File]::ReadAllText((Join-Path $libheifSource 'examples/heif_dec.cc'))
$decoderNotice = [regex]::Match($decoderSource, '(?s)\A/\*(.*?)\*/')
if (-not $decoderNotice.Success) { throw 'Pinned decoder copyright notice is missing.' }
[IO.File]::WriteAllText((Join-Path $licenseRoot 'heif-dec-MIT.txt'), $decoderNotice.Groups[1].Value.Trim(), [Text.UTF8Encoding]::new($false))
foreach ($package in @('libde265', 'libpng', 'zlib')) {
  $copyright = Join-Path $installedRoot "$triplet\share\$package\copyright"
  if (-not (Test-Path -LiteralPath $copyright)) { throw "Missing pinned license notice for $package" }
  Copy-Item -LiteralPath $copyright -Destination (Join-Path $licenseRoot "$package-copyright.txt") -Force
}

@"
libheif: v1.23.5 / $libheifCommit
vcpkg baseline: $vcpkgCommit
target: Windows x64 / dynamic libraries
x265 encoder: disabled
"@ | Set-Content -LiteralPath (Join-Path $OutputDirectory 'BUILD-INFO.txt') -Encoding utf8
Write-Output "HEIC native runtime staged at $OutputDirectory"
