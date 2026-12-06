export {
  type OrthographicView,
  type ProjectedSvg,
  type ProjectSvgOptions,
  projectFourViewSvg,
} from "./drawing.ts";
export {
  DisposedSolidError,
  FormCadError,
  type FormCadErrorCode,
  type FormCadErrorOptions,
  GeometryError,
  IoError,
  NotInitializedError,
  type SerializedFormCadError,
  TopologySelectorError,
  ValidationError,
  WasmTrapError,
} from "./errors.ts";
export { export3mf, exportGlb, toFlatTriangles } from "./exporters.ts";
export {
  type CounterboreSpec,
  type CountersinkSpec,
  type HoleFit,
  type HoleOptions,
  METRIC_HOLES,
  type MetricFastenerSpec,
  type MetricSize,
} from "./holes.ts";
export { buildFilletedPolygonSegments, Path2DBuilder } from "./path2d.ts";
export {
  type CadRecipe,
  type EdgeSelectorSpec,
  evalNumber,
  type FaceSelectorSpec,
  type NumExpr,
  RecipeCache,
  type RecipeCacheStats,
  type RecipeLoopSpec,
  type RecipePlaneSpec,
  type RecipeProfileSpec,
  type RecipeResult,
  type RecipeStep,
  type RunRecipeOptions,
  runRecipe,
} from "./recipe.ts";
export {
  assertValidRecipe,
  CAD_RECIPE_SCHEMA,
  CAD_RECIPE_SCHEMA_VERSION,
  type RecipeValidationIssue,
  type RecipeValidationResult,
  validateRecipe,
} from "./schema.ts";
export { CadScope, withScope } from "./scope.ts";
export {
  type AxisName,
  EdgeQuery,
  type EdgeSelectorFn,
  FaceQuery,
  type FaceSelectorFn,
  resolveEdgeIndices,
  resolveFaceIndices,
} from "./selectors.ts";
export {
  type BoxOptions,
  type CylinderOptions,
  export3mfAssembly,
  exportGlbAssembly,
  exportStepAssembly,
  importStep,
  init,
  isInitialized,
  liveSolidCount,
  parseColor,
  Sketch,
  Solid,
  version,
  type WasmSource,
} from "./solid.ts";
export { summarizeScene, summarizeSolid, type SummaryOptions } from "./summary.ts";
export { planeFromOriginNormal, Workplane, type WorkplaneHoleOptions } from "./workplane.ts";
export type {
  BoundsInfo,
  CheckInfo,
  CountsInfo,
  Curve3Spec,
  EdgeInfo,
  EdgeKind,
  ExportMeshEntry,
  ExtrudeOptions,
  FaceInfo,
  FaceKind,
  LoopSpec,
  MeasureInfo,
  MeshData,
  NamedPlane,
  PlaneSpec,
  ProfileSpec,
  Rgb,
  Seg2Spec,
  SweepOptions,
  TopologyInfo,
  Vec2,
  Vec3,
} from "./types.ts";
