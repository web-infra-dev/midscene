#!/usr/bin/env bash
set -euo pipefail

case "${1:-}" in
  arm64)
    brew install cmake pkg-config freerdp
    exec pnpm --filter @midscene/computer run build:native
    ;;
  x64) ;;
  *) echo "Expected macOS architecture arm64 or x64, got '${1:-}'" >&2; exit 1 ;;
esac

# Intel has no new Homebrew bottles. Use the runner's existing OpenSSL 3
# and build only the FreeRDP libraries needed by the headless helper.
openssl_root=${OPENSSL_ROOT_DIR:-/usr/local/opt/openssl@3}
for file in include/openssl/ssl.h lib/libssl.a lib/libcrypto.a LICENSE.txt; do
  if [[ ! -r "$openssl_root/$file" ]]; then
    echo "Missing $openssl_root/$file. Set OPENSSL_ROOT_DIR to an OpenSSL 3 installation with static libraries." >&2
    exit 1
  fi
done

version=3.34.2
sha256=257b0a89562166adc3e752a2425a4e26dead741f2eaed8afefb741c8f631d187
work=$(mktemp -d "${RUNNER_TEMP:-${TMPDIR:-/tmp}}/freerdp.XXXXXX")
trap 'rm -rf "$work"' EXIT
curl --fail --location --silent --show-error --retry 3 \
  "https://github.com/FreeRDP/FreeRDP/archive/refs/tags/$version.tar.gz" \
  --output "$work/source.tar.gz"
echo "$sha256  $work/source.tar.gz" | shasum -a 256 --check
mkdir "$work/source"
tar -xzf "$work/source.tar.gz" -C "$work/source" --strip-components=1

# Keep optional packages already installed on the runner out of the link.
PKG_CONFIG_LIBDIR="$openssl_root/lib/pkgconfig" \
  cmake -S "$work/source" -B "$work/build" -G Ninja \
    -DCMAKE_INSTALL_PREFIX="$work/install" -DCMAKE_BUILD_TYPE=Release \
    -DCMAKE_IGNORE_PREFIX_PATH="/usr/local;/opt/homebrew" \
    -DCMAKE_INTERPROCEDURAL_OPTIMIZATION=OFF \
    -DOPENSSL_INCLUDE_DIR="$openssl_root/include" \
    -DOPENSSL_SSL_LIBRARY="$openssl_root/lib/libssl.a" \
    -DOPENSSL_CRYPTO_LIBRARY="$openssl_root/lib/libcrypto.a" \
    -DBUILD_SHARED_LIBS=OFF -DWITH_CLIENT_COMMON=OFF -DWITH_SERVER=OFF \
    -DWITH_SAMPLE=OFF -DWITH_CHANNELS=OFF -DWITH_MANPAGES=OFF \
    -DWITH_FFMPEG=OFF -DWITH_SWSCALE=OFF -DWITH_WINPR_TOOLS=OFF \
    -DWITH_X11=OFF -DWITH_JSON_DISABLED=ON
cmake --build "$work/build" --parallel 4
cmake --install "$work/build"

MIDSCENE_FREERDP_PREFIX="$work/install" pnpm --filter @midscene/computer run build:native

bin=packages/computer/bin/darwin
lipo -verify_arch x86_64 "$bin/rdp-helper"
# A helper linked to a runner-local dylib may start here but fail on a user's Mac.
otool -L "$bin/rdp-helper" | awk '
  NR > 1 && $1 !~ /^\/(System\/Library|usr\/lib)\// {
    print "Unexpected rdp-helper dependency: " $1 > "/dev/stderr"
    exit 1
  }'
"$bin/rdp-helper" </dev/null
cp "$work/source/LICENSE" "$bin/FreeRDP-LICENSE.txt"
cp "$openssl_root/LICENSE.txt" "$bin/OpenSSL-LICENSE.txt"
