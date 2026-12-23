import { beforeAll, describe, expect, test } from "bun:test";
import { type CadRecipe, FaceQuery, init, runRecipe, Solid, TopologySelectorError } from "../ts/index.js";

beforeAll(async () => {
  await init();
});

/** A plate with a wall standing on its back edge: the wall's back face is at y = 24, centre z = 8. */
const FLANGE: CadRecipe["steps"] = [
  { op: "box", id: "plate", size: [40, 40, 5], center: [true, true, false] },
  { op: "box", id: "wall", size: [40, 4, 16], origin: [-20, 20, 0] },
  { op: "union", id: "joined", bodies: ["plate", "wall"] },
  { op: "fillet", id: "body", target: "joined", edges: { and: ["vertical", { atY: 24 }] }, radius: 3 },
];

function selectorError(recipe: CadRecipe): TopologySelectorError {
  try {
    runRecipe(recipe).dispose();
  } catch (err) {
    expect(err).toBeInstanceOf(TopologySelectorError);
    return err as TopologySelectorError;
  }
  throw new Error("expected a selector error");
}

describe("face near measures to the face, not its centre", () => {
  test("a point on a filleted flange face 2 mm from its centroid matches with maxDistance 1", () => {
    using res = runRecipe({
      steps: [
        ...FLANGE,
        { op: "hole", id: "h", target: "body", face: { near: [0, 24, 6], maxDistance: 1 }, at: [[0, 6]], diameter: 3, depth: 2 },
      ],
      outputs: ["body", "h"],
    });
    const [body, drilled] = res.outputs;
    const back = body.topology().faces.find((f) => f.kind === "plane" && f.normal?.[1] === 1)!;
    expect(Math.hypot(back.center[0], back.center[1] - 24, back.center[2] - 6)).toBeCloseTo(2, 1);
    expect(body.distanceToFace(back.index, [0, 24, 6])).toBeLessThan(1e-6);
    expect(body.distanceToFace(back.index, [0, 25.5, 6])).toBeCloseTo(1.5, 6);
    // The hole went into the wall's back face
    expect(drilled.measure().volume).toBeCloseTo(body.measure().volume - Math.PI * 1.5 ** 2 * 2, 1);
  });

  test("a face with a hole: its centroid lies in the hole, a point on the face still finds it", () => {
    using plate = Solid.box(40, 40, 5, { center: [true, true, false] });
    using cutter = Solid.cylinder(8, 20, { origin: [0, 0, -5] });
    using body = plate.subtract(cutter);
    const top = body.topology().faces.find((f) => f.kind === "plane" && f.normal?.[2] === 1)!;
    expect(top.center[0]).toBeCloseTo(0, 6); // in the hole
    // By centre, the right side face (centre [20, 0, 2.5]) was nearer to [15, 0, 5] than the top
    expect(
      body
        .topology()
        .faces.filter((f) => f.index !== top.index)
        .some((f) => Math.hypot(f.center[0] - 15, f.center[1], f.center[2] - 5) < 15),
    ).toBe(true);
    const near = new FaceQuery(body.topology().faces, undefined, () => body.faceSurfaces());
    expect(near.near([15, 0, 5]).resolve()).toEqual([top.index]);
    expect(near.near([15, 0, 5], 0.5).resolve()).toEqual([top.index]);
    // Over the hole: 8 mm to the rim, within the meshing tolerance (the rim is a polygon in the mesh)
    expect(Math.abs(body.distanceToFace(top.index, [0, 0, 5]) - 8)).toBeLessThan(0.1);
    expect(near.near([0, 0, 5]).resolve()).toEqual([top.index]);
    // The solid's own selectors use the same measure
    using shelled = body.offsetFaces((q) => q.near([15, 0, 5], 0.5), 1);
    expect(shelled.measure().bounds.max[2]).toBeCloseTo(6, 4);
  });

  test("a point on an edge: nearer centre wins without maxDistance, both faces within it", () => {
    using block = Solid.box(40, 40, 5, { center: [true, true, false] });
    const faces = block.topology().faces;
    const q = new FaceQuery(faces, undefined, () => block.faceSurfaces());
    const top = faces.find((f) => f.normal?.[2] === 1)!;
    const right = faces.find((f) => f.normal?.[0] === 1)!;
    // On the top/right edge: both at 0; the right face's centre [20, 0, 2.5] is nearer than the top's [0, 0, 5]
    expect(q.near([20, 0, 5]).resolve()).toEqual([right.index]);
    expect(q.near([20, 0, 5], 0.1).resolve().sort()).toEqual([top.index, right.index].sort());
    // Just inside the top face: the top only
    expect(q.near([19.9, 0, 5]).resolve()).toEqual([top.index]);
  });

  test("curved faces: exact for cylinders, within the meshing tolerance for blends", () => {
    using cyl = Solid.cylinder(10, 20);
    const faces = cyl.topology().faces;
    const wall = faces.find((f) => f.kind === "cylinder")!;
    const onWall: [number, number, number] = [10 * Math.cos(0.3), 10 * Math.sin(0.3), 7];
    expect(cyl.distanceToFace(wall.index, onWall)).toBeLessThan(1e-6);
    expect(cyl.distanceToFace(wall.index, [12, 0, 10])).toBeCloseTo(2, 6);
    const q = new FaceQuery(faces, undefined, () => cyl.faceSurfaces());
    expect(q.near(onWall, 0.01).resolve()).toEqual([wall.index]);

    using block = Solid.box(30, 30, 30, { center: [true, true, false] });
    using rounded = block.fillet((e) => e.top(), 5);
    const blend = rounded.topology().faces.find((f) => f.kind !== "plane" && Math.abs(f.center[0]) < 1e-6 && f.center[1] > 0)!;
    // On the round over the +Y top edge, halfway: centre of curvature [0, 10, 25], radius 5
    const onBlend: [number, number, number] = [0, 10 + 5 * Math.SQRT1_2, 25 + 5 * Math.SQRT1_2];
    expect(rounded.distanceToFace(blend.index, onBlend)).toBeLessThan(0.1);
    const rq = new FaceQuery(rounded.topology().faces, undefined, () => rounded.faceSurfaces());
    expect(rq.near(onBlend).resolve()).toEqual([blend.index]);
  });

  test("the body's surfaces are meshed once and kept by clones", () => {
    using block = Solid.box(10, 10, 10);
    const index = block.faceSurfaces();
    expect(block.faceSurfaces()).toBe(index);
    using copy = block.clone();
    expect(copy.faceSurfaces()).toBe(index);
  });

  test("near inside `of`, shell openFaces and chamfer alongFaces", () => {
    // `of` a near face: the 4 edges of the wall's back face; the shell opens the front face
    using res = runRecipe({
      steps: [
        ...FLANGE.slice(0, 3),
        { op: "chamfer", id: "c", target: "joined", edges: { of: { near: [0, 24, 6], maxDistance: 1 } }, distance: 0.5 },
        { op: "shell", id: "s", target: "joined", openFaces: { near: [0, -20, 1], maxDistance: 0.1 }, thickness: -1 },
      ],
      outputs: ["c", "s"],
    });
    const full = 40 * 40 * 5 + 40 * 4 * 16;
    const chamfered = res.outputs[0].measure().volume;
    expect(chamfered).toBeLessThan(full - 10);
    expect(chamfered).toBeGreaterThan(full - 20);
    expect(res.outputs[1].measure().volume).toBeLessThan(full / 2);
  });
});

describe("a near selector that matched nothing says what was nearest", () => {
  test("face near with maxDistance names the nearest face and its distance", () => {
    const err = selectorError({
      steps: [
        ...FLANGE,
        { op: "hole", id: "h", target: "body", face: { near: [0, 26, 6], maxDistance: 1 }, at: [[0, 6]], diameter: 3, depth: 2 },
      ],
    });
    expect(err.hint).toMatch(/nearest face: F\d+ \(plane, n=\[0,1,0\]\) at 2 mm from \[0, 26, 6\] \(maxDistance 1\)\./);
  });

  test("edge near with maxDistance names the nearest edge by its midpoint", () => {
    const err = selectorError({
      steps: [...FLANGE.slice(0, 3), { op: "fillet", id: "f", target: "joined", edges: { near: [0, 30, 16], maxDistance: 1 }, radius: 1 }],
    });
    expect(err.hint).toMatch(/nearest edge: E\d+ \(line, mid=\[0,24,16\]\) at 6 mm from \[0, 30, 16\] \(maxDistance 1\)\./);
  });

  test("near inside an `and`: what it picked, and the nearest the other parts match", () => {
    const err = selectorError({
      steps: [
        ...FLANGE.slice(0, 3),
        { op: "fillet", id: "f", target: "joined", edges: { of: { and: ["top", { near: [0, 0, 5], maxDistance: 0.5 }] } }, radius: 1 },
      ],
    });
    expect(err.hint).toMatch(
      /`near` \[0, 0, 5\] picks F\d+ \(plane, n=\[0,0,1\]\), which the other `and` selectors exclude \(each part of an `and` selects from the whole body\); the nearest face they match: F\d+ \(plane, n=\[0,0,1\]\) at 22\.83 mm\./,
    );
    const none = selectorError({
      steps: [
        ...FLANGE.slice(0, 3),
        { op: "fillet", id: "f", target: "joined", edges: { and: ["circles", { near: [0, 24, 16] }] }, radius: 1 },
      ],
    });
    expect(none.hint).toContain("`near` [0, 24, 16] picks E");
    expect(none.hint).toContain("and the other `and` selectors match no edge at all.");
  });
});
