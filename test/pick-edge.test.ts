import { beforeAll, describe, expect, test } from "bun:test";
import { type CadRecipe, init, resolveEdgeIndices, runRecipe } from "../ts/index.js";
import { resolveEdgeSpec } from "../ts/ops/select.js";
import { formatPickForAgent, pickEdge } from "../ts/three.js";

beforeAll(async () => {
  await init();
});

const block: CadRecipe["steps"][number] = { op: "box", id: "b", size: [40, 30, 20], center: [true, true, false] };

describe("edge picks", () => {
  test("pickEdge finds the edge a click lands on, anywhere along it, and nothing farther than maxDistance", () => {
    using res = runRecipe({ steps: [block] });
    const topo = res.outputs[0].topology();
    // on the front top edge (y = -15, z = 20), near one end: still that edge, not a vertical one
    const e = pickEdge(topo, [12, -15, 19.9])!;
    expect(e.kind).toBe("line");
    expect([e.midpoint[1], e.midpoint[2]]).toEqual([-15, 20]);
    expect(pickEdge(topo, [0, 0, 20])).toBeUndefined(); // the middle of the top face
  });

  test("described with a selector that finds the same edge again", () => {
    using res = runRecipe({ steps: [block] });
    const topo = res.outputs[0].topology();
    const e = pickEdge(topo, [12, -15, 19.9])!;
    const text = formatPickForAgent({ point: [12, -15, 19.9], edge: e, bodyName: "b" });
    expect(text).toStartWith('Edge at [12, -15, 19.9] on "b": line, 40 mm from');
    const selector = JSON.parse(/Edge selector \(fillet, chamfer\): (\{.*?\})\. /.exec(text)![1]);
    expect(selector).toEqual({ near: [0, -15, 20] });
    // the round trip: rounding with it rounds that one edge, without a far-pick warning
    using rounded = runRecipe({
      steps: [block, { op: "fillet", id: "f", target: "b", edges: selector, radius: 2 }],
    } as CadRecipe);
    expect(rounded.warnings).toEqual([]);
    const lost = 40 * 30 * 20 - rounded.outputs[0].measure().volume;
    expect(lost).toBeCloseTo(40 * (4 - Math.PI), 1); // one 40 mm edge rounded with r = 2
  });

  test("a circle edge adds its radius to the selector", () => {
    using res = runRecipe({
      steps: [block, { op: "hole", id: "h", target: "b", face: "top", at: [0, 0], diameter: 6, depth: 5 }],
    } as CadRecipe);
    const topo = res.outputs[0].topology();
    const rim = pickEdge(topo, [0, 3, 20])!; // on the rim, away from the seam line at +x
    expect(rim.kind).toBe("circle");
    const text = formatPickForAgent({ point: [0, 3, 20], edge: rim });
    expect(text).toContain("circle r=3 around [0, 0, 20]");
    expect(text).toContain('{ "and": [{ "radius": 3 }, { "near": ');
  });
});

describe("edges at a height", () => {
  type Step = CadRecipe["steps"][number];
  /** The kinds and radii of the edges `edges` picks on the last step's body. */
  const picked = (steps: Step[], edges: Parameters<typeof resolveEdgeSpec>[1]) => {
    using r = runRecipe({ steps });
    const topo = r.outputs[0].topology();
    return resolveEdgeSpec(topo, edges, {}, r.outputs[0]).items.map((e) => e.kind + (e.radius ?? ""));
  };
  const crossHole = (at: [number, number, number], diameter: number): Step => ({
    op: "hole",
    id: "hole",
    target: "body",
    at,
    direction: [0, 1, 0],
    diameter,
  });

  test("the upright rims of a cross hole are not at the height of its centre", () => {
    // a step at z = 6 beside a wall with a hole centred at z = 6
    const stepped: Step[] = [
      { op: "box", id: "low", size: [40, 20, 6] },
      { op: "box", id: "wall", size: [15, 20, 14] },
      { op: "union", id: "body", bodies: ["low", "wall"] },
    ];
    const ledge = { and: ["sharp" as const, { atZ: 6 }] };
    expect(picked(stepped, ledge)).toEqual(["line", "line", "line", "line"]);
    const drilled = [...stepped, crossHole([7, 0, 6], 3)];
    expect(picked(drilled, ledge)).toEqual(["line", "line", "line", "line"]);
    expect(picked(drilled, { and: [{ between: ["hole.wall", "wall.front"] }] })).toEqual(["circle1.5"]);
    expect(picked(drilled, { and: ["circles", { atX: 7 }] })).toEqual([]);
    // the rims of a hole in a round bar are no circles
    const bar: Step = { op: "cylinder", id: "body", radius: 10, height: 40, axis: "x" };
    expect(picked([bar, crossHole([20, -12, 0], 6)], { and: ["sharp", { atZ: 0 }] })).toEqual([]);
  });

  test("closed edges that do lie at the height are picked: round, slanted, on a round bar's end", () => {
    const block: Step = { op: "box", id: "body", size: [40, 20, 20] };
    const down = (at: [number, number, number], direction: [number, number, number]): Step => ({
      op: "hole",
      id: "hole",
      target: "body",
      at,
      direction,
      diameter: 4,
    });
    const curved = (steps: Step[]) => picked(steps, { and: [{ not: "lines" }, { atZ: 20 }] }).map((e) => e.replace(/[\d.]+$/, ""));
    expect(curved([block, down([20, 10, 20], [0, 0, -1])])).toEqual(["circle"]);
    expect(new Set(curved([block, down([20, 10, 20], [0.5, 0, -1])]))).toEqual(new Set(["ellipse"]));
    expect(curved([{ op: "cylinder", id: "body", radius: 10, height: 20 }, down([4, 0, 20], [0, 0, -1])])).toEqual(["circle", "circle"]);
    // with a tolerance as large as the hole, its rims are at the height again
    expect(picked([block, crossHole([20, 0, 10], 1)], { and: ["circles", { atZ: 10, tol: 1 }] })).toHaveLength(2);
  });

  test("max takes the edges at the top, and upright rims only where nothing lies there", () => {
    using r = runRecipe({ steps: [{ op: "box", id: "body", size: [40, 20, 20] }, crossHole([10, 0, 5], 3)] });
    using both = r.outputs[0].hole({ at: [30, 0, 12], direction: [0, 1, 0], diameter: 3 });
    const topo = both.topology();
    expect(resolveEdgeIndices(topo, (e) => e.circles().max("z")).map((i) => Math.round(topo.edges[i].center?.[2] ?? 0))).toEqual([12, 12]);
    expect(resolveEdgeIndices(topo, (e) => e.top())).toHaveLength(4);
  });
});
