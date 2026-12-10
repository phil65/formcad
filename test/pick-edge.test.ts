import { beforeAll, describe, expect, test } from "bun:test";
import { type CadRecipe, init, runRecipe } from "../ts/index.js";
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
    expect(text).toContain('circle r=3 around [0, 0, 20]');
    expect(text).toContain('{ "and": [{ "radius": 3 }, { "near": ');
  });
});
