import { describe, expect, test } from "bun:test";
import fs from "node:fs";
import path from "node:path";

const ROOT = path.resolve(import.meta.dir, "..");
const transpiler = new Bun.Transpiler({ loader: "ts" });

/** The modules a module loads at run time, transitively (type-only imports are left out). */
function runtimeImports(file: string, seen = new Set<string>()): Set<string> {
  if (seen.has(file)) return seen;
  seen.add(file);
  for (const { path: spec } of transpiler.scanImports(fs.readFileSync(file, "utf8"))) {
    if (!spec.startsWith(".")) {
      seen.add(spec);
      continue;
    }
    const resolved = path.resolve(path.dirname(file), spec);
    const ts = resolved.replace(/\.js$/, ".ts");
    runtimeImports(fs.existsSync(ts) ? ts : resolved, seen);
  }
  return seen;
}

// Subpaths that hosts load outside their CAD worker (an editor, a docs page): they must not pull
// in the WASM glue or the modules that need it
describe("engine-free subpaths", () => {
  for (const name of ["schema", "outline", "manual", "agent-docs", "ops", "timeline", "direct-edit", "check-outcomes", "param-variants"]) {
    test(`formcad/${name}`, () => {
      const loaded = [...runtimeImports(path.join(ROOT, "ts", `${name}.ts`))].map((p) => path.relative(ROOT, p));
      expect(loaded.filter((p) => p.startsWith("pkg") || p === "ts/solid.ts" || p === "ts/recipe.ts")).toEqual([]);
    });
  }
});
