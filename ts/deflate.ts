/**
 * A small synchronous zlib (RFC 1950) / DEFLATE (RFC 1951) compressor in plain TypeScript, for
 * environments without a native one (browsers, Web Workers): LZ77 with hash chains and lazy
 * matching, then per block the smallest of a dynamic Huffman, fixed Huffman or stored block.
 * Not as tight as zlib level 9, but close to its default on rendered images, and it needs nothing
 * from the platform.
 */

const WINDOW = 32768;
const WMASK = WINDOW - 1;
const HASH_BITS = 15;
const HASH_SIZE = 1 << HASH_BITS;
const MIN_MATCH = 3;
const MAX_MATCH = 258;
/** Positions a match search follows back along a hash chain. */
const MAX_CHAIN = 64;
/** A match this long is taken without looking one byte further (lazy matching). */
const GOOD_LAZY = 32;
/** Symbols per block before it is written. */
const BLOCK_SYMBOLS = 1 << 16;

const LEN_BASE = [3, 4, 5, 6, 7, 8, 9, 10, 11, 13, 15, 17, 19, 23, 27, 31, 35, 43, 51, 59, 67, 83, 99, 115, 131, 163, 195, 227, 258];
const LEN_EXTRA = [0, 0, 0, 0, 0, 0, 0, 0, 1, 1, 1, 1, 2, 2, 2, 2, 3, 3, 3, 3, 4, 4, 4, 4, 5, 5, 5, 5, 0];
const DIST_BASE = [
  1, 2, 3, 4, 5, 7, 9, 13, 17, 25, 33, 49, 65, 97, 129, 193, 257, 385, 513, 769, 1025, 1537, 2049, 3073, 4097, 6145, 8193,
  12289, 16385, 24577,
];
const DIST_EXTRA = [0, 0, 0, 0, 1, 1, 2, 2, 3, 3, 4, 4, 5, 5, 6, 6, 7, 7, 8, 8, 9, 9, 10, 10, 11, 11, 12, 12, 13, 13];
/** The order code-length code lengths are written in. */
const CL_ORDER = [16, 17, 18, 0, 8, 7, 9, 6, 10, 5, 11, 4, 12, 3, 13, 2, 14, 1, 15];

/** Length 3..258 → length code 0..28 (symbol 257 + code). */
const LEN_CODE = (() => {
  const t = new Uint8Array(MAX_MATCH + 1);
  for (let c = 0; c < 29; c++) {
    const end = c === 28 ? MAX_MATCH : LEN_BASE[c + 1] - 1;
    for (let l = LEN_BASE[c]; l <= end; l++) t[l] = c;
  }
  t[MAX_MATCH] = 28;
  return t;
})();

/** Distance 1..32768 → distance code 0..29. */
const DIST_CODE = (() => {
  const t = new Uint8Array(WINDOW + 1);
  for (let c = 0; c < 30; c++) {
    const end = c === 29 ? WINDOW : DIST_BASE[c + 1] - 1;
    for (let d = DIST_BASE[c]; d <= end; d++) t[d] = c;
  }
  return t;
})();

const FIXED_LIT = (() => {
  const l = new Uint8Array(288);
  l.fill(8, 0, 144);
  l.fill(9, 144, 256);
  l.fill(7, 256, 280);
  l.fill(8, 280, 288);
  return l;
})();
const FIXED_DIST = new Uint8Array(30).fill(5);

class BitWriter {
  buf: Uint8Array;
  pos = 0;
  #bits = 0;
  #count = 0;

  constructor(capacity: number) {
    this.buf = new Uint8Array(Math.max(64, capacity));
  }

  #ensure(extra: number): void {
    if (this.pos + extra <= this.buf.length) return;
    const next = new Uint8Array(Math.max(this.buf.length * 2, this.pos + extra));
    next.set(this.buf.subarray(0, this.pos));
    this.buf = next;
  }

  /** Writes the low `n` bits of `value` (n ≤ 24), least significant first. */
  write(value: number, n: number): void {
    this.#bits |= value << this.#count;
    this.#count += n;
    if (this.#count >= 8) {
      this.#ensure(4);
      while (this.#count >= 8) {
        this.buf[this.pos++] = this.#bits & 0xff;
        this.#bits >>>= 8;
        this.#count -= 8;
      }
    }
  }

  /** Pads to the next byte boundary. */
  align(): void {
    if (this.#count > 0) {
      this.#ensure(1);
      this.buf[this.pos++] = this.#bits & 0xff;
    }
    this.#bits = 0;
    this.#count = 0;
  }

  bytes(data: Uint8Array): void {
    this.#ensure(data.length);
    this.buf.set(data, this.pos);
    this.pos += data.length;
  }
}

/**
 * Huffman code lengths for `freqs`, none longer than `limit`. Every code it returns is complete
 * (a lone symbol gets a partner of length 1), as strict inflaters require.
 */
function codeLengths(freqs: ArrayLike<number>, limit: number): Uint8Array {
  const n = freqs.length;
  const lengths = new Uint8Array(n);
  let f = Array.from(freqs);
  const used: number[] = [];
  for (let i = 0; i < n; i++) if (f[i] > 0) used.push(i);
  if (used.length === 0) {
    lengths[0] = 1;
    lengths[1] = 1;
    return lengths;
  }
  if (used.length === 1) {
    lengths[used[0]] = 1;
    lengths[used[0] === 0 ? 1 : 0] = 1;
    return lengths;
  }
  for (;;) {
    // Two-queue Huffman build over the leaves sorted by frequency
    const leaves = used.slice().sort((a, b) => f[a] - f[b] || a - b);
    const m = leaves.length;
    const weight = new Float64Array(2 * m);
    const parent = new Int32Array(2 * m).fill(-1);
    for (let i = 0; i < m; i++) weight[i] = f[leaves[i]];
    let leaf = 0;
    let inner = m;
    let next = m;
    const take = (): number => {
      if (leaf < m && (inner >= next || weight[leaf] <= weight[inner])) return leaf++;
      return inner++;
    };
    while (next < 2 * m - 1) {
      const a = take();
      const b = take();
      weight[next] = weight[a] + weight[b];
      parent[a] = next;
      parent[b] = next;
      next++;
    }
    const depth = new Int32Array(2 * m);
    let max = 0;
    for (let i = 2 * m - 3; i >= 0; i--) {
      depth[i] = depth[parent[i]] + 1;
      if (i < m && depth[i] > max) max = depth[i];
    }
    if (max <= limit) {
      for (let i = 0; i < m; i++) lengths[leaves[i]] = depth[i];
      return lengths;
    }
    // Too deep: flatten the distribution and build again (converges: equal weights give a balanced tree)
    f = f.map((v) => (v > 0 ? (v >> 1) | 1 : 0));
  }
}

/** Canonical codes for `lengths`, bit-reversed for the LSB-first stream. */
function canonicalCodes(lengths: Uint8Array): Uint16Array {
  const count = new Uint16Array(16);
  for (const l of lengths) if (l) count[l]++;
  const next = new Uint16Array(16);
  let code = 0;
  for (let bits = 1; bits < 16; bits++) {
    code = (code + count[bits - 1]) << 1;
    next[bits] = code;
  }
  const codes = new Uint16Array(lengths.length);
  for (let i = 0; i < lengths.length; i++) {
    const l = lengths[i];
    if (!l) continue;
    let c = next[l]++;
    let r = 0;
    for (let k = 0; k < l; k++) {
      r = (r << 1) | (c & 1);
      c >>= 1;
    }
    codes[i] = r;
  }
  return codes;
}

/** Run-length encodes the code lengths of the two trees with the code-length alphabet (16, 17, 18). */
function encodeLengths(all: Uint8Array): { syms: number[]; extra: number[] } {
  const syms: number[] = [];
  const extra: number[] = [];
  let i = 0;
  while (i < all.length) {
    const l = all[i];
    let run = 1;
    while (i + run < all.length && all[i + run] === l) run++;
    i += run;
    if (l === 0) {
      while (run >= 11) {
        const r = Math.min(run, 138);
        syms.push(18);
        extra.push(r - 11);
        run -= r;
      }
      if (run >= 3) {
        syms.push(17);
        extra.push(run - 3);
        run = 0;
      }
    } else {
      syms.push(l);
      extra.push(0);
      run--;
      while (run >= 3) {
        const r = Math.min(run, 6);
        syms.push(16);
        extra.push(r - 3);
        run -= r;
      }
    }
    for (; run > 0; run--) {
      syms.push(l);
      extra.push(0);
    }
  }
  return { syms, extra };
}

/** Bits the symbols of a block take with the given code lengths (extra bits included). */
function symbolCost(litFreq: Uint32Array, distFreq: Uint32Array, lit: Uint8Array, dist: Uint8Array): number {
  let bits = 0;
  for (let i = 0; i < 286; i++) {
    if (!litFreq[i]) continue;
    bits += litFreq[i] * lit[i];
    if (i > 256) bits += litFreq[i] * LEN_EXTRA[i - 257];
  }
  for (let i = 0; i < 30; i++) if (distFreq[i]) bits += distFreq[i] * (dist[i] + DIST_EXTRA[i]);
  return bits;
}

/**
 * One block: `syms` holds `dist << 9 | len` for a match and the byte for a literal (dist 0);
 * `start..end` are the input bytes it covers (for a stored block).
 */
function writeBlock(
  out: BitWriter,
  input: Uint8Array,
  start: number,
  end: number,
  syms: Uint32Array,
  count: number,
  final: boolean,
): void {
  const litFreq = new Uint32Array(286);
  const distFreq = new Uint32Array(30);
  for (let i = 0; i < count; i++) {
    const s = syms[i];
    const d = s >>> 9;
    if (d === 0) litFreq[s]++;
    else {
      litFreq[257 + LEN_CODE[s & 511]]++;
      distFreq[DIST_CODE[d]]++;
    }
  }
  litFreq[256] = 1;

  const lit = codeLengths(litFreq, 15);
  const dist = codeLengths(distFreq, 15);
  let hlit = 286;
  while (hlit > 257 && lit[hlit - 1] === 0) hlit--;
  let hdist = 30;
  while (hdist > 1 && dist[hdist - 1] === 0) hdist--;
  const both = new Uint8Array(hlit + hdist);
  both.set(lit.subarray(0, hlit));
  both.set(dist.subarray(0, hdist), hlit);
  const rle = encodeLengths(both);
  const clFreq = new Uint32Array(19);
  for (const s of rle.syms) clFreq[s]++;
  const cl = codeLengths(clFreq, 7);
  let hclen = 19;
  while (hclen > 4 && cl[CL_ORDER[hclen - 1]] === 0) hclen--;

  let dynamicBits = 14 + hclen * 3 + symbolCost(litFreq, distFreq, lit, dist);
  for (let i = 0; i < rle.syms.length; i++) {
    const s = rle.syms[i];
    dynamicBits += cl[s] + (s === 16 ? 2 : s === 17 ? 3 : s === 18 ? 7 : 0);
  }
  const fixedBits = symbolCost(litFreq, distFreq, FIXED_LIT, FIXED_DIST);
  const storedBytes = end - start + 5 * Math.max(1, Math.ceil((end - start) / 65535));

  if (storedBytes * 8 <= Math.min(dynamicBits, fixedBits)) {
    let off = start;
    do {
      const len = Math.min(65535, end - off);
      const last = off + len >= end;
      out.write(final && last ? 1 : 0, 3);
      out.align();
      out.write(len & 0xffff, 16);
      out.write(~len & 0xffff, 16);
      out.bytes(input.subarray(off, off + len));
      off += len;
    } while (off < end);
    return;
  }

  let litLens: Uint8Array = FIXED_LIT;
  let distLens: Uint8Array = FIXED_DIST;
  if (dynamicBits < fixedBits) {
    litLens = lit;
    distLens = dist;
    out.write(final ? 1 : 0, 1);
    out.write(2, 2);
    out.write(hlit - 257, 5);
    out.write(hdist - 1, 5);
    out.write(hclen - 4, 4);
    for (let i = 0; i < hclen; i++) out.write(cl[CL_ORDER[i]], 3);
    const clCodes = canonicalCodes(cl);
    for (let i = 0; i < rle.syms.length; i++) {
      const s = rle.syms[i];
      out.write(clCodes[s], cl[s]);
      if (s === 16) out.write(rle.extra[i], 2);
      else if (s === 17) out.write(rle.extra[i], 3);
      else if (s === 18) out.write(rle.extra[i], 7);
    }
  } else {
    out.write(final ? 1 : 0, 1);
    out.write(1, 2);
  }
  const litCodes = canonicalCodes(litLens);
  const distCodes = canonicalCodes(distLens);
  for (let i = 0; i < count; i++) {
    const s = syms[i];
    const d = s >>> 9;
    if (d === 0) {
      out.write(litCodes[s], litLens[s]);
      continue;
    }
    const len = s & 511;
    const lc = LEN_CODE[len];
    out.write(litCodes[257 + lc], litLens[257 + lc]);
    if (LEN_EXTRA[lc]) out.write(len - LEN_BASE[lc], LEN_EXTRA[lc]);
    const dc = DIST_CODE[d];
    out.write(distCodes[dc], distLens[dc]);
    if (DIST_EXTRA[dc]) out.write(d - DIST_BASE[dc], DIST_EXTRA[dc]);
  }
  out.write(litCodes[256], litLens[256]);
}

/** Raw DEFLATE (RFC 1951) of `data`, no zlib header. */
export function deflateRawSync(data: Uint8Array): Uint8Array {
  const n = data.length;
  const out = new BitWriter((n >>> 2) + 1024);
  if (n === 0) {
    // One final fixed block holding only the end-of-block symbol
    out.write(1, 1);
    out.write(1, 2);
    out.write(0, 7);
    out.align();
    return out.buf.slice(0, out.pos);
  }
  const head = new Int32Array(HASH_SIZE).fill(-1);
  const prev = new Int32Array(WINDOW);
  const hashAt = (p: number) => ((data[p] << 10) ^ (data[p + 1] << 5) ^ data[p + 2]) & (HASH_SIZE - 1);
  const insert = (p: number) => {
    if (p + MIN_MATCH > n) return;
    const h = hashAt(p);
    prev[p & WMASK] = head[h];
    head[h] = p;
  };
  /** The longest earlier match at `p` (inserted already): length << 16 | distance, or 0. */
  const longest = (p: number, atLeast: number): number => {
    const maxLen = Math.min(MAX_MATCH, n - p);
    if (maxLen < MIN_MATCH || atLeast >= maxLen) return 0;
    let bestLen = atLeast;
    let bestDist = 0;
    let cand = prev[p & WMASK];
    let chain = MAX_CHAIN;
    const limit = p - WINDOW;
    while (cand >= 0 && cand > limit && chain-- > 0) {
      if (data[cand + bestLen] === data[p + bestLen] && data[cand] === data[p] && data[cand + 1] === data[p + 1]) {
        let l = 2;
        while (l < maxLen && data[cand + l] === data[p + l]) l++;
        if (l > bestLen) {
          bestLen = l;
          bestDist = p - cand;
          if (l >= maxLen) break;
        }
      }
      cand = prev[cand & WMASK];
    }
    return bestDist && bestLen >= MIN_MATCH ? (bestLen << 16) | bestDist : 0;
  };

  // A run of ever longer lazy matches emits a literal each, at most MAX_MATCH of them past the limit
  const syms = new Uint32Array(BLOCK_SYMBOLS + MAX_MATCH + 2);
  let count = 0;
  let blockStart = 0;
  /** The match found at `p - 1`, held back to see whether `p` has a longer one (0: none). */
  let held = 0;
  const emitMatch = (m: number) => {
    syms[count++] = ((m & 0xffff) << 9) | (m >>> 16);
  };
  let p = 0;
  while (p < n) {
    insert(p);
    const heldLen = held >>> 16;
    const cur = longest(p, held ? heldLen : MIN_MATCH - 1);
    if (held) {
      if (cur) {
        // Longer one byte later: the byte before becomes a literal, the new match is held
        syms[count++] = data[p - 1];
        held = cur;
        p++;
      } else {
        // The held match at p - 1 covers p - 1 .. p + heldLen - 2; p - 1 and p are inserted
        emitMatch(held);
        for (let k = p + 1; k < p + heldLen - 1; k++) insert(k);
        p += heldLen - 1;
        held = 0;
      }
    } else if (cur >>> 16 >= GOOD_LAZY) {
      emitMatch(cur);
      const len = cur >>> 16;
      for (let k = p + 1; k < p + len; k++) insert(k);
      p += len;
    } else if (cur) {
      held = cur;
      p++;
    } else {
      syms[count++] = data[p];
      p++;
    }
    if (!held && count >= BLOCK_SYMBOLS && p < n) {
      writeBlock(out, data, blockStart, p, syms, count, false);
      blockStart = p;
      count = 0;
    }
  }
  if (held) emitMatch(held); // unreachable in practice: a match needs 3 bytes left
  writeBlock(out, data, blockStart, n, syms, count, true);
  out.align();
  return out.buf.slice(0, out.pos);
}

export function adler32(data: Uint8Array): number {
  let a = 1;
  let b = 0;
  const MOD = 65521;
  // 5552 bytes keep the sums below 2^32 between reductions
  for (let i = 0; i < data.length; ) {
    const end = Math.min(i + 5552, data.length);
    for (; i < end; i++) {
      a += data[i];
      b += a;
    }
    a %= MOD;
    b %= MOD;
  }
  return ((b << 16) | a) >>> 0;
}

/** A zlib stream (RFC 1950: header, raw DEFLATE, Adler-32) of `data`. */
export function zlibDeflateSync(data: Uint8Array): Uint8Array {
  const body = deflateRawSync(data);
  const out = new Uint8Array(body.length + 6);
  out[0] = 0x78;
  out[1] = 0x9c;
  out.set(body, 2);
  const adl = adler32(data);
  const end = body.length + 2;
  out[end] = adl >>> 24;
  out[end + 1] = (adl >>> 16) & 0xff;
  out[end + 2] = (adl >>> 8) & 0xff;
  out[end + 3] = adl & 0xff;
  return out;
}
