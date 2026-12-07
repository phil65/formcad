mod export;
mod hlr_svg;
mod profile;
mod topology;

use std::sync::Once;
use std::sync::atomic::{AtomicUsize, Ordering};

use serde::{Deserialize, Serialize};
use solidcore_ops::affine;
use solidcore_ops::blend::{self, Blend, BlendOptions, ChamferSecond, Corners};
use solidcore_ops::body::{
    Body, make_box, make_cone, make_cylinder, make_sphere, make_torus,
};
use solidcore_ops::boolean::{self, BooleanOp};
use solidcore_ops::check::CheckLevel;
use solidcore_ops::offset;
use solidcore_ops::pick;
use solidcore_ops::prism;
use solidcore_ops::split;
use solidcore_ops::sweep::{self, DraftCorner, SweepFrame};
use solidcore_record::brep::{Brep, Surface};
use wasm_bindgen::prelude::*;

use crate::export::{
    body_diagonal, export_step_multi, export_step_single, import_step_text, tessellate_record,
    write_binary_stl,
};
use crate::hlr_svg::project_record_svg;
use crate::profile::{Curve3Spec, ProfileSpec, profile_to_region, profile_to_sweep_curves};
use crate::topology::{extract_measure, extract_topology};

#[wasm_bindgen]
extern "C" {
    #[wasm_bindgen(js_namespace = console, js_name = error)]
    fn console_error(msg: &str);
}

static PANIC_HOOK_ONCE: Once = Once::new();
static LIVE_SOLIDS: AtomicUsize = AtomicUsize::new(0);

/// Installs a human-readable panic hook when the WASM module initializes.
#[wasm_bindgen(start)]
pub fn wasm_start() {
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
    LIVE_SOLIDS.load(Ordering::Relaxed)
}

fn err_validation(op: &str, msg: impl std::fmt::Display) -> JsError {
    JsError::new(&format!("[VALIDATION_ERROR] {op}: {msg}"))
}

fn err_geometry(op: &str, msg: impl std::fmt::Display) -> JsError {
    JsError::new(&format!("[GEOMETRY_ERROR] {op}: {msg}"))
}

fn err_io(op: &str, msg: impl std::fmt::Display) -> JsError {
    JsError::new(&format!("[IO_ERROR] {op}: {msg}"))
}

fn check_finite(op: &str, name: &str, v: f64) -> Result<(), JsError> {
    if !v.is_finite() {
        return Err(err_validation(op, format!("{name} must be finite (got {v})")));
    }
    Ok(())
}

fn check_vec3_finite(op: &str, name: &str, v: [f64; 3]) -> Result<(), JsError> {
    if !v[0].is_finite() || !v[1].is_finite() || !v[2].is_finite() {
        return Err(err_validation(
            op,
            format!("{name} components must be finite"),
        ));
    }
    Ok(())
}

fn check_positive(op: &str, name: &str, v: f64) -> Result<(), JsError> {
    if !v.is_finite() || v <= 0.0 {
        return Err(err_validation(op, format!("{name} must be > 0 (got {v})")));
    }
    Ok(())
}

fn check_non_negative(op: &str, name: &str, v: f64) -> Result<(), JsError> {
    if !v.is_finite() || v < 0.0 {
        return Err(err_validation(op, format!("{name} must be >= 0 (got {v})")));
    }
    Ok(())
}

fn check_non_zero_vec3(op: &str, name: &str, v: [f64; 3]) -> Result<(), JsError> {
    check_vec3_finite(op, name, v)?;
    let len = (v[0] * v[0] + v[1] * v[1] + v[2] * v[2]).sqrt();
    if len <= 1e-12 {
        return Err(err_validation(
            op,
            format!("{name} must be a non-zero vector"),
        ));
    }
    Ok(())
}

#[wasm_bindgen]
pub fn version() -> String {
    env!("CARGO_PKG_VERSION").to_string()
}

/// Tessellated triangle mesh + B-Rep face tags and edge polylines.
#[wasm_bindgen]
pub struct WasmMesh {
    positions: Vec<f32>,
    normals: Vec<f32>,
    indices: Vec<u32>,
    face_ids: Vec<u32>,
    edge_polylines_json: String,
    triangle_count: usize,
    vertex_count: usize,
}

#[wasm_bindgen]
impl WasmMesh {
    #[wasm_bindgen(getter)]
    pub fn positions(&self) -> js_sys::Float32Array {
        js_sys::Float32Array::from(self.positions.as_slice())
    }

    #[wasm_bindgen(getter)]
    pub fn normals(&self) -> js_sys::Float32Array {
        js_sys::Float32Array::from(self.normals.as_slice())
    }

    #[wasm_bindgen(getter)]
    pub fn indices(&self) -> js_sys::Uint32Array {
        js_sys::Uint32Array::from(self.indices.as_slice())
    }

    #[wasm_bindgen(getter, js_name = "faceIds")]
    pub fn face_ids(&self) -> js_sys::Uint32Array {
        js_sys::Uint32Array::from(self.face_ids.as_slice())
    }

    #[wasm_bindgen(getter, js_name = "edgePolylinesJson")]
    pub fn edge_polylines_json(&self) -> String {
        self.edge_polylines_json.clone()
    }

    #[wasm_bindgen(getter, js_name = "triangleCount")]
    pub fn triangle_count(&self) -> usize {
        self.triangle_count
    }

    #[wasm_bindgen(getter, js_name = "vertexCount")]
    pub fn vertex_count(&self) -> usize {
        self.vertex_count
    }
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
struct ExtrudeOptions {
    #[serde(default)]
    start: Option<f64>,
    #[serde(default)]
    end: Option<f64>,
    #[serde(default)]
    symmetric: bool,
    #[serde(default)]
    draft_rad: f64,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
struct SweepOptions {
    #[serde(default)]
    frame: Option<String>,
    #[serde(default)]
    up: Option<[f64; 3]>,
}

/// An exact B-Rep solid backed by the `solidcore` kernel.
///
/// Every modeling operation returns a new `WasmSolid` without mutating `self`.
#[wasm_bindgen]
pub struct WasmSolid {
    body: Body,
    name: String,
    color: Option<[u8; 3]>,
}

impl Drop for WasmSolid {
    fn drop(&mut self) {
        LIVE_SOLIDS.fetch_sub(1, Ordering::Relaxed);
    }
}

impl WasmSolid {
    fn new(body: Body) -> Self {
        LIVE_SOLIDS.fetch_add(1, Ordering::Relaxed);
        Self {
            body,
            name: String::new(),
            color: None,
        }
    }

    fn with_meta(body: Body, name: String, color: Option<[u8; 3]>) -> Self {
        LIVE_SOLIDS.fetch_add(1, Ordering::Relaxed);
        Self { body, name, color }
    }

    fn cloned_body(&self, op: &str) -> Result<Body, JsError> {
        self.body.copy().map_err(|e| err_geometry(op, e))
    }
}

#[wasm_bindgen]
impl WasmSolid {
    // -------------------------------------------------------------------------
    // Primitives
    // -------------------------------------------------------------------------

    #[wasm_bindgen(js_name = "makeBox")]
    pub fn make_box(
        ox: f64,
        oy: f64,
        oz: f64,
        dx: f64,
        dy: f64,
        dz: f64,
    ) -> Result<WasmSolid, JsError> {
        check_vec3_finite("box", "origin", [ox, oy, oz])?;
        check_positive("box", "dx", dx)?;
        check_positive("box", "dy", dy)?;
        check_positive("box", "dz", dz)?;
        let body = make_box([ox, oy, oz], [dx, dy, dz]).map_err(|e| err_geometry("box", e))?;
        Ok(Self::new(body))
    }

    #[wasm_bindgen(js_name = "makeCylinder")]
    pub fn make_cylinder(
        ox: f64,
        oy: f64,
        oz: f64,
        radius: f64,
        height: f64,
    ) -> Result<WasmSolid, JsError> {
        check_vec3_finite("cylinder", "origin", [ox, oy, oz])?;
        check_positive("cylinder", "radius", radius)?;
        check_positive("cylinder", "height", height)?;
        let body = make_cylinder([ox, oy, oz], radius, height)
            .map_err(|e| err_geometry("cylinder", e))?;
        Ok(Self::new(body))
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
        check_vec3_finite("cone", "origin", [ox, oy, oz])?;
        check_non_negative("cone", "baseRadius", base_radius)?;
        check_non_negative("cone", "topRadius", top_radius)?;
        if base_radius <= 0.0 && top_radius <= 0.0 {
            return Err(err_validation(
                "cone",
                "at least one of baseRadius or topRadius must be > 0",
            ));
        }
        check_positive("cone", "height", height)?;
        let body = make_cone([ox, oy, oz], base_radius, top_radius, height)
            .map_err(|e| err_geometry("cone", e))?;
        Ok(Self::new(body))
    }

    #[wasm_bindgen(js_name = "makeSphere")]
    pub fn make_sphere(cx: f64, cy: f64, cz: f64, radius: f64) -> Result<WasmSolid, JsError> {
        check_vec3_finite("sphere", "center", [cx, cy, cz])?;
        check_positive("sphere", "radius", radius)?;
        let body = make_sphere([cx, cy, cz], radius).map_err(|e| err_geometry("sphere", e))?;
        Ok(Self::new(body))
    }

    #[wasm_bindgen(js_name = "makeTorus")]
    pub fn make_torus(
        cx: f64,
        cy: f64,
        cz: f64,
        major_radius: f64,
        minor_radius: f64,
    ) -> Result<WasmSolid, JsError> {
        check_vec3_finite("torus", "center", [cx, cy, cz])?;
        check_positive("torus", "majorRadius", major_radius)?;
        check_positive("torus", "minorRadius", minor_radius)?;
        if minor_radius >= major_radius {
            return Err(err_validation(
                "torus",
                format!("minorRadius ({minor_radius}) must be < majorRadius ({major_radius})"),
            ));
        }
        let body = make_torus([cx, cy, cz], major_radius, minor_radius)
            .map_err(|e| err_geometry("torus", e))?;
        Ok(Self::new(body))
    }

    // -------------------------------------------------------------------------
    // Sketch-based 3D construction
    // -------------------------------------------------------------------------

    #[wasm_bindgen(js_name = "extrudeProfile")]
    pub fn extrude_profile(
        profile_json: &str,
        distance: f64,
        options_json: Option<String>,
    ) -> Result<WasmSolid, JsError> {
        check_finite("extrude", "distance", distance)?;
        let spec: ProfileSpec =
            serde_json::from_str(profile_json).map_err(|e| err_validation("extrude", e))?;
        let opts: ExtrudeOptions = match options_json.as_deref() {
            Some(s) if !s.trim().is_empty() => {
                serde_json::from_str(s).map_err(|e| err_validation("extrude", e))?
            }
            _ => ExtrudeOptions {
                start: None,
                end: None,
                symmetric: false,
                draft_rad: 0.0,
            },
        };
        check_finite("extrude", "draftRad", opts.draft_rad)?;

        if opts.draft_rad.abs() > 1e-9 {
            if distance.abs() <= 1e-12 {
                return Err(err_validation("extrude", "distance must be non-zero"));
            }
            let (plane, curves) =
                profile_to_sweep_curves(&spec).map_err(|e| err_validation("extrude", e))?;
            let nx = plane.x.y * plane.y.z - plane.x.z * plane.y.y;
            let ny = plane.x.z * plane.y.x - plane.x.x * plane.y.z;
            let nz = plane.x.x * plane.y.y - plane.x.y * plane.y.x;
            let body = sweep::extrude(
                &curves,
                [nx, ny, nz],
                distance,
                opts.draft_rad,
                DraftCorner::Round,
                true,
            )
            .map_err(|e| err_geometry("extrude", e))?;
            return Ok(Self::new(body));
        }

        let (plane, region) =
            profile_to_region(&spec).map_err(|e| err_validation("extrude", e))?;
        let (start, end) = match (opts.start, opts.end) {
            (Some(s), Some(e)) => {
                check_finite("extrude", "start", s)?;
                check_finite("extrude", "end", e)?;
                (s, e)
            }
            _ if opts.symmetric => (-distance * 0.5, distance * 0.5),
            _ if distance >= 0.0 => (0.0, distance),
            _ => (distance, 0.0),
        };
        if (end - start).abs() <= 1e-12 {
            return Err(err_validation("extrude", "extrude span must be non-zero"));
        }
        let body = prism::extrude_planar_regions(&plane, &[region], start, end)
            .map_err(|e| err_geometry("extrude", e))?;
        Ok(Self::new(body))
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
        check_vec3_finite("revolve", "origin", [ox, oy, oz])?;
        check_non_zero_vec3("revolve", "axis", [ax, ay, az])?;
        check_finite("revolve", "angle", angle_rad)?;
        if angle_rad.abs() <= 1e-9 {
            return Err(err_validation("revolve", "angle must be non-zero"));
        }
        let spec: ProfileSpec =
            serde_json::from_str(profile_json).map_err(|e| err_validation("revolve", e))?;
        let (_plane, curves) =
            profile_to_sweep_curves(&spec).map_err(|e| err_validation("revolve", e))?;
        let body = sweep::revolve(&curves, [ox, oy, oz], [ax, ay, az], angle_rad, true)
            .map_err(|e| err_geometry("revolve", e))?;
        Ok(Self::new(body))
    }

    #[wasm_bindgen(js_name = "sweepProfile")]
    pub fn sweep_profile(
        profile_json: &str,
        path_json: &str,
        options_json: Option<String>,
    ) -> Result<WasmSolid, JsError> {
        let spec: ProfileSpec =
            serde_json::from_str(profile_json).map_err(|e| err_validation("sweep", e))?;
        let path_specs: Vec<Curve3Spec> =
            serde_json::from_str(path_json).map_err(|e| err_validation("sweep", e))?;
        if path_specs.is_empty() {
            return Err(err_validation("sweep", "path must contain at least one curve"));
        }
        let opts: SweepOptions = match options_json.as_deref() {
            Some(s) if !s.trim().is_empty() => {
                serde_json::from_str(s).map_err(|e| err_validation("sweep", e))?
            }
            _ => SweepOptions {
                frame: None,
                up: None,
            },
        };
        if let Some(up) = opts.up {
            check_non_zero_vec3("sweep", "up", up)?;
        }
        let (_plane, profile_curves) =
            profile_to_sweep_curves(&spec).map_err(|e| err_validation("sweep", e))?;
        let path_curves: Vec<_> = path_specs.iter().map(Curve3Spec::to_sweep_curve).collect();
        let frame = match opts.frame.as_deref() {
            Some("translate") => SweepFrame::Translate,
            Some("upright") => SweepFrame::Upright(opts.up.unwrap_or([0.0, 0.0, 1.0])),
            Some("follow") | None => SweepFrame::Follow,
            Some(other) => {
                return Err(err_validation(
                    "sweep",
                    format!("unknown sweep frame '{other}' (use follow, translate, or upright)"),
                ));
            }
        };
        let (body, _placed, _route) =
            sweep::sweep_placed(&profile_curves, &path_curves, frame, true)
                .map_err(|e| err_geometry("sweep", e))?;
        Ok(Self::new(body))
    }

    #[wasm_bindgen(js_name = "loftProfiles")]
    pub fn loft_profiles(sections_json: &str, degree: u32) -> Result<WasmSolid, JsError> {
        let specs: Vec<ProfileSpec> =
            serde_json::from_str(sections_json).map_err(|e| err_validation("loft", e))?;
        if specs.len() < 2 {
            return Err(err_validation(
                "loft",
                "loft requires at least 2 profile sections",
            ));
        }
        let mut sections = Vec::with_capacity(specs.len());
        for s in &specs {
            let (_plane, curves) =
                profile_to_sweep_curves(s).map_err(|e| err_validation("loft", e))?;
            sections.push(curves);
        }
        let body =
            sweep::loft(&sections, degree.clamp(1, 3), true).map_err(|e| err_geometry("loft", e))?;
        Ok(Self::new(body))
    }

    /// Sweeps a 2D profile along a helical screw path around `(origin, axis)`.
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
        check_vec3_finite("screwSweep", "origin", [ox, oy, oz])?;
        check_non_zero_vec3("screwSweep", "axis", [ax, ay, az])?;
        check_finite("screwSweep", "pitch", pitch)?;
        if pitch.abs() <= 1e-9 {
            return Err(err_validation("screwSweep", "pitch must be non-zero"));
        }
        check_positive("screwSweep", "turns", turns)?;
        let spec: ProfileSpec =
            serde_json::from_str(profile_json).map_err(|e| err_validation("screwSweep", e))?;
        let (_plane, curves) =
            profile_to_sweep_curves(&spec).map_err(|e| err_validation("screwSweep", e))?;
        let tol = tolerance.unwrap_or(1e-3);
        check_positive("screwSweep", "tolerance", tol)?;
        let tol = tol.clamp(1e-6, 1e3);
        let body =
            sweep::screw_sweep(&curves, [ox, oy, oz], [ax, ay, az], pitch, turns, None, tol)
                .map_err(|e| err_geometry("screwSweep", e))?;
        Ok(Self::new(body))
    }

    // -------------------------------------------------------------------------
    // Metadata & cloning
    // -------------------------------------------------------------------------

    #[wasm_bindgen(getter)]
    pub fn name(&self) -> String {
        self.name.clone()
    }

    #[wasm_bindgen(js_name = "withName")]
    pub fn with_name(&self, name: &str) -> Result<WasmSolid, JsError> {
        Ok(Self::with_meta(
            self.cloned_body("withName")?,
            name.to_string(),
            self.color,
        ))
    }

    #[wasm_bindgen(js_name = "withColor")]
    pub fn with_color(&self, r: u8, g: u8, b: u8) -> Result<WasmSolid, JsError> {
        Ok(Self::with_meta(
            self.cloned_body("withColor")?,
            self.name.clone(),
            Some([r, g, b]),
        ))
    }

    #[wasm_bindgen(getter, js_name = "color")]
    pub fn color_rgb(&self) -> Option<js_sys::Uint8Array> {
        self.color.map(|c| js_sys::Uint8Array::from(c.as_slice()))
    }

    pub fn clone_solid(&self) -> Result<WasmSolid, JsError> {
        Ok(Self::with_meta(
            self.cloned_body("clone")?,
            self.name.clone(),
            self.color,
        ))
    }

    // -------------------------------------------------------------------------
    // Booleans
    // -------------------------------------------------------------------------

    pub fn union(&self, other: &WasmSolid) -> Result<WasmSolid, JsError> {
        let a = self.cloned_body("union")?;
        let b = other.cloned_body("union")?;
        let out = boolean::boolean(a, b, BooleanOp::Union)
            .map_err(|e| err_geometry("union", e))?
            .ok_or_else(|| err_geometry("union", "union produced an empty solid"))?;
        Ok(Self::with_meta(out, self.name.clone(), self.color))
    }

    pub fn subtract(&self, other: &WasmSolid) -> Result<WasmSolid, JsError> {
        let a = self.cloned_body("subtract")?;
        let b = other.cloned_body("subtract")?;
        let out = boolean::boolean(a, b, BooleanOp::Subtract)
            .map_err(|e| err_geometry("subtract", e))?
            .ok_or_else(|| err_geometry("subtract", "subtract produced an empty solid"))?;
        Ok(Self::with_meta(out, self.name.clone(), self.color))
    }

    pub fn intersect(&self, other: &WasmSolid) -> Result<WasmSolid, JsError> {
        let a = self.cloned_body("intersect")?;
        let b = other.cloned_body("intersect")?;
        let out = boolean::boolean(a, b, BooleanOp::Intersect)
            .map_err(|e| err_geometry("intersect", e))?
            .ok_or_else(|| err_geometry("intersect", "intersect produced an empty solid"))?;
        Ok(Self::with_meta(out, self.name.clone(), self.color))
    }

    // -------------------------------------------------------------------------
    // B-Rep Local Operations (fillet, chamfer, shell, offset, draft)
    // Indices match `topologyJson()` (canonical `to_record()` Order).
    // -------------------------------------------------------------------------

    #[wasm_bindgen(js_name = "filletEdges")]
    pub fn fillet_edges(
        &self,
        edge_indices: &[u32],
        radius: f64,
        follow_tangent: Option<bool>,
    ) -> Result<WasmSolid, JsError> {
        check_positive("fillet", "radius", radius)?;
        if edge_indices.is_empty() {
            return Err(err_validation("fillet", "edge_indices cannot be empty"));
        }
        let copy = self.cloned_body("fillet")?;
        let (_record, order) = copy.to_record().map_err(|e| err_geometry("fillet", e))?;
        let mut edges: Vec<usize> = edge_indices.iter().map(|&i| i as usize).collect();
        if follow_tangent.unwrap_or(false) && !edges.is_empty() {
            let chain = blend::tangent_chain(&copy, Some(&order), &edges, &[], 0.05)
                .map_err(|e| err_geometry("fillet", e))?;
            edges = chain.members;
        }
        blend::blend_ordered(
            &copy,
            &order,
            Blend::Round,
            &edges,
            &[radius],
            &[],
            Corners::Filled,
            BlendOptions::default(),
        )
        .map_err(|e| err_geometry("fillet", e))?;
        Ok(Self::with_meta(copy, self.name.clone(), self.color))
    }

    /// For each edge: 1 when its two faces meet tangentially all along it (within `angle_rad`,
    /// the kernel's exact test), 0 when they meet at an angle or the edge has one face, 2 when
    /// the kernel leaves it undecided.
    #[wasm_bindgen(js_name = "edgesSmooth")]
    pub fn edges_smooth(
        &self,
        edge_indices: &[u32],
        angle_rad: Option<f64>,
    ) -> Result<js_sys::Uint8Array, JsError> {
        let ang = angle_rad.unwrap_or(0.05);
        check_non_negative("edgesSmooth", "angleRad", ang)?;
        let (_record, order) = self
            .body
            .to_record()
            .map_err(|e| err_geometry("edgesSmooth", e))?;
        let edges: Vec<usize> = edge_indices.iter().map(|&i| i as usize).collect();
        let smooth = solidcore_ops::tangent::edges_smooth_ordered(&self.body, &order, &edges, ang)
            .map_err(|e| err_geometry("edgesSmooth", e))?;
        let out: Vec<u8> = smooth
            .into_iter()
            .map(|s| match s {
                Some(true) => 1,
                Some(false) => 0,
                None => 2,
            })
            .collect();
        Ok(js_sys::Uint8Array::from(out.as_slice()))
    }

    #[wasm_bindgen(js_name = "tangentChain")]
    pub fn tangent_chain(
        &self,
        edge_indices: &[u32],
        angle_rad: Option<f64>,
    ) -> Result<js_sys::Uint32Array, JsError> {
        let ang = angle_rad.unwrap_or(0.05);
        check_non_negative("tangentChain", "angleRad", ang)?;
        let (_record, order) = self
            .body
            .to_record()
            .map_err(|e| err_geometry("tangentChain", e))?;
        let edges: Vec<usize> = edge_indices.iter().map(|&i| i as usize).collect();
        let chain = blend::tangent_chain(&self.body, Some(&order), &edges, &[], ang)
            .map_err(|e| err_geometry("tangentChain", e))?;
        let out: Vec<u32> = chain.members.into_iter().map(|i| i as u32).collect();
        Ok(js_sys::Uint32Array::from(out.as_slice()))
    }

    #[wasm_bindgen(js_name = "filletByPoints")]
    pub fn fillet_by_points(
        &self,
        points_json: &str,
        radius: f64,
        tolerance: f64,
    ) -> Result<WasmSolid, JsError> {
        check_positive("filletByPoints", "radius", radius)?;
        check_positive("filletByPoints", "tolerance", tolerance)?;
        let pts: Vec<[f64; 3]> =
            serde_json::from_str(points_json).map_err(|e| err_validation("filletByPoints", e))?;
        if pts.is_empty() {
            return Err(err_validation(
                "filletByPoints",
                "points cannot be empty",
            ));
        }
        let copy = self.cloned_body("filletByPoints")?;
        let picked = pick::edges(&copy, &pts, tolerance)
            .map_err(|e| err_geometry("filletByPoints", e))?
            .map_err(|m| err_geometry("filletByPoints", format!("edge pick failed: {m:?}")))?;
        blend::blend(&copy, Blend::Round, &picked, &[radius], &[], Corners::Filled)
            .map_err(|e| err_geometry("filletByPoints", e))?;
        Ok(Self::with_meta(copy, self.name.clone(), self.color))
    }

    #[wasm_bindgen(js_name = "chamferEdges")]
    pub fn chamfer_edges(
        &self,
        edge_indices: &[u32],
        distance: f64,
        follow_tangent: Option<bool>,
    ) -> Result<WasmSolid, JsError> {
        check_positive("chamfer", "distance", distance)?;
        if edge_indices.is_empty() {
            return Err(err_validation("chamfer", "edge_indices cannot be empty"));
        }
        let copy = self.cloned_body("chamfer")?;
        let (_record, order) = copy.to_record().map_err(|e| err_geometry("chamfer", e))?;
        let mut edges: Vec<usize> = edge_indices.iter().map(|&i| i as usize).collect();
        if follow_tangent.unwrap_or(false) && !edges.is_empty() {
            let chain = blend::tangent_chain(&copy, Some(&order), &edges, &[], 0.05)
                .map_err(|e| err_geometry("chamfer", e))?;
            edges = chain.members;
        }
        blend::blend_ordered(
            &copy,
            &order,
            Blend::Chamfer,
            &edges,
            &[distance],
            &[],
            Corners::Filled,
            BlendOptions::default(),
        )
        .map_err(|e| err_geometry("chamfer", e))?;
        Ok(Self::with_meta(copy, self.name.clone(), self.color))
    }

    /// Asymmetric chamfer along canonical `edge_indices`:
    /// - `mode == "distance"`: two distances `(distance, second)`
    /// - `mode == "angle"`: `distance` along the reference face, `second` angle in radians
    /// `along_faces`: optional canonical face indices matching each edge (or empty to use first adjacent face).
    #[wasm_bindgen(js_name = "chamferAsymmetric")]
    pub fn chamfer_asymmetric(
        &self,
        edge_indices: &[u32],
        along_faces: &[u32],
        distance: f64,
        second: f64,
        mode: &str,
    ) -> Result<WasmSolid, JsError> {
        check_positive("chamferAsymmetric", "distance", distance)?;
        check_positive("chamferAsymmetric", "second", second)?;
        if edge_indices.is_empty() {
            return Err(err_validation(
                "chamferAsymmetric",
                "edge_indices cannot be empty",
            ));
        }
        let sec = match mode {
            "angle" => {
                if second >= std::f64::consts::FRAC_PI_2 {
                    return Err(err_validation(
                        "chamferAsymmetric",
                        "angle must be between 0 and 90 degrees",
                    ));
                }
                ChamferSecond::Angle(second)
            }
            "distance" => ChamferSecond::Distance(second),
            other => {
                return Err(err_validation(
                    "chamferAsymmetric",
                    format!("unknown chamfer mode '{other}' (use 'distance' or 'angle')"),
                ));
            }
        };
        let copy = self.cloned_body("chamferAsymmetric")?;
        let (_record, order) = copy
            .to_record()
            .map_err(|e| err_geometry("chamferAsymmetric", e))?;
        let edges: Vec<usize> = edge_indices.iter().map(|&i| i as usize).collect();
        let along: Vec<usize> = if along_faces.len() == edges.len() {
            along_faces.iter().map(|&i| i as usize).collect()
        } else {
            let adj = copy
                .adjacency(&order)
                .map_err(|e| err_geometry("chamferAsymmetric", e))?;
            let mut resolved = Vec::with_capacity(edges.len());
            for &e in &edges {
                let face = adj
                    .edge_faces
                    .get(e)
                    .and_then(|fs| fs.first().copied())
                    .ok_or_else(|| {
                        err_geometry(
                            "chamferAsymmetric",
                            format!("edge {e} has no adjacent faces"),
                        )
                    })?;
                resolved.push(face);
            }
            resolved
        };
        blend::chamfer_sides_ordered(&copy, &order, &edges, &along, distance, sec)
            .map_err(|e| err_geometry("chamferAsymmetric", e))?;
        Ok(Self::with_meta(copy, self.name.clone(), self.color))
    }

    /// Splits this solid with an infinite plane defined by `(origin, normal)`.
    /// Returns `[behind, inFront]` (i.e. `[-normal side, +normal side]`).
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
        check_vec3_finite("split", "origin", [ox, oy, oz])?;
        check_non_zero_vec3("split", "normal", [nx, ny, nz])?;
        let len = (nx * nx + ny * ny + nz * nz).sqrt();
        let n = [nx / len, ny / len, nz / len];
        let helper = if n[2].abs() < 0.9 {
            [0.0, 0.0, 1.0]
        } else {
            [1.0, 0.0, 0.0]
        };
        // u = normalize(helper x n), v = n x u  => u x v = n
        let ux = helper[1] * n[2] - helper[2] * n[1];
        let uy = helper[2] * n[0] - helper[0] * n[2];
        let uz = helper[0] * n[1] - helper[1] * n[0];
        let ulen = (ux * ux + uy * uy + uz * uz).sqrt();
        let u = [ux / ulen, uy / ulen, uz / ulen];
        let v = [
            n[1] * u[2] - n[2] * u[1],
            n[2] * u[0] - n[0] * u[2],
            n[0] * u[1] - n[1] * u[0],
        ];
        let (lo, hi) = self.body.bounds().map_err(|e| err_geometry("split", e))?;
        let mut min_d = f64::INFINITY;
        let mut max_d = f64::NEG_INFINITY;
        for &x in &[lo[0], hi[0]] {
            for &y in &[lo[1], hi[1]] {
                for &z in &[lo[2], hi[2]] {
                    let d = (x - ox) * n[0] + (y - oy) * n[1] + (z - oz) * n[2];
                    if d < min_d {
                        min_d = d;
                    }
                    if d > max_d {
                        max_d = d;
                    }
                }
            }
        }
        if min_d >= -1e-7 || max_d <= 1e-7 {
            return Err(err_geometry(
                "split",
                "split plane does not intersect the solid",
            ));
        }

        let extent = body_diagonal(&self.body) * 4.0 + 100.0;
        let tool = split::Tool {
            surface: Surface::Plane {
                origin: [ox, oy, oz],
                u_axis: u,
                v_axis: v,
            },
            domain: [[-extent, extent], [-extent, extent]],
        };
        let (behind, in_front) = split::split_body(&self.body, &tool)
            .map_err(|e| err_geometry("split", e))?
            .ok_or_else(|| {
                err_geometry("split", "split plane did not cut the solid into two halves")
            })?;
        // Guard against non-convex solids whose AABB straddles the plane without the solid itself intersecting
        if let (Ok(m_orig), Ok(m_b), Ok(m_f)) = (
            self.body.mass_properties(1e-3),
            behind.mass_properties(1e-3),
            in_front.mass_properties(1e-3),
        ) {
            if m_b.volume <= 1e-9
                || m_f.volume <= 1e-9
                || (m_b.volume + m_f.volume) > m_orig.volume * 1.01
            {
                return Err(err_geometry(
                    "split",
                    "split plane did not cut the solid into two halves",
                ));
            }
        }
        Ok(vec![
            Self::with_meta(behind, self.name.clone(), self.color),
            Self::with_meta(in_front, self.name.clone(), self.color),
        ])
    }

    #[wasm_bindgen(js_name = "chamferByPoints")]
    pub fn chamfer_by_points(
        &self,
        points_json: &str,
        distance: f64,
        tolerance: f64,
    ) -> Result<WasmSolid, JsError> {
        check_positive("chamferByPoints", "distance", distance)?;
        check_positive("chamferByPoints", "tolerance", tolerance)?;
        let pts: Vec<[f64; 3]> =
            serde_json::from_str(points_json).map_err(|e| err_validation("chamferByPoints", e))?;
        if pts.is_empty() {
            return Err(err_validation(
                "chamferByPoints",
                "points cannot be empty",
            ));
        }
        let copy = self.cloned_body("chamferByPoints")?;
        let picked = pick::edges(&copy, &pts, tolerance)
            .map_err(|e| err_geometry("chamferByPoints", e))?
            .map_err(|m| err_geometry("chamferByPoints", format!("edge pick failed: {m:?}")))?;
        blend::blend(
            &copy,
            Blend::Chamfer,
            &picked,
            &[distance],
            &[],
            Corners::Filled,
        )
        .map_err(|e| err_geometry("chamferByPoints", e))?;
        Ok(Self::with_meta(copy, self.name.clone(), self.color))
    }

    #[wasm_bindgen(js_name = "shellFaces")]
    pub fn shell_faces(&self, open_face_indices: &[u32], thickness: f64) -> Result<WasmSolid, JsError> {
        check_finite("shell", "thickness", thickness)?;
        if thickness.abs() <= 1e-9 {
            return Err(err_validation("shell", "thickness must be non-zero"));
        }
        let copy = self.cloned_body("shell")?;
        let (_record, order) = copy.to_record().map_err(|e| err_geometry("shell", e))?;
        let open: Vec<usize> = open_face_indices.iter().map(|&i| i as usize).collect();
        offset::shell(&copy, &order, &open, thickness).map_err(|e| err_geometry("shell", e))?;
        Ok(Self::with_meta(copy, self.name.clone(), self.color))
    }

    #[wasm_bindgen(js_name = "offsetFaces")]
    pub fn offset_faces(&self, face_indices: &[u32], distance: f64) -> Result<WasmSolid, JsError> {
        check_finite("offsetFaces", "distance", distance)?;
        if face_indices.is_empty() {
            return Err(err_validation(
                "offsetFaces",
                "face_indices cannot be empty",
            ));
        }
        let copy = self.cloned_body("offsetFaces")?;
        let (_record, order) = copy
            .to_record()
            .map_err(|e| err_geometry("offsetFaces", e))?;
        let faces: Vec<usize> = face_indices.iter().map(|&i| i as usize).collect();
        offset::offset_faces(&copy, &order, &faces, distance)
            .map_err(|e| err_geometry("offsetFaces", e))?;
        Ok(Self::with_meta(copy, self.name.clone(), self.color))
    }

    #[wasm_bindgen(js_name = "offsetSolid")]
    pub fn offset_solid(&self, distance: f64, round: bool) -> Result<WasmSolid, JsError> {
        check_finite("offsetSolid", "distance", distance)?;
        if distance.abs() <= 1e-9 {
            return Err(err_validation("offsetSolid", "distance must be non-zero"));
        }
        let copy = self.cloned_body("offsetSolid")?;
        offset::offset_solid(&copy, distance, round)
            .map_err(|e| err_geometry("offsetSolid", e))?;
        Ok(Self::with_meta(copy, self.name.clone(), self.color))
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
        if face_indices.is_empty() {
            return Err(err_validation("draft", "face_indices cannot be empty"));
        }
        check_vec3_finite(
            "draft",
            "neutralOrigin",
            [neutral_origin_x, neutral_origin_y, neutral_origin_z],
        )?;
        check_non_zero_vec3(
            "draft",
            "neutralNormal",
            [neutral_normal_x, neutral_normal_y, neutral_normal_z],
        )?;
        check_non_zero_vec3("draft", "pull", [pull_x, pull_y, pull_z])?;
        check_finite("draft", "angle", angle_rad)?;
        let copy = self.cloned_body("draft")?;
        let (_record, order) = copy.to_record().map_err(|e| err_geometry("draft", e))?;
        let faces: Vec<usize> = face_indices.iter().map(|&i| i as usize).collect();
        offset::draft(
            &copy,
            &order,
            &faces,
            [neutral_origin_x, neutral_origin_y, neutral_origin_z],
            [neutral_normal_x, neutral_normal_y, neutral_normal_z],
            [pull_x, pull_y, pull_z],
            angle_rad,
        )
        .map_err(|e| err_geometry("draft", e))?;
        Ok(Self::with_meta(copy, self.name.clone(), self.color))
    }

    // -------------------------------------------------------------------------
    // Transforms
    // -------------------------------------------------------------------------

    pub fn translate(&self, dx: f64, dy: f64, dz: f64) -> Result<WasmSolid, JsError> {
        check_vec3_finite("translate", "delta", [dx, dy, dz])?;
        let copy = self.cloned_body("translate")?;
        let m = affine::translation([dx, dy, dz]).map_err(|e| err_geometry("translate", e))?;
        copy.transform(&m).map_err(|e| err_geometry("translate", e))?;
        Ok(Self::with_meta(copy, self.name.clone(), self.color))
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
        check_vec3_finite("rotate", "origin", [ox, oy, oz])?;
        check_non_zero_vec3("rotate", "axis", [ax, ay, az])?;
        check_finite("rotate", "angle", angle_rad)?;
        let copy = self.cloned_body("rotate")?;
        let m = affine::rotation([ox, oy, oz], [ax, ay, az], angle_rad)
            .map_err(|e| err_geometry("rotate", e))?;
        copy.transform(&m).map_err(|e| err_geometry("rotate", e))?;
        Ok(Self::with_meta(copy, self.name.clone(), self.color))
    }

    pub fn scale(&self, cx: f64, cy: f64, cz: f64, factor: f64) -> Result<WasmSolid, JsError> {
        check_vec3_finite("scale", "center", [cx, cy, cz])?;
        check_positive("scale", "factor", factor)?;
        let copy = self.cloned_body("scale")?;
        let m = affine::scaling([cx, cy, cz], factor).map_err(|e| err_geometry("scale", e))?;
        copy.transform(&m).map_err(|e| err_geometry("scale", e))?;
        Ok(Self::with_meta(copy, self.name.clone(), self.color))
    }

    #[wasm_bindgen(js_name = "scaleXYZ")]
    pub fn scale_xyz(&self, sx: f64, sy: f64, sz: f64) -> Result<WasmSolid, JsError> {
        check_positive("scaleXYZ", "sx", sx)?;
        check_positive("scaleXYZ", "sy", sy)?;
        check_positive("scaleXYZ", "sz", sz)?;
        let copy = self.cloned_body("scaleXYZ")?;
        let m = [
            [sx, 0.0, 0.0, 0.0],
            [0.0, sy, 0.0, 0.0],
            [0.0, 0.0, sz, 0.0],
            [0.0, 0.0, 0.0, 1.0],
        ];
        copy.transform(&m).map_err(|e| err_geometry("scaleXYZ", e))?;
        Ok(Self::with_meta(copy, self.name.clone(), self.color))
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
        check_vec3_finite("mirror", "origin", [ox, oy, oz])?;
        check_non_zero_vec3("mirror", "normal", [nx, ny, nz])?;
        let copy = self.cloned_body("mirror")?;
        let m = affine::reflection([ox, oy, oz], [nx, ny, nz])
            .map_err(|e| err_geometry("mirror", e))?;
        copy.transform(&m).map_err(|e| err_geometry("mirror", e))?;
        Ok(Self::with_meta(copy, self.name.clone(), self.color))
    }

    // -------------------------------------------------------------------------
    // Measurement, Topology, Tessellation
    // -------------------------------------------------------------------------

    #[wasm_bindgen(js_name = "measureJson")]
    pub fn measure_json(&self) -> Result<String, JsError> {
        let info = extract_measure(&self.body).map_err(|e| err_geometry("measure", e))?;
        serde_json::to_string(&info).map_err(|e| err_io("measure", e))
    }

    #[wasm_bindgen(js_name = "topologyJson")]
    pub fn topology_json(&self) -> Result<String, JsError> {
        let (record, order) = self
            .body
            .to_record()
            .map_err(|e| err_geometry("topology", e))?;
        let info = extract_topology(&self.body, &record, &order)
            .map_err(|e| err_geometry("topology", e))?;
        serde_json::to_string(&info).map_err(|e| err_io("topology", e))
    }

    #[wasm_bindgen(js_name = "classifyPoint")]
    pub fn classify_point(&self, x: f64, y: f64, z: f64) -> Result<String, JsError> {
        use solidcore_ops::measure::PointClass;
        check_vec3_finite("classifyPoint", "point", [x, y, z])?;
        let cls = self
            .body
            .classify_point([x, y, z])
            .map_err(|e| err_geometry("classifyPoint", e))?;
        Ok(match cls {
            PointClass::Inside => "inside",
            PointClass::Outside => "outside",
            PointClass::OnBoundary => "on_boundary",
        }
        .to_string())
    }

    /// Runs `solidcore` geometry & topology validity checks (`"basic" | "geometry" | "all"`).
    #[wasm_bindgen(js_name = "checkJson")]
    pub fn check_json(&self, level: Option<String>) -> Result<String, JsError> {
        #[derive(Serialize)]
        #[serde(rename_all = "camelCase")]
        struct CheckInfo {
            valid: bool,
            failures: usize,
            failed_tests: Vec<u32>,
            text: String,
        }
        let lvl = match level.as_deref() {
            Some("basic") => CheckLevel::Basic,
            Some("all") => CheckLevel::All,
            Some("geometry") | None => CheckLevel::Geometry,
            Some(other) => {
                return Err(err_validation(
                    "check",
                    format!("unknown check level '{other}' (use basic, geometry, or all)"),
                ));
            }
        };
        let report = self.body.check(lvl).map_err(|e| err_geometry("check", e))?;
        let info = CheckInfo {
            valid: report.is_valid(),
            failures: report.failures,
            failed_tests: report.failed_tests(),
            text: report.text,
        };
        serde_json::to_string(&info).map_err(|e| err_io("check", e))
    }

    pub fn tessellate(&self, chord_tolerance: Option<f64>) -> Result<WasmMesh, JsError> {
        if let Some(tol) = chord_tolerance {
            check_positive("tessellate", "chordTolerance", tol)?;
        }
        let (record, _order) = self
            .body
            .to_record()
            .map_err(|e| err_geometry("tessellate", e))?;
        let diag = body_diagonal(&self.body);
        let mesh = tessellate_record(&record, diag, chord_tolerance)
            .map_err(|e| err_geometry("tessellate", e))?;

        let vertex_count = mesh.positions.len();
        let triangle_count = mesh.triangles.len();

        let mut positions = Vec::with_capacity(vertex_count * 3);
        for p in &mesh.positions {
            positions.push(p.x as f32);
            positions.push(p.y as f32);
            positions.push(p.z as f32);
        }

        let mut normals = Vec::with_capacity(mesh.normals.len() * 3);
        for n in &mesh.normals {
            normals.push(n.x as f32);
            normals.push(n.y as f32);
            normals.push(n.z as f32);
        }

        let mut indices = Vec::with_capacity(triangle_count * 3);
        for &[a, b, c] in &mesh.triangles {
            indices.push(a);
            indices.push(b);
            indices.push(c);
        }

        let polylines: Vec<Vec<[f32; 3]>> = mesh
            .edges
            .iter()
            .map(|poly| {
                poly.iter()
                    .map(|p| [p.x as f32, p.y as f32, p.z as f32])
                    .collect()
            })
            .collect();
        let edge_polylines_json =
            serde_json::to_string(&polylines).map_err(|e| err_io("tessellate", e))?;

        Ok(WasmMesh {
            positions,
            normals,
            indices,
            face_ids: mesh.tri_face,
            edge_polylines_json,
            triangle_count,
            vertex_count,
        })
    }

    // -------------------------------------------------------------------------
    // STEP, STL, and B-Rep Serialization
    // -------------------------------------------------------------------------

    #[wasm_bindgen(js_name = "exportStep")]
    pub fn export_step(&self, name: Option<String>) -> Result<String, JsError> {
        let (record, _order) = self
            .body
            .to_record()
            .map_err(|e| err_geometry("exportStep", e))?;
        let label = name.as_deref().unwrap_or(self.name.as_str());
        export_step_single(&record, label, self.color).map_err(|e| err_io("exportStep", e))
    }

    #[wasm_bindgen(js_name = "exportStlBinary")]
    pub fn export_stl_binary(&self, chord_tolerance: Option<f64>) -> Result<Vec<u8>, JsError> {
        if let Some(tol) = chord_tolerance {
            check_positive("exportStl", "chordTolerance", tol)?;
        }
        let (record, _order) = self
            .body
            .to_record()
            .map_err(|e| err_geometry("exportStl", e))?;
        let diag = body_diagonal(&self.body);
        let mesh = tessellate_record(&record, diag, chord_tolerance)
            .map_err(|e| err_geometry("exportStl", e))?;
        Ok(write_binary_stl(&mesh))
    }

    #[wasm_bindgen(js_name = "toBrepJson")]
    pub fn to_brep_json(&self) -> Result<String, JsError> {
        let (record, _order) = self
            .body
            .to_record()
            .map_err(|e| err_geometry("toBrepJson", e))?;
        serde_json::to_string(&record).map_err(|e| err_io("toBrepJson", e))
    }

    /// Computes an exact 2D orthographic hidden-line drawing (SVG + stats JSON)
    /// using `solidcore_ops::hlr`.
    #[wasm_bindgen(js_name = "projectSvgJson")]
    pub fn project_svg_json(
        &self,
        view_name: Option<String>,
        dir_json: Option<String>,
        up_json: Option<String>,
        show_hidden: Option<bool>,
    ) -> Result<String, JsError> {
        let (record, _order) = self
            .body
            .to_record()
            .map_err(|e| err_geometry("projectSvg", e))?;
        let custom_dir: Option<[f64; 3]> = match dir_json.as_deref() {
            Some(s) if !s.trim().is_empty() => {
                let d: [f64; 3] =
                    serde_json::from_str(s).map_err(|e| err_validation("projectSvg", e))?;
                check_non_zero_vec3("projectSvg", "direction", d)?;
                Some(d)
            }
            _ => None,
        };
        let custom_up: Option<[f64; 3]> = match up_json.as_deref() {
            Some(s) if !s.trim().is_empty() => {
                let u: [f64; 3] =
                    serde_json::from_str(s).map_err(|e| err_validation("projectSvg", e))?;
                check_non_zero_vec3("projectSvg", "up", u)?;
                Some(u)
            }
            _ => None,
        };
        let proj = project_record_svg(
            &record,
            view_name.as_deref(),
            custom_dir,
            custom_up,
            show_hidden.unwrap_or(true),
        )
        .map_err(|e| err_geometry("projectSvg", e))?;
        serde_json::to_string(&proj).map_err(|e| err_io("projectSvg", e))
    }

    #[wasm_bindgen(js_name = "fromBrepJson")]
    pub fn from_brep_json(json: &str) -> Result<WasmSolid, JsError> {
        let record: Brep =
            serde_json::from_str(json).map_err(|e| err_validation("fromBrepJson", e))?;
        record
            .validate()
            .map_err(|e| err_validation("fromBrepJson", e))?;
        let (body, _order) =
            Body::from_record(&record, false).map_err(|e| err_geometry("fromBrepJson", e))?;
        Ok(Self::new(body))
    }
}

/// Multi-body AP242 STEP exporter taking serialized B-Rep JSON entries:
/// `[{ name, brepJson, color?: [r, g, b] }]`.
#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct StepAssemblyEntry {
    #[serde(default)]
    name: String,
    brep_json: String,
    #[serde(default)]
    color: Option<[u8; 3]>,
}

#[wasm_bindgen(js_name = "exportStepAssembly")]
pub fn export_step_assembly(
    entries_json: &str,
    file_name: Option<String>,
) -> Result<String, JsError> {
    let entries: Vec<StepAssemblyEntry> =
        serde_json::from_str(entries_json).map_err(|e| err_validation("exportStepAssembly", e))?;
    let mut parsed: Vec<(String, Brep, Option<[u8; 3]>)> = Vec::with_capacity(entries.len());
    for e in entries {
        let brep: Brep = serde_json::from_str(&e.brep_json)
            .map_err(|err| err_validation("exportStepAssembly", err))?;
        parsed.push((e.name, brep, e.color));
    }
    let refs: Vec<(&str, &Brep, Option<[u8; 3]>)> = parsed
        .iter()
        .map(|(n, b, c)| (n.as_str(), b, *c))
        .collect();
    export_step_multi(&refs, file_name.as_deref().unwrap_or("assembly.step"))
        .map_err(|e| err_io("exportStepAssembly", e))
}

/// Imports a STEP file into an array of `WasmSolid` objects (preserving names).
#[wasm_bindgen(js_name = "importStep")]
pub fn import_step(step_text: &str) -> Result<Vec<WasmSolid>, JsError> {
    if step_text.trim().is_empty() {
        return Err(err_validation("importStep", "STEP text cannot be empty"));
    }
    let imported = import_step_text(step_text).map_err(|e| err_io("importStep", e))?;
    Ok(imported
        .into_iter()
        .map(|(name, body)| WasmSolid::with_meta(body, name, None))
        .collect())
}

/// Exact 2D planar boolean (`"union" | "subtract" | "intersect"`) between two profiles,
/// returning an extruded `WasmSolid` along the first profile's plane normal.
#[wasm_bindgen(js_name = "extrudeProfileBoolean")]
pub fn extrude_profile_boolean(
    profile_a_json: &str,
    profile_b_json: &str,
    op: &str,
    distance: f64,
) -> Result<WasmSolid, JsError> {
    check_finite("extrudeProfileBoolean", "distance", distance)?;
    if distance.abs() <= 1e-12 {
        return Err(err_validation(
            "extrudeProfileBoolean",
            "distance must be non-zero",
        ));
    }
    let spec_a: ProfileSpec = serde_json::from_str(profile_a_json)
        .map_err(|e| err_validation("extrudeProfileBoolean", e))?;
    let spec_b: ProfileSpec = serde_json::from_str(profile_b_json)
        .map_err(|e| err_validation("extrudeProfileBoolean", e))?;
    let (plane, reg_a) =
        profile_to_region(&spec_a).map_err(|e| err_validation("extrudeProfileBoolean", e))?;
    let (_plane_b, reg_b) =
        profile_to_region(&spec_b).map_err(|e| err_validation("extrudeProfileBoolean", e))?;
    let bool_op = match op {
        "union" => BooleanOp::Union,
        "subtract" => BooleanOp::Subtract,
        "intersect" => BooleanOp::Intersect,
        other => {
            return Err(err_validation(
                "extrudeProfileBoolean",
                format!("unknown 2D boolean op '{other}' (use union, subtract, or intersect)"),
            ));
        }
    };
    let merged = prism::planar_regions_boolean(&[reg_a], &[reg_b], bool_op, 1e-6)
        .map_err(|e| err_geometry("extrudeProfileBoolean", e))?;
    if merged.is_empty() {
        return Err(err_geometry(
            "extrudeProfileBoolean",
            "2D boolean produced an empty region",
        ));
    }
    let (start, end) = if distance >= 0.0 {
        (0.0, distance)
    } else {
        (distance, 0.0)
    };
    let body = prism::extrude_planar_regions(&plane, &merged, start, end)
        .map_err(|e| err_geometry("extrudeProfileBoolean", e))?;
    Ok(WasmSolid::new(body))
}

/// Computes an exact 2D planar boolean (`"union" | "subtract" | "intersect"`) between two
/// `ProfileSpec` objects and returns the resulting `ProfileSpec[]` JSON (`segments` loops).
#[wasm_bindgen(js_name = "booleanProfilesJson")]
pub fn boolean_profiles_json(
    profile_a_json: &str,
    profile_b_json: &str,
    op: &str,
) -> Result<String, JsError> {
    use solidcore_record::Seg2;

    #[derive(Serialize)]
    #[serde(tag = "kind", rename_all = "camelCase")]
    enum OutSeg {
        Line { a: [f64; 2], b: [f64; 2] },
        Arc { center: [f64; 2], radius: f64, start: f64, sweep: f64 },
        Cubic { p0: [f64; 2], p1: [f64; 2], p2: [f64; 2], p3: [f64; 2] },
    }
    #[derive(Serialize)]
    #[serde(tag = "kind", rename_all = "camelCase")]
    enum OutLoop {
        Segments { segments: Vec<OutSeg> },
    }
    #[derive(Serialize)]
    struct OutProfile {
        outer: OutLoop,
        holes: Vec<OutLoop>,
    }

    let convert_seg = |s: &Seg2| -> Result<OutSeg, JsError> {
        match *s {
            Seg2::Line { a, b } => Ok(OutSeg::Line {
                a: [a.x, a.y],
                b: [b.x, b.y],
            }),
            Seg2::Arc {
                center,
                radius,
                start,
                sweep,
            } => Ok(OutSeg::Arc {
                center: [center.x, center.y],
                radius,
                start,
                sweep,
            }),
            Seg2::Cubic { p0, p1, p2, p3 } => Ok(OutSeg::Cubic {
                p0: [p0.x, p0.y],
                p1: [p1.x, p1.y],
                p2: [p2.x, p2.y],
                p3: [p3.x, p3.y],
            }),
            _ => Err(err_geometry(
                "boolean2d",
                "unsupported segment kind in 2D boolean output",
            )),
        }
    };

    let spec_a: ProfileSpec =
        serde_json::from_str(profile_a_json).map_err(|e| err_validation("boolean2d", e))?;
    let spec_b: ProfileSpec =
        serde_json::from_str(profile_b_json).map_err(|e| err_validation("boolean2d", e))?;
    let (_plane, reg_a) =
        profile_to_region(&spec_a).map_err(|e| err_validation("boolean2d", e))?;
    let (_plane_b, reg_b) =
        profile_to_region(&spec_b).map_err(|e| err_validation("boolean2d", e))?;
    let bool_op = match op {
        "union" => BooleanOp::Union,
        "subtract" => BooleanOp::Subtract,
        "intersect" => BooleanOp::Intersect,
        other => {
            return Err(err_validation(
                "boolean2d",
                format!("unknown 2D boolean op '{other}' (use union, subtract, or intersect)"),
            ));
        }
    };
    let regions = prism::planar_regions_boolean(&[reg_a], &[reg_b], bool_op, 1e-6)
        .map_err(|e| err_geometry("boolean2d", e))?;
    let mut out = Vec::with_capacity(regions.len());
    for reg in &regions {
        let outer_segs = reg
            .outer
            .segs
            .iter()
            .map(convert_seg)
            .collect::<Result<Vec<_>, _>>()?;
        let mut holes = Vec::with_capacity(reg.holes.len());
        for h in &reg.holes {
            let h_segs = h
                .segs
                .iter()
                .map(convert_seg)
                .collect::<Result<Vec<_>, _>>()?;
            holes.push(OutLoop::Segments { segments: h_segs });
        }
        out.push(OutProfile {
            outer: OutLoop::Segments {
                segments: outer_segs,
            },
            holes,
        });
    }
    serde_json::to_string(&out).map_err(|e| err_io("boolean2d", e))
}
