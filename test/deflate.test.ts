import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { deflateSync, inflateRawSync, inflateSync } from "node:zlib";
import { deflateRawSync, zlibDeflateSync } from "../ts/deflate.js";
import { registerZlibDeflateSync } from "../ts/render.js";
import { init, renderPreviewPng, Solid } from "../ts/index.js";

beforeAll(async () => {
  await init();
});

afterAll(() => {
  // init() registered Node's zlib; put it back for the other test files
  registerZlibDeflateSync(deflateSync);
});

function roundTrip(data: Uint8Array): Uint8Array {
  const z = zlibDeflateSync(data);
  expect(Buffer.compare(inflateSync(z), Buffer.from(data))).toBe(0);
  expect(Buffer.compare(inflateRawSync(deflateRawSync(data)), Buffer.from(data))).toBe(0);
  return z;
}

/** The concatenated IDAT payload of a PNG. */
function idat(png: Uint8Array): Uint8Array {
  const dv = new DataView(png.buffer, png.byteOffset, png.byteLength);
  const parts: Uint8Array[] = [];
  for (let off = 8; off < png.length; ) {
    const len = dv.getUint32(off);
    const type = String.fromCharCode(...png.subarray(off + 4, off + 8));
    if (type === "IDAT") parts.push(png.subarray(off + 8, off + 8 + len));
    off += 12 + len;
  }
  return Buffer.concat(parts);
}

describe("built-in deflate", () => {
  test("round-trips edge cases through an independent inflater", () => {
    roundTrip(new Uint8Array(0));
    roundTrip(new Uint8Array([42]));
    roundTrip(new Uint8Array([1, 2]));
    roundTrip(new Uint8Array(300_000)); // long runs: many max-length matches
    const random = new Uint8Array(150_000);
    crypto.getRandomValues(random);
    const z = roundTrip(random); // incompressible: stored blocks
    expect(z.length).toBeLessThan(random.length + 100);
    let seed = 7;
    const next = () => (seed = (seed * 1664525 + 1013904223) >>> 0);
    for (let k = 0; k < 60; k++) {
      const len = next() % 5000;
      const mask = [1, 3, 15, 255][k % 4];
      roundTrip(Uint8Array.from({ length: len }, () => (next() >>> 24) & mask));
    }
    // Text: matches at every distance, several blocks
    const text = new TextEncoder().encode("formcad selects faces near a point. ".repeat(5000) + crypto.randomUUID().repeat(3000));
    expect(roundTrip(text).length).toBeLessThan(text.length / 10);
  });

  test("a four-view preview is compressed without Node's zlib", () => {
    using plate = Solid.box(60, 40, 8, { center: [true, true, false] });
    using hole = Solid.cylinder(5, 20, { origin: [0, 0, -5] });
    using part = plate.subtract(hole);
    const width = 960;
    const height = 720;
    const raw = width * height * 3 + height;
    const nativePng = renderPreviewPng([part], { width, height });
    registerZlibDeflateSync(null);
    const ownPng = renderPreviewPng([part], { width, height });
    registerZlibDeflateSync(deflateSync);
    // The same pixels, decoded by zlib's own inflater
    const scanlines = inflateSync(idat(ownPng));
    expect(scanlines.length).toBe(raw);
    expect(Buffer.compare(scanlines, inflateSync(idat(nativePng)))).toBe(0);
    expect(ownPng.length).toBeLessThan(raw * 0.15);
    // Within reach of zlib's default level
    expect(ownPng.length).toBeLessThan(nativePng.length * 1.5);
  });
});
