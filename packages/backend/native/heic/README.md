# HEIC decoder build

This directory builds a small `heic-probe` helper and the upstream `heif-dec`
tool for the backend's local HEIC/HEIF still-image path. It does not add an
encoder or codec plugin. The production HEVC path is libheif's built-in
libde265 decoder; x265 and all other encoders are disabled.

## Pinned inputs

| Input | Version / revision | License | Source lock |
| --- | --- | --- | --- |
| libheif | v1.23.5, commit `413e2a87e6a70b3eccc3a3adc5801179dd2d9e00` | LGPL-3.0-only and MIT | codeload archive SHA-256 `c36d802bdeab3019c158836b4b33bcd758e6d3db79a02531d8964570125b902a` |
| vcpkg port snapshot | commit `3aea538b2bb21a586502c67b00eb474fdd2e3098` | MIT | codeload archive SHA-256 `756952655a0b1d9af4d34d273247a8675d94fcf2add34228797e5d66cc76410c` |
| libde265 | 1.1.3 | LGPL-3.0-only (port also includes documentation) | source SHA-512 is in `source-lock.json` |
| libpng | 1.6.58 | libpng-2.0 | source SHA-512 is in `source-lock.json` |
| zlib | 1.3.2, port revision 2 | Zlib | source SHA-512 is in `source-lock.json` |

The scripts verify the codeload archives before extraction. They use classic
vcpkg mode against the pinned port snapshot; this avoids needing a Git object
database for the baseline while keeping the exact port revisions and source
hashes fixed by the verified vcpkg archive. Dependency source hashes and copyright notices are provided by the pinned vcpkg ports and copied
into each staged runtime's `licenses/` directory, including the decoder CLI's
MIT copyright and permission notice. Review those notices when the
runtime package is redistributed. The backend does not link or ship x265.

## Build

Run `build-windows.ps1` from any directory in a Visual Studio 2022/2026 x64
developer environment, or `build-linux.sh` on Debian/Ubuntu x64 with CMake,
Ninja, a C++17 compiler, and the standard vcpkg bootstrap tools installed.
Both scripts stage a self-contained native directory with `bin/`, `lib/` (Linux),
and `licenses/`. The default local output is ignored under
`.local/heic-native/out/<platform>-<arch>`; set `HEIC_NATIVE_OUTPUT` to select
another staging path. Docker builds stage directly under `/opt/heic`.

The build uses libheif's own strict decoder with plugins disabled, PNG output,
and security limits enabled. At runtime the backend writes each source to a
unique private temporary directory, probes the still-image structure, invokes
`heif-dec` without a shell and with a timeout, bounds its PNG output, and removes
the temporary files on every exit path. One primary image is supported. Animated
sequences and files with multiple top-level images are explicitly rejected;
EXIF/container orientation is normalized by libheif, alpha is retained in PNG,
and depth/other auxiliary images are reported as non-page auxiliary content and
are not separately OCRed. The original uploaded bytes are never rewritten.

The helper preflight reports the signalled luma bit depth. The decoder converts
the primary image into lossless PNG without intentional resizing or an 8-bit
down-conversion request. The Sharp tiler then applies the existing pixel cap,
full-coverage overlap plan, and per-provider-call byte limit. Inputs whose
decoded PNG exceeds the configured native-output bound fail explicitly instead
of being silently reduced.

## References

- [libheif releases and source](https://github.com/strukturag/libheif)
- [libheif license](https://github.com/strukturag/libheif/blob/v1.23.5/COPYING)
- [libde265](https://github.com/strukturag/libde265)
- [vcpkg port snapshot](https://github.com/microsoft/vcpkg/tree/3aea538b2bb21a586502c67b00eb474fdd2e3098)
- [vcpkg libheif port options](https://github.com/microsoft/vcpkg/blob/3aea538b2bb21a586502c67b00eb474fdd2e3098/ports/libheif/portfile.cmake)
