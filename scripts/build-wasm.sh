#!/usr/bin/env bash
set -euo pipefail

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
cd "$ROOT"

echo "==> Building solidcraft-wasm (wasm32-unknown-unknown, release)"
cargo build --release --target wasm32-unknown-unknown

RAW_WASM="$ROOT/target/wasm32-unknown-unknown/release/solidcraft_wasm.wasm"
OUT_DIR="$ROOT/pkg"
rm -rf "$OUT_DIR"
mkdir -p "$OUT_DIR"

echo "==> Running wasm-bindgen (--target web)"
wasm-bindgen "$RAW_WASM" \
  --target web \
  --out-dir "$OUT_DIR" \
  --out-name solidcraft_wasm

# Rust's release profile (opt-level="s", thin LTO, stripped) already produces a ~7.2 MB Brotli /
# ~11.8 MB gzip WASM binary in seconds. Pass WASM_OPT=1 to additionally run `wasm-opt -Oz`
# (saves ~8 MB uncompressed on disk at the cost of ~10+ min compile time).
if [ "${WASM_OPT:-0}" = "1" ] && command -v wasm-opt >/dev/null 2>&1; then
  OPT_LEVEL="${WASM_OPT_LEVEL:--Oz}"
  echo "==> Running wasm-opt $OPT_LEVEL"
  wasm-opt "$OPT_LEVEL" --enable-bulk-memory --enable-nontrapping-float-to-int \
    "$OUT_DIR/solidcraft_wasm_bg.wasm" \
    -o "$OUT_DIR/solidcraft_wasm_bg.wasm.opt"
  mv "$OUT_DIR/solidcraft_wasm_bg.wasm.opt" "$OUT_DIR/solidcraft_wasm_bg.wasm"
fi

WASM_FILE="$OUT_DIR/solidcraft_wasm_bg.wasm"
RAW_BYTES=$(stat -c%s "$WASM_FILE")
GZIP_BYTES=$(gzip -9 -c "$WASM_FILE" | wc -c)
LC_ALL=C printf "==> Output: %s\n" "$WASM_FILE"
LC_ALL=C printf "    raw:  %.2f MB (%d bytes)\n" "$(LC_ALL=C awk "BEGIN {print $RAW_BYTES / 1048576}")" "$RAW_BYTES"
LC_ALL=C printf "    gzip: %.2f MB (%d bytes)\n" "$(LC_ALL=C awk "BEGIN {print $GZIP_BYTES / 1048576}")" "$GZIP_BYTES"
if command -v brotli >/dev/null 2>&1; then
  BR_BYTES=$(brotli -q 6 -c "$WASM_FILE" | wc -c)
  LC_ALL=C printf "    br:   %.2f MB (%d bytes)\n" "$(LC_ALL=C awk "BEGIN {print $BR_BYTES / 1048576}")" "$BR_BYTES"
fi
