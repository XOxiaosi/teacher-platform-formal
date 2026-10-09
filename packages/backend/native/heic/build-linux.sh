#!/usr/bin/env bash
set -euo pipefail

SCRIPT_DIR="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)"
REPO_ROOT="$(cd -- "$SCRIPT_DIR/../../../.." && pwd)"
WORK_ROOT="$REPO_ROOT/.local/heic-native"
SOURCE_ROOT="$WORK_ROOT/sources"
LIBHEIF_COMMIT='413e2a87e6a70b3eccc3a3adc5801179dd2d9e00'
VCPKG_COMMIT='3aea538b2bb21a586502c67b00eb474fdd2e3098'
LIBHEIF_SHA256='c36d802bdeab3019c158836b4b33bcd758e6d3db79a02531d8964570125b902a'
VCPKG_SHA256='756952655a0b1d9af4d34d273247a8675d94fcf2add34228797e5d66cc76410c'
LIBHEIF_ZIP="$SOURCE_ROOT/libheif-$LIBHEIF_COMMIT.zip"
VCPKG_ZIP="$SOURCE_ROOT/vcpkg-$VCPKG_COMMIT.zip"
LIBHEIF_PARENT="$SOURCE_ROOT/libheif-src"
VCPKG_PARENT="$SOURCE_ROOT/vcpkg-src"
TRIPLET='x64-linux-dynamic'
INSTALLED_ROOT="$WORK_ROOT/vcpkg-installed"
BUILDTREES_ROOT="$WORK_ROOT/bt"
PACKAGES_ROOT="$WORK_ROOT/pkgs"
DOWNLOADS_ROOT="$WORK_ROOT/dl"
BUILD_ROOT="$WORK_ROOT/build-linux"
OUTPUT_DIR="${HEIC_NATIVE_OUTPUT:-$WORK_ROOT/out/linux-x64}"
# The staged RUNPATH is intentionally relative. During linking, resolve
# libheif's indirect dependencies from our pinned build instead of an older
# system library with the same SONAME. rpath-link is not stored in the binaries.
PRIVATE_LINK_FLAGS="-Wl,-rpath-link,\"$INSTALLED_ROOT/$TRIPLET/lib\""

ensure_archive() {
  local archive="$1" url="$2" expected="$3"
  if [[ ! -f "$archive" ]]; then
    curl --fail --location --retry 3 --output "$archive" "$url"
  fi
  local actual
  actual="$(sha256sum "$archive" | cut -d ' ' -f 1)"
  if [[ "$actual" != "$expected" ]]; then
    echo "Pinned source archive hash mismatch: $(basename "$archive")" >&2
    exit 1
  fi
}

ensure_source() {
  local archive="$1" parent="$2" marker="$3" source=''
  mkdir -p "$parent"
  source="$(find "$parent" -mindepth 2 -maxdepth 2 -type f -name "$marker" -print -quit | xargs -r dirname)"
  if [[ -z "$source" ]]; then
    unzip -q "$archive" -d "$parent"
    source="$(find "$parent" -mindepth 2 -maxdepth 2 -type f -name "$marker" -print -quit | xargs -r dirname)"
  fi
  if [[ -z "$source" ]]; then
    echo "Pinned source archive did not contain marker: $marker" >&2
    exit 1
  fi
  printf '%s' "$source"
}

mkdir -p "$SOURCE_ROOT"
ensure_archive "$LIBHEIF_ZIP" "https://codeload.github.com/strukturag/libheif/zip/$LIBHEIF_COMMIT" "$LIBHEIF_SHA256"
ensure_archive "$VCPKG_ZIP" "https://codeload.github.com/microsoft/vcpkg/zip/$VCPKG_COMMIT" "$VCPKG_SHA256"
LIBHEIF_SOURCE="$(ensure_source "$LIBHEIF_ZIP" "$LIBHEIF_PARENT" CMakeLists.txt)"
VCPKG_SOURCE="$(ensure_source "$VCPKG_ZIP" "$VCPKG_PARENT" bootstrap-vcpkg.sh)"

export VCPKG_DISABLE_METRICS=1
if [[ ! -x "$VCPKG_SOURCE/vcpkg" ]]; then
  "$VCPKG_SOURCE/bootstrap-vcpkg.sh" -disableMetrics
fi
VCPKG="$VCPKG_SOURCE/vcpkg"
"$VCPKG" install libde265 libpng zlib --classic --triplet "$TRIPLET" \
  "--overlay-triplets=$SCRIPT_DIR/triplets" "--x-install-root=$INSTALLED_ROOT" \
  "--x-buildtrees-root=$BUILDTREES_ROOT" "--x-packages-root=$PACKAGES_ROOT" "--downloads-root=$DOWNLOADS_ROOT"

cmake -S "$LIBHEIF_SOURCE" -B "$BUILD_ROOT/libheif" -G Ninja \
  -DCMAKE_TOOLCHAIN_FILE="$VCPKG_SOURCE/scripts/buildsystems/vcpkg.cmake" \
  -DVCPKG_TARGET_TRIPLET="$TRIPLET" \
  -DVCPKG_OVERLAY_TRIPLETS="$SCRIPT_DIR/triplets" \
  -DVCPKG_INSTALLED_DIR="$INSTALLED_ROOT" \
  -DVCPKG_MANIFEST_MODE=OFF \
  -DCMAKE_EXE_LINKER_FLAGS="$PRIVATE_LINK_FLAGS" \
  -DCMAKE_INSTALL_RPATH='$ORIGIN/../lib' -DCMAKE_BUILD_WITH_INSTALL_RPATH=ON \
  -DBUILD_SHARED_LIBS=ON \
  -DWITH_LIBDE265=ON -DWITH_LIBDE265_PLUGIN=OFF \
  -DWITH_X265=OFF -DWITH_X265_PLUGIN=OFF \
  -DENABLE_PLUGIN_LOADING=OFF \
  -DWITH_EXAMPLES=ON -DWITH_EXAMPLE_HEIF_THUMB=OFF -DWITH_EXAMPLE_HEIF_VIEW=OFF \
  -DWITH_GDK_PIXBUF=OFF -DBUILD_TESTING=OFF -DBUILD_DOCUMENTATION=OFF \
  -DWITH_AOM_DECODER=OFF -DWITH_AOM_ENCODER=OFF -DWITH_DAV1D=OFF \
  -DWITH_KVAZAAR=OFF -DWITH_UVG266=OFF -DWITH_X264=OFF \
  -DWITH_OpenH264_DECODER=OFF -DWITH_X265=OFF \
  -DWITH_JPEG_DECODER=OFF -DWITH_JPEG_ENCODER=OFF \
  -DWITH_OpenJPEG_DECODER=OFF -DWITH_OpenJPEG_ENCODER=OFF
cmake --build "$BUILD_ROOT/libheif" --parallel

LIBHEIF_BINARY_DIR="$BUILD_ROOT/libheif/libheif"
LIBHEIF_RUNTIME_LIBRARY="$LIBHEIF_BINARY_DIR/libheif.so"
cmake -S "$SCRIPT_DIR" -B "$BUILD_ROOT/probe" -G Ninja \
  -DCMAKE_TOOLCHAIN_FILE="$VCPKG_SOURCE/scripts/buildsystems/vcpkg.cmake" \
  -DVCPKG_TARGET_TRIPLET="$TRIPLET" \
  -DVCPKG_OVERLAY_TRIPLETS="$SCRIPT_DIR/triplets" \
  -DVCPKG_INSTALLED_DIR="$INSTALLED_ROOT" \
  -DVCPKG_MANIFEST_MODE=OFF \
  -DCMAKE_EXE_LINKER_FLAGS="$PRIVATE_LINK_FLAGS" \
  -DLIBHEIF_INCLUDE_DIR="$LIBHEIF_SOURCE/libheif/api" \
  -DLIBHEIF_GENERATED_INCLUDE_DIR="$BUILD_ROOT/libheif" \
  -DLIBHEIF_RUNTIME_LIBRARY="$LIBHEIF_RUNTIME_LIBRARY" \
  -DCMAKE_INSTALL_RPATH='$ORIGIN/../lib' -DCMAKE_BUILD_WITH_INSTALL_RPATH=ON
cmake --build "$BUILD_ROOT/probe" --target heic-probe --parallel

mkdir -p "$OUTPUT_DIR/lib" "$OUTPUT_DIR/licenses"
mkdir -p "$OUTPUT_DIR/bin"
cp "$BUILD_ROOT/libheif/examples/heif-dec" "$OUTPUT_DIR/bin/heif-dec"
cp "$BUILD_ROOT/probe/bin/heic-probe" "$OUTPUT_DIR/bin/heic-probe"
cp -a "$LIBHEIF_BINARY_DIR"/libheif.so* "$OUTPUT_DIR/lib/"
cp -a "$INSTALLED_ROOT/$TRIPLET"/lib/lib*.so* "$OUTPUT_DIR/lib/"
cp "$LIBHEIF_SOURCE/COPYING" "$OUTPUT_DIR/licenses/libheif-COPYING"
sed -n '1,/\*\//p' "$LIBHEIF_SOURCE/examples/heif_dec.cc" > "$OUTPUT_DIR/licenses/heif-dec-MIT.txt"
grep -q 'MIT License' "$OUTPUT_DIR/licenses/heif-dec-MIT.txt"
for package in libde265 libpng zlib; do
  copyright="$INSTALLED_ROOT/$TRIPLET/share/$package/copyright"
  test -f "$copyright"
  cp "$copyright" "$OUTPUT_DIR/licenses/$package-copyright.txt"
done
cat > "$OUTPUT_DIR/BUILD-INFO.txt" <<EOF
libheif: v1.23.5 / $LIBHEIF_COMMIT
vcpkg baseline: $VCPKG_COMMIT
target: Linux x64 / dynamic libraries
x265 encoder: disabled
EOF
echo "HEIC native runtime staged at $OUTPUT_DIR"
