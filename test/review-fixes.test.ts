import { beforeAll, describe, expect, test } from "bun:test";
import {
  evalNumber,
  init,
  liveSolidCount,
  RecipeCache,
  runRecipe,
  Solid,
  ValidationError,
  withScope,
} from "../ts/index.js";

beforeAll(async () => {
  await init();
});

describe("review fixes", () => {
  test("RecipeCache survives runRecipe inside withScope", () => {
    const cache = new RecipeCache();
    const recipe = { steps: [{ op: "box", id: "b", size: [10, 10, 10] }] } as const;
    for (let i = 0; i < 2; i++) {
      const vol = withScope(() => {
        const res = runRecipe(recipe as never, { cache });
        const v = res.outputs[0].measure().volume;
        res.dispose();
        return v;
      });
      expect(vol).toBeCloseTo(1000, 6);
    }
    cache.dispose();
  });

  test("CadScope.keep from an inner scope hands the solid to the caller", () => {
    const before = liveSolidCount();
    let kept: Solid | undefined;
    withScope((outer) => {
      const b = Solid.box(1, 1, 1);
      withScope(() => {
        kept = outer.keep(b);
      });
    });
    expect(kept?.isDisposed).toBe(false);
    kept?.dispose();
    expect(liveSolidCount()).toBe(before);
  });

  test("unknown string selectors raise ValidationError", () => {
    const run = (step: Record<string, unknown>) => () =>
      runRecipe({
        steps: [{ op: "box", id: "b", size: [10, 10, 10] }, { id: "x", target: "b", ...step }],
      } as never);
    expect(run({ op: "fillet", edges: "foo", radius: 1 })).toThrow(ValidationError);
    expect(run({ op: "shell", openFaces: "foo", thickness: -1 })).toThrow(ValidationError);
  });

  test("prototype names are not functions, params or bodies", () => {
    expect(() => evalNumber("constructor(1)", {})).toThrow(/Unknown function "constructor"/);
    expect(() =>
      runRecipe({ steps: [{ op: "translate", id: "t", target: "toString", by: [1, 0, 0] }] } as never),
    ).toThrow(/unknown body "toString"/);
  });
});

describe("MCP stdio server", () => {
  test("survives non-object requests", async () => {
    const proc = Bun.spawn(["bun", "ts/cli.ts", "mcp"], { stdin: "pipe", stdout: "pipe", stderr: "pipe" });
    proc.stdin.write('null\n[1]\n{"jsonrpc":"2.0","id":7,"method":"ping"}\n');
    proc.stdin.end();
    const out = await new Response(proc.stdout).text();
    expect(await proc.exited).toBe(0);
    const lines = out.trim().split("\n").map((l) => JSON.parse(l));
    expect(lines.map((l) => l.error?.code ?? "ok")).toEqual([-32600, -32600, "ok"]);
    expect(lines[2].id).toBe(7);
  });
});
