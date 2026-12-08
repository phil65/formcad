#!/usr/bin/env bash
set -euo pipefail

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
cd "$ROOT"

OS="$(uname -s)"
ARCH="$(uname -m)"
case "$OS" in
  Linux)  PLATFORM="linux"; LIB_PREFIX="lib"; LIB_EXT="so" ;;
  Darwin) PLATFORM="darwin"; LIB_PREFIX="lib"; LIB_EXT="dylib" ;;
  MINGW*|MSYS*|CYGWIN*) PLATFORM="win32"; LIB_PREFIX=""; LIB_EXT="dll" ;;
  *) echo "Unsupported OS: $OS" >&2; exit 1 ;;
esac
case "$ARCH" in
  x86_64|amd64) NODE_ARCH="x64" ;;
  aarch64|arm64) NODE_ARCH="arm64" ;;
  *) NODE_ARCH="$ARCH" ;;
esac

echo "==> Building formcad native Node-API addon (${PLATFORM}-${NODE_ARCH}, release)"
if [ "$PLATFORM" = "darwin" ]; then
  RUSTFLAGS="${RUSTFLAGS:-} -C link-arg=-undefined -C link-arg=dynamic_lookup" cargo build --release
else
  cargo build --release
fi

SRC_LIB="$ROOT/target/release/${LIB_PREFIX}formcad.${LIB_EXT}"
OUT_DIR="$ROOT/native"
mkdir -p "$OUT_DIR"
OUT_NODE="$OUT_DIR/formcad-${PLATFORM}-${NODE_ARCH}.node"
cp "$SRC_LIB" "$OUT_NODE"

BYTES=$(stat -c%s "$OUT_NODE" 2>/dev/null || stat -f%z "$OUT_NODE")
LC_ALL=C printf "==> Output: %s (%.2f MB)\n" "$OUT_NODE" "$(LC_ALL=C awk "BEGIN {print $BYTES / 1048576}")"
