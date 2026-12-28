import { beforeAll, describe, expect, test } from "bun:test";
import { settleGc } from "./fixtures/settle-gc.js";
import { CAD_MODELING_EXAMPLE } from "../ts/agent-guide.js";
import {
  CAD_AGENT_GUIDE,
  CAD_MCP_WORKFLOW_GUIDE,
  CAD_MODELING_GUIDE,
  CAD_RECIPE_SCHEMA,
  type CadRecipe,
  evalNumber,
  exportStlAssembly,
  init,
  liveSolidCount,
  RecipeCache,
  runRecipe,
  Solid,
  TopologySelectorError,
  ValidationError,
  validateRecipe,
  withScope,
} from "../ts/index.js";
import { type SvgExportOptions, startCadWorker, type WorkerRequest, type WorkerResponse } from "../ts/worker.js";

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
        steps: [
          { op: "box", id: "b", size: [10, 10, 10] },
          { id: "x", target: "b", ...step },
        ],
      } as never);
    expect(run({ op: "fillet", edges: "foo", radius: 1 })).toThrow(ValidationError);
    expect(run({ op: "shell", openFaces: "foo", thickness: -1 })).toThrow(ValidationError);
  });

  test("prototype names are not functions, params or bodies", () => {
    expect(() => evalNumber("constructor(1)", {})).toThrow(/Unknown function "constructor"/);
    expect(() => runRecipe({ steps: [{ op: "translate", id: "t", target: "toString", offset: [1, 0, 0] }] } as never)).toThrow(
      /unknown body "toString"/,
    );
  });
});

describe("MCP stdio server", () => {
  test("survives non-object requests", async () => {
    const proc = Bun.spawn(["bun", "ts/cli.ts", "mcp"], { stdin: "pipe", stdout: "pipe", stderr: "pipe" });
    proc.stdin.write('null\n[1]\n{"jsonrpc":"2.0","id":7,"method":"ping"}\n');
    proc.stdin.end();
    const out = await new Response(proc.stdout).text();
    expect(await proc.exited).toBe(0);
    const lines = out
      .trim()
      .split("\n")
      .map((l) => JSON.parse(l));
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
    expect(bad.stderr.toString()).toContain('Unknown param "wq" (did you mean "w"?) in `paramOverrides` (recipe parameters: w)');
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
    expect((result._meta as Record<string, { name: string }>)["io.modelcontextprotocol/serverInfo"].name).toBe("formcad");
    // What the Rust SDK (Codex) requires of a discovery: without these it drops the server without a word.
    expect(result).toMatchObject({ resultType: "complete", ttlMs: 0, cacheScope: "private" });
  });

  test("results say resultType in 2026-07-28 and not in the revisions that begin with initialize", async () => {
    const { createMcpHandler } = await import("../ts/mcp.js");
    using mcp = createMcpHandler();
    const modern = await mcp.handleRequest({
      jsonrpc: "2.0",
      id: 1,
      method: "tools/list",
      params: { _meta: { [META]: "2026-07-28" } },
    });
    expect((modern?.result as Record<string, unknown>).resultType).toBe("complete");
    const legacy = await mcp.handleRequest({ jsonrpc: "2.0", id: 2, method: "tools/list", params: {} });
    expect(legacy?.result as Record<string, unknown>).not.toHaveProperty("resultType");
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

  test("CAD_AGENT_GUIDE is exported and equals MCP server instructions", async () => {
    expect(typeof CAD_AGENT_GUIDE).toBe("string");
    expect(CAD_AGENT_GUIDE.length).toBeGreaterThan(50);

    const { createMcpHandler } = await import("../ts/mcp.js");
    using mcp = createMcpHandler();

    const discover = await mcp.handleRequest({
      jsonrpc: "2.0",
      id: 10,
      method: "server/discover",
      params: { _meta: { [META]: "2026-07-28" } },
    });
    expect((discover?.result as { instructions: string }).instructions).toBe(CAD_AGENT_GUIDE);

    const legacy = await mcp.handleRequest({
      jsonrpc: "2.0",
      id: 11,
      method: "initialize",
      params: { protocolVersion: "2025-11-25" },
    });
    expect((legacy?.result as { instructions: string }).instructions).toBe(CAD_AGENT_GUIDE);
  });
});

describe("Agent guide split", () => {
  test("CAD_AGENT_GUIDE is the modelling guide plus the MCP workflow; only the latter names MCP tools", () => {
    expect(CAD_AGENT_GUIDE).toBe(`${CAD_MODELING_GUIDE}\n\n${CAD_MCP_WORKFLOW_GUIDE}`);
    for (const mcpTerm of ["build_recipe", "modelId", "patches", "preview"]) {
      expect(CAD_MODELING_GUIDE).not.toContain(mcpTerm);
      expect(CAD_MCP_WORKFLOW_GUIDE).toContain(mcpTerm);
    }
  });

  /** The step schemas by op, from `CAD_RECIPE_SCHEMA`. */
  function stepSchemas(): Map<string, { properties: Record<string, unknown> }> {
    const steps = (
      CAD_RECIPE_SCHEMA.definitions.step as unknown as {
        oneOf: { properties: Record<string, unknown> }[];
      }
    ).oneOf;
    return new Map(steps.map((s) => [(s.properties.op as { const: string }).const, s]));
  }

  /** One guide bullet, found by its opening words. */
  function bullet(start: string): string {
    const line = CAD_MODELING_GUIDE.split("\n").find((l) => l.startsWith(start));
    expect(line).toBeDefined();
    return line!;
  }

  test("the structure features each have a line that says when to use them", () => {
    expect(bullet("- A sub-part used several times")).toContain("op: 'use'");
    const attach = bullet("- Parts that connect at a point");
    expect(attach).toContain("anchors: {");
    expect(attach).toContain("op: 'attach'");
    const optional = bullet("- An optional feature");
    expect(optional).toContain("when: 'withLid'");
    expect(optional).toContain("repeat: 'ribs'");
    const checks = bullet("- How parts sit together");
    for (const word of ["clearance", "touching", "apart", "minWall", "paramMeta"]) expect(checks).toContain(word);
  });

  test("every op, op key and part kind the modelling guide names exists in the recipe schema", () => {
    const schema = JSON.stringify(CAD_RECIPE_SCHEMA);
    const steps = stepSchemas();
    expect(steps.size).toBeGreaterThan(20);
    // `{ op: 'stack', ... }` snippets and the JSON example
    const named = [...CAD_MODELING_GUIDE.matchAll(/op: '(\w+)'|"op":"(\w+)"/g)].map((m) => m[1] ?? m[2]);
    expect(named.length).toBeGreaterThan(5);
    for (const op of named) expect(steps.has(op)).toBe(true);
    // backtick-named `op` `key` pairs, e.g. `shell` `openFaces`
    const pairs = [...CAD_MODELING_GUIDE.matchAll(/`(\w+)` `(\w+)`/g)].map((m) => [m[1], m[2]] as const);
    expect(pairs.length).toBeGreaterThanOrEqual(10);
    for (const [op, key] of pairs) {
      expect({ op, known: steps.has(op) }).toEqual({ op, known: true });
      expect({ op, key, known: key in steps.get(op)!.properties }).toEqual({ op, key, known: true });
    }
    // and the plain-word ops of the align/stack bullet
    for (const op of ["align", "stack"]) expect(steps.has(op)).toBe(true);
    const kinds = /kind: ('\w+'(?: \| '\w+')+)/.exec(CAD_MODELING_GUIDE)![1].match(/\w+/g)!;
    expect(kinds.length).toBe(6);
    for (const kind of kinds) expect(schema).toContain(`"${kind}"`);
  });

  test("the expression bullet lists exactly what evalNumber supports", () => {
    const line = bullet("- Numbers may be expression strings");
    for (const fn of ["abs", "min", "max", "sqrt", "pow", "floor", "ceil", "round", "sin", "cos", "tan"]) {
      expect(line).toContain(fn);
    }
    const p = { w: 60 };
    expect(evalNumber("w / 2 - 3", p)).toBe(27);
    expect(evalNumber("abs(-1) + min(1, 2) + max(1, 2) + sqrt(4) + pow(2, 3)", p)).toBe(14);
    expect(evalNumber("floor(1.5) + ceil(1.5) + round(1.4)", p)).toBe(4);
    expect(evalNumber("sin(PI / 2) + cos(0) + tan(0)", p)).toBeCloseTo(2, 12);
    expect(evalNumber("TAU / PI + E - E", p)).toBeCloseTo(2, 12);
    // params may use earlier params; counts and selector numbers take expressions too
    const recipe: CadRecipe = {
      params: { w: 20, h: "w / 2", n: "floor(w / 10)" },
      steps: [
        { op: "box", id: "b", size: ["w", "w", "h"] },
        { op: "fillet", id: "f", target: "b", edges: { atZ: "h" }, radius: "h / 10" },
        { op: "patternLinear", id: "p", target: "f", count: "n", step: ["w + 5", 0, 0] },
      ],
    };
    expect(validateRecipe(recipe)).toEqual({ valid: true, errors: [] });
    using res = runRecipe(recipe);
    expect(res.params).toEqual({ w: 20, h: 10, n: 2 });
    expect(res.outputs[0].measure().bounds.size[0]).toBeCloseTo(45, 3);
  }, 15_000);

  test("every selector form the guide names is valid and selects something", () => {
    const edgeLine = bullet("- Edge selectors");
    const faceLine = bullet("- Face selectors");
    /** Names in quotes (not the axis letters) and `{ key:` forms of a bullet. */
    const forms = (line: string) => [
      ...[...line.matchAll(/'(\w+)'/g)].map((m) => m[1]).filter((n) => n.length > 1),
      ...[...line.matchAll(/\{ (\w+):/g)].map((m) => m[1]),
      ...(line.includes("an index list") ? ["index"] : []),
    ];
    // specs run on a 20 mm cube, or (curved forms) on a rod: r 5, 5 high, on the origin.
    // Curved face ops are slow in the kernel (seconds): both curved face forms share one build.
    type Example = { spec: unknown; on?: "rod" };
    const edgeExamples: Record<string, Example> = {
      all: { spec: "all" },
      vertical: { spec: "vertical" },
      horizontal: { spec: "horizontal" },
      top: { spec: "top" },
      bottom: { spec: "bottom" },
      lines: { spec: "lines" },
      circles: { spec: { and: ["circles", { radius: 5, tol: 0.01 }] }, on: "rod" },
      axis: { spec: { axis: "z" } },
      perp: { spec: { perp: "z" } },
      max: { spec: { max: "z" } },
      min: { spec: { min: "x" } },
      atZ: { spec: { atZ: "s", tol: 0.01 } },
      radius: { spec: { and: ["circles", { radius: 5, tol: 0.01 }] }, on: "rod" },
      near: { spec: { near: [20, 20, 10], maxDistance: 1 } },
      within: {
        spec: {
          within: [
            [-1, -1, 19],
            [21, 21, 21],
          ],
        },
      },
      index: { spec: [0, 3] },
      and: { spec: { and: [{ max: "z" }, { axis: "x" }] } },
      or: { spec: { or: [{ max: "z" }, { min: "z" }] } },
      not: { spec: { not: "vertical" } },
      sharp: { spec: "sharp" },
      longerThan: { spec: { longerThan: 15 } },
      shorterThan: { spec: { shorterThan: 25 } },
      of: { spec: { of: "top" } },
    };
    const faceExamples: Record<string, Example> = {
      all: { spec: "all" },
      top: { spec: "top" },
      bottom: { spec: "bottom" },
      front: { spec: "front" },
      back: { spec: "back" },
      left: { spec: "left" },
      right: { spec: "right" },
      planar: { spec: "planar" },
      cylindrical: { spec: { and: ["cylindrical", { radius: 5, tol: 0.01 }] }, on: "rod" },
      largest: { spec: "largest" },
      smallest: { spec: "smallest" },
      normal: { spec: { normal: [0, 0, 1], tol: 0.01 } },
      max: { spec: { max: "z" } },
      min: { spec: { min: "x" } },
      atZ: { spec: { atZ: "s", tol: 0.01 } },
      radius: { spec: { and: ["cylindrical", { radius: 5, tol: 0.01 }] }, on: "rod" },
      near: { spec: { near: [10, 10, 20], maxDistance: 1 } },
      index: { spec: [0] },
      and: { spec: { and: ["planar", { max: "z" }] } },
      or: { spec: { or: ["top", "bottom"] } },
      not: { spec: { not: "top" } },
    };
    // "Both kinds combine with { and } ..." closes the face bullet
    const combinators = [...faceLine.split("Both kinds")[1].matchAll(/\{ (\w+):/g)].map((m) => m[1]);
    expect(combinators).toEqual(["and", "or", "not"]);
    expect([...forms(edgeLine), ...combinators].sort()).toEqual(Object.keys(edgeExamples).sort());
    expect(forms(faceLine).sort()).toEqual(Object.keys(faceExamples).sort());

    const bases = {
      cube: { op: "box", id: "base", size: ["s", "s", "s"] },
      rod: { op: "cylinder", id: "base", radius: 5, height: 5 },
    } as const;
    const failures: string[] = [];
    const built = new Set<string>();
    for (const [kind, examples] of [
      ["edges", edgeExamples],
      ["faces", faceExamples],
    ] as const) {
      for (const [form, { spec, on }] of Object.entries(examples)) {
        // a selector that matches nothing makes the step throw
        const step =
          kind === "edges"
            ? { op: "fillet", id: "x", target: "base", edges: spec, radius: 0.3 }
            : { op: "offsetFaces", id: "x", target: "base", faces: spec, distance: 0.3 };
        const recipe = { params: { s: 20 }, steps: [bases[on ?? "cube"], step] } as unknown as CadRecipe;
        const key = JSON.stringify(recipe);
        if (built.has(key)) continue;
        built.add(key);
        const check = validateRecipe(recipe);
        if (!check.valid) failures.push(`${kind} ${form}: invalid ${JSON.stringify(check.errors)}`);
        try {
          using res = runRecipe(recipe);
          if (!(res.outputs[0].measure().volume > 0)) failures.push(`${kind} ${form}: empty`);
        } catch (err) {
          failures.push(`${kind} ${form}: ${(err as Error).message}`);
        }
      }
    }
    expect(failures).toEqual([]);
  }, 60_000);

  test("each face op the guide names builds with its face key", () => {
    const recipe: CadRecipe = {
      steps: [
        { op: "box", id: "tub", size: [20, 20, 10] },
        { op: "shell", id: "cup", target: "tub", openFaces: "top", thickness: 1.5 },
        { op: "box", id: "block", size: [20, 20, 10] },
        { op: "draft", id: "drafted", target: "block", faces: { or: ["front", "back"] }, angleDeg: 3 },
        { op: "offsetFaces", id: "grown", target: "block", faces: "top", distance: 2 },
        {
          op: "chamfer",
          id: "bevel",
          target: "block",
          edges: { and: [{ max: "z" }, { axis: "x" }] },
          distance: 1,
          distance2: 2,
          alongFaces: "top",
        },
      ],
      outputs: ["cup", "drafted", "grown", "bevel"],
    };
    expect(validateRecipe(recipe)).toEqual({ valid: true, errors: [] });
    using res = runRecipe(recipe);
    const [cup, drafted, grown, bevel] = res.outputs.map((s) => s.measure());
    expect(cup.volume).toBeLessThan(4000);
    expect(drafted.volume).not.toBeCloseTo(4000, 1);
    expect(grown.bounds.size[2]).toBeCloseTo(12, 3);
    expect(bevel.volume).toBeLessThan(4000);
  }, 30_000);

  test("the guide's example recipe is valid and builds", () => {
    expect(CAD_MODELING_GUIDE).toContain(JSON.stringify(CAD_MODELING_EXAMPLE));
    const recipe = JSON.parse(JSON.stringify(CAD_MODELING_EXAMPLE)) as CadRecipe;
    expect(validateRecipe(recipe)).toEqual({ valid: true, errors: [] });
    const before = liveSolidCount();
    using res = runRecipe(recipe);
    const body = res.outputs[0];
    const { size, max } = body.measure().bounds;
    expect(size[0]).toBeCloseTo(60, 3);
    expect(size[1]).toBeCloseTo(40, 3);
    expect(max[2]).toBeGreaterThan(5 + 7); // the boss stands on the plate
    // the engraving cut into the plate
    expect(res.solids.engraved.measure().volume).toBeLessThan(res.solids.drilled.measure().volume - 1);
    expect(body.measure().solidCount).toBe(1);
    expect(body.color).toBeDefined();
    res.dispose();
    expect(liveSolidCount()).toBe(before);
  }, 15_000);

  test("the guide's other snippets and selector forms build", () => {
    const recipe: CadRecipe = {
      steps: [
        {
          op: "extrude",
          id: "plate",
          profile: {
            outer: {
              kind: "path",
              points: [{ at: [0, 0], fillet: 2 }, [50, 0], [50, 30], [0, 30]],
              fillet: 5,
            },
          },
          distance: 4,
        },
        { op: "box", id: "block", size: [20, 20, 10] },
        { op: "stack", id: "onTop", target: "block", on: "plate", side: "top", offset: -0.5 },
        { op: "union", id: "joined", bodies: ["plate", "onTop"] },
        { op: "box", id: "cube", size: [20, 20, 20] },
        { op: "fillet", id: "f1", target: "cube", edges: "vertical", radius: 2 },
        { op: "chamfer", id: "c1", target: "f1", edges: { and: [{ max: "z" }, { not: "circles" }] }, distance: 0.5 },
        { op: "box", id: "tub", size: [20, 20, 10] },
        { op: "shell", id: "cup", target: "tub", openFaces: "top", thickness: 1.5 },
        { op: "style", id: "lid", target: "cup", color: "#3b82f6", name: "lid" },
      ],
      outputs: ["joined", "c1", "lid"],
    };
    expect(validateRecipe(recipe)).toEqual({ valid: true, errors: [] });
    using res = runRecipe(recipe);
    expect(res.outputs).toHaveLength(3);
    expect(res.outputs[2].name).toBe("lid");
    for (const s of res.outputs) expect(s.measure().volume).toBeGreaterThan(0);
    expect(res.outputs[0].measure().solidCount).toBe(1); // stacked with overlap: one body
  }, 15_000);
});

describe("Multi-body STL and SVG worker exports", () => {
  const twoBodyRecipe: CadRecipe = {
    name: "two-boxes",
    steps: [
      { op: "box", id: "left", size: [20, 10, 10] },
      { op: "box", id: "right", size: [20, 10, 10], origin: [30, 0, 0] },
    ],
    outputs: ["left", "right"],
  };

  function createInProcessWorkerRunner() {
    const g = globalThis as unknown as {
      onmessage?: ((event: MessageEvent<WorkerRequest>) => Promise<void> | void) | null;
      postMessage?: (msg: WorkerResponse, transfer?: Transferable[]) => void;
    };
    const prevOnMessage = g.onmessage;
    const prevPostMessage = g.postMessage;
    startCadWorker();
    const handler = g.onmessage;
    g.onmessage = prevOnMessage;

    return async (req: WorkerRequest): Promise<WorkerResponse> => {
      try {
        let received: WorkerResponse | undefined;
        const done = new Promise<WorkerResponse>((resolve) => {
          g.postMessage = (msg: WorkerResponse) => {
            received = msg;
            resolve(msg);
          };
        });
        await handler?.({ data: req } as MessageEvent<WorkerRequest>);
        return received ?? (await done);
      } finally {
        g.postMessage = prevPostMessage;
      }
    };
  }

  test("exportStlAssembly and worker exportFormat 'stl' emit a single binary STL combining all bodies", async () => {
    await settleGc();
    const before = liveSolidCount();

    using res = runRecipe(twoBodyRecipe);
    const stlA = res.outputs[0].toStl();
    const stlB = res.outputs[1].toStl();
    const countA = new DataView(stlA.buffer, stlA.byteOffset, stlA.byteLength).getUint32(80, true);
    const countB = new DataView(stlB.buffer, stlB.byteOffset, stlB.byteLength).getUint32(80, true);
    const expectedCount = countA + countB;

    const combined = exportStlAssembly(res.outputs);
    expect(combined[0] === 0x50 && combined[1] === 0x4b).toBe(false); // not ZIP ("PK")
    expect(new DataView(combined.buffer, combined.byteOffset, combined.byteLength).getUint32(80, true)).toBe(expectedCount);
    expect(combined.byteLength).toBe(84 + expectedCount * 50);

    // Empty and single-solid edge cases
    const empty = exportStlAssembly([]);
    expect(empty.byteLength).toBe(84);
    expect(new DataView(empty.buffer).getUint32(80, true)).toBe(0);
    expect(exportStlAssembly([res.outputs[0]])).toEqual(stlA);

    res.dispose();
    expect(liveSolidCount()).toBe(before);

    const sendToWorker = createInProcessWorkerRunner();
    const reply = await sendToWorker({
      id: 1,
      kind: "runRecipe",
      recipe: twoBodyRecipe,
      exportFormat: "stl",
    });
    expect(reply.ok).toBe(true);
    if (!reply.ok) throw new Error(reply.error);
    expect(reply.exported).toBeInstanceOf(Uint8Array);
    const bytes = reply.exported as Uint8Array;
    expect(bytes[0] === 0x50 && bytes[1] === 0x4b).toBe(false); // not a ZIP ("PK" magic)
    const workerTriCount = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength).getUint32(80, true);
    expect(workerTriCount).toBe(expectedCount);
    expect(bytes.byteLength).toBe(84 + expectedCount * 50);

    // Reusing the same worker hits RecipeCache and exports multi-body SVG covering both bodies
    const svgReply = await sendToWorker({
      id: 2,
      kind: "runRecipe",
      recipe: twoBodyRecipe,
      exportFormat: "svg",
    });
    expect(svgReply.ok).toBe(true);
    if (!svgReply.ok) throw new Error(svgReply.error);
    expect(typeof svgReply.exported).toBe("string");
    const svg = svgReply.exported as string;
    expect(svg).toContain(">50 mm</text>");
    expect(svg).toContain("BBOX: 50 × 10 × 10 mm");
  });

  test("worker exportFormat 'svg' draws one view or the drawing, as asked", async () => {
    const sendToWorker = createInProcessWorkerRunner();
    const exportSvg = async (id: number, svg?: SvgExportOptions) => {
      const reply = await sendToWorker({
        id,
        kind: "runRecipe",
        recipe: twoBodyRecipe,
        exportFormat: "svg",
        svg,
      });
      if (!reply.ok) throw new Error(reply.error);
      return reply.exported as string;
    };
    const top = await exportSvg(1, { view: "top", showHidden: false });
    expect(top).toMatch(/width="[\d.]+mm"/);
    expect(top).toContain("<title>two-boxes</title>");
    expect(top).not.toContain("BBOX:");
    const along = await exportSvg(2, { direction: [0, 1, 0], up: [0, 0, 1] });
    expect(along).not.toContain("BBOX:");
    const drawing = await exportSvg(3, { view: "drawing", dimensions: false });
    expect(drawing).toContain(">FRONT</text>");
    expect(drawing).not.toContain('class="dim"');
  });
});
