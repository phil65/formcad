/**
 * A three.js adapter without a three.js dependency (pass your `THREE`): bodies, face highlights
 * and measuring between faces, plus shareable recipe URLs.
 *
 * @module formcad/three
 */
import { edgeDistance } from "./edge-distance.js";
import type { EdgeInfo, FaceInfo, MeshData, Rgb, Vec3 } from "./types.js";

/** Minimal body payload compatible with `WorkerBodyOutput` and `{ name, color, mesh }`. */
export interface ThreeBodyInput {
  name?: string;
  color?: Rgb;
  mesh: MeshData;
}

/** Minimal duck-typed subset of the `three` namespace (keeps `formcad` zero-dependency). */
export interface ThreeModuleLike {
  DoubleSide: number;
  Group: new () => ThreeObjectLike & { add(...objs: ThreeObjectLike[]): void };
  BufferGeometry: new () => {
    setAttribute(name: string, attr: unknown): void;
    setIndex(attr: unknown): void;
    dispose(): void;
  };
  BufferAttribute: new (array: ArrayLike<number>, itemSize: number) => unknown;
  Float32BufferAttribute: new (array: ArrayLike<number>, itemSize: number) => unknown;
  Color: new (r?: number, g?: number, b?: number) => unknown;
  MeshStandardMaterial: new (params?: Record<string, unknown>) => { dispose(): void };
  LineBasicMaterial: new (params?: Record<string, unknown>) => { dispose(): void };
  Mesh: new (geom: unknown, mat: unknown) => ThreeObjectLike;
  LineSegments: new (geom: unknown, mat: unknown) => ThreeObjectLike;
  SphereGeometry?: new (radius: number, wSegs?: number, hSegs?: number) => { dispose(): void };
}

/** The part of a three.js `Object3D` the adapter uses. */
export interface ThreeObjectLike {
  name?: string;
  userData: Record<string, unknown>;
  position?: { set(x: number, y: number, z: number): void };
  children: ThreeObjectLike[];
  geometry?: { dispose(): void };
  material?: { dispose(): void } | { dispose(): void }[];
  traverse(cb: (child: ThreeObjectLike) => void): void;
}

/** Options for `buildThreeBody`. */
export interface ThreeBodyOptions {
  /** Render crisp B-Rep edge polylines as `LineSegments` (default `true`). */
  showEdges?: boolean;
  /** Render triangle mesh in wireframe mode (default `false`). */
  wireframe?: boolean;
  /** Default RGB color when `body.color` is unset (default `[148, 163, 184]`). */
  defaultColor?: Rgb;
  /** Edge overlay hex color (default `0x0f172a`). */
  edgeColor?: number;
  /** Edge overlay opacity (default `0.72`). */
  edgeOpacity?: number;
  /** Mesh roughness (default `0.42`). */
  roughness?: number;
  /** Mesh metalness (default `0.18`). */
  metalness?: number;
  /** Surface opacity in `(0, 1]` (default `1`; `< 1` enables transparent ghost rendering). */
  opacity?: number;
}

/** Options for `buildThreeFaceHighlight` (colors as hex numbers, `0xff8800`). */
export interface ThreeFaceHighlightOptions {
  /** Fill color of the highlight. */
  color?: number;
  /** Emissive color, so the highlight shows in shadow too. */
  emissive?: number;
  /** Opacity in `(0, 1]`. */
  opacity?: number;
}

/**
 * Builds a Three.js `Group` containing the shaded B-Rep `Mesh` (with `userData.formcadBody` set
 * for raycast face picking) and optional crisp B-Rep edge `LineSegments`.
 */
export function buildThreeBody<T extends ThreeBodyInput>(
  THREE: ThreeModuleLike,
  body: T,
  options: ThreeBodyOptions = {},
): {
  group: ThreeObjectLike;
  mesh: ThreeObjectLike;
  edges: ThreeObjectLike | null;
} {
  const { positions, normals, indices, edgePolylines } = body.mesh;
  const geom = new THREE.BufferGeometry();
  geom.setAttribute("position", new THREE.BufferAttribute(positions, 3));
  geom.setAttribute("normal", new THREE.BufferAttribute(normals, 3));
  geom.setIndex(new THREE.BufferAttribute(indices, 1));

  const [r, g, b] = body.color ?? options.defaultColor ?? [148, 163, 184];
  const opacity = options.opacity ?? 1;
  const transparent = opacity < 0.999;
  const mat = new THREE.MeshStandardMaterial({
    color: new THREE.Color(r / 255, g / 255, b / 255),
    roughness: options.roughness ?? 0.42,
    metalness: options.metalness ?? 0.18,
    wireframe: options.wireframe ?? false,
    transparent,
    opacity,
    depthWrite: !transparent,
    side: transparent ? THREE.DoubleSide : undefined,
    polygonOffset: true,
    polygonOffsetFactor: 1,
    polygonOffsetUnits: 1,
  });

  const mesh = new THREE.Mesh(geom, mat);
  mesh.name = body.name || "Body";
  mesh.userData.formcadBody = body;

  const group = new THREE.Group();
  group.name = body.name || "Body";
  group.add(mesh);

  let edges: ThreeObjectLike | null = null;
  if (options.showEdges !== false && edgePolylines?.length) {
    const segPts: number[] = [];
    for (const poly of edgePolylines) {
      for (let i = 0; i + 1 < poly.length; i++) {
        segPts.push(
          poly[i][0],
          poly[i][1],
          poly[i][2],
          poly[i + 1][0],
          poly[i + 1][1],
          poly[i + 1][2],
        );
      }
    }
    if (segPts.length > 0) {
      const edgeGeom = new THREE.BufferGeometry();
      edgeGeom.setAttribute("position", new THREE.Float32BufferAttribute(segPts, 3));
      const edgeMat = new THREE.LineBasicMaterial({
        color: options.edgeColor ?? 0x0f172a,
        transparent: true,
        opacity: options.edgeOpacity ?? 0.72,
      });
      edges = new THREE.LineSegments(edgeGeom, edgeMat);
      group.add(edges);
    }
  }

  return { group, mesh, edges };
}

/**
 * Extracts all triangles belonging to a specific B-Rep `faceId` (`body.mesh.faceIds`)
 * into an overlay Three.js `Mesh` for hover/click highlighting or caliper picking.
 */
export function buildThreeFaceHighlight(
  THREE: ThreeModuleLike,
  body: ThreeBodyInput,
  faceId: number,
  options: ThreeFaceHighlightOptions = {},
): ThreeObjectLike | null {
  const { positions, normals, indices, faceIds } = body.mesh;
  const triPositions: number[] = [];
  const triNormals: number[] = [];
  for (let t = 0; t < faceIds.length; t++) {
    if (faceIds[t] !== faceId) continue;
    const i0 = indices[t * 3] * 3;
    const i1 = indices[t * 3 + 1] * 3;
    const i2 = indices[t * 3 + 2] * 3;
    triPositions.push(
      positions[i0],
      positions[i0 + 1],
      positions[i0 + 2],
      positions[i1],
      positions[i1 + 1],
      positions[i1 + 2],
      positions[i2],
      positions[i2 + 1],
      positions[i2 + 2],
    );
    triNormals.push(
      normals[i0],
      normals[i0 + 1],
      normals[i0 + 2],
      normals[i1],
      normals[i1 + 1],
      normals[i1 + 2],
      normals[i2],
      normals[i2 + 1],
      normals[i2 + 2],
    );
  }
  if (triPositions.length === 0) return null;

  const geom = new THREE.BufferGeometry();
  geom.setAttribute("position", new THREE.Float32BufferAttribute(triPositions, 3));
  geom.setAttribute("normal", new THREE.Float32BufferAttribute(triNormals, 3));
  const mat = new THREE.MeshStandardMaterial({
    color: options.color ?? 0xf59e0b,
    emissive: options.emissive ?? 0xb45309,
    emissiveIntensity: 0.45,
    roughness: 0.35,
    metalness: 0.1,
    transparent: true,
    opacity: options.opacity ?? 0.85,
    side: THREE.DoubleSide,
    polygonOffset: true,
    polygonOffsetFactor: -2,
    polygonOffsetUnits: -2,
  });
  return new THREE.Mesh(geom, mat);
}

/** Builds a 3D caliper line segment between two world points `[x, y, z]`. */
export function buildThreeMeasureLine(
  THREE: ThreeModuleLike,
  a: Vec3,
  b: Vec3,
  options: { color?: number; markerRadius?: number } = {},
): ThreeObjectLike {
  const group = new THREE.Group();
  const color = options.color ?? 0x38bdf8;
  const geom = new THREE.BufferGeometry();
  geom.setAttribute("position", new THREE.Float32BufferAttribute([a[0], a[1], a[2], b[0], b[1], b[2]], 3));
  const mat = new THREE.LineBasicMaterial({ color, depthTest: false, transparent: true, opacity: 0.95 });
  group.add(new THREE.LineSegments(geom, mat));

  if (THREE.SphereGeometry) {
    const r = options.markerRadius ?? 0.75;
    for (const pt of [a, b]) {
      const sGeom = new THREE.SphereGeometry(r, 12, 12);
      const sMat = new THREE.MeshStandardMaterial({
        color,
        emissive: color,
        emissiveIntensity: 0.6,
        depthTest: false,
      });
      const dot = new THREE.Mesh(sGeom, sMat);
      dot.position?.set(pt[0], pt[1], pt[2]);
      group.add(dot);
    }
  }
  return group;
}

/** Recursively disposes all Three.js geometries and materials in a group or mesh. */
export function disposeThreeObject(root: ThreeObjectLike): void {
  while (root.children.length > 0) {
    const child = root.children.pop()!;
    child.traverse((obj) => {
      obj.geometry?.dispose?.();
      if (Array.isArray(obj.material)) {
        for (const m of obj.material) m.dispose();
      } else {
        obj.material?.dispose?.();
      }
    });
  }
}

/** The caliper reading between two faces (`measureBetweenFaces`). */
export interface FaceMeasurement {
  /** Euclidean distance between face centers (mm). */
  centerDistanceMm: number;
  /** Delta `[dx, dy, dz]` from face A center to face B center (mm). */
  deltaMm: [number, number, number];
  /** Exact perpendicular distance between two parallel planar faces (mm). */
  planeDistanceMm?: number;
  /** Exact axis-to-axis distance between two parallel cylindrical/conical axes (mm). */
  axisDistanceMm?: number;
  /** Angle between face normals or cylinder axes in degrees (`0..180`). */
  angleDeg?: number;
  /** Concise human/agent-readable caliper summary string. */
  summary: string;
}

function norm3(v: readonly [number, number, number]): [number, number, number] {
  const l = Math.hypot(v[0], v[1], v[2]);
  return l > 1e-12 ? [v[0] / l, v[1] / l, v[2] / l] : [0, 0, 0];
}

function dot3(a: readonly [number, number, number], b: readonly [number, number, number]): number {
  return a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
}

function cross3(a: readonly [number, number, number], b: readonly [number, number, number]): [number, number, number] {
  return [
    a[1] * b[2] - a[2] * b[1],
    a[2] * b[0] - a[0] * b[2],
    a[0] * b[1] - a[1] * b[0],
  ];
}

function fmt(n: number, digits = 2): string {
  const v = Math.abs(n) < 1e-6 ? 0 : n;
  return Number(v.toFixed(digits)).toString();
}

/** A point picked in a viewer, for `formatPickForAgent`. */
export interface AgentPick {
  /** The picked world point, mm (where the ray hit the mesh). */
  point: Vec3;
  /** The B-Rep face under it: `topology.faces[mesh.faceIds[triangleIndex]]`. */
  face?: FaceInfo;
  /**
   * The B-Rep edge picked, when the click was on (or next to) an edge line: `pickEdge(topology,
   * point)`. With an edge the description is about the edge, not the face.
   */
  edge?: EdgeInfo;
  /** Surface normal at the point (the mesh normal); planar faces use their own normal. */
  normal?: Vec3;
  /** Name of the picked body. */
  bodyName?: string;
  /** The body's path in the output tree when it is in a group (`lid/pin[2]/pin`, `OutputBodyNode.path`). */
  bodyPath?: string;
  /** Step whose body is shown (when the viewer previews an intermediate step). */
  stepId?: string;
}

const AXIS_SIDES: readonly [Vec3, string][] = [
  [[0, 0, 1], "+Z, top"],
  [[0, 0, -1], "-Z, bottom"],
  [[1, 0, 0], "+X, right"],
  [[-1, 0, 0], "-X, left"],
  [[0, 1, 0], "+Y, back"],
  [[0, -1, 0], "-Y, front"],
];

function fmtPoint(v: readonly [number, number, number]): string {
  return `[${fmt(v[0])}, ${fmt(v[1])}, ${fmt(v[2])}]`;
}

/**
 * Describes a picked point for an agent's prompt, leading with what a recipe can use as it is:
 * the world point, the face kind and normal, a `near` face selector at the picked point (a face
 * `near` measures to the face itself, so a point on the face finds it), and the
 * `hole` fields that drill there. The face index (`F7`) comes last: it changes with every edit
 * of the model, so it is only a hint for reading the current summary.
 */
export function formatPickForAgent(pick: AgentPick): string {
  const where = [
    pick.bodyName ? ` on "${pick.bodyName}"` : "",
    pick.bodyPath && pick.bodyPath !== pick.bodyName ? ` (${pick.bodyPath} in the output tree)` : "",
    pick.stepId ? ` (step "${pick.stepId}")` : "",
  ].join("");
  if (pick.edge) return formatEdgePick(pick.edge, pick.point, where);
  const parts = [`Point ${fmtPoint(pick.point)}${where}`];
  const face = pick.face;
  const rawNormal = face?.kind === "plane" && face.normal ? face.normal : pick.normal;
  const n = rawNormal ? norm3(rawNormal) : undefined;
  if (face) {
    let kind = `${face.kind === "plane" ? "planar" : face.kind} face`;
    if (face.radius !== undefined) kind += ` r=${fmt(face.radius)}`;
    if (face.kind !== "plane" && face.axis) {
      kind += `, axis ${fmtPoint(norm3(face.axis))}${face.origin ? ` through ${fmtPoint(face.origin)}` : ""}`;
    }
    parts.push(kind);
  }
  if (n) {
    const side = AXIS_SIDES.find(([a]) => dot3(a, n) > 0.999);
    parts.push(`normal ${fmtPoint(n)}${side ? ` (faces ${side[1]})` : ""}`);
  }
  const first = parts.join(", ");
  const hints: string[] = [];
  if (face) {
    const nearSel = `{ "near": ${fmtPoint(pick.point)} }`;
    hints.push(
      face.radius !== undefined
        ? `Face selector: { "and": [{ "radius": ${fmt(face.radius)} }, ${nearSel}] }`
        : `Face selector: ${nearSel}`,
    );
  }
  if (n && (!face || face.kind === "plane")) {
    const into = n.map((v) => -v) as [number, number, number];
    hints.push(`Hole here: "at": ${fmtPoint(pick.point)}, "direction": ${fmtPoint(into)}`);
  }
  if (face) hints.push(`Face index F${face.index} in the current build (changes with every edit)`);
  return [first, ...hints].join(". ") + ".";
}

/**
 * An edge pick for an agent: what the edge is, then a selector that finds it again. `near` on
 * edges compares their midpoints, so the selector uses the edge's own midpoint (the clicked
 * point could be nearer another edge's middle); a circle adds its radius.
 */
function formatEdgePick(e: EdgeInfo, point: Vec3, where: string): string {
  const shape =
    e.kind === "circle" && e.radius !== undefined
      ? `circle r=${fmt(e.radius)}${e.center ? ` around ${fmtPoint(e.center)}` : ""}${e.axis ? `, axis ${fmtPoint(norm3(e.axis))}` : ""}`
      : `${e.kind}, ${fmt(e.length)} mm from ${fmtPoint(e.start)} to ${fmtPoint(e.end)}`;
  const nearSel = `{ "near": ${fmtPoint(e.midpoint)} }`;
  const selector =
    e.kind === "circle" && e.radius !== undefined ? `{ "and": [{ "radius": ${fmt(e.radius)} }, ${nearSel}] }` : nearSel;
  return [
    `Edge at ${fmtPoint(point)}${where}: ${shape}`,
    `Edge selector (fillet, chamfer): ${selector}`,
    `Edge index E${e.index} in the current build (changes with every edit)`,
  ].join(". ") + ".";
}

/**
 * The B-Rep edge a viewer click hit: the edge of `topology` nearest `point`, if it is within
 * `maxDistance` mm (default 1; a viewer passes about a few pixels in mm at the current zoom).
 * Distances are to the edge itself (exact for lines and circles), so a click anywhere along a
 * long edge finds it.
 */
export function pickEdge(
  topology: { readonly edges: readonly EdgeInfo[] },
  point: Vec3,
  maxDistance = 1,
): EdgeInfo | undefined {
  let best: EdgeInfo | undefined;
  let bestD = maxDistance;
  for (const e of topology.edges) {
    const d = edgeDistance(e, point);
    // a tie (a click where a seam meets a rim) keeps the first edge found
    if (best ? d < bestD : d <= bestD) {
      best = e;
      bestD = d;
    }
  }
  return best;
}

/**
 * Computes exact CAD caliper measurements between two picked B-Rep faces:
 * center-to-center distance, perpendicular plane-to-plane distance (when parallel),
 * axis-to-axis distance (between parallel cylinders/holes), and dihedral/axis angle.
 */
export function measureBetweenFaces(faceA: FaceInfo, faceB: FaceInfo): FaceMeasurement {
  const dx = faceB.center[0] - faceA.center[0];
  const dy = faceB.center[1] - faceA.center[1];
  const dz = faceB.center[2] - faceA.center[2];
  const centerDistanceMm = Math.hypot(dx, dy, dz);
  const deltaMm: [number, number, number] = [dx, dy, dz];

  let planeDistanceMm: number | undefined;
  let axisDistanceMm: number | undefined;
  let angleDeg: number | undefined;

  if (faceA.normal && faceB.normal) {
    const nA = norm3(faceA.normal);
    const nB = norm3(faceB.normal);
    const d = Math.max(-1, Math.min(1, dot3(nA, nB)));
    angleDeg = (Math.acos(d) * 180) / Math.PI;
    if (Math.abs(d) >= 0.9995) {
      planeDistanceMm = Math.abs(dot3(deltaMm, nA));
    }
  } else if (faceA.axis && faceB.axis) {
    const uA = norm3(faceA.axis);
    const uB = norm3(faceB.axis);
    const d = Math.max(-1, Math.min(1, Math.abs(dot3(uA, uB))));
    angleDeg = (Math.acos(d) * 180) / Math.PI;
    if (d >= 0.9995) {
      const pA = faceA.origin ?? faceA.center;
      const pB = faceB.origin ?? faceB.center;
      const diff: [number, number, number] = [pB[0] - pA[0], pB[1] - pA[1], pB[2] - pA[2]];
      const c = cross3(diff, uA);
      axisDistanceMm = Math.hypot(c[0], c[1], c[2]);
    }
  }

  const parts: string[] = [];
  if (planeDistanceMm !== undefined) {
    parts.push(`plane dist = ${fmt(planeDistanceMm)} mm`);
  }
  if (axisDistanceMm !== undefined) {
    parts.push(`axis dist = ${fmt(axisDistanceMm)} mm`);
  }
  parts.push(`center dist = ${fmt(centerDistanceMm)} mm`);
  if (angleDeg !== undefined) {
    parts.push(`angle = ${fmt(angleDeg, 1)}°`);
  }
  parts.push(`Δ[${fmt(dx, 1)}, ${fmt(dy, 1)}, ${fmt(dz, 1)}]`);

  return {
    centerDistanceMm,
    deltaMm,
    ...(planeDistanceMm !== undefined ? { planeDistanceMm } : {}),
    ...(axisDistanceMm !== undefined ? { axisDistanceMm } : {}),
    ...(angleDeg !== undefined ? { angleDeg } : {}),
    summary: parts.join(" · "),
  };
}

/** Encodes a JSON-serializable recipe into a compact URL-safe base64 hash fragment (`#recipe=...`). */
export function encodeRecipeHash(recipe: unknown): string {
  const bytes = new TextEncoder().encode(JSON.stringify(recipe));
  let bin = "";
  for (let i = 0; i < bytes.length; i++) bin += String.fromCharCode(bytes[i]);
  const b64 = btoa(bin).replaceAll("+", "-").replaceAll("/", "_").replace(/=+$/, "");
  return `#recipe=${b64}`;
}

/** Decodes a `#recipe=...` hash fragment produced by `encodeRecipeHash()`, or returns `null`. */
export function decodeRecipeHash(hash: string): unknown | null {
  const match = /^#?recipe=([A-Za-z0-9_-]+)$/.exec(hash.trim());
  if (!match) return null;
  let b64 = match[1].replaceAll("-", "+").replaceAll("_", "/");
  while (b64.length % 4 !== 0) b64 += "=";
  const bin = atob(b64);
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  return JSON.parse(new TextDecoder().decode(bytes));
}
