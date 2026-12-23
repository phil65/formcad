import { describe, expect, test } from "bun:test";
import { FaceQuery, FaceSurfaceIndex } from "../ts/selectors.js";
import type { FaceInfo, Vec3 } from "../ts/types.js";

type Tri = [Vec3, Vec3, Vec3];

/** A mesh from triangles per face (vertices not shared, like the kernel's). */
function meshOf(faces: Tri[][]) {
  const positions: number[] = [];
  const faceIds: number[] = [];
  faces.forEach((tris, f) => {
    for (const t of tris) {
      for (const v of t) positions.push(...v);
      faceIds.push(f);
    }
  });
  return {
    positions: new Float32Array(positions),
    indices: Uint32Array.from({ length: positions.length / 3 }, (_, i) => i),
    faceIds: new Uint32Array(faceIds),
  };
}

/** A coarse cylinder wall around the Z axis through [cx, cy]: `n` facets, first vertex at `startDeg`. */
function cylinderWall(r: number, z0: number, z1: number, n: number, startDeg = 0, cx = 0, cy = 0): Tri[] {
  const at = (i: number, z: number): Vec3 => {
    const t = ((startDeg + (360 * i) / n) * Math.PI) / 180;
    return [cx + r * Math.cos(t), cy + r * Math.sin(t), z];
  };
  const tris: Tri[] = [];
  for (let i = 0; i < n; i++) {
    tris.push([at(i, z0), at(i + 1, z0), at(i + 1, z1)], [at(i, z0), at(i + 1, z1), at(i, z1)]);
  }
  return tris;
}

function face(index: number, kind: FaceInfo["kind"], center: [number, number, number], extra: Partial<FaceInfo> = {}): FaceInfo {
  return { index, kind, area: 1, center, edges: [], ...extra };
}

describe("FaceSurfaceIndex (review findings)", () => {
  test("a point past a cylinder's rim, on the coaxial cylinder beyond it, is not on the first one", () => {
    const faces = [
      face(0, "cylinder", [0, 0, 5], { origin: [0, 0, 0], axis: [0, 0, 1], radius: 20 }),
      face(1, "cylinder", [0, 0, 30], { origin: [0, 0, 0], axis: [0, 0, 1], radius: 20 }),
    ];
    const index = new FaceSurfaceIndex(faces, meshOf([cylinderWall(20, 0, 10, 12), cylinderWall(20, 10, 50, 12)]));
    const p: Vec3 = [20, 0, 10.2];
    expect(index.distance(0, p)).toBeCloseTo(0.2, 6);
    expect(index.distance(1, p)).toBeLessThan(1e-6);
    expect(new FaceQuery(faces, undefined, () => index).near(p).resolve()).toEqual([1]);
    // Inside the face (between vertex columns) it is still exact
    const t = (10 * Math.PI) / 180;
    expect(index.distance(0, [20 * Math.cos(t), 20 * Math.sin(t), 4])).toBeLessThan(1e-6);
  });

  test("far from the origin the margins stay those of the part, not of its position", () => {
    const x0 = 10000;
    const faces = [
      face(0, "plane", [x0 + 5, 5, 10], { normal: [0, 0, 1], origin: [0, 0, 10] }),
      face(1, "plane", [x0 + 10, 5, 5], { normal: [1, 0, 0], origin: [x0 + 10, 0, 0] }),
    ];
    const top: Tri[] = [
      [
        [x0, 0, 10],
        [x0 + 10, 0, 10],
        [x0 + 10, 10, 10],
      ],
      [
        [x0, 0, 10],
        [x0 + 10, 10, 10],
        [x0, 10, 10],
      ],
    ];
    const side: Tri[] = [
      [
        [x0 + 10, 0, 0],
        [x0 + 10, 10, 0],
        [x0 + 10, 10, 10],
      ],
      [
        [x0 + 10, 0, 0],
        [x0 + 10, 10, 10],
        [x0 + 10, 0, 10],
      ],
    ];
    const index = new FaceSurfaceIndex(faces, meshOf([top, side]));
    // 0.05 past the top face's edge (and 0.05 below its plane)
    const p: Vec3 = [x0 + 10.05, 5, 9.95];
    expect(index.distance(0, p)).toBeCloseTo(Math.hypot(0.05, 0.05), 3);
    expect(index.distance(1, p)).toBeCloseTo(0.05, 3);
    // The box bound still prunes: 1 mm above the top face is at least ~1 mm away
    expect(index.bound(0, [x0 + 5, 5, 11])).toBeGreaterThan(0.98);
  });

  test("a point on a cylinder's axis, or a face without its surface fields, is not at distance 0", () => {
    const x0 = 5000;
    const faces = [
      face(0, "cylinder", [x0, 0, 5], { origin: [x0, 0, 0], axis: [0, 0, 1], radius: 0.05 }),
      face(1, "cylinder", [0, 0, 5]), // no origin, axis or radius
    ];
    const index = new FaceSurfaceIndex(faces, meshOf([cylinderWall(0.05, 0, 10, 6, 0, x0, 0), cylinderWall(1, 0, 10, 24)]));
    expect(index.distance(0, [x0, 0, 5])).toBeCloseTo(0.05, 4);
    expect(index.distance(1, [0, 0, 5])).toBeGreaterThan(0.99);
  });

  test("the box bound of a coarse curved face is still a lower bound", () => {
    const faces = [face(0, "cylinder", [0, 0, 5], { origin: [0, 0, 0], axis: [0, 0, 1], radius: 50 })];
    // 12 facets with vertices at 15°, 45°, ...: the facets' box ends at x = 50 cos 15° = 48.3
    const index = new FaceSurfaceIndex(faces, meshOf([cylinderWall(50, 0, 10, 12, 15)]));
    const p: Vec3 = [50, 0, 5];
    expect(index.bound(0, p)).toBe(0);
    expect(index.distance(0, p)).toBeLessThan(1e-6);
    expect(new FaceQuery(faces, undefined, () => index).near(p, 1).resolve()).toEqual([0]);
  });

  test("degenerate triangles measure to their sides", () => {
    const faces = [face(0, "nurbs", [100, 2.5, 0])];
    const index = new FaceSurfaceIndex(
      faces,
      meshOf([
        [
          [
            [100, 0, 0],
            [100, 0, 0],
            [100, 5, 0],
          ],
        ],
      ]),
    );
    expect(index.distance(0, [0, 0, 0])).toBeCloseTo(100, 4);
    expect(index.distance(0, [100, 2, 0])).toBeLessThan(1e-6);
    expect(index.distance(0, [100, 2, 3])).toBeCloseTo(3, 5);
  });
});
