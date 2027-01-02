use std::sync::atomic::{AtomicUsize, Ordering};

use serde::{Deserialize, Serialize};
use solidcore_ops::affine;
use solidcore_ops::blend::{self, Blend, BlendOptions, ChamferSecond, Corners};
use solidcore_ops::body::{
    Body, make_box, make_cone, make_cylinder, make_sphere, make_torus,
};
use solidcore_ops::boolean::{self, BooleanOp};
use solidcore_ops::check::CheckLevel;
use solidcore_ops::history::{self, Change, FaceOrigin, Made};
use solidcore_ops::measure::PointClass;
use solidcore_ops::offset;
use solidcore_ops::order::Order;
use solidcore_ops::provenance::{Carrier, FIRST_ID, Provenance};
use solidcore_ops::pick;
use solidcore_ops::prism;
use solidcore_ops::split;
use solidcore_ops::sweep::{self, DraftCorner, SweepFrame};
use solidcore_record::{Plane, Vec3};
use solidcore_record::brep::{Brep, Loop, Surface, part::compound};

use crate::apart::shown_apart;
use crate::export::{
    ProductItem, body_diagonal, export_step_multi, export_step_products as write_step_products,
    export_step_single, import_step_text, tessellate_record, write_binary_stl,
};
use crate::hlr_svg::project_record_svg;
use crate::loft::{section_curves, sections_cross};
use crate::profile::{Curve3Spec, ProfileSpec, profile_to_region, profile_to_sweep_curves};
use crate::topology::{extract_measure, extract_topology};

static LIVE_SOLIDS: AtomicUsize = AtomicUsize::new(0);

/// Returns the exact number of live `CoreSolid` handles currently allocated in kernel memory.
pub fn live_solid_count() -> usize {
    LIVE_SOLIDS.load(Ordering::Relaxed)
}

pub fn version() -> String {
    env!("CARGO_PKG_VERSION").to_string()
}

fn err_validation(op: &str, msg: impl std::fmt::Display) -> String {
    format!("[VALIDATION_ERROR] {op}: {msg}")
}

fn err_geometry<E: std::fmt::Display + 'static>(op: &str, msg: E) -> String {
    // A kernel operation's error says what to do about it: passed on as a last line the
    // TypeScript side turns into the error's hint (ts/errors.ts, REMEDY_MARK)
    let remedy = (&msg as &dyn std::any::Any)
        .downcast_ref::<solidcore_ops::Error>()
        .and_then(remedy_text);
    match remedy {
        Some(r) => format!("[GEOMETRY_ERROR] {op}: {msg}\n[REMEDY] {r}"),
        None => format!("[GEOMETRY_ERROR] {op}: {msg}"),
    }
}

/// The two opposite edges of the end face `end` that a full round takes, and its radius: those of the
/// nearer walls. Without that rule a slot's floor would be rounded over its far ends, as the slot's
/// own walls are no pair (they face inwards).
fn full_round_of(
    body: &Body,
    order: &Order,
    adj: &solidcore_ops::measure::Adjacency,
    end: usize,
) -> solidcore_ops::Result<Option<([usize; 2], f64)>> {
    let Some(&[a, b, c, d]) = adj.face_edges.get(end).map(Vec::as_slice) else {
        return Ok(None);
    };
    if body.face_plane_normal(order, end)?.is_none() {
        return Ok(None);
    }
    let beside = |e: usize| {
        let faces = adj.edge_faces.get(e)?;
        faces.iter().copied().find(|&f| f != end)
    };
    let along = |e: usize| {
        let [from, to] = (*adj.edge_vertices.get(e)?)?;
        let (from, to) = (adj.vertex_points.get(from)?, adj.vertex_points.get(to)?);
        Some([to[0] - from[0], to[1] - from[1], to[2] - from[2]])
    };
    let mut best: Option<([usize; 2], f64)> = None;
    for (walls, caps) in [([a, c], [b, d]), ([b, d], [a, c])] {
        let wall = |e: usize| Some((beside(e)?, e, along(e)?));
        let (Some(w0), Some(w1), Some(c0), Some(c1)) =
            (wall(walls[0]), wall(walls[1]), beside(caps[0]), beside(caps[1]))
        else {
            continue;
        };
        let (m0, m1) = (body.edge_middle(order, caps[0])?, body.edge_middle(order, caps[1])?);
        let length = (0..3).map(|i| (m0[i] - m1[i]).powi(2)).sum::<f64>().sqrt();
        if let Some(section) = body.full_round_section(order, [w0, w1], [c0, c1])?
            && 2.0 * section.radius <= length + 1e-6
            && best.is_none_or(|(_, r)| section.radius < r)
        {
            best = Some((walls, section.radius));
        }
    }
    Ok(best)
}

/// A size for a message: 3 decimals, rounded towards the sizes that build (down for an upper
/// bound, up for a lower one), so the size named builds too.
fn fit_size(size: f64, at_most: bool) -> String {
    let scaled = size * 1000.0;
    let rounded = if at_most { scaled.floor() } else { scaled.ceil() } / 1000.0;
    let text = format!("{rounded:.3}");
    text.trim_end_matches('0').trim_end_matches('.').to_string()
}

/// What to do about a kernel operation's error, in a recipe's terms; `None` where the kernel
/// names no way out (the message says what went wrong).
fn remedy_text(e: &solidcore_ops::Error) -> Option<String> {
    use solidcore_ops::error::{Bound, FitMeasure, InputChange, Remedy};
    Some(match e.remedy()? {
        Remedy::Resize { fit: Some(fit) } if fit.names_a_size() => {
            let at_most = matches!(fit.bound, Bound::AtMost);
            let relation = match (at_most, fit.inclusive) {
                (true, true) => "of at most",
                (true, false) => "below",
                (false, true) => "of at least",
                (false, false) => "above",
            };
            let unit = if matches!(fit.measure, FitMeasure::Scale) { "" } else { " mm" };
            format!(
                "use a {} {relation} {}{unit}",
                fit.measure.name(),
                fit_size(fit.size, at_most)
            )
        }
        Remedy::Resize { .. } => "try a different size".to_string(),
        Remedy::ChangeInput { what: InputChange::AlsoBlend { .. } } => {
            "the round ends where it runs on tangentially into another edge: select that edge too \
             (or `followTangent: true`)"
                .to_string()
        }
        Remedy::ChangeInput { what: InputChange::PlanarSplitEndSupport } => {
            "the round's split end needs a flat face to end on: change the edges selected".to_string()
        }
        Remedy::ChangeInput { what: InputChange::RegularSideEdge } => {
            "the round ends on a degenerate side edge: select fewer edges or change the shape there"
                .to_string()
        }
        Remedy::Unsupported => {
            "the kernel does not build this yet: build the shape another way (the message says what \
             it refused)"
                .to_string()
        }
        Remedy::MoreFuel => "the kernel ran out of work budget: simplify this step".to_string(),
        Remedy::Report => {
            "a kernel defect, not a recipe mistake: change this step's sizes or build it another way"
                .to_string()
        }
        _ => return None,
    })
}

fn err_io(op: &str, msg: impl std::fmt::Display) -> String {
    format!("[IO_ERROR] {op}: {msg}")
}

fn check_finite(op: &str, name: &str, v: f64) -> Result<(), String> {
    if !v.is_finite() {
        return Err(err_validation(op, format!("{name} must be finite (got {v})")));
    }
    Ok(())
}

fn check_vec3_finite(op: &str, name: &str, v: [f64; 3]) -> Result<(), String> {
    if !v[0].is_finite() || !v[1].is_finite() || !v[2].is_finite() {
        return Err(err_validation(
            op,
            format!("{name} components must be finite"),
        ));
    }
    Ok(())
}

fn check_positive(op: &str, name: &str, v: f64) -> Result<(), String> {
    if !v.is_finite() || v <= 0.0 {
        return Err(err_validation(op, format!("{name} must be > 0 (got {v})")));
    }
    Ok(())
}

fn check_non_negative(op: &str, name: &str, v: f64) -> Result<(), String> {
    if !v.is_finite() || v < 0.0 {
        return Err(err_validation(op, format!("{name} must be >= 0 (got {v})")));
    }
    Ok(())
}

fn check_non_zero_vec3(op: &str, name: &str, v: [f64; 3]) -> Result<(), String> {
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

/// The feature names a face carries (`docs/plans/feature-selection.md`): `stepId.role` strings,
/// sorted, as formcad's own provenance on the kernel's attribute store. The kernel's edits carry
/// them: a piece of a split face keeps them, faces merged or found lying on each other carry both
/// lists. `offset_of` is information only (a shell's inner face: the names of the face it is the
/// offset of), never matched by a selector. An empty `names` marks a face known to have no name (a
/// STEP import's), so naming the unnamed faces after a step leaves it alone.
#[derive(Clone, Debug, PartialEq, Default)]
struct FaceNames {
    names: Vec<String>,
    offset_of: Vec<String>,
}

impl FaceNames {
    fn of(name: &str) -> Self {
        Self {
            names: if name.is_empty() { Vec::new() } else { vec![name.to_string()] },
            offset_of: Vec::new(),
        }
    }

    fn joined(&self, other: &Self) -> Self {
        let union = |a: &[String], b: &[String]| {
            let mut v: Vec<String> = a.iter().chain(b).cloned().collect();
            v.sort_unstable();
            v.dedup();
            v
        };
        Self {
            names: union(&self.names, &other.names),
            offset_of: union(&self.offset_of, &other.offset_of),
        }
    }
}

impl Provenance for FaceNames {
    const ID: u64 = FIRST_ID;
    fn split(&self, child: Option<&Self>) -> Option<Self> {
        Some(child.map_or_else(|| self.clone(), |c| self.joined(c)))
    }
    fn merge(&self, result: Option<&Self>) -> Option<Self> {
        Some(result.map_or_else(|| self.clone(), |r| self.joined(r)))
    }
    fn coincident(&self, onto: Option<&Self>) -> Option<Self> {
        Some(onto.map_or_else(|| self.clone(), |o| self.joined(o)))
    }
}

/// The names each face of `body` carries, in `order`'s face list.
fn face_names(body: &Body, order: &Order, op: &str) -> Result<Vec<Option<FaceNames>>, String> {
    Ok(body
        .carried::<FaceNames>(order)
        .map_err(|e| err_geometry(op, e))?
        .faces)
}

/// Attaches `names` (one per face of `order`, `None` left as it is) to `body`'s faces.
fn attach_names(
    body: &Body,
    order: &Order,
    names: Vec<Option<FaceNames>>,
    op: &str,
) -> Result<(), String> {
    let data: Vec<(Carrier, FaceNames)> = names
        .into_iter()
        .enumerate()
        .filter_map(|(i, n)| n.map(|n| (Carrier::Face(i), n)))
        .collect();
    if data.is_empty() {
        return Ok(());
    }
    body.attach(order, data).map_err(|e| err_geometry(op, e))
}

/// Tessellated triangle mesh + B-Rep face tags and edge polylines.
pub struct CoreMesh {
    pub positions: Vec<f32>,
    pub normals: Vec<f32>,
    pub indices: Vec<u32>,
    pub face_ids: Vec<u32>,
    pub edge_polylines_json: String,
    pub triangle_count: usize,
    pub vertex_count: usize,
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

/// Sets the kernel up for formcad; both backends call it once, as the module loads.
///
/// solidcore keeps some of its corrections behind flags that are off by default; SolidCraft, the
/// application it is made for, runs with every one on, and so does formcad. Without them a chamfer
/// on a circular edge is a surface of revolution instead of a cone (40x slower), and an extruded
/// arc a surface of extrusion instead of a cylinder.
pub(crate) fn setup_kernel() {
    use solidcore::kernel::UpstreamFixes;
    // refused only for an unknown name or from inside a kernel call: neither can be here
    let set = solidcore_ops::session::set_fixes(UpstreamFixes::NAMES.iter().copied());
    debug_assert!(set.is_ok());
}

/// An exact B-Rep solid backed by the `solidcore` kernel.
///
/// Every modeling operation returns a new `CoreSolid` without mutating `self`.
pub struct CoreSolid {
    body: Body,
    name: String,
    color: Option<[u8; 3]>,
}

impl Drop for CoreSolid {
    fn drop(&mut self) {
        LIVE_SOLIDS.fetch_sub(1, Ordering::Relaxed);
    }
}

impl CoreSolid {
    pub(crate) fn new(body: Body) -> Self {
        LIVE_SOLIDS.fetch_add(1, Ordering::Relaxed);
        Self {
            body,
            name: String::new(),
            color: None,
        }
    }

    pub(crate) fn with_meta(body: Body, name: String, color: Option<[u8; 3]>) -> Self {
        LIVE_SOLIDS.fetch_add(1, Ordering::Relaxed);
        Self { body, name, color }
    }

    fn cloned_body(&self, op: &str) -> Result<Body, String> {
        self.body.copy().map_err(|e| err_geometry(op, e))
    }

    // -------------------------------------------------------------------------
    // Primitives
    // -------------------------------------------------------------------------

    pub fn make_box(
        ox: f64,
        oy: f64,
        oz: f64,
        dx: f64,
        dy: f64,
        dz: f64,
    ) -> Result<Self, String> {
        check_vec3_finite("box", "origin", [ox, oy, oz])?;
        check_positive("box", "dx", dx)?;
        check_positive("box", "dy", dy)?;
        check_positive("box", "dz", dz)?;
        let body = make_box([ox, oy, oz], [dx, dy, dz]).map_err(|e| err_geometry("box", e))?;
        Ok(Self::new(body))
    }

    pub fn make_cylinder(
        ox: f64,
        oy: f64,
        oz: f64,
        radius: f64,
        height: f64,
    ) -> Result<Self, String> {
        check_vec3_finite("cylinder", "origin", [ox, oy, oz])?;
        check_positive("cylinder", "radius", radius)?;
        check_positive("cylinder", "height", height)?;
        let body = make_cylinder([ox, oy, oz], radius, height)
            .map_err(|e| err_geometry("cylinder", e))?;
        Ok(Self::new(body))
    }

    pub fn make_cone(
        ox: f64,
        oy: f64,
        oz: f64,
        base_radius: f64,
        top_radius: f64,
        height: f64,
    ) -> Result<Self, String> {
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

    pub fn make_sphere(cx: f64, cy: f64, cz: f64, radius: f64) -> Result<Self, String> {
        check_vec3_finite("sphere", "center", [cx, cy, cz])?;
        check_positive("sphere", "radius", radius)?;
        let body = make_sphere([cx, cy, cz], radius).map_err(|e| err_geometry("sphere", e))?;
        Ok(Self::new(body))
    }

    pub fn make_torus(
        cx: f64,
        cy: f64,
        cz: f64,
        major_radius: f64,
        minor_radius: f64,
    ) -> Result<Self, String> {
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

    pub fn extrude_profile(
        profile_json: &str,
        distance: f64,
        options_json: Option<&str>,
    ) -> Result<Self, String> {
        check_finite("extrude", "distance", distance)?;
        let spec: ProfileSpec =
            serde_json::from_str(profile_json).map_err(|e| err_validation("extrude", e))?;
        let opts: ExtrudeOptions = match options_json {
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
        if opts.start.is_some() != opts.end.is_some() {
            return Err(err_validation(
                "extrude",
                "`start` and `end` go together: give both (the extrusion runs from start to end along the normal)",
            ));
        }

        if opts.draft_rad.abs() > 1e-9 {
            if !spec.holes.is_empty() {
                return Err(err_validation(
                    "extrude",
                    "`draftDeg` is not supported on profiles with holes: extrude the outer profile with `draftDeg`, then subtract the holes",
                ));
            }
            if opts.start.is_some() || opts.end.is_some() || opts.symmetric {
                return Err(err_validation(
                    "extrude",
                    "`draftDeg` works only from the plane (0..distance), not with `symmetric` or `start`/`end`: draft from the plane, then translate",
                ));
            }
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

    pub fn revolve_profile(
        profile_json: &str,
        ox: f64,
        oy: f64,
        oz: f64,
        ax: f64,
        ay: f64,
        az: f64,
        angle_rad: f64,
    ) -> Result<Self, String> {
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

    pub fn sweep_profile(
        profile_json: &str,
        path_json: &str,
        options_json: Option<&str>,
    ) -> Result<Self, String> {
        let spec: ProfileSpec =
            serde_json::from_str(profile_json).map_err(|e| err_validation("sweep", e))?;
        let path_specs: Vec<Curve3Spec> =
            serde_json::from_str(path_json).map_err(|e| err_validation("sweep", e))?;
        if path_specs.is_empty() {
            return Err(err_validation("sweep", "path must contain at least one curve"));
        }
        let opts: SweepOptions = match options_json {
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

    pub fn loft_profiles(sections_json: &str, degree: u32) -> Result<Self, String> {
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
            sections.push(profile_to_region(s).map_err(|e| err_validation("loft", e))?);
        }
        let holes = if sections.iter().all(|(_, region)| region.holes.len() > 1) {
            ", their holes in the same order in each"
        } else {
            ""
        };
        let crossing = |at: Vec3| {
            let [x, y, z] = [at.x, at.y, at.z].map(|v| (v * 1e3).round() / 1e3 + 0.0);
            err_geometry(
                "loft",
                format!(
                    "the walls pass through each other, at [{x}, {y}, {z}]: list the sections in their order along the loft{holes}, and keep the planes of neighbours from crossing inside the sections (a wider bend, smaller sections)"
                ),
            )
        };
        if let Some(at) = sections_cross(&sections) {
            return Err(crossing(at));
        }
        let sections = section_curves(&sections).map_err(|e| err_geometry("loft", e))?;
        let body =
            sweep::loft(&sections, degree.clamp(1, 3), true).map_err(|e| err_geometry("loft", e))?;
        // The kernel's checks look at each face and edge alone: walls that pass through each other
        // are no fault to them. Its search for a crossing is slow: only where one is possible
        let (record, order) = body.to_record().map_err(|e| err_geometry("loft", e))?;
        if !shown_apart(&record)
            && let Some(c) = body.first_crossing(&order).map_err(|e| err_geometry("loft", e))?
        {
            return Err(crossing(Vec3::new(c.at[0], c.at[1], c.at[2])));
        }
        Ok(Self::new(body))
    }

    /// A solid from a section to the point `tip`: a cone or a pyramid, or with `round` a dome.
    ///
    /// One section only: through several (`loft_to_point_through`) the kernel lays one smooth curve,
    /// which bulges far out or runs past the tip where the sections change quickly.
    pub fn loft_to_point(section_json: &str, tip: [f64; 3], round: bool) -> Result<Self, String> {
        check_vec3_finite("loft", "tip", tip)?;
        let spec: ProfileSpec =
            serde_json::from_str(section_json).map_err(|e| err_validation("loft", e))?;
        if !spec.holes.is_empty() {
            return Err(err_validation(
                "loft",
                "the section of a loft to a tip can't have holes: cut them afterwards",
            ));
        }
        let (plane, curves) =
            profile_to_sweep_curves(&spec).map_err(|e| err_validation("loft", e))?;
        let [x, y, z] = tip;
        if sweep::apex_above(&plane, Vec3 { x, y, z }).is_err() {
            return Err(err_validation(
                "loft",
                "the tip lies in the plane of the section: move it off that plane",
            ));
        }
        let body = if round {
            sweep::loft_to_point_tangent(&curves, tip)
        } else {
            sweep::loft_to_point(&curves, tip)
        }
        .map_err(|e| err_geometry("loft", e))?;
        Ok(Self::new(body))
    }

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
    ) -> Result<Self, String> {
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

    pub fn name(&self) -> String {
        self.name.clone()
    }

    pub fn with_name(&self, name: &str) -> Result<Self, String> {
        Ok(Self::with_meta(
            self.cloned_body("withName")?,
            name.to_string(),
            self.color,
        ))
    }

    pub fn with_color(&self, r: u8, g: u8, b: u8) -> Result<Self, String> {
        Ok(Self::with_meta(
            self.cloned_body("withColor")?,
            self.name.clone(),
            Some([r, g, b]),
        ))
    }

    pub fn color(&self) -> Option<[u8; 3]> {
        self.color
    }

    pub fn clone_solid(&self) -> Result<Self, String> {
        Ok(Self::with_meta(
            self.cloned_body("clone")?,
            self.name.clone(),
            self.color,
        ))
    }

    // -------------------------------------------------------------------------
    // Booleans
    // -------------------------------------------------------------------------

    pub fn union(&self, other: &CoreSolid) -> Result<Self, String> {
        let a = self.cloned_body("union")?;
        let b = other.cloned_body("union")?;
        let out = boolean::boolean(a, b, BooleanOp::Union)
            .map_err(|e| err_geometry("union", e))?
            .ok_or_else(|| err_geometry("union", "union produced an empty solid"))?;
        Ok(Self::with_meta(out, self.name.clone(), self.color))
    }

    /// This body and `others` as one, side by side: their union when all are apart from each other,
    /// without booleans (whose time grows with every solid there is, however far apart). The caller
    /// checks that they are apart: material that overlaps or touches needs `union`.
    pub fn beside(&self, others: &[&CoreSolid]) -> Result<Self, String> {
        // The record round trip drops the kernel's provenance: each input's face names are read
        // in its record order and attached again through the compound's numbering
        let mut records = Vec::with_capacity(others.len() + 1);
        let mut names = Vec::new();
        for s in std::iter::once(self).chain(others.iter().copied()) {
            let (record, order) = s.body.to_record().map_err(|e| err_geometry("union", e))?;
            names.extend(face_names(&s.body, &order, "union")?);
            records.push(record);
        }
        let all =
            compound(&records.iter().collect::<Vec<_>>()).map_err(|e| err_geometry("union", e))?;
        // Trusted: the records are the kernel's own, so its healer has nothing to mend
        let (body, order) =
            Body::from_record(&all.brep, true).map_err(|e| err_geometry("union", e))?;
        // `all.faces[k]`: the input face (numbered one input after another) record face k is
        let carried: Vec<Option<FaceNames>> = all
            .faces
            .iter()
            .map(|&old| names.get(old as usize).cloned().flatten())
            .collect();
        attach_names(&body, &order, carried, "union")?;
        Ok(Self::with_meta(body, self.name.clone(), self.color))
    }

    /// A box the body lies in, `[min x, y, z, max x, y, z]`: not tight, but far cheaper than the
    /// exact one of `measure_json`.
    pub fn loose_bounds(&self) -> Result<[f64; 6], String> {
        let (lo, hi) = self
            .body
            .loose_bounds()
            .map_err(|e| err_geometry("bounds", e))?;
        Ok([lo[0], lo[1], lo[2], hi[0], hi[1], hi[2]])
    }

    pub fn subtract(&self, other: &CoreSolid) -> Result<Self, String> {
        let a = self.cloned_body("subtract")?;
        let b = other.cloned_body("subtract")?;
        let out = boolean::boolean(a, b, BooleanOp::Subtract)
            .map_err(|e| err_geometry("subtract", e))?
            .ok_or_else(|| err_geometry("subtract", "subtract produced an empty solid"))?;
        Ok(Self::with_meta(out, self.name.clone(), self.color))
    }

    pub fn intersect(&self, other: &CoreSolid) -> Result<Self, String> {
        let a = self.cloned_body("intersect")?;
        let b = other.cloned_body("intersect")?;
        let out = boolean::boolean(a, b, BooleanOp::Intersect)
            .map_err(|e| err_geometry("intersect", e))?
            .ok_or_else(|| err_geometry("intersect", "intersect produced an empty solid"))?;
        Ok(Self::with_meta(out, self.name.clone(), self.color))
    }

    // -------------------------------------------------------------------------
    // B-Rep Local Operations
    // -------------------------------------------------------------------------

    pub fn fillet_edges(
        &self,
        edge_indices: &[u32],
        radius: f64,
        follow_tangent: Option<bool>,
        smooth: Option<bool>,
    ) -> Result<Self, String> {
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
            if smooth.unwrap_or(false) {
                Blend::Curvature
            } else {
                Blend::Round
            },
            &edges,
            &[radius],
            &[],
            Corners::Filled,
            BlendOptions::default(),
        )
        .map_err(|e| err_geometry("fillet", e))?;
        Ok(Self::with_meta(copy, self.name.clone(), self.color))
    }

    /// Rounds each of the flat end faces over completely: the round touches the two parallel
    /// walls beside it, its radius half their distance.
    pub fn full_round(&self, face_indices: &[u32]) -> Result<Self, String> {
        let op = "fullRound";
        if face_indices.is_empty() {
            return Err(err_validation(op, "face_indices cannot be empty"));
        }
        let copy = self.cloned_body(op)?;
        let (_record, order) = copy.to_record().map_err(|e| err_geometry(op, e))?;
        let adj = copy.adjacency(&order).map_err(|e| err_geometry(op, e))?;
        let mut edges: Vec<usize> = Vec::new();
        let mut radii: Vec<f64> = Vec::new();
        for &f in face_indices {
            let end = f as usize;
            let (pair, radius) = full_round_of(&copy, &order, &adj, end)
                .map_err(|e| err_geometry(op, e))?
                .ok_or_else(|| {
                    err_geometry(
                        op,
                        format!(
                            "face {end} is no flat end with four straight edges between two parallel walls"
                        ),
                    )
                })?;
            if pair.iter().any(|e| edges.contains(e)) {
                return Err(err_geometry(
                    op,
                    format!("face {end} shares an edge with another selected end"),
                ));
            }
            edges.extend(pair);
            radii.extend([radius; 2]);
        }
        blend::blend_ordered(
            &copy,
            &order,
            Blend::Round,
            &edges,
            &radii,
            &[],
            Corners::Filled,
            BlendOptions::default(),
        )
        .map_err(|e| err_geometry(op, e))?;
        Ok(Self::with_meta(copy, self.name.clone(), self.color))
    }

    pub fn edges_smooth(
        &self,
        edge_indices: &[u32],
        angle_rad: Option<f64>,
    ) -> Result<Vec<u8>, String> {
        let ang = angle_rad.unwrap_or(0.05);
        check_non_negative("edgesSmooth", "angleRad", ang)?;
        let (_record, order) = self
            .body
            .to_record()
            .map_err(|e| err_geometry("edgesSmooth", e))?;
        let edges: Vec<usize> = edge_indices.iter().map(|&i| i as usize).collect();
        let smooth = solidcore_ops::tangent::edges_smooth_ordered(&self.body, &order, &edges, ang)
            .map_err(|e| err_geometry("edgesSmooth", e))?;
        Ok(smooth
            .into_iter()
            .map(|s| match s {
                Some(true) => 1,
                Some(false) => 0,
                None => 2,
            })
            .collect())
    }

    pub fn tangent_chain(
        &self,
        edge_indices: &[u32],
        angle_rad: Option<f64>,
    ) -> Result<Vec<u32>, String> {
        let ang = angle_rad.unwrap_or(0.05);
        check_non_negative("tangentChain", "angleRad", ang)?;
        let (_record, order) = self
            .body
            .to_record()
            .map_err(|e| err_geometry("tangentChain", e))?;
        let edges: Vec<usize> = edge_indices.iter().map(|&i| i as usize).collect();
        let chain = blend::tangent_chain(&self.body, Some(&order), &edges, &[], ang)
            .map_err(|e| err_geometry("tangentChain", e))?;
        Ok(chain.members.into_iter().map(|i| i as u32).collect())
    }

    pub fn fillet_by_points(
        &self,
        points_json: &str,
        radius: f64,
        tolerance: f64,
    ) -> Result<Self, String> {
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

    pub fn chamfer_edges(
        &self,
        edge_indices: &[u32],
        distance: f64,
        follow_tangent: Option<bool>,
    ) -> Result<Self, String> {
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

    pub fn chamfer_asymmetric(
        &self,
        edge_indices: &[u32],
        along_faces: &[u32],
        distance: f64,
        second: f64,
        mode: &str,
    ) -> Result<Self, String> {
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

    pub fn split_by_plane(
        &self,
        ox: f64,
        oy: f64,
        oz: f64,
        nx: f64,
        ny: f64,
        nz: f64,
    ) -> Result<Vec<Self>, String> {
        check_vec3_finite("split", "origin", [ox, oy, oz])?;
        check_non_zero_vec3("split", "normal", [nx, ny, nz])?;
        let len = (nx * nx + ny * ny + nz * nz).sqrt();
        let n = [nx / len, ny / len, nz / len];
        let helper = if n[2].abs() < 0.9 {
            [0.0, 0.0, 1.0]
        } else {
            [1.0, 0.0, 0.0]
        };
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

        let cx = 0.5 * (lo[0] + hi[0]);
        let cy = 0.5 * (lo[1] + hi[1]);
        let cz = 0.5 * (lo[2] + hi[2]);
        let dist = (cx - ox) * n[0] + (cy - oy) * n[1] + (cz - oz) * n[2];
        let plane_origin = [cx - dist * n[0], cy - dist * n[1], cz - dist * n[2]];

        let extent = body_diagonal(&self.body) * 4.0 + 100.0;
        let tool = split::Tool {
            surface: Surface::Plane {
                origin: plane_origin,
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

    pub fn chamfer_by_points(
        &self,
        points_json: &str,
        distance: f64,
        tolerance: f64,
    ) -> Result<Self, String> {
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

    /// The shell; its inner faces are named `inner_name` alone (an empty name: none). Walling
    /// inward (`thickness < 0`) they are the offsets of the faces kept, which would carry a copy of
    /// their outer face's names: the names of the face each is the offset of are kept as
    /// information. Walling outward the offsets are the new outside and keep that copy, and the
    /// faces kept line the cavity.
    pub fn shell_faces(
        &self,
        open_face_indices: &[u32],
        thickness: f64,
        inner_name: &str,
    ) -> Result<Self, String> {
        check_finite("shell", "thickness", thickness)?;
        if thickness.abs() <= 1e-9 {
            return Err(err_validation("shell", "thickness must be non-zero"));
        }
        let copy = self.cloned_body("shell")?;
        let (_record, order) = copy.to_record().map_err(|e| err_geometry("shell", e))?;
        let open: Vec<usize> = open_face_indices.iter().map(|&i| i as usize).collect();
        let made = history::recorded(&copy, &order, Made::Offset, || {
            offset::shell(&copy, &order, &open, thickness)
        })
        .map_err(|e| err_geometry("shell", e))?;
        // The history is in the result's record order
        let (_record, out) = copy.to_record().map_err(|e| err_geometry("shell", e))?;
        let now = face_names(&copy, &out, "shell")?;
        let renamed: Vec<Option<FaceNames>> = made
            .faces
            .iter()
            .zip(now)
            .map(|(h, carried)| {
                let offset = h.change == Change::Generated
                    && !h.origins.is_empty()
                    && h.origins.iter().all(|o| matches!(o, FaceOrigin::OffsetOf(_)));
                if thickness > 0.0 {
                    // the faces kept, now inside
                    let kept = h.change != Change::Generated
                        && h.origins.iter().all(|o| matches!(o, FaceOrigin::Face(_)));
                    return kept.then(|| FaceNames::of(inner_name));
                }
                offset.then(|| FaceNames {
                    offset_of: carried.map(|c| c.names).unwrap_or_default(),
                    ..FaceNames::of(inner_name)
                })
            })
            .collect();
        attach_names(&copy, &out, renamed, "shell")?;
        Ok(Self::with_meta(copy, self.name.clone(), self.color))
    }

    pub fn offset_faces(&self, face_indices: &[u32], distance: f64) -> Result<Self, String> {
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

    pub fn offset_solid(&self, distance: f64, round: bool) -> Result<Self, String> {
        check_finite("offsetSolid", "distance", distance)?;
        if distance.abs() <= 1e-9 {
            return Err(err_validation("offsetSolid", "distance must be non-zero"));
        }
        let copy = self.cloned_body("offsetSolid")?;
        offset::offset_solid(&copy, distance, round)
            .map_err(|e| err_geometry("offsetSolid", e))?;
        if distance < 0.0 {
            self.check_inset(&copy, -distance)?;
        }
        Ok(Self::with_meta(copy, self.name.clone(), self.color))
    }

    /// Refuses an inset whose opposite faces passed each other: the kernel returns the crossed
    /// body as a sound solid. Every point of a true inset lies in the source, at least `depth` from
    /// its surface: tested at the vertices and a point of each face.
    fn check_inset(&self, inset: &Body, depth: f64) -> Result<(), String> {
        let fail = |e| err_geometry("offsetSolid", e);
        let (record, order) = inset.to_record().map_err(fail)?;
        let mut points: Vec<[f64; 3]> = record.vertices.iter().map(|v| v.point).collect();
        points.extend(inset.face_internal_points(&order).unwrap_or_default());
        let (source, source_order) = self.body.to_record().map_err(fail)?;
        let faces: Vec<usize> = (0..source.faces.len()).collect();
        let nearest =
            self.body.closest_to_points(&source_order, &faces, &points).map_err(fail)?;
        let classes = self.body.classify_points(&points).map_err(fail)?;
        // Spline faces are offset to a tolerance
        let slack = 1e-4 * (1.0 + depth);
        for ((p, near), class) in points.iter().zip(&nearest).zip(&classes) {
            let Some(near) = near else { continue };
            let outside = matches!(class, Ok(PointClass::Outside)) && near.distance > slack;
            if outside || near.distance < depth - slack {
                let [x, y, z] = p.map(|v| (v * 1e3).round() / 1e3 + 0.0);
                return Err(err_geometry(
                    "offsetSolid",
                    format!(
                        "an inset of {depth} mm is too deep: opposite faces pass each other, at [{x}, {y}, {z}]. Use less than half the smallest thickness there"
                    ),
                ));
            }
        }
        Ok(())
    }

    pub fn draft_faces(
        &self,
        face_indices: &[u32],
        neutral_origin: [f64; 3],
        neutral_normal: [f64; 3],
        pull: [f64; 3],
        angle_rad: f64,
    ) -> Result<Self, String> {
        if face_indices.is_empty() {
            return Err(err_validation("draft", "face_indices cannot be empty"));
        }
        check_vec3_finite("draft", "neutralOrigin", neutral_origin)?;
        check_non_zero_vec3("draft", "neutralNormal", neutral_normal)?;
        check_non_zero_vec3("draft", "pull", pull)?;
        check_finite("draft", "angle", angle_rad)?;
        let copy = self.cloned_body("draft")?;
        let (_record, order) = copy.to_record().map_err(|e| err_geometry("draft", e))?;
        let faces: Vec<usize> = face_indices.iter().map(|&i| i as usize).collect();
        offset::draft(
            &copy,
            &order,
            &faces,
            neutral_origin,
            neutral_normal,
            pull,
            angle_rad,
        )
        .map_err(|e| err_geometry("draft", e))?;
        Ok(Self::with_meta(copy, self.name.clone(), self.color))
    }

    // -------------------------------------------------------------------------
    // Transforms
    // -------------------------------------------------------------------------

    pub fn translate(&self, dx: f64, dy: f64, dz: f64) -> Result<Self, String> {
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
    ) -> Result<Self, String> {
        check_vec3_finite("rotate", "origin", [ox, oy, oz])?;
        check_non_zero_vec3("rotate", "axis", [ax, ay, az])?;
        check_finite("rotate", "angle", angle_rad)?;
        let copy = self.cloned_body("rotate")?;
        let m = affine::rotation([ox, oy, oz], [ax, ay, az], angle_rad)
            .map_err(|e| err_geometry("rotate", e))?;
        copy.transform(&m).map_err(|e| err_geometry("rotate", e))?;
        Ok(Self::with_meta(copy, self.name.clone(), self.color))
    }

    pub fn scale(&self, cx: f64, cy: f64, cz: f64, factor: f64) -> Result<Self, String> {
        check_vec3_finite("scale", "center", [cx, cy, cz])?;
        check_positive("scale", "factor", factor)?;
        let copy = self.cloned_body("scale")?;
        let m = affine::scaling([cx, cy, cz], factor).map_err(|e| err_geometry("scale", e))?;
        copy.transform(&m).map_err(|e| err_geometry("scale", e))?;
        Ok(Self::with_meta(copy, self.name.clone(), self.color))
    }

    pub fn scale_xyz(&self, sx: f64, sy: f64, sz: f64) -> Result<Self, String> {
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
    ) -> Result<Self, String> {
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

    // -------------------------------------------------------------------------
    // Feature names (the kernel's provenance)
    // -------------------------------------------------------------------------

    /// Names faces in place: `pairs_json` is `[[record face index, name], ...]`; each named face
    /// carries that name alone (several pairs for one face: all of them). Only for a body nobody
    /// else holds yet (the step that made it).
    pub fn name_faces(&self, pairs_json: &str) -> Result<(), String> {
        let pairs: Vec<(usize, String)> =
            serde_json::from_str(pairs_json).map_err(|e| err_validation("nameFaces", e))?;
        let (_record, order) = self
            .body
            .to_record()
            .map_err(|e| err_geometry("nameFaces", e))?;
        let mut names: Vec<Option<FaceNames>> = vec![None; order.faces.len()];
        for (i, name) in pairs {
            let slot = names.get_mut(i).ok_or_else(|| {
                err_validation(
                    "nameFaces",
                    format!("face {i} is not a face of the body ({} faces)", order.faces.len()),
                )
            })?;
            let one = FaceNames::of(&name);
            *slot = Some(slot.as_ref().map_or_else(|| one.clone(), |n| n.joined(&one)));
        }
        attach_names(&self.body, &order, names, "nameFaces")
    }

    /// Names every face that carries no names yet `name`, in place (an empty name marks them as
    /// known to have none); how many it named. Only for a body nobody else holds yet.
    pub fn name_unnamed(&self, name: &str) -> Result<u32, String> {
        let order = self.body.own_order();
        let now = face_names(&self.body, &order, "nameUnnamed")?;
        let named: Vec<Option<FaceNames>> = now
            .iter()
            .map(|n| n.is_none().then(|| FaceNames::of(name)))
            .collect();
        let count = named.iter().filter(|n| n.is_some()).count();
        attach_names(&self.body, &order, named, "nameUnnamed")?;
        Ok(u32::try_from(count).unwrap_or(u32::MAX))
    }

    /// Every name the faces carry put under `scope` (`scope/name`), in place: a component's part
    /// as the recipe that uses it sees it. Only for a body nobody else holds yet.
    pub fn scope_names(&self, scope: &str) -> Result<(), String> {
        let order = self.body.own_order();
        let scoped = |names: Vec<String>| names.into_iter().map(|n| format!("{scope}/{n}")).collect();
        let now: Vec<Option<FaceNames>> = face_names(&self.body, &order, "scopeNames")?
            .into_iter()
            .map(|n| {
                n.map(|n| FaceNames {
                    names: scoped(n.names),
                    offset_of: scoped(n.offset_of),
                })
            })
            .collect();
        attach_names(&self.body, &order, now, "scopeNames")
    }

    /// The record edges of each face's outer loop (the record lists it first), in record order:
    /// `[[edge, ...], ...]`. Tells a profile's outline from its holes without measuring.
    pub fn outer_loops_json(&self) -> Result<String, String> {
        let (record, _order) = self
            .body
            .to_record()
            .map_err(|e| err_geometry("outerLoops", e))?;
        let loops: Vec<Vec<u32>> = record
            .faces
            .iter()
            .map(|f| match f.loops.first() {
                Some(Loop::Edges { edges }) => edges.iter().map(|u| u.edge).collect(),
                _ => Vec::new(),
            })
            .collect();
        serde_json::to_string(&loops).map_err(|e| err_io("outerLoops", e))
    }

    /// The names of each face in record order (the topology's): `{ "faces": [names or null],
    /// "offsetOf": [names or null] }`, `null` for a face that carries none.
    pub fn face_names_json(&self) -> Result<String, String> {
        #[derive(Serialize)]
        #[serde(rename_all = "camelCase")]
        struct Out {
            faces: Vec<Option<Vec<String>>>,
            offset_of: Vec<Option<Vec<String>>>,
        }
        let (_record, order) = self
            .body
            .to_record()
            .map_err(|e| err_geometry("faceNames", e))?;
        let now = face_names(&self.body, &order, "faceNames")?;
        let out = Out {
            offset_of: now
                .iter()
                .map(|n| n.as_ref().filter(|n| !n.offset_of.is_empty()).map(|n| n.offset_of.clone()))
                .collect(),
            faces: now.into_iter().map(|n| n.map(|n| n.names)).collect(),
        };
        serde_json::to_string(&out).map_err(|e| err_io("faceNames", e))
    }

    pub fn measure_json(&self) -> Result<String, String> {
        let info = extract_measure(&self.body).map_err(|e| err_geometry("measure", e))?;
        serde_json::to_string(&info).map_err(|e| err_io("measure", e))
    }

    pub fn topology_json(&self) -> Result<String, String> {
        let (record, order) = self
            .body
            .to_record()
            .map_err(|e| err_geometry("topology", e))?;
        let info = extract_topology(&self.body, &record, &order)
            .map_err(|e| err_geometry("topology", e))?;
        serde_json::to_string(&info).map_err(|e| err_io("topology", e))
    }

    pub fn classify_point(&self, x: f64, y: f64, z: f64) -> Result<String, String> {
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

    pub fn check_json(&self, level: Option<&str>) -> Result<String, String> {
        #[derive(Serialize)]
        #[serde(rename_all = "camelCase")]
        struct CheckInfo {
            valid: bool,
            failures: usize,
            failed_tests: Vec<u32>,
            text: String,
        }
        let lvl = match level {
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

    pub fn tessellate(&self, chord_tolerance: Option<f64>) -> Result<CoreMesh, String> {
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

        Ok(CoreMesh {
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

    pub fn export_step(&self, name: Option<&str>) -> Result<String, String> {
        let (record, _order) = self
            .body
            .to_record()
            .map_err(|e| err_geometry("exportStep", e))?;
        let label = name.unwrap_or(self.name.as_str());
        export_step_single(&record, label, self.color).map_err(|e| err_io("exportStep", e))
    }

    pub fn export_stl_binary(&self, chord_tolerance: Option<f64>) -> Result<Vec<u8>, String> {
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

    pub fn to_brep_json(&self) -> Result<String, String> {
        let (record, _order) = self
            .body
            .to_record()
            .map_err(|e| err_geometry("toBrepJson", e))?;
        serde_json::to_string(&record).map_err(|e| err_io("toBrepJson", e))
    }

    pub fn project_svg_json(
        &self,
        view_name: Option<&str>,
        dir_json: Option<&str>,
        up_json: Option<&str>,
        show_hidden: Option<bool>,
    ) -> Result<String, String> {
        let (record, _order) = self
            .body
            .to_record()
            .map_err(|e| err_geometry("projectSvg", e))?;
        let custom_dir: Option<[f64; 3]> = match dir_json {
            Some(s) if !s.trim().is_empty() => {
                let d: [f64; 3] =
                    serde_json::from_str(s).map_err(|e| err_validation("projectSvg", e))?;
                check_non_zero_vec3("projectSvg", "direction", d)?;
                Some(d)
            }
            _ => None,
        };
        let custom_up: Option<[f64; 3]> = match up_json {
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
            view_name,
            custom_dir,
            custom_up,
            show_hidden.unwrap_or(true),
        )
        .map_err(|e| err_geometry("projectSvg", e))?;
        serde_json::to_string(&proj).map_err(|e| err_io("projectSvg", e))
    }

    pub fn from_brep_json(json: &str) -> Result<Self, String> {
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

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct StepAssemblyEntry {
    #[serde(default)]
    name: String,
    brep_json: String,
    #[serde(default)]
    color: Option<[u8; 3]>,
    /// Named faces, `[face index, name]` (cosmetic threads), written as the faces' STEP names.
    #[serde(default)]
    face_names: Vec<(usize, String)>,
}

pub fn export_step_assembly(
    entries_json: &str,
    file_name: Option<&str>,
) -> Result<String, String> {
    let entries: Vec<StepAssemblyEntry> =
        serde_json::from_str(entries_json).map_err(|e| err_validation("exportStepAssembly", e))?;
    let mut parsed: Vec<(String, Brep, Option<[u8; 3]>, Vec<(usize, String)>)> =
        Vec::with_capacity(entries.len());
    for e in entries {
        let brep: Brep = serde_json::from_str(&e.brep_json)
            .map_err(|err| err_validation("exportStepAssembly", err))?;
        parsed.push((e.name, brep, e.color, e.face_names));
    }
    let refs: Vec<(&str, &Brep, Option<[u8; 3]>, &[(usize, String)])> = parsed
        .iter()
        .map(|(n, b, c, f)| (n.as_str(), b, *c, f.as_slice()))
        .collect();
    export_step_multi(&refs, file_name.unwrap_or("assembly.step"))
        .map_err(|e| err_io("exportStepAssembly", e))
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct StepProductChild {
    product: usize,
    /// Column-major rigid 4x4 placement in the parent product.
    matrix: [[f64; 4]; 4],
    #[serde(default)]
    name: String,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct StepProductEntry {
    #[serde(default)]
    name: String,
    #[serde(default)]
    bodies: Vec<StepAssemblyEntry>,
    #[serde(default)]
    children: Vec<StepProductChild>,
}

/// STEP text for a product tree: `products_json` is a list of `{ name, bodies: [{ name, brepJson,
/// color }], children: [{ product, matrix, name }] }`, `root` the index of the top product.
pub fn export_step_products(
    products_json: &str,
    root: usize,
    file_name: Option<&str>,
) -> Result<String, String> {
    let entries: Vec<StepProductEntry> = serde_json::from_str(products_json)
        .map_err(|e| err_validation("exportStepProducts", e))?;
    // Bad references are the caller's mistake (the writer refuses them too, cycles included)
    if root >= entries.len() {
        return Err(err_validation(
            "exportStepProducts",
            format!("root {root} is not a product (there are {})", entries.len()),
        ));
    }
    for (i, p) in entries.iter().enumerate() {
        if let Some(c) = p.children.iter().find(|c| c.product >= entries.len()) {
            return Err(err_validation(
                "exportStepProducts",
                format!("product {i} places product {}, which does not exist", c.product),
            ));
        }
    }
    let mut items = Vec::with_capacity(entries.len());
    for p in entries {
        let mut bodies = Vec::with_capacity(p.bodies.len());
        for b in p.bodies {
            let brep: Brep = serde_json::from_str(&b.brep_json)
                .map_err(|err| err_validation("exportStepProducts", err))?;
            bodies.push((b.name, brep, b.color, b.face_names));
        }
        items.push(ProductItem {
            name: p.name,
            bodies,
            children: p.children.into_iter().map(|c| (c.product, c.matrix, c.name)).collect(),
        });
    }
    write_step_products(&items, root, file_name.unwrap_or("assembly.step"))
        .map_err(|e| err_io("exportStepProducts", e))
}

/// The bodies of a STEP file, and those it could not read as JSON (`[{index, name, entity, message}]`).
pub fn import_step(step_text: &str) -> Result<(Vec<CoreSolid>, String), String> {
    if step_text.trim().is_empty() {
        return Err(err_validation("importStep", "STEP text cannot be empty"));
    }
    let imported = import_step_text(step_text).map_err(|e| err_io("importStep", e))?;
    let unread = serde_json::to_string(&imported.unread).map_err(|e| err_io("importStep", e))?;
    let solids = imported
        .bodies
        .into_iter()
        .map(|b| CoreSolid::with_meta(b.body, b.name, b.color))
        .collect();
    Ok((solids, unread))
}

fn vec3_near(a: Vec3, b: Vec3, tol: f64) -> bool {
    (a.x - b.x).abs() <= tol && (a.y - b.y).abs() <= tol && (a.z - b.z).abs() <= tol
}

fn planes_match(a: &Plane, b: &Plane) -> bool {
    vec3_near(a.origin, b.origin, 1e-6)
        && vec3_near(a.x, b.x, 1e-6)
        && vec3_near(a.y, b.y, 1e-6)
}

pub fn extrude_profile_boolean(
    profile_a_json: &str,
    profile_b_json: &str,
    op: &str,
    distance: f64,
) -> Result<CoreSolid, String> {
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
    let (plane_b, reg_b) =
        profile_to_region(&spec_b).map_err(|e| err_validation("extrudeProfileBoolean", e))?;
    if !planes_match(&plane, &plane_b) {
        return Err(err_validation(
            "extrudeProfileBoolean",
            "2D boolean requires both sketches to be on the same plane",
        ));
    }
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
    Ok(CoreSolid::new(body))
}

pub fn boolean_profiles_json(
    profile_a_json: &str,
    profile_b_json: &str,
    op: &str,
) -> Result<String, String> {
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

    let convert_seg = |s: &Seg2| -> Result<OutSeg, String> {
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
    let (plane_a, reg_a) =
        profile_to_region(&spec_a).map_err(|e| err_validation("boolean2d", e))?;
    let (plane_b, reg_b) =
        profile_to_region(&spec_b).map_err(|e| err_validation("boolean2d", e))?;
    if !planes_match(&plane_a, &plane_b) {
        return Err(err_validation(
            "boolean2d",
            "2D boolean requires both sketches to be on the same plane",
        ));
    }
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

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn rejects_drafted_extrude_with_holes() {
        let profile = r#"{"plane":"XY","outer":{"kind":"rect","width":20,"height":20},"holes":[{"kind":"circle","radius":4}]}"#;
        let opts = r#"{"draftRad":0.1}"#;
        let err = match CoreSolid::extrude_profile(profile, 10.0, Some(opts)) {
            Ok(_) => panic!("expected validation error"),
            Err(e) => e,
        };
        assert!(err.starts_with("[VALIDATION_ERROR]"), "got: {err}");
        assert!(err.contains("holes"), "got: {err}");
    }

    #[test]
    fn rejects_2d_boolean_on_different_planes() {
        let xy = r#"{"plane":"XY","outer":{"kind":"rect","width":20,"height":20},"holes":[]}"#;
        let xz = r#"{"plane":"XZ","outer":{"kind":"rect","width":10,"height":10},"holes":[]}"#;
        let err_b = boolean_profiles_json(xy, xz, "subtract").unwrap_err();
        assert!(err_b.starts_with("[VALIDATION_ERROR]"), "got: {err_b}");
        assert!(err_b.contains("same plane"), "got: {err_b}");

        let err_e = match extrude_profile_boolean(xy, xz, "subtract", 10.0) {
            Ok(_) => panic!("expected validation error"),
            Err(e) => e,
        };
        assert!(err_e.starts_with("[VALIDATION_ERROR]"), "got: {err_e}");
        assert!(err_e.contains("same plane"), "got: {err_e}");

        // Same plane (named XY vs equivalent custom frame) still succeeds
        let xy_custom = r#"{"plane":{"origin":[0,0,0],"x":[1,0,0],"y":[0,1,0]},"outer":{"kind":"rect","width":10,"height":10},"holes":[]}"#;
        assert!(boolean_profiles_json(xy, xy_custom, "subtract").is_ok());
    }
}
