export type Vec2 = readonly [number, number];
export type Vec3 = readonly [number, number, number];
export type Rgb = readonly [number, number, number];

export type NamedPlane = "XY" | "XZ" | "YZ" | "TOP" | "FRONT" | "RIGHT";

export type PlaneSpec =
  | NamedPlane
  | {
      origin: Vec3;
      x: Vec3;
      y: Vec3;
    };

export type Seg2Spec =
  | { kind: "line"; a: Vec2; b: Vec2 }
  | { kind: "arc"; center: Vec2; radius: number; start: number; sweep: number }
  | { kind: "cubic"; p0: Vec2; p1: Vec2; p2: Vec2; p3: Vec2 };

export type LoopSpec =
  | { kind: "rect"; width: number; height: number; center?: Vec2 }
  | { kind: "roundedRect"; width: number; height: number; radius: number; center?: Vec2 }
  | { kind: "circle"; radius: number; center?: Vec2 }
  | { kind: "slot"; length: number; width: number; center?: Vec2 }
  | { kind: "polygon"; points: Vec2[] }
  | { kind: "segments"; segments: Seg2Spec[] };

export interface ProfileSpec {
  plane?: PlaneSpec;
  outer: LoopSpec;
  holes?: LoopSpec[];
}

export type Curve3Spec =
  | { kind: "line"; start: Vec3; end: Vec3 }
  | {
      kind: "arc";
      center: Vec3;
      axis: Vec3;
      reference: Vec3;
      radius: number;
      start: number;
      end: number;
    }
  | {
      kind: "nurbs";
      degree: number;
      points: readonly (readonly [number, number, number, number])[];
      knots: readonly number[];
    };

export interface ExtrudeOptions {
  start?: number;
  end?: number;
  symmetric?: boolean;
  /** Draft angle in degrees (positive tapers inward along extrude direction). */
  draftDeg?: number;
}

export interface SweepOptions {
  frame?: "follow" | "translate" | "upright";
  up?: Vec3;
}

export interface BoundsInfo {
  min: [number, number, number];
  max: [number, number, number];
  size: [number, number, number];
}

export interface CountsInfo {
  faces: number;
  edges: number;
  vertices: number;
}

export interface MeasureInfo {
  /** Exact B-Rep volume in mm³. */
  volume: number;
  /** Exact B-Rep surface area in mm². */
  area: number;
  /** Center of mass [x, y, z] in mm. */
  centroid: [number, number, number];
  bounds: BoundsInfo;
  counts: CountsInfo;
  solidCount: number;
  isManifold: boolean;
}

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

export interface FaceInfo {
  index: number;
  kind: FaceKind;
  area: number;
  center: [number, number, number];
  normal?: [number, number, number];
  origin?: [number, number, number];
  axis?: [number, number, number];
  radius?: number;
  minorRadius?: number;
  edges: number[];
}

export type EdgeKind =
  | "line"
  | "circle"
  | "ellipse"
  | "polyline"
  | "nurbs"
  | "intersection";

export interface EdgeInfo {
  index: number;
  kind: EdgeKind;
  start: [number, number, number];
  midpoint: [number, number, number];
  end: [number, number, number];
  length: number;
  radius?: number;
  center?: [number, number, number];
  axis?: [number, number, number];
  faces: number[];
}

export interface TopologyInfo {
  faces: FaceInfo[];
  edges: EdgeInfo[];
}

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
  triangleCount: number;
  vertexCount: number;
}

export interface ExportMeshEntry {
  name?: string;
  mesh: MeshData;
  color?: Rgb;
}

export interface CheckInfo {
  valid: boolean;
  failures: number;
  failedTests: number[];
  text: string;
}
