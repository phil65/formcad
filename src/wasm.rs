use std::sync::Once;

use wasm_bindgen::prelude::*;

use crate::core::{self, CoreMesh, CoreSolid};

#[wasm_bindgen]
extern "C" {
    #[wasm_bindgen(js_namespace = console, js_name = error)]
    fn console_error(msg: &str);
}

static PANIC_HOOK_ONCE: Once = Once::new();

fn to_js_err(msg: String) -> JsError {
    JsError::new(&msg)
}

/// Installs a human-readable panic hook when the WASM module initializes.
#[wasm_bindgen(start)]
pub fn wasm_start() {
    crate::core::setup_kernel();
    PANIC_HOOK_ONCE.call_once(|| {
        std::panic::set_hook(Box::new(|info| {
            let msg = if let Some(s) = info.payload().downcast_ref::<&str>() {
                (*s).to_string()
            } else if let Some(s) = info.payload().downcast_ref::<String>() {
                s.clone()
            } else {
                "unknown panic".to_string()
            };
            let loc = info
                .location()
                .map(|l| format!(" at {}:{}:{}", l.file(), l.line(), l.column()))
                .unwrap_or_default();
            console_error(&format!("[formcad] Rust panic{loc}: {msg}"));
        }));
    });
}

/// Returns the exact number of live `WasmSolid` handles currently allocated in WASM memory.
#[wasm_bindgen(js_name = "liveSolidCount")]
pub fn live_solid_count() -> usize {
    core::live_solid_count()
}

#[wasm_bindgen]
pub fn version() -> String {
    core::version()
}

/// Tessellated triangle mesh + B-Rep face tags and edge polylines.
#[wasm_bindgen]
pub struct WasmMesh {
    inner: CoreMesh,
}

#[wasm_bindgen]
impl WasmMesh {
    #[wasm_bindgen(getter)]
    pub fn positions(&self) -> js_sys::Float32Array {
        js_sys::Float32Array::from(self.inner.positions.as_slice())
    }

    #[wasm_bindgen(getter)]
    pub fn normals(&self) -> js_sys::Float32Array {
        js_sys::Float32Array::from(self.inner.normals.as_slice())
    }

    #[wasm_bindgen(getter)]
    pub fn indices(&self) -> js_sys::Uint32Array {
        js_sys::Uint32Array::from(self.inner.indices.as_slice())
    }

    #[wasm_bindgen(getter, js_name = "faceIds")]
    pub fn face_ids(&self) -> js_sys::Uint32Array {
        js_sys::Uint32Array::from(self.inner.face_ids.as_slice())
    }

    #[wasm_bindgen(getter, js_name = "edgePolylinesJson")]
    pub fn edge_polylines_json(&self) -> String {
        self.inner.edge_polylines_json.clone()
    }

    #[wasm_bindgen(getter, js_name = "triangleCount")]
    pub fn triangle_count(&self) -> usize {
        self.inner.triangle_count
    }

    #[wasm_bindgen(getter, js_name = "vertexCount")]
    pub fn vertex_count(&self) -> usize {
        self.inner.vertex_count
    }
}

/// An exact B-Rep solid backed by the `solidcore` kernel.
#[wasm_bindgen]
pub struct WasmSolid {
    inner: CoreSolid,
}

impl WasmSolid {
    fn wrap(inner: CoreSolid) -> Self {
        Self { inner }
    }
}

#[wasm_bindgen]
impl WasmSolid {
    #[wasm_bindgen(js_name = "makeBox")]
    pub fn make_box(
        ox: f64,
        oy: f64,
        oz: f64,
        dx: f64,
        dy: f64,
        dz: f64,
    ) -> Result<WasmSolid, JsError> {
        CoreSolid::make_box(ox, oy, oz, dx, dy, dz)
            .map(Self::wrap)
            .map_err(to_js_err)
    }

    #[wasm_bindgen(js_name = "makeCylinder")]
    pub fn make_cylinder(
        ox: f64,
        oy: f64,
        oz: f64,
        radius: f64,
        height: f64,
    ) -> Result<WasmSolid, JsError> {
        CoreSolid::make_cylinder(ox, oy, oz, radius, height)
            .map(Self::wrap)
            .map_err(to_js_err)
    }

    #[wasm_bindgen(js_name = "makeCone")]
    pub fn make_cone(
        ox: f64,
        oy: f64,
        oz: f64,
        base_radius: f64,
        top_radius: f64,
        height: f64,
    ) -> Result<WasmSolid, JsError> {
        CoreSolid::make_cone(ox, oy, oz, base_radius, top_radius, height)
            .map(Self::wrap)
            .map_err(to_js_err)
    }

    #[wasm_bindgen(js_name = "makeSphere")]
    pub fn make_sphere(cx: f64, cy: f64, cz: f64, radius: f64) -> Result<WasmSolid, JsError> {
        CoreSolid::make_sphere(cx, cy, cz, radius)
            .map(Self::wrap)
            .map_err(to_js_err)
    }

    #[wasm_bindgen(js_name = "makeTorus")]
    pub fn make_torus(
        cx: f64,
        cy: f64,
        cz: f64,
        major_radius: f64,
        minor_radius: f64,
    ) -> Result<WasmSolid, JsError> {
        CoreSolid::make_torus(cx, cy, cz, major_radius, minor_radius)
            .map(Self::wrap)
            .map_err(to_js_err)
    }

    #[wasm_bindgen(js_name = "extrudeProfile")]
    pub fn extrude_profile(
        profile_json: &str,
        distance: f64,
        options_json: Option<String>,
    ) -> Result<WasmSolid, JsError> {
        CoreSolid::extrude_profile(profile_json, distance, options_json.as_deref())
            .map(Self::wrap)
            .map_err(to_js_err)
    }

    #[wasm_bindgen(js_name = "revolveProfile")]
    pub fn revolve_profile(
        profile_json: &str,
        ox: f64,
        oy: f64,
        oz: f64,
        ax: f64,
        ay: f64,
        az: f64,
        angle_rad: f64,
    ) -> Result<WasmSolid, JsError> {
        CoreSolid::revolve_profile(profile_json, ox, oy, oz, ax, ay, az, angle_rad)
            .map(Self::wrap)
            .map_err(to_js_err)
    }

    #[wasm_bindgen(js_name = "sweepProfile")]
    pub fn sweep_profile(
        profile_json: &str,
        path_json: &str,
        options_json: Option<String>,
    ) -> Result<WasmSolid, JsError> {
        CoreSolid::sweep_profile(profile_json, path_json, options_json.as_deref())
            .map(Self::wrap)
            .map_err(to_js_err)
    }

    #[wasm_bindgen(js_name = "loftProfiles")]
    pub fn loft_profiles(sections_json: &str, degree: u32) -> Result<WasmSolid, JsError> {
        CoreSolid::loft_profiles(sections_json, degree)
            .map(Self::wrap)
            .map_err(to_js_err)
    }

    #[wasm_bindgen(js_name = "loftToPoint")]
    pub fn loft_to_point(
        section_json: &str,
        x: f64,
        y: f64,
        z: f64,
        round: bool,
    ) -> Result<WasmSolid, JsError> {
        CoreSolid::loft_to_point(section_json, [x, y, z], round)
            .map(Self::wrap)
            .map_err(to_js_err)
    }

    #[wasm_bindgen(js_name = "screwSweep")]
    pub fn screw_sweep(
        profile_json: &str,
        ox: f64,
        oy: f64,
        oz: f64,
        ax: f64,
        ay: f64,
        az: f64,
        pitch: f64,
        turns: f64,
        tolerance: Option<f64>,
    ) -> Result<WasmSolid, JsError> {
        CoreSolid::screw_sweep(
            profile_json,
            ox,
            oy,
            oz,
            ax,
            ay,
            az,
            pitch,
            turns,
            tolerance,
        )
        .map(Self::wrap)
        .map_err(to_js_err)
    }

    #[wasm_bindgen(getter)]
    pub fn name(&self) -> String {
        self.inner.name()
    }

    #[wasm_bindgen(js_name = "withName")]
    pub fn with_name(&self, name: &str) -> Result<WasmSolid, JsError> {
        self.inner.with_name(name).map(Self::wrap).map_err(to_js_err)
    }

    #[wasm_bindgen(js_name = "withColor")]
    pub fn with_color(&self, r: u8, g: u8, b: u8) -> Result<WasmSolid, JsError> {
        self.inner
            .with_color(r, g, b)
            .map(Self::wrap)
            .map_err(to_js_err)
    }

    #[wasm_bindgen(getter, js_name = "color")]
    pub fn color_rgb(&self) -> Option<js_sys::Uint8Array> {
        self.inner.color().map(|c| js_sys::Uint8Array::from(c.as_slice()))
    }

    pub fn clone_solid(&self) -> Result<WasmSolid, JsError> {
        self.inner.clone_solid().map(Self::wrap).map_err(to_js_err)
    }

    pub fn union(&self, other: &WasmSolid) -> Result<WasmSolid, JsError> {
        self.inner
            .union(&other.inner)
            .map(Self::wrap)
            .map_err(to_js_err)
    }

    /// Takes the others over (their JS handles are used up): pass copies.
    pub fn beside(&self, others: Vec<WasmSolid>) -> Result<WasmSolid, JsError> {
        self.inner
            .beside(&others.iter().map(|s| &s.inner).collect::<Vec<_>>())
            .map(Self::wrap)
            .map_err(to_js_err)
    }

    #[wasm_bindgen(js_name = "looseBounds")]
    pub fn loose_bounds(&self) -> Result<Vec<f64>, JsError> {
        self.inner
            .loose_bounds()
            .map(|b| b.to_vec())
            .map_err(to_js_err)
    }

    pub fn subtract(&self, other: &WasmSolid) -> Result<WasmSolid, JsError> {
        self.inner
            .subtract(&other.inner)
            .map(Self::wrap)
            .map_err(to_js_err)
    }

    pub fn intersect(&self, other: &WasmSolid) -> Result<WasmSolid, JsError> {
        self.inner
            .intersect(&other.inner)
            .map(Self::wrap)
            .map_err(to_js_err)
    }

    #[wasm_bindgen(js_name = "filletEdges")]
    pub fn fillet_edges(
        &self,
        edge_indices: &[u32],
        radius: f64,
        follow_tangent: Option<bool>,
        smooth: Option<bool>,
    ) -> Result<WasmSolid, JsError> {
        self.inner
            .fillet_edges(edge_indices, radius, follow_tangent, smooth)
            .map(Self::wrap)
            .map_err(to_js_err)
    }

    #[wasm_bindgen(js_name = "fullRound")]
    pub fn full_round(&self, face_indices: &[u32]) -> Result<WasmSolid, JsError> {
        self.inner
            .full_round(face_indices)
            .map(Self::wrap)
            .map_err(to_js_err)
    }

    #[wasm_bindgen(js_name = "edgesSmooth")]
    pub fn edges_smooth(
        &self,
        edge_indices: &[u32],
        angle_rad: Option<f64>,
    ) -> Result<js_sys::Uint8Array, JsError> {
        self.inner
            .edges_smooth(edge_indices, angle_rad)
            .map(|v| js_sys::Uint8Array::from(v.as_slice()))
            .map_err(to_js_err)
    }

    #[wasm_bindgen(js_name = "tangentChain")]
    pub fn tangent_chain(
        &self,
        edge_indices: &[u32],
        angle_rad: Option<f64>,
    ) -> Result<js_sys::Uint32Array, JsError> {
        self.inner
            .tangent_chain(edge_indices, angle_rad)
            .map(|v| js_sys::Uint32Array::from(v.as_slice()))
            .map_err(to_js_err)
    }

    #[wasm_bindgen(js_name = "filletByPoints")]
    pub fn fillet_by_points(
        &self,
        points_json: &str,
        radius: f64,
        tolerance: f64,
    ) -> Result<WasmSolid, JsError> {
        self.inner
            .fillet_by_points(points_json, radius, tolerance)
            .map(Self::wrap)
            .map_err(to_js_err)
    }

    #[wasm_bindgen(js_name = "chamferEdges")]
    pub fn chamfer_edges(
        &self,
        edge_indices: &[u32],
        distance: f64,
        follow_tangent: Option<bool>,
    ) -> Result<WasmSolid, JsError> {
        self.inner
            .chamfer_edges(edge_indices, distance, follow_tangent)
            .map(Self::wrap)
            .map_err(to_js_err)
    }

    #[wasm_bindgen(js_name = "chamferAsymmetric")]
    pub fn chamfer_asymmetric(
        &self,
        edge_indices: &[u32],
        along_faces: &[u32],
        distance: f64,
        second: f64,
        mode: &str,
    ) -> Result<WasmSolid, JsError> {
        self.inner
            .chamfer_asymmetric(edge_indices, along_faces, distance, second, mode)
            .map(Self::wrap)
            .map_err(to_js_err)
    }

    #[wasm_bindgen(js_name = "splitByPlane")]
    pub fn split_by_plane(
        &self,
        ox: f64,
        oy: f64,
        oz: f64,
        nx: f64,
        ny: f64,
        nz: f64,
    ) -> Result<Vec<WasmSolid>, JsError> {
        self.inner
            .split_by_plane(ox, oy, oz, nx, ny, nz)
            .map(|v| v.into_iter().map(Self::wrap).collect())
            .map_err(to_js_err)
    }

    #[wasm_bindgen(js_name = "chamferByPoints")]
    pub fn chamfer_by_points(
        &self,
        points_json: &str,
        distance: f64,
        tolerance: f64,
    ) -> Result<WasmSolid, JsError> {
        self.inner
            .chamfer_by_points(points_json, distance, tolerance)
            .map(Self::wrap)
            .map_err(to_js_err)
    }

    #[wasm_bindgen(js_name = "shellFaces")]
    pub fn shell_faces(
        &self,
        open_face_indices: &[u32],
        thickness: f64,
        inner_name: Option<String>,
    ) -> Result<WasmSolid, JsError> {
        self.inner
            .shell_faces(open_face_indices, thickness, inner_name.as_deref().unwrap_or(""))
            .map(Self::wrap)
            .map_err(to_js_err)
    }

    #[wasm_bindgen(js_name = "offsetFaces")]
    pub fn offset_faces(&self, face_indices: &[u32], distance: f64) -> Result<WasmSolid, JsError> {
        self.inner
            .offset_faces(face_indices, distance)
            .map(Self::wrap)
            .map_err(to_js_err)
    }

    #[wasm_bindgen(js_name = "offsetSolid")]
    pub fn offset_solid(&self, distance: f64, round: bool) -> Result<WasmSolid, JsError> {
        self.inner
            .offset_solid(distance, round)
            .map(Self::wrap)
            .map_err(to_js_err)
    }

    #[wasm_bindgen(js_name = "draftFaces")]
    pub fn draft_faces(
        &self,
        face_indices: &[u32],
        neutral_origin_x: f64,
        neutral_origin_y: f64,
        neutral_origin_z: f64,
        neutral_normal_x: f64,
        neutral_normal_y: f64,
        neutral_normal_z: f64,
        pull_x: f64,
        pull_y: f64,
        pull_z: f64,
        angle_rad: f64,
    ) -> Result<WasmSolid, JsError> {
        self.inner
            .draft_faces(
                face_indices,
                [neutral_origin_x, neutral_origin_y, neutral_origin_z],
                [neutral_normal_x, neutral_normal_y, neutral_normal_z],
                [pull_x, pull_y, pull_z],
                angle_rad,
            )
            .map(Self::wrap)
            .map_err(to_js_err)
    }

    pub fn translate(&self, dx: f64, dy: f64, dz: f64) -> Result<WasmSolid, JsError> {
        self.inner
            .translate(dx, dy, dz)
            .map(Self::wrap)
            .map_err(to_js_err)
    }

    pub fn rotate(
        &self,
        ox: f64,
        oy: f64,
        oz: f64,
        ax: f64,
        ay: f64,
        az: f64,
        angle_rad: f64,
    ) -> Result<WasmSolid, JsError> {
        self.inner
            .rotate(ox, oy, oz, ax, ay, az, angle_rad)
            .map(Self::wrap)
            .map_err(to_js_err)
    }

    pub fn scale(&self, cx: f64, cy: f64, cz: f64, factor: f64) -> Result<WasmSolid, JsError> {
        self.inner
            .scale(cx, cy, cz, factor)
            .map(Self::wrap)
            .map_err(to_js_err)
    }

    #[wasm_bindgen(js_name = "scaleXYZ")]
    pub fn scale_xyz(&self, sx: f64, sy: f64, sz: f64) -> Result<WasmSolid, JsError> {
        self.inner
            .scale_xyz(sx, sy, sz)
            .map(Self::wrap)
            .map_err(to_js_err)
    }

    pub fn mirror(
        &self,
        ox: f64,
        oy: f64,
        oz: f64,
        nx: f64,
        ny: f64,
        nz: f64,
    ) -> Result<WasmSolid, JsError> {
        self.inner
            .mirror(ox, oy, oz, nx, ny, nz)
            .map(Self::wrap)
            .map_err(to_js_err)
    }

    #[wasm_bindgen(js_name = "measureJson")]
    pub fn measure_json(&self) -> Result<String, JsError> {
        self.inner.measure_json().map_err(to_js_err)
    }

    #[wasm_bindgen(js_name = "topologyJson")]
    pub fn topology_json(&self) -> Result<String, JsError> {
        self.inner.topology_json().map_err(to_js_err)
    }

    /// Names faces in place: `[[record face index, name], ...]` (`CoreSolid::name_faces`).
    #[wasm_bindgen(js_name = "nameFaces")]
    pub fn name_faces(&self, pairs_json: &str) -> Result<(), JsError> {
        self.inner.name_faces(pairs_json).map_err(to_js_err)
    }

    /// Names the faces that carry no names yet, in place; how many.
    #[wasm_bindgen(js_name = "nameUnnamed")]
    pub fn name_unnamed(&self, name: &str) -> Result<u32, JsError> {
        self.inner.name_unnamed(name).map_err(to_js_err)
    }

    /// Puts every face name under `scope` (`scope/name`), in place.
    #[wasm_bindgen(js_name = "scopeNames")]
    pub fn scope_names(&self, scope: &str) -> Result<(), JsError> {
        self.inner.scope_names(scope).map_err(to_js_err)
    }

    /// The record edges of each face's outer loop: `[[edge, ...], ...]`.
    #[wasm_bindgen(js_name = "outerLoopsJson")]
    pub fn outer_loops_json(&self) -> Result<String, JsError> {
        self.inner.outer_loops_json().map_err(to_js_err)
    }

    #[wasm_bindgen(js_name = "faceNamesJson")]
    pub fn face_names_json(&self) -> Result<String, JsError> {
        self.inner.face_names_json().map_err(to_js_err)
    }

    #[wasm_bindgen(js_name = "classifyPoint")]
    pub fn classify_point(&self, x: f64, y: f64, z: f64) -> Result<String, JsError> {
        self.inner.classify_point(x, y, z).map_err(to_js_err)
    }

    #[wasm_bindgen(js_name = "checkJson")]
    pub fn check_json(&self, level: Option<String>) -> Result<String, JsError> {
        self.inner.check_json(level.as_deref()).map_err(to_js_err)
    }

    pub fn tessellate(&self, chord_tolerance: Option<f64>) -> Result<WasmMesh, JsError> {
        self.inner
            .tessellate(chord_tolerance)
            .map(|inner| WasmMesh { inner })
            .map_err(to_js_err)
    }

    #[wasm_bindgen(js_name = "exportStep")]
    pub fn export_step(&self, name: Option<String>) -> Result<String, JsError> {
        self.inner.export_step(name.as_deref()).map_err(to_js_err)
    }

    #[wasm_bindgen(js_name = "exportStlBinary")]
    pub fn export_stl_binary(&self, chord_tolerance: Option<f64>) -> Result<Vec<u8>, JsError> {
        self.inner.export_stl_binary(chord_tolerance).map_err(to_js_err)
    }

    #[wasm_bindgen(js_name = "toBrepJson")]
    pub fn to_brep_json(&self) -> Result<String, JsError> {
        self.inner.to_brep_json().map_err(to_js_err)
    }

    #[wasm_bindgen(js_name = "projectSvgJson")]
    pub fn project_svg_json(
        &self,
        view_name: Option<String>,
        dir_json: Option<String>,
        up_json: Option<String>,
        show_hidden: Option<bool>,
    ) -> Result<String, JsError> {
        self.inner
            .project_svg_json(
                view_name.as_deref(),
                dir_json.as_deref(),
                up_json.as_deref(),
                show_hidden,
            )
            .map_err(to_js_err)
    }

    #[wasm_bindgen(js_name = "fromBrepJson")]
    pub fn from_brep_json(json: &str) -> Result<WasmSolid, JsError> {
        CoreSolid::from_brep_json(json)
            .map(Self::wrap)
            .map_err(to_js_err)
    }
}

#[wasm_bindgen(js_name = "exportStepAssembly")]
pub fn export_step_assembly(
    entries_json: &str,
    file_name: Option<String>,
) -> Result<String, JsError> {
    core::export_step_assembly(entries_json, file_name.as_deref()).map_err(to_js_err)
}

#[wasm_bindgen(js_name = "exportStepProducts")]
pub fn export_step_products(
    products_json: &str,
    root: usize,
    file_name: Option<String>,
) -> Result<String, JsError> {
    core::export_step_products(products_json, root, file_name.as_deref()).map_err(to_js_err)
}

/// What `importStep` read: the bodies (once), and the unreadable ones as JSON.
#[wasm_bindgen]
pub struct WasmStepImport {
    solids: Vec<WasmSolid>,
    unread_json: String,
}

#[wasm_bindgen]
impl WasmStepImport {
    #[wasm_bindgen(js_name = "takeSolids")]
    pub fn take_solids(&mut self) -> Vec<WasmSolid> {
        std::mem::take(&mut self.solids)
    }

    #[wasm_bindgen(js_name = "unreadJson")]
    pub fn unread_json(&self) -> String {
        self.unread_json.clone()
    }
}

#[wasm_bindgen(js_name = "importStep")]
pub fn import_step(step_text: &str) -> Result<WasmStepImport, JsError> {
    let (solids, unread_json) = core::import_step(step_text).map_err(to_js_err)?;
    Ok(WasmStepImport { solids: solids.into_iter().map(WasmSolid::wrap).collect(), unread_json })
}

#[wasm_bindgen(js_name = "extrudeProfileBoolean")]
pub fn extrude_profile_boolean(
    profile_a_json: &str,
    profile_b_json: &str,
    op: &str,
    distance: f64,
) -> Result<WasmSolid, JsError> {
    core::extrude_profile_boolean(profile_a_json, profile_b_json, op, distance)
        .map(WasmSolid::wrap)
        .map_err(to_js_err)
}

#[wasm_bindgen(js_name = "booleanProfilesJson")]
pub fn boolean_profiles_json(
    profile_a_json: &str,
    profile_b_json: &str,
    op: &str,
) -> Result<String, JsError> {
    core::boolean_profiles_json(profile_a_json, profile_b_json, op).map_err(to_js_err)
}

/// A request to the kernel's thread catalogue, answered as JSON (`src/threads.rs`).
#[wasm_bindgen(js_name = "threadJson")]
pub fn thread_json(request_json: &str) -> Result<String, JsError> {
    crate::threads::thread_json(request_json).map_err(to_js_err)
}
