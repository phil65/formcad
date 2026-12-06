mod export;
mod hlr_svg;
mod profile;
mod topology;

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

fn js_err(msg: impl std::fmt::Display) -> JsError {
    JsError::new(&msg.to_string())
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

/// An exact B-Rep solid backed by SolidCraft's `solidcore` kernel.
///
/// Every modeling operation returns a new `WasmSolid` without mutating `self`.
#[wasm_bindgen]
pub struct WasmSolid {
    body: Body,
    name: String,
    color: Option<[u8; 3]>,
}

impl WasmSolid {
    fn new(body: Body) -> Self {
        Self {
            body,
            name: String::new(),
            color: None,
        }
    }

    fn with_meta(body: Body, name: String, color: Option<[u8; 3]>) -> Self {
        Self { body, name, color }
    }

    fn cloned_body(&self) -> Result<Body, JsError> {
        self.body.copy().map_err(js_err)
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
        let body = make_box([ox, oy, oz], [dx, dy, dz]).map_err(js_err)?;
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
        let body = make_cylinder([ox, oy, oz], radius, height).map_err(js_err)?;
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
        let body = make_cone([ox, oy, oz], base_radius, top_radius, height).map_err(js_err)?;
        Ok(Self::new(body))
    }

    #[wasm_bindgen(js_name = "makeSphere")]
    pub fn make_sphere(cx: f64, cy: f64, cz: f64, radius: f64) -> Result<WasmSolid, JsError> {
        let body = make_sphere([cx, cy, cz], radius).map_err(js_err)?;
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
        let body = make_torus([cx, cy, cz], major_radius, minor_radius).map_err(js_err)?;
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
        let spec: ProfileSpec = serde_json::from_str(profile_json).map_err(js_err)?;
        let opts: ExtrudeOptions = match options_json.as_deref() {
            Some(s) if !s.trim().is_empty() => serde_json::from_str(s).map_err(js_err)?,
            _ => ExtrudeOptions {
                start: None,
                end: None,
                symmetric: false,
                draft_rad: 0.0,
            },
        };

        if opts.draft_rad.abs() > 1e-9 {
            let (plane, curves) = profile_to_sweep_curves(&spec).map_err(js_err)?;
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
            .map_err(js_err)?;
            return Ok(Self::new(body));
        }

        let (plane, region) = profile_to_region(&spec).map_err(js_err)?;
        let (start, end) = match (opts.start, opts.end) {
            (Some(s), Some(e)) => (s, e),
            _ if opts.symmetric => (-distance * 0.5, distance * 0.5),
            _ if distance >= 0.0 => (0.0, distance),
            _ => (distance, 0.0),
        };
        let body = prism::extrude_planar_regions(&plane, &[region], start, end).map_err(js_err)?;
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
        let spec: ProfileSpec = serde_json::from_str(profile_json).map_err(js_err)?;
        let (_plane, curves) = profile_to_sweep_curves(&spec).map_err(js_err)?;
        let body =
            sweep::revolve(&curves, [ox, oy, oz], [ax, ay, az], angle_rad, true).map_err(js_err)?;
        Ok(Self::new(body))
    }

    #[wasm_bindgen(js_name = "sweepProfile")]
    pub fn sweep_profile(
        profile_json: &str,
        path_json: &str,
        options_json: Option<String>,
    ) -> Result<WasmSolid, JsError> {
        let spec: ProfileSpec = serde_json::from_str(profile_json).map_err(js_err)?;
        let path_specs: Vec<Curve3Spec> = serde_json::from_str(path_json).map_err(js_err)?;
        let opts: SweepOptions = match options_json.as_deref() {
            Some(s) if !s.trim().is_empty() => serde_json::from_str(s).map_err(js_err)?,
            _ => SweepOptions {
                frame: None,
                up: None,
            },
        };
        let (_plane, profile_curves) = profile_to_sweep_curves(&spec).map_err(js_err)?;
        let path_curves: Vec<_> = path_specs.iter().map(Curve3Spec::to_sweep_curve).collect();
        let frame = match opts.frame.as_deref() {
            Some("translate") => SweepFrame::Translate,
            Some("upright") => SweepFrame::Upright(opts.up.unwrap_or([0.0, 0.0, 1.0])),
            _ => SweepFrame::Follow,
        };
        let (body, _placed, _route) =
            sweep::sweep_placed(&profile_curves, &path_curves, frame, true).map_err(js_err)?;
        Ok(Self::new(body))
    }

    #[wasm_bindgen(js_name = "loftProfiles")]
    pub fn loft_profiles(sections_json: &str, degree: u32) -> Result<WasmSolid, JsError> {
        let specs: Vec<ProfileSpec> = serde_json::from_str(sections_json).map_err(js_err)?;
        let mut sections = Vec::with_capacity(specs.len());
        for s in &specs {
            let (_plane, curves) = profile_to_sweep_curves(s).map_err(js_err)?;
            sections.push(curves);
        }
        let body = sweep::loft(&sections, degree.clamp(1, 3), true).map_err(js_err)?;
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
        let spec: ProfileSpec = serde_json::from_str(profile_json).map_err(js_err)?;
        let (_plane, curves) = profile_to_sweep_curves(&spec).map_err(js_err)?;
        let tol = tolerance.unwrap_or(1e-3).clamp(1e-6, 1e3);
        let body =
            sweep::screw_sweep(&curves, [ox, oy, oz], [ax, ay, az], pitch, turns, None, tol)
                .map_err(js_err)?;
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
            self.cloned_body()?,
            name.to_string(),
            self.color,
        ))
    }

    #[wasm_bindgen(js_name = "withColor")]
    pub fn with_color(&self, r: u8, g: u8, b: u8) -> Result<WasmSolid, JsError> {
        Ok(Self::with_meta(
            self.cloned_body()?,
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
            self.cloned_body()?,
            self.name.clone(),
            self.color,
        ))
    }

    // -------------------------------------------------------------------------
    // Booleans
    // -------------------------------------------------------------------------

    pub fn union(&self, other: &WasmSolid) -> Result<WasmSolid, JsError> {
        let a = self.cloned_body()?;
        let b = other.cloned_body()?;
        let out = boolean::boolean(a, b, BooleanOp::Union)
            .map_err(js_err)?
            .ok_or_else(|| js_err("union produced an empty solid"))?;
        Ok(Self::with_meta(out, self.name.clone(), self.color))
    }

    pub fn subtract(&self, other: &WasmSolid) -> Result<WasmSolid, JsError> {
        let a = self.cloned_body()?;
        let b = other.cloned_body()?;
        let out = boolean::boolean(a, b, BooleanOp::Subtract)
            .map_err(js_err)?
            .ok_or_else(|| js_err("subtract produced an empty solid"))?;
        Ok(Self::with_meta(out, self.name.clone(), self.color))
    }

    pub fn intersect(&self, other: &WasmSolid) -> Result<WasmSolid, JsError> {
        let a = self.cloned_body()?;
        let b = other.cloned_body()?;
        let out = boolean::boolean(a, b, BooleanOp::Intersect)
            .map_err(js_err)?
            .ok_or_else(|| js_err("intersect produced an empty solid"))?;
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
        let copy = self.cloned_body()?;
        let (_record, order) = copy.to_record().map_err(js_err)?;
        let mut edges: Vec<usize> = edge_indices.iter().map(|&i| i as usize).collect();
        if follow_tangent.unwrap_or(false) && !edges.is_empty() {
            let chain = blend::tangent_chain(&copy, Some(&order), &edges, &[], 0.05)
                .map_err(js_err)?;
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
        .map_err(js_err)?;
        Ok(Self::with_meta(copy, self.name.clone(), self.color))
    }

    #[wasm_bindgen(js_name = "tangentChain")]
    pub fn tangent_chain(
        &self,
        edge_indices: &[u32],
        angle_rad: Option<f64>,
    ) -> Result<js_sys::Uint32Array, JsError> {
        let (_record, order) = self.body.to_record().map_err(js_err)?;
        let edges: Vec<usize> = edge_indices.iter().map(|&i| i as usize).collect();
        let chain = blend::tangent_chain(
            &self.body,
            Some(&order),
            &edges,
            &[],
            angle_rad.unwrap_or(0.05),
        )
        .map_err(js_err)?;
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
        let pts: Vec<[f64; 3]> = serde_json::from_str(points_json).map_err(js_err)?;
        let copy = self.cloned_body()?;
        let picked = pick::edges(&copy, &pts, tolerance)
            .map_err(js_err)?
            .map_err(|m| js_err(format!("edge pick failed: {m:?}")))?;
        blend::blend(&copy, Blend::Round, &picked, &[radius], &[], Corners::Filled)
            .map_err(js_err)?;
        Ok(Self::with_meta(copy, self.name.clone(), self.color))
    }

    #[wasm_bindgen(js_name = "chamferEdges")]
    pub fn chamfer_edges(
        &self,
        edge_indices: &[u32],
        distance: f64,
        follow_tangent: Option<bool>,
    ) -> Result<WasmSolid, JsError> {
        let copy = self.cloned_body()?;
        let (_record, order) = copy.to_record().map_err(js_err)?;
        let mut edges: Vec<usize> = edge_indices.iter().map(|&i| i as usize).collect();
        if follow_tangent.unwrap_or(false) && !edges.is_empty() {
            let chain = blend::tangent_chain(&copy, Some(&order), &edges, &[], 0.05)
                .map_err(js_err)?;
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
        .map_err(js_err)?;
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
        let copy = self.cloned_body()?;
        let (_record, order) = copy.to_record().map_err(js_err)?;
        let edges: Vec<usize> = edge_indices.iter().map(|&i| i as usize).collect();
        let along: Vec<usize> = if along_faces.len() == edges.len() {
            along_faces.iter().map(|&i| i as usize).collect()
        } else {
            let adj = copy.adjacency(&order).map_err(js_err)?;
            let mut resolved = Vec::with_capacity(edges.len());
            for &e in &edges {
                let face = adj
                    .edge_faces
                    .get(e)
                    .and_then(|fs| fs.first().copied())
                    .ok_or_else(|| js_err(format!("edge {e} has no adjacent faces")))?;
                resolved.push(face);
            }
            resolved
        };
        let sec = match mode {
            "angle" => ChamferSecond::Angle(second),
            "distance" => ChamferSecond::Distance(second),
            other => {
                return Err(js_err(format!(
                    "unknown chamfer mode '{other}' (use 'distance' or 'angle')"
                )));
            }
        };
        blend::chamfer_sides_ordered(&copy, &order, &edges, &along, distance, sec)
            .map_err(js_err)?;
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
        let len = (nx * nx + ny * ny + nz * nz).sqrt();
        if !len.is_finite() || len <= 1e-12 {
            return Err(js_err("split plane normal must be non-zero"));
        }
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
            .map_err(js_err)?
            .ok_or_else(|| js_err("split plane did not cut the solid into two halves"))?;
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
        let pts: Vec<[f64; 3]> = serde_json::from_str(points_json).map_err(js_err)?;
        let copy = self.cloned_body()?;
        let picked = pick::edges(&copy, &pts, tolerance)
            .map_err(js_err)?
            .map_err(|m| js_err(format!("edge pick failed: {m:?}")))?;
        blend::blend(
            &copy,
            Blend::Chamfer,
            &picked,
            &[distance],
            &[],
            Corners::Filled,
        )
        .map_err(js_err)?;
        Ok(Self::with_meta(copy, self.name.clone(), self.color))
    }

    #[wasm_bindgen(js_name = "shellFaces")]
    pub fn shell_faces(&self, open_face_indices: &[u32], thickness: f64) -> Result<WasmSolid, JsError> {
        let copy = self.cloned_body()?;
        let (_record, order) = copy.to_record().map_err(js_err)?;
        let open: Vec<usize> = open_face_indices.iter().map(|&i| i as usize).collect();
        offset::shell(&copy, &order, &open, thickness).map_err(js_err)?;
        Ok(Self::with_meta(copy, self.name.clone(), self.color))
    }

    #[wasm_bindgen(js_name = "offsetFaces")]
    pub fn offset_faces(&self, face_indices: &[u32], distance: f64) -> Result<WasmSolid, JsError> {
        let copy = self.cloned_body()?;
        let (_record, order) = copy.to_record().map_err(js_err)?;
        let faces: Vec<usize> = face_indices.iter().map(|&i| i as usize).collect();
        offset::offset_faces(&copy, &order, &faces, distance).map_err(js_err)?;
        Ok(Self::with_meta(copy, self.name.clone(), self.color))
    }

    #[wasm_bindgen(js_name = "offsetSolid")]
    pub fn offset_solid(&self, distance: f64, round: bool) -> Result<WasmSolid, JsError> {
        let copy = self.cloned_body()?;
        offset::offset_solid(&copy, distance, round).map_err(js_err)?;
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
        let copy = self.cloned_body()?;
        let (_record, order) = copy.to_record().map_err(js_err)?;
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
        .map_err(js_err)?;
        Ok(Self::with_meta(copy, self.name.clone(), self.color))
    }

    // -------------------------------------------------------------------------
    // Transforms
    // -------------------------------------------------------------------------

    pub fn translate(&self, dx: f64, dy: f64, dz: f64) -> Result<WasmSolid, JsError> {
        let copy = self.cloned_body()?;
        let m = affine::translation([dx, dy, dz]).map_err(js_err)?;
        copy.transform(&m).map_err(js_err)?;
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
        let copy = self.cloned_body()?;
        let m = affine::rotation([ox, oy, oz], [ax, ay, az], angle_rad).map_err(js_err)?;
        copy.transform(&m).map_err(js_err)?;
        Ok(Self::with_meta(copy, self.name.clone(), self.color))
    }

    pub fn scale(&self, cx: f64, cy: f64, cz: f64, factor: f64) -> Result<WasmSolid, JsError> {
        let copy = self.cloned_body()?;
        let m = affine::scaling([cx, cy, cz], factor).map_err(js_err)?;
        copy.transform(&m).map_err(js_err)?;
        Ok(Self::with_meta(copy, self.name.clone(), self.color))
    }

    #[wasm_bindgen(js_name = "scaleXYZ")]
    pub fn scale_xyz(&self, sx: f64, sy: f64, sz: f64) -> Result<WasmSolid, JsError> {
        let copy = self.cloned_body()?;
        let m = [
            [sx, 0.0, 0.0, 0.0],
            [0.0, sy, 0.0, 0.0],
            [0.0, 0.0, sz, 0.0],
            [0.0, 0.0, 0.0, 1.0],
        ];
        copy.transform(&m).map_err(js_err)?;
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
        let copy = self.cloned_body()?;
        let m = affine::reflection([ox, oy, oz], [nx, ny, nz]).map_err(js_err)?;
        copy.transform(&m).map_err(js_err)?;
        Ok(Self::with_meta(copy, self.name.clone(), self.color))
    }

    // -------------------------------------------------------------------------
    // Measurement, Topology, Tessellation
    // -------------------------------------------------------------------------

    #[wasm_bindgen(js_name = "measureJson")]
    pub fn measure_json(&self) -> Result<String, JsError> {
        let info = extract_measure(&self.body).map_err(js_err)?;
        serde_json::to_string(&info).map_err(js_err)
    }

    #[wasm_bindgen(js_name = "topologyJson")]
    pub fn topology_json(&self) -> Result<String, JsError> {
        let (record, order) = self.body.to_record().map_err(js_err)?;
        let info = extract_topology(&self.body, &record, &order).map_err(js_err)?;
        serde_json::to_string(&info).map_err(js_err)
    }

    #[wasm_bindgen(js_name = "classifyPoint")]
    pub fn classify_point(&self, x: f64, y: f64, z: f64) -> Result<String, JsError> {
        use solidcore_ops::measure::PointClass;
        let cls = self.body.classify_point([x, y, z]).map_err(js_err)?;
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
            _ => CheckLevel::Geometry,
        };
        let report = self.body.check(lvl).map_err(js_err)?;
        let info = CheckInfo {
            valid: report.is_valid(),
            failures: report.failures,
            failed_tests: report.failed_tests(),
            text: report.text,
        };
        serde_json::to_string(&info).map_err(js_err)
    }

    pub fn tessellate(&self, chord_tolerance: Option<f64>) -> Result<WasmMesh, JsError> {
        let (record, _order) = self.body.to_record().map_err(js_err)?;
        let diag = body_diagonal(&self.body);
        let mesh = tessellate_record(&record, diag, chord_tolerance).map_err(js_err)?;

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
        let edge_polylines_json = serde_json::to_string(&polylines).map_err(js_err)?;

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
        let (record, _order) = self.body.to_record().map_err(js_err)?;
        let label = name.as_deref().unwrap_or(self.name.as_str());
        export_step_single(&record, label, self.color).map_err(js_err)
    }

    #[wasm_bindgen(js_name = "exportStlBinary")]
    pub fn export_stl_binary(&self, chord_tolerance: Option<f64>) -> Result<Vec<u8>, JsError> {
        let (record, _order) = self.body.to_record().map_err(js_err)?;
        let diag = body_diagonal(&self.body);
        let mesh = tessellate_record(&record, diag, chord_tolerance).map_err(js_err)?;
        Ok(write_binary_stl(&mesh))
    }

    #[wasm_bindgen(js_name = "toBrepJson")]
    pub fn to_brep_json(&self) -> Result<String, JsError> {
        let (record, _order) = self.body.to_record().map_err(js_err)?;
        serde_json::to_string(&record).map_err(js_err)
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
        let (record, _order) = self.body.to_record().map_err(js_err)?;
        let custom_dir: Option<[f64; 3]> = match dir_json.as_deref() {
            Some(s) if !s.trim().is_empty() => Some(serde_json::from_str(s).map_err(js_err)?),
            _ => None,
        };
        let custom_up: Option<[f64; 3]> = match up_json.as_deref() {
            Some(s) if !s.trim().is_empty() => Some(serde_json::from_str(s).map_err(js_err)?),
            _ => None,
        };
        let proj = project_record_svg(
            &record,
            view_name.as_deref(),
            custom_dir,
            custom_up,
            show_hidden.unwrap_or(true),
        )
        .map_err(js_err)?;
        serde_json::to_string(&proj).map_err(js_err)
    }

    #[wasm_bindgen(js_name = "fromBrepJson")]
    pub fn from_brep_json(json: &str) -> Result<WasmSolid, JsError> {
        let record: Brep = serde_json::from_str(json).map_err(js_err)?;
        record.validate().map_err(js_err)?;
        let (body, _order) = Body::from_record(&record, false).map_err(js_err)?;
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
pub fn export_step_assembly(entries_json: &str, file_name: Option<String>) -> Result<String, JsError> {
    let entries: Vec<StepAssemblyEntry> = serde_json::from_str(entries_json).map_err(js_err)?;
    let mut parsed: Vec<(String, Brep, Option<[u8; 3]>)> = Vec::with_capacity(entries.len());
    for e in entries {
        let brep: Brep = serde_json::from_str(&e.brep_json).map_err(js_err)?;
        parsed.push((e.name, brep, e.color));
    }
    let refs: Vec<(&str, &Brep, Option<[u8; 3]>)> = parsed
        .iter()
        .map(|(n, b, c)| (n.as_str(), b, *c))
        .collect();
    export_step_multi(&refs, file_name.as_deref().unwrap_or("assembly.step")).map_err(js_err)
}

/// Imports a STEP file into an array of `WasmSolid` objects (preserving names).
#[wasm_bindgen(js_name = "importStep")]
pub fn import_step(step_text: &str) -> Result<Vec<WasmSolid>, JsError> {
    let imported = import_step_text(step_text).map_err(js_err)?;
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
    let spec_a: ProfileSpec = serde_json::from_str(profile_a_json).map_err(js_err)?;
    let spec_b: ProfileSpec = serde_json::from_str(profile_b_json).map_err(js_err)?;
    let (plane, reg_a) = profile_to_region(&spec_a).map_err(js_err)?;
    let (_plane_b, reg_b) = profile_to_region(&spec_b).map_err(js_err)?;
    let bool_op = match op {
        "union" => BooleanOp::Union,
        "subtract" => BooleanOp::Subtract,
        "intersect" => BooleanOp::Intersect,
        other => {
            return Err(js_err(format!(
                "unknown 2D boolean op '{other}' (use union, subtract, or intersect)"
            )));
        }
    };
    let merged = prism::planar_regions_boolean(&[reg_a], &[reg_b], bool_op, 1e-6).map_err(js_err)?;
    if merged.is_empty() {
        return Err(js_err("2D boolean produced an empty region"));
    }
    let (start, end) = if distance >= 0.0 {
        (0.0, distance)
    } else {
        (distance, 0.0)
    };
    let body = prism::extrude_planar_regions(&plane, &merged, start, end).map_err(js_err)?;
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
            _ => Err(js_err("unsupported segment kind in 2D boolean output")),
        }
    };

    let spec_a: ProfileSpec = serde_json::from_str(profile_a_json).map_err(js_err)?;
    let spec_b: ProfileSpec = serde_json::from_str(profile_b_json).map_err(js_err)?;
    let (_plane, reg_a) = profile_to_region(&spec_a).map_err(js_err)?;
    let (_plane_b, reg_b) = profile_to_region(&spec_b).map_err(js_err)?;
    let bool_op = match op {
        "union" => BooleanOp::Union,
        "subtract" => BooleanOp::Subtract,
        "intersect" => BooleanOp::Intersect,
        other => {
            return Err(js_err(format!(
                "unknown 2D boolean op '{other}' (use union, subtract, or intersect)"
            )));
        }
    };
    let regions = prism::planar_regions_boolean(&[reg_a], &[reg_b], bool_op, 1e-6).map_err(js_err)?;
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
    serde_json::to_string(&out).map_err(js_err)
}
