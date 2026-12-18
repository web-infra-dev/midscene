#!/usr/bin/env bash
set -euo pipefail

if [[ "$1" == x64 ]]; then
  # Homebrew no longer publishes Intel bottles. Use the runner's existing
  # toolchain and OpenSSL 3 to build only the libraries our RDP helper needs.
  version=3.34.2
  sha256=257b0a89562166adc3e752a2425a4e26dead741f2eaed8afefb741c8f631d187
  openssl_root=${OPENSSL_ROOT_DIR:-/usr/local/opt/openssl@3}
  work=$(mktemp -d "${RUNNER_TEMP:-${TMPDIR:-/tmp}}/freerdp.XXXXXX")
  export FreeRDP_ROOT="$work/install"

  curl --fail --location --silent --show-error --retry 3 \
    "https://github.com/FreeRDP/FreeRDP/archive/refs/tags/$version.tar.gz" \
    --output "$work/source.tar.gz"
  echo "$sha256  $work/source.tar.gz" | shasum -a 256 --check
  tar -xzf "$work/source.tar.gz" -C "$work"

  # Keep optional packages already installed on the runner out of the link.
  PKG_CONFIG_LIBDIR="$openssl_root/lib/pkgconfig" \
    cmake -S "$work/FreeRDP-$version" -B "$work/build" -G Ninja \
      -DCMAKE_INSTALL_PREFIX="$FreeRDP_ROOT" -DCMAKE_BUILD_TYPE=Release \
      -DCMAKE_IGNORE_PREFIX_PATH="/usr/local;/opt/homebrew" \
      -DCMAKE_INTERPROCEDURAL_OPTIMIZATION=OFF \
      -DOPENSSL_ROOT_DIR="$openssl_root" -DOPENSSL_USE_STATIC_LIBS=ON \
      -DBUILD_SHARED_LIBS=OFF -DWITH_CLIENT_COMMON=OFF -DWITH_SERVER=OFF \
      -DWITH_SAMPLE=OFF -DWITH_CHANNELS=OFF -DWITH_MANPAGES=OFF \
      -DWITH_FFMPEG=OFF -DWITH_SWSCALE=OFF -DWITH_WINPR_TOOLS=OFF \
      -DWITH_X11=OFF -DWITH_JSON_DISABLED=ON
  cmake --build "$work/build" --parallel 4
  cmake --install "$work/build"
else
  brew install cmake pkg-config freerdp
fi

pnpm --filter @midscene/computer run build:native

if [[ "$1" == x64 ]]; then
  bin=packages/computer/bin/darwin
  lipo -verify_arch x86_64 "$bin/rdp-helper"
  "$bin/rdp-helper" </dev/null
  cp "$work/FreeRDP-$version/LICENSE" "$bin/FreeRDP-LICENSE.txt"
  cp "$openssl_root/LICENSE.txt" "$bin/OpenSSL-LICENSE.txt"
fi
