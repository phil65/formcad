import { beforeAll, describe, expect, test } from "bun:test";
import { export3mfAssembly, init, Solid } from "../ts/index.js";

beforeAll(async () => {
  await init();
});

/** The meshes of a 3MF: per object its vertices and triangles. */
function meshes(bytes: Uint8Array): { points: number[][]; triangles: number[][] }[] {
  const xml = new TextDecoder().decode(bytes);
  return [...xml.matchAll(/<mesh>[\s\S]*?<\/mesh>/g)].map(([mesh]) => ({
    points: [...mesh.matchAll(/<vertex x="(.*?)" y="(.*?)" z="(.*?)"/g)].map((m) => m.slice(1).map(Number)),
    triangles: [...mesh.matchAll(/<triangle v1="(\d+)" v2="(\d+)" v3="(\d+)"/g)].map((m) => m.slice(1).map(Number)),
  }));
}

/** The enclosed volume, and the edges that don't have one triangle on each side. */
function closed({ points, triangles }: { points: number[][]; triangles: number[][] }): { volume: number; open: number } {
  const edges = new Map<string, number>();
  let volume = 0;
  for (const t of triangles) {
    const [a, b, c] = t.map((i) => points[i]);
    volume += (a[0] * (b[1] * c[2] - b[2] * c[1]) - a[1] * (b[0] * c[2] - b[2] * c[0]) + a[2] * (b[0] * c[1] - b[1] * c[0])) / 6;
    for (let i = 0; i < 3; i++) {
      const key = `${t[i]},${t[(i + 1) % 3]}`;
      edges.set(key, (edges.get(key) ?? 0) + 1);
    }
  }
  const open = [...edges].filter(([key, n]) => n !== 1 || edges.get(key.split(",").reverse().join(",")) !== 1).length;
  return { volume, open };
}

describe("3MF meshes", () => {
  test("neighbouring faces share the points along their edge: every edge has two triangles", () => {
    using box = Solid.box(10, 20, 30);
    using cylinder = Solid.cylinder(5, 10);
    using block = Solid.box(20, 20, 10);
    using rounded = block.fillet((e) => e, 2);
    using drilled = rounded.hole({ at: [10, 10, 10], diameter: 5 });
    using ball = Solid.sphere(7);
    const bodies = [box, cylinder, rounded, drilled, ball];
    const out = meshes(export3mfAssembly(bodies));
    expect(out[0].points).toHaveLength(8);
    expect(out[0].triangles).toHaveLength(12);
    expect(out.map((m) => closed(m).open)).toEqual([0, 0, 0, 0, 0]);
    for (const [i, body] of bodies.entries()) {
      const { volume } = body.measure();
      expect(Math.abs(closed(out[i]).volume - volume) / volume).toBeLessThan(0.02);
      expect(out[i].triangles.every((t) => new Set(t).size === 3)).toBe(true);
    }
  });
});
