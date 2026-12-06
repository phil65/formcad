import { beforeAll, describe, expect, test } from "bun:test";
import {
  evalNumber,
  init,
  liveSolidCount,
  RecipeCache,
  runRecipe,
  Solid,
  TopologySelectorError,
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

describe("follow-up hardening", () => {
  test("out-of-range topology indices name the bad index", () => {
    const b = Solid.box(10, 10, 10);
    try {
      expect(() => b.fillet([0, 99], 1)).toThrow(/edge index out of range: 99 \(solid has 12 edges/);
      expect(() => b.shell([-1], -1)).toThrow(TopologySelectorError);
      expect(() =>
        runRecipe({
          steps: [
            { op: "box", id: "b", size: [10, 10, 10] },
            { op: "fillet", id: "f", target: "b", edges: [0, 42], radius: 1 },
          ],
        } as never),
      ).toThrow(/edge index out of range: 42/);
    } finally {
      b.dispose();
    }
  });

  test("withScope rejects async callbacks", () => {
    expect(() => withScope(async () => 1)).toThrow(/must be synchronous/);
  });

  test("CLI rejects unknown --param keys", async () => {
    const dir = await import("node:os").then((os) => os.tmpdir());
    const file = `${dir}/formcad-param-${process.pid}.json`;
    await Bun.write(file, JSON.stringify({ params: { w: 10 }, steps: [{ op: "box", id: "b", size: ["w", 10, 10] }] }));
    const run = (...args: string[]) => Bun.spawnSync(["bun", "ts/cli.ts", "build", file, ...args]);
    const bad = run("--param", "wq=50");
    expect(bad.exitCode).toBe(1);
    expect(bad.stderr.toString()).toContain("Unknown --param wq (recipe parameters: w)");
    expect(run("--param", "w=50").exitCode).toBe(0);
    await import("node:fs/promises").then((fs) => fs.rm(file));
  });
});

describe("MCP 2026-07-28 handshake", () => {
  const META = "io.modelcontextprotocol/protocolVersion";

  test("server/discover lists 2026-07-28 with capabilities, instructions and server info", async () => {
    const { createMcpHandler } = await import("../ts/mcp.js");
    using mcp = createMcpHandler();
    const resp = await mcp.handleRequest({
      jsonrpc: "2.0",
      id: 1,
      method: "server/discover",
      params: { _meta: { [META]: "2026-07-28" } },
    });
    const result = resp?.result as Record<string, unknown>;
    expect(result.supportedVersions).toEqual(["2026-07-28"]);
    expect(result.capabilities).toEqual({ tools: {} });
    expect(typeof result.instructions).toBe("string");
    expect((result._meta as Record<string, { name: string }>)["io.modelcontextprotocol/serverInfo"].name).toBe(
      "formcad",
    );
  });

  test("stateless tools/list works without a handshake; unknown versions are refused", async () => {
    const { createMcpHandler } = await import("../ts/mcp.js");
    using mcp = createMcpHandler();
    const list = await mcp.handleRequest({
      jsonrpc: "2.0",
      id: 2,
      method: "tools/list",
      params: { _meta: { [META]: "2026-07-28" } },
    });
    expect((list?.result as { tools: unknown[] }).tools.length).toBeGreaterThan(0);
    const bad = await mcp.handleRequest({
      jsonrpc: "2.0",
      id: 3,
      method: "tools/list",
      params: { _meta: { [META]: "1999-01-01" } },
    });
    expect(bad?.error?.code).toBe(-32022);
  });

  test("legacy initialize echoes a known revision, else answers the newest legacy one", async () => {
    const { createMcpHandler } = await import("../ts/mcp.js");
    using mcp = createMcpHandler();
    const init = (v?: string) =>
      mcp.handleRequest({ jsonrpc: "2.0", id: 4, method: "initialize", params: v ? { protocolVersion: v } : {} });
    expect(((await init("2025-06-18"))?.result as { protocolVersion: string }).protocolVersion).toBe("2025-06-18");
    expect(((await init("2024-11-05"))?.result as { protocolVersion: string }).protocolVersion).toBe("2025-11-25");
  });
});
