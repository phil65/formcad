export {
  analyzeAssembly,
  analyzePrintability,
  type AssemblyReport,
  checkInterference,
  type InterferenceReport,
  type PrintabilityOptions,
  type PrintabilityReport,
} from "./analyze.js";
export {
  type FourViewDrawingOptions,
  type OrthographicView,
  type ProjectedSvg,
  type ProjectSvgOptions,
  projectFourViewSvg,
} from "./drawing.js";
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
} from "./errors.js";
export { export3mf, exportGlb, toFlatTriangles } from "./exporters.js";
export {
  type CounterboreSpec,
  type CountersinkSpec,
  type HoleFit,
  type HoleOptions,
  METRIC_HOLES,
  type MetricFastenerSpec,
  type MetricSize,
} from "./holes.js";
export { buildFilletedPolygonSegments, Path2DBuilder } from "./path2d.js";
export {
  type CadRecipe,
  type EdgeSelectorSpec,
  evalNumber,
  type FaceSelectorSpec,
  type NumExpr,
  RecipeCache,
  type RecipeCacheStats,
  type RecipeLoopSpec,
  type RecipePathPointSpec,
  type RecipePlaneSpec,
  type RecipeProfileSpec,
  type RecipeResult,
  type RecipeStep,
  type RunRecipeOptions,
  runRecipe,
} from "./recipe.js";
export {
  assertValidRecipe,
  CAD_RECIPE_SCHEMA,
  CAD_RECIPE_SCHEMA_VERSION,
  type RecipeValidationIssue,
  type RecipeValidationResult,
  validateRecipe,
} from "./schema.js";
export { CadScope, withScope } from "./scope.js";
export {
  type AxisName,
  EdgeQuery,
  type EdgeSelectorFn,
  FaceQuery,
  type FaceSelectorFn,
  resolveEdgeIndices,
  resolveFaceIndices,
} from "./selectors.js";
export {
  type AlignOptions,
  type AxisAlign,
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
  type StackOptions,
  type StackSide,
  version,
  type WasmSource,
} from "./solid.js";
export { summarizeScene, summarizeSolid, type SummaryOptions } from "./summary.js";
export {
  decodeRecipeHash,
  encodeRecipeHash,
  type FaceMeasurement,
  measureBetweenFaces,
} from "./three.js";
export { planeFromOriginNormal, Workplane, type WorkplaneHoleOptions } from "./workplane.js";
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
} from "./types.js";
