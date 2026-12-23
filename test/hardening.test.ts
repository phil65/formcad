import { beforeAll, describe, expect, test } from "bun:test";
import {
  DisposedSolidError,
  evalNumber,
  FormCadError,
  GeometryError,
  importStep,
  init,
  IoError,
  isInitialized,
  liveSolidCount,
  parseColor,
  RecipeCache,
  runRecipe,
  Sketch,
  Solid,
  TopologySelectorError,
  ValidationError,
  WasmTrapError,
  withScope,
  Workplane,
} from "../ts/index.js";
import { deserializeError, serializeError } from "../ts/errors.js";
import { type CadWorkerLike, createCadWorkerClient, type WorkerRequest, type WorkerResponse } from "../ts/worker.js";

beforeAll(async () => {
  await init();
});

describe("Memory lifecycle & leak safety", () => {
  test("isInitialized() and liveSolidCount() track allocations accurately", () => {
    expect(isInitialized()).toBe(true);
    const before = liveSolidCount();
    const a = Solid.box(10, 10, 10);
    const b = Solid.cylinder(5, 10);
    expect(liveSolidCount()).toBe(before + 2);
    a.dispose();
    a.dispose(); // idempotent
    expect(liveSolidCount()).toBe(before + 1);
    b.dispose();
    expect(liveSolidCount()).toBe(before);
  });

  test("Symbol.dispose (`using`) frees Solid, RecipeResult, and RecipeCache automatically", () => {
    const before = liveSolidCount();
    {
      using box = Solid.box(20, 20, 10);
      using cyl = Solid.cylinder(4, 15);
      using drilled = box.subtract(cyl);
      expect(drilled.measure().volume).toBeGreaterThan(0);
      expect(liveSolidCount()).toBe(before + 3);
    }
    expect(liveSolidCount()).toBe(before);

    {
      using cache = new RecipeCache(8);
      using res = runRecipe(
        {
          params: { w: 20 },
          steps: [
            { op: "box", id: "b", size: ["w", 10, 5] },
            { op: "fillet", id: "f", target: "b", edges: "vertical", radius: 1 },
          ],
        },
        { cache },
      );
      expect(res.outputs).toHaveLength(1);
      expect(cache.size).toBe(2);
      expect(liveSolidCount()).toBeGreaterThan(before);
    }
    expect(liveSolidCount()).toBe(before);
  });

  test("withScope() disposes intermediates even when throwing", () => {
    const before = liveSolidCount();
    expect(() =>
      withScope(() => {
        const a = Solid.box(10, 10, 10);
        const _b = a.translate(5, 0, 0);
        throw new Error("boom");
      }),
    ).toThrow("boom");
    expect(liveSolidCount()).toBe(before);
  });

  test("exception paths inside runRecipe and Workplane do not leak WASM handles", () => {
    const before = liveSolidCount();
    expect(() =>
      runRecipe({
        steps: [
          { op: "box", id: "b", size: [10, 10, 10] },
          { op: "fillet", id: "bad", target: "b", edges: { atZ: 999 }, radius: 1 },
        ],
      }),
    ).toThrow(TopologySelectorError);
    expect(liveSolidCount()).toBe(before);

    const box = Solid.box(20, 20, 10);
    try {
      expect(() =>
        box
          .workplane((f) => f.top())
          .hole({
            at: [
              [0, 0],
              [5, 5],
            ],
            diameter: -3,
          }),
      ).toThrow(ValidationError);
      expect(liveSolidCount()).toBe(before + 1);
    } finally {
      box.dispose();
    }
    expect(liveSolidCount()).toBe(before);
  });
});

describe("Typed error hierarchy", () => {
  test("DisposedSolidError when touching a disposed Solid", () => {
    const s = Solid.box(5, 5, 5);
    s.dispose();
    expect(s.isDisposed).toBe(true);
    try {
      s.measure();
      throw new Error("expected throw");
    } catch (err) {
      expect(err).toBeInstanceOf(DisposedSolidError);
      expect(err).toBeInstanceOf(FormCadError);
      expect((err as FormCadError).code).toBe("DISPOSED_SOLID");
    }
  });

  test("ValidationError for bad primitives, transforms, colors, holes, and expressions", () => {
    const before = liveSolidCount();

    const cases: [string, () => unknown][] = [
      ["negative box", () => Solid.box(-10, 5, 5)],
      ["NaN box", () => Solid.box(Number.NaN, 5, 5)],
      ["zero cylinder", () => Solid.cylinder(0, 10)],
      ["zero cone", () => Solid.cone(0, 0, 10)],
      ["negative sphere", () => Solid.sphere(-2)],
      ["self-intersecting torus", () => Solid.torus(5, 8)],
      ["empty unionAll", () => Solid.unionAll([])],
      ["bad hex color", () => parseColor("#zzzzzz")],
      ["out-of-range rgb", () => parseColor([300, 0, 0])],
      ["NaN rgb", () => parseColor([Number.NaN, 0, 0])],
      ["empty expression", () => evalNumber("", {})],
      ["div by zero", () => evalNumber("10 / 0", {})],
      ["unknown param", () => evalNumber("foo + 1", {})],
      ["unknown fn", () => evalNumber("nope(1)", {})],
      ["empty path", () => Sketch.path(() => {})],
      ["negative arc radius", () => Sketch.path((p) => p.arcDeg(0, 0, -5, 0, 90))],
      ["workplane cut without base", () => Workplane.xy().rect(10, 10).cut(5)],
    ];

    for (const [label, fn] of cases) {
      try {
        fn();
        throw new Error(`Expected ValidationError for: ${label}`);
      } catch (err) {
        expect(err, label).toBeInstanceOf(ValidationError);
        expect((err as ValidationError).code, label).toBe("VALIDATION_ERROR");
      }
    }

    using box = Solid.box(10, 10, 10);
    expect(() => box.rotate([0, 0, 0], 45)).toThrow(ValidationError);
    expect(() => box.scale(0)).toThrow(ValidationError);
    expect(() => box.fillet((e) => e.vertical(), -1)).toThrow(ValidationError);
    expect(() => box.hole({ at: [5, 5, 10] })).toThrow(ValidationError);
    expect(() => box.hole({ at: [5, 5, 10], counterbore: true })).toThrow(ValidationError);

    expect(liveSolidCount()).toBe(before + 1);
  });

  test("TopologySelectorError reports entity type, op, and hint", () => {
    using box = Solid.box(10, 10, 10);
    try {
      box.fillet((e) => e.atZ(999), 1);
      throw new Error("expected throw");
    } catch (err) {
      expect(err).toBeInstanceOf(TopologySelectorError);
      const e = err as TopologySelectorError;
      expect(e.code).toBe("TOPOLOGY_SELECTOR_ERROR");
      expect(e.entity).toBe("edge");
      expect(e.op).toBe("fillet");
      expect(e.hint).toContain("topology().edges");
    }

    try {
      box.workplane((f) => f.atZ(999));
      throw new Error("expected throw");
    } catch (err) {
      expect(err).toBeInstanceOf(TopologySelectorError);
      const e = err as TopologySelectorError;
      expect(e.entity).toBe("face");
      expect(e.op).toBe("workplane");
    }

    using cyl = Solid.cylinder(5, 10);
    expect(() => cyl.workplane((f) => f.cylindrical())).toThrow(TopologySelectorError);
  });

  test("GeometryError on infeasible B-Rep operations and IoError on bad STEP", () => {
    using a = Solid.box(10, 10, 10);
    using b = Solid.box(10, 10, 10, { origin: [50, 0, 0] });

    expect(() => a.intersect(b)).toThrow(GeometryError);
    expect(() => a.fillet((e) => e.vertical(), 100)).toThrow(GeometryError);
    expect(() => a.split([0, 0, 100], [0, 0, 1])).toThrow(GeometryError);

    expect(() => importStep("")).toThrow(ValidationError);
    expect(() => importStep("NOT A VALID STEP FILE")).toThrow(IoError);
  });

  test("runRecipe enriches errors with stepId, op, and preserves typed error subclass", () => {
    try {
      runRecipe({
        steps: [
          { op: "box", id: "base", size: [20, 20, 10] },
          { op: "fillet", id: "bad_fillet", target: "base", edges: { atZ: 999 }, radius: 1 },
        ],
      });
      throw new Error("expected throw");
    } catch (err) {
      expect(err).toBeInstanceOf(TopologySelectorError);
      const e = err as TopologySelectorError;
      expect(e.stepId).toBe("bad_fillet");
      expect(e.op).toBe("fillet");
      expect(e.entity).toBe("edge");
      expect(e.message).toContain('Step "bad_fillet" (fillet)');
    }
  });
});

describe("Unit consistency", () => {
  test("Path2DBuilder.arcDeg matches Path2DBuilder.arc in radians", () => {
    using fromRad = Sketch.path((p) => p.moveTo(10, 0).arc(0, 0, 10, 0, Math.PI).lineTo(10, 0)).extrude(5);
    using fromDeg = Sketch.path((p) => p.moveTo(10, 0).arcDeg(0, 0, 10, 0, 180).lineTo(10, 0)).extrude(5);

    const expectedVol = 0.5 * Math.PI * 10 * 10 * 5;
    expect(fromRad.measure().volume).toBeCloseTo(expectedVol, 1);
    expect(fromDeg.measure().volume).toBeCloseTo(expectedVol, 1);
  });
});

describe("Worker error serialization & trap recovery", () => {
  test("serializeError / deserializeError round-trips typed FormCadError subclasses", () => {
    const orig = new TopologySelectorError("edge", 'Step "f1" (fillet): matched 0 edges', {
      op: "fillet",
      stepId: "f1",
    });
    const rebuilt = deserializeError(serializeError(orig));
    expect(rebuilt).toBeInstanceOf(TopologySelectorError);
    expect((rebuilt as TopologySelectorError).entity).toBe("edge");
    expect(rebuilt.code).toBe("TOPOLOGY_SELECTOR_ERROR");
    expect(rebuilt.stepId).toBe("f1");
    expect(rebuilt.op).toBe("fillet");
  });

  test("createCadWorkerClient auto-restarts worker factory after WasmTrapError or onerror", async () => {
    let created = 0;
    let terminated = 0;
    let failFirstWith: "trap" | "onerror" = "trap";

    function makeMockWorker(): CadWorkerLike {
      const instanceNum = ++created;
      const w: CadWorkerLike = {
        onmessage: null,
        onerror: null,
        postMessage(req: WorkerRequest) {
          queueMicrotask(() => {
            if (instanceNum === 1 && failFirstWith === "trap") {
              const trap = new WasmTrapError("fillet: WASM trap (unreachable)", { op: "fillet" });
              const resp: WorkerResponse = {
                id: req.id,
                ok: false,
                error: trap.message,
                errorDetail: trap.toJSON(),
              };
              w.onmessage?.({ data: resp } as MessageEvent<WorkerResponse>);
              return;
            }
            if (instanceNum === 2 && failFirstWith === "onerror") {
              w.onerror?.({ message: "RuntimeError: memory access out of bounds" });
              return;
            }
            const resp: WorkerResponse = {
              id: req.id,
              ok: true,
              params: {},
              bodies: [],
              summary: `ok-from-worker-${instanceNum}`,
            };
            w.onmessage?.({ data: resp } as MessageEvent<WorkerResponse>);
          });
        },
        terminate() {
          terminated++;
        },
      };
      return w;
    }

    using client = createCadWorkerClient(makeMockWorker);
    const dummyRecipe = { steps: [{ op: "box" as const, id: "b", size: [10, 10, 10] as const }] };

    // 1st call hits WasmTrapError -> worker #1 terminated & restartCount increments
    await expect(client.runRecipe(dummyRecipe)).rejects.toBeInstanceOf(WasmTrapError);
    expect(client.restartCount).toBe(1);
    expect(terminated).toBe(1);

    // 2nd call hits uncaught worker.onerror -> worker #2 terminated & restartCount increments
    failFirstWith = "onerror";
    await expect(client.runRecipe(dummyRecipe)).rejects.toBeInstanceOf(WasmTrapError);
    expect(client.restartCount).toBe(2);
    expect(terminated).toBe(2);

    // 3rd call transparently spawns worker #3 and succeeds!
    const ok = await client.runRecipe(dummyRecipe);
    expect(ok.summary).toBe("ok-from-worker-3");
    expect(created).toBe(3);
  });
});
