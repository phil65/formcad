import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { init, liveSolidCount } from "../ts/index.js";

/** The TypeScript guide (`docs/typescript-api.md`, the API reference's start page): its examples must run. */
const ROOT = path.resolve(import.meta.dir, "..");
const GUIDE = fs.readFileSync(path.join(ROOT, "docs/typescript-api.md"), "utf8");
const BLOCKS = [...GUIDE.matchAll(/```ts\n([\s\S]*?)```/g)].map((m) => m[1]);
const SUBPATHS: Record<string, string> = {
  formcad: "index",
  "formcad/parts": "parts",
  "formcad/worker": "worker",
  "formcad/three": "three",
  "formcad/render": "render",
  "formcad/schema": "schema",
  "formcad/direct-edit": "direct-edit",
};

let dir: string;

beforeAll(async () => {
  await init();
  dir = fs.mkdtempSync(path.join(os.tmpdir(), "formcad-guide-"));
});

afterAll(() => {
  fs.rmSync(dir, { recursive: true, force: true });
});

describe("TypeScript API guide", () => {
  test("has examples", () => {
    expect(BLOCKS.length).toBeGreaterThanOrEqual(8);
  });

  BLOCKS.forEach((code, i) => {
    test(`example ${i + 1} runs and frees its solids`, async () => {
      const source = code.replace(/from "(formcad(?:\/[a-z-]+)?)"/g, (match, spec: string) => {
        const file = SUBPATHS[spec];
        if (!file) throw new Error(`example ${i + 1} imports ${spec}, which this test doesn't map`);
        return `from ${JSON.stringify(path.join(ROOT, "ts", `${file}.ts`))}`;
      });
      const file = path.join(dir, `example-${i + 1}.ts`);
      fs.writeFileSync(file, source);
      // Other test files run in this process and may leave solids for the GC to free meanwhile:
      // a leak shows as more live solids than before, never fewer
      Bun.gc(true);
      const before = liveSolidCount();
      const log = console.log;
      console.log = () => {};
      try {
        await import(file);
      } finally {
        console.log = log;
      }
      expect(liveSolidCount()).toBeLessThanOrEqual(before);
    });
  });
});
