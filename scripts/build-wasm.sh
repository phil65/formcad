#!/usr/bin/env bash
set -euo pipefail

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
cd "$ROOT"

PROFILE="${WASM_PROFILE:-wasm-release}"
echo "==> Building formcad (wasm32-unknown-unknown, profile=${PROFILE})"
cargo build --profile "$PROFILE" --target wasm32-unknown-unknown

RAW_WASM="$ROOT/target/wasm32-unknown-unknown/$PROFILE/formcad.wasm"
OUT_DIR="$ROOT/pkg"
rm -rf "$OUT_DIR"
mkdir -p "$OUT_DIR"

echo "==> Running wasm-bindgen (--target web)"
wasm-bindgen "$RAW_WASM" \
  --target web \
  --out-dir "$OUT_DIR" \
  --out-name formcad

WASM_FILE="$OUT_DIR/formcad_bg.wasm"

# Fast linear-time wasm-opt passes run by default when wasm-opt is installed (seconds, not minutes).
# Set WASM_OPT=full for `-Oz` (slower) or WASM_OPT=0 to skip wasm-opt completely.
WASM_OPT_MODE="${WASM_OPT:-fast}"
if [ "$WASM_OPT_MODE" != "0" ] && command -v wasm-opt >/dev/null 2>&1; then
  if [ "$WASM_OPT_MODE" = "full" ] || [ "$WASM_OPT_MODE" = "1" ]; then
    OPT_LEVEL="${WASM_OPT_LEVEL:--Oz}"
    echo "==> Running wasm-opt $OPT_LEVEL (full)"
    wasm-opt "$OPT_LEVEL" --strip-debug --strip-producers \
      --enable-bulk-memory --enable-nontrapping-float-to-int \
      "$WASM_FILE" -o "$WASM_FILE.opt"
  else
    echo "==> Running wasm-opt fast size passes (--dce --vacuum --duplicate-function-elimination --strip-debug --strip-producers)"
    wasm-opt --dce --vacuum --duplicate-function-elimination --strip-debug --strip-producers \
      --enable-bulk-memory --enable-nontrapping-float-to-int \
      "$WASM_FILE" -o "$WASM_FILE.opt"
  fi
  mv "$WASM_FILE.opt" "$WASM_FILE"
fi

RAW_BYTES=$(stat -c%s "$WASM_FILE" 2>/dev/null || stat -f%z "$WASM_FILE")
GZIP_BYTES=$(gzip -9 -c "$WASM_FILE" | wc -c)
LC_ALL=C printf "==> Output: %s\n" "$WASM_FILE"
LC_ALL=C printf "    raw:  %.2f MB (%d bytes)\n" "$(LC_ALL=C awk "BEGIN {print $RAW_BYTES / 1048576}")" "$RAW_BYTES"
LC_ALL=C printf "    gzip: %.2f MB (%d bytes)\n" "$(LC_ALL=C awk "BEGIN {print $GZIP_BYTES / 1048576}")" "$GZIP_BYTES"
if command -v brotli >/dev/null 2>&1; then
  BR_BYTES=$(brotli -q 6 -c "$WASM_FILE" | wc -c)
  LC_ALL=C printf "    br:   %.2f MB (%d bytes)\n" "$(LC_ALL=C awk "BEGIN {print $BR_BYTES / 1048576}")" "$BR_BYTES"
fi
