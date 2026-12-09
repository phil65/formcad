/** 2D point or vector `[u, v]` in millimetres (mm). */
export type Vec2 = readonly [number, number];
/** 3D point or vector `[x, y, z]` in millimetres (mm), right-handed Z-up. */
export type Vec3 = readonly [number, number, number];
/** RGB color tuple `[r, g, b]` with channel values in `0..255`. */
export type Rgb = readonly [number, number, number];

/**
 * A standard sketch plane through the origin (u axis, v axis, normal = extrude direction):
 *
 * | Plane | u | v | normal |
 * | --- | --- | --- | --- |
 * | `"XY"`, `"TOP"` | +X | +Y | +Z |
 * | `"XZ"`, `"FRONT"` | +X | **-Z** | +Y |
 * | `"YZ"`, `"RIGHT"` | +Y | +Z | +X |
 *
 * `XZ` maps v to -Z (a point at v = 30 lands at z = -30); for a side profile with v up use a
 * custom plane `{ origin, x: [1, 0, 0], y: [0, 0, 1] }` (normal -Y).
 */
export type NamedPlane = "XY" | "XZ" | "YZ" | "TOP" | "FRONT" | "RIGHT";

/** Right-handed 2D sketch plane: a named standard plane or `{ origin, x, y }` frame (normal = `x × y`). */
export type PlaneSpec =
  | NamedPlane
  | {
      origin: Vec3;
      x: Vec3;
      y: Vec3;
    };

/**
 * Low-level 2D curve segment for `LoopSpec` (`kind: "segments"`).
 * Lengths are in **mm**; `arc` angles (`start`, `sweep`) are in **radians**.
 */
export type Seg2Spec =
  | { kind: "line"; a: Vec2; b: Vec2 }
  | {
      kind: "arc";
      center: Vec2;
      /** Radius in mm. */
      radius: number;
      /** Start angle in **radians** (CCW from +U). */
      start: number;
      /** Signed sweep angle in **radians** (positive = CCW). */
      sweep: number;
    }
  | { kind: "cubic"; p0: Vec2; p1: Vec2; p2: Vec2; p3: Vec2 };

/**
 * One closed 2D loop as data, centred on `center` (default `[0, 0]`) where it has one:
 * `rect`, `roundedRect`, `circle`, `slot` (stadium, `length` overall along u), `polygon` (points
 * in order) and `segments` (raw lines, arcs and cubics end to end, as `Path2DBuilder` makes them).
 */
export type LoopSpec =
  | { kind: "rect"; width: number; height: number; center?: Vec2 }
  | { kind: "roundedRect"; width: number; height: number; radius: number; center?: Vec2 }
  | { kind: "circle"; radius: number; center?: Vec2 }
  | { kind: "slot"; length: number; width: number; center?: Vec2 }
  | { kind: "polygon"; points: Vec2[] }
  | { kind: "segments"; segments: Seg2Spec[] };

/** A planar profile as data: an `outer` loop with optional `holes` on `plane` (default `"XY"`). */
export interface ProfileSpec {
  plane?: PlaneSpec;
  outer: LoopSpec;
  holes?: LoopSpec[];
}

/**
 * Low-level 3D spine curve for `Solid.sweep()`.
 * Lengths are in **mm**; `arc` angles (`start`, `end`) are in **radians**.
 */
export type Curve3Spec =
  | { kind: "line"; start: Vec3; end: Vec3 }
  | {
      kind: "arc";
      center: Vec3;
      axis: Vec3;
      reference: Vec3;
      /** Radius in mm. */
      radius: number;
      /** Start angle in **radians** from `reference` around `axis`. */
      start: number;
      /** End angle in **radians** from `reference` around `axis`. */
      end: number;
    }
  | {
      kind: "nurbs";
      degree: number;
      points: readonly (readonly [number, number, number, number])[];
      knots: readonly number[];
    };

/**
 * Options for `Solid.extrude` and `Sketch.extrude`: by default the profile is extruded from its
 * plane by `distance`.
 */
export interface ExtrudeOptions {
  /** Explicit extrusion start offset along plane normal (mm). Must be paired with `end`. */
  start?: number;
  /** Explicit extrusion end offset along plane normal (mm). Must be paired with `start`. */
  end?: number;
  /** Extrude symmetrically `[-distance/2, +distance/2]` along plane normal. */
  symmetric?: boolean;
  /** Draft angle in **degrees** (positive tapers inward along extrude direction). */
  draftDeg?: number;
}

/** How `Solid.sweep` orients the profile along the path. */
export interface SweepOptions {
  /**
   * `follow` (default) turns the profile with the path's tangent, `translate` moves it without
   * turning, `upright` keeps it turning only about `up`.
   */
  frame?: "follow" | "translate" | "upright";
  /** The up direction for `frame: "upright"`. */
  up?: Vec3;
}

/** An axis-aligned bounding box in mm. */
export interface BoundsInfo {
  min: [number, number, number];
  max: [number, number, number];
  size: [number, number, number];
}

/** Numbers of B-Rep faces, edges and vertices. */
export interface CountsInfo {
  faces: number;
  edges: number;
  vertices: number;
}

/** Exact measurements of a solid, from `Solid.measure()`. */
export interface MeasureInfo {
  /** Exact B-Rep volume in mm³. */
  volume: number;
  /** Exact B-Rep surface area in mm². */
  area: number;
  /** Center of mass [x, y, z] in mm. */
  centroid: [number, number, number];
  /** Tight axis-aligned bounding box. */
  bounds: BoundsInfo;
  /** Face, edge and vertex counts. */
  counts: CountsInfo;
  /**
   * Number of disjoint solids in the body (more than 1 after a boolean that left separate pieces).
   */
  solidCount: number;
  /** Whether the body is a closed manifold (watertight, printable). */
  isManifold: boolean;
}

/**
 * The kind of surface a face lies on, as the kernel stores it: `blend` is a fillet's rolling-ball
 * surface where it is not a cylinder or torus, `sweep` and `revolution` come from those operations,
 * `nurbs` is any other spline surface (a spline that is exactly a cylinder, such as an extruded
 * circle, reports `cylinder`).
 */
export type FaceKind =
  | "plane"
  | "cylinder"
  | "cone"
  | "sphere"
  | "torus"
  | "blend"
  | "sweep"
  | "revolution"
  | "nurbs";

/** One face of `Solid.topology()`. */
export interface FaceInfo {
  /** Index of the face (`F<index>` in summaries); valid for this solid only. */
  index: number;
  kind: FaceKind;
  /** Area in mm². */
  area: number;
  /** Area centroid in mm (on a curved face, possibly off the surface). */
  center: [number, number, number];
  /** Outward unit normal: exact on planes, at the centre on curved faces. */
  normal?: [number, number, number];
  /**
   * A point of the surface's frame: on a plane, a point of the plane; cylinders, cones, spheres,
   * tori: the centre or axis origin.
   */
  origin?: [number, number, number];
  /** Axis direction of a cylinder, cone, torus or revolution. */
  axis?: [number, number, number];
  /** Radius of a cylinder or sphere, a cone's radius at `origin`, a torus's major radius. */
  radius?: number;
  /** A torus's tube radius. */
  minorRadius?: number;
  /** Indices of the edges bounding the face. */
  edges: number[];
}

/**
 * The kind of curve an edge lies on (`intersection`: where two surfaces meet, stored as that
 * intersection, not as a formula).
 */
export type EdgeKind =
  | "line"
  | "circle"
  | "ellipse"
  | "polyline"
  | "nurbs"
  | "intersection";

/** One edge of `Solid.topology()`. */
export interface EdgeInfo {
  /** Index of the edge (`E<index>` in summaries); valid for this solid only. */
  index: number;
  kind: EdgeKind;
  /** Start point in mm (equal to `end` on a closed circle). */
  start: [number, number, number];
  /** The point halfway along the edge. */
  midpoint: [number, number, number];
  end: [number, number, number];
  /** Length in mm. */
  length: number;
  /** Radius of a circular edge (of an ellipse: its first radius). */
  radius?: number;
  /** Centre of a circle or ellipse. */
  center?: [number, number, number];
  /** Axis of a circle or ellipse (the normal of its plane). */
  axis?: [number, number, number];
  /** Indices of the faces meeting at the edge (two on a closed solid). */
  faces: number[];
}

/**
 * A solid's faces and edges (`Solid.topology()`); each entry's `index` is its position in the list.
 */
export interface TopologyInfo {
  faces: FaceInfo[];
  edges: EdgeInfo[];
}

/** A triangle mesh of a solid (`Solid.tessellate()`). */
export interface MeshData {
  /** Flat vertex positions `[x0, y0, z0, x1, y1, z1, ...]` in mm. */
  positions: Float32Array;
  /** Flat per-vertex unit normals `[nx0, ny0, nz0, ...]`. */
  normals: Float32Array;
  /** Triangle index triples `[a0, b0, c0, ...]`. */
  indices: Uint32Array;
  /** B-Rep face index for each triangle (length === `triangleCount`). */
  faceIds: Uint32Array;
  /** B-Rep edge polylines for wireframe / crease overlays. */
  edgePolylines: [number, number, number][][];
  /** Number of triangles (`indices.length / 3`). */
  triangleCount: number;
  /** Number of vertices (`positions.length / 3`). */
  vertexCount: number;
}

/**
 * One body for the mesh exporters (`export3mf`, `exportGlb`): a mesh with optional name and color.
 */
export interface ExportMeshEntry {
  name?: string;
  mesh: MeshData;
  color?: Rgb;
}

/** Result of `Solid.check()`: the kernel's geometry and topology health checks. */
export interface CheckInfo {
  /** Whether every check passed. */
  valid: boolean;
  /** Number of problems found. */
  failures: number;
  /** Ids of the kernel checks that failed. */
  failedTests: number[];
  /** The kernel's report as text. */
  text: string;
}
