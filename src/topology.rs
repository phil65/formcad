use serde::Serialize;
use solidcore_ops::body::Body;
use solidcore_ops::order::Order;
use solidcore_record::brep::{Brep, Curve, Frame, Surface};

use crate::analytic::{rational_cylinder, spline_curve, CurveFit};

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct BoundsInfo {
    pub min: [f64; 3],
    pub max: [f64; 3],
    pub size: [f64; 3],
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CountsInfo {
    pub faces: usize,
    pub edges: usize,
    pub vertices: usize,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct MeasureInfo {
    pub volume: f64,
    pub area: f64,
    pub centroid: [f64; 3],
    pub bounds: BoundsInfo,
    pub counts: CountsInfo,
    pub solid_count: usize,
    pub is_manifold: bool,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct FaceInfo {
    pub index: usize,
    pub kind: &'static str,
    pub area: f64,
    pub center: [f64; 3],
    #[serde(skip_serializing_if = "Option::is_none")]
    pub normal: Option<[f64; 3]>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub origin: Option<[f64; 3]>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub axis: Option<[f64; 3]>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub radius: Option<f64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub minor_radius: Option<f64>,
    pub edges: Vec<usize>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct EdgeInfo {
    pub index: usize,
    pub kind: &'static str,
    pub start: [f64; 3],
    pub midpoint: [f64; 3],
    pub end: [f64; 3],
    pub length: f64,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub radius: Option<f64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub center: Option<[f64; 3]>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub axis: Option<[f64; 3]>,
    pub faces: Vec<usize>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TopologyInfo {
    pub faces: Vec<FaceInfo>,
    pub edges: Vec<EdgeInfo>,
}

fn cross(a: [f64; 3], b: [f64; 3]) -> [f64; 3] {
    [
        a[1] * b[2] - a[2] * b[1],
        a[2] * b[0] - a[0] * b[2],
        a[0] * b[1] - a[1] * b[0],
    ]
}

fn normalize(v: [f64; 3]) -> [f64; 3] {
    let len = (v[0] * v[0] + v[1] * v[1] + v[2] * v[2]).sqrt();
    if len > 1e-12 {
        [v[0] / len, v[1] / len, v[2] / len]
    } else {
        v
    }
}

/// The edge kind fields for a spline curve: `line`, `circle` or (neither) `nurbs`.
type EdgeKindFields = (&'static str, Option<f64>, Option<[f64; 3]>, Option<[f64; 3]>);

fn fitted_curve(fit: Option<CurveFit>) -> EdgeKindFields {
    match fit {
        Some(CurveFit::Line) => ("line", None, None, None),
        Some(CurveFit::Circle { center, axis, radius }) => ("circle", Some(radius), Some(center), Some(axis)),
        None => ("nurbs", None, None, None),
    }
}

fn frame_axis(f: &Frame) -> [f64; 3] {
    normalize(cross(f.x_axis, f.y_axis))
}

pub fn extract_measure(body: &Body) -> Result<MeasureInfo, String> {
    let mp = body
        .mass_properties(1e-5)
        .map_err(|e| format!("measure failed: {e}"))?;
    let (min, max) = body.bounds().map_err(|e| format!("bounds failed: {e}"))?;
    let [faces, edges, vertices] = body.counts().map_err(|e| format!("counts failed: {e}"))?;
    let solid_count = body.solid_count().unwrap_or(1);
    let is_manifold = body.is_manifold_solid().unwrap_or(false);
    Ok(MeasureInfo {
        volume: mp.volume,
        area: mp.area,
        centroid: mp.centroid,
        bounds: BoundsInfo {
            min,
            max,
            size: [max[0] - min[0], max[1] - min[1], max[2] - min[2]],
        },
        counts: CountsInfo {
            faces,
            edges,
            vertices,
        },
        solid_count,
        is_manifold,
    })
}

pub fn extract_topology(body: &Body, record: &Brep, order: &Order) -> Result<TopologyInfo, String> {
    let adj = body
        .adjacency(order)
        .map_err(|e| format!("adjacency failed: {e}"))?;

    let mut faces = Vec::with_capacity(record.faces.len());
    for (idx, face) in record.faces.iter().enumerate() {
        let fc = body.face_centroid(order, idx, 1e-4).ok();
        let center = fc
            .map(|c| c.centroid)
            .or_else(|| body.face_internal_point(order, idx).ok())
            .unwrap_or([0.0, 0.0, 0.0]);
        let area = fc
            .map(|c| c.area)
            .or_else(|| body.face_area(order, idx, 1e-4).ok())
            .unwrap_or(0.0);
        let plane_normal = body.face_plane_normal(order, idx).ok().flatten().map(|n| n.value);

        let (kind, origin, axis, radius, minor_radius) = match &face.surface {
            Surface::Plane { origin, .. } | Surface::PlaneThrough { origin, .. } => {
                ("plane", Some(*origin), None, None, None)
            }
            Surface::Cylinder { frame, radius } => (
                "cylinder",
                Some(frame.origin),
                Some(frame_axis(frame)),
                Some(*radius),
                None,
            ),
            // A mirror makes a cylinder a cone of half angle 0 (with its NURBS form): a cylinder
            Surface::Cone {
                frame,
                radius_at_origin,
                half_angle,
            } if half_angle.abs() <= 1e-12 => (
                "cylinder",
                Some(frame.origin),
                Some(frame_axis(frame)),
                Some(*radius_at_origin),
                None,
            ),
            Surface::Cone {
                frame,
                radius_at_origin,
                ..
            } => (
                "cone",
                Some(frame.origin),
                Some(frame_axis(frame)),
                Some(*radius_at_origin),
                None,
            ),
            Surface::Sphere { frame, radius } => {
                ("sphere", Some(frame.origin), None, Some(*radius), None)
            }
            Surface::Torus {
                frame,
                major_radius,
                minor_radius,
                ..
            } => (
                "torus",
                Some(frame.origin),
                Some(frame_axis(frame)),
                Some(*major_radius),
                Some(*minor_radius),
            ),
            Surface::BallPatch { center, radius } => {
                ("sphere", Some(*center), None, Some(*radius), None)
            }
            Surface::Blend { .. } => ("blend", None, None, None, None),
            Surface::Sweep { .. } => ("sweep", None, None, None, None),
            Surface::PlacedRevolution { origin, axis, .. } => {
                ("revolution", Some(*origin), Some(normalize(*axis)), None, None)
            }
            Surface::RationalSpline { u_knots, v_knots, homogeneous } => {
                // An extruded circle or arc is stored as a rational spline: report the cylinder,
                // its origin the point of the axis nearest the face's centre (the spline can
                // reach far past the face, e.g. a through-cut's tool)
                match rational_cylinder(u_knots, v_knots, homogeneous) {
                    Some(fit) => {
                        let t = (0..3).map(|k| (center[k] - fit.origin[k]) * fit.axis[k]).sum::<f64>();
                        let origin = [0, 1, 2].map(|k| fit.origin[k] + t * fit.axis[k]);
                        ("cylinder", Some(origin), Some(fit.axis), Some(fit.radius), None)
                    }
                    None => ("nurbs", None, None, None, None),
                }
            }
            Surface::Spline { .. } => ("nurbs", None, None, None, None),
        };

        let normal = plane_normal.or_else(|| {
            body.face_normal_at_point(order, idx, center)
                .ok()
                .flatten()
                .map(|n| n.value)
        });

        faces.push(FaceInfo {
            index: idx,
            kind,
            area,
            center,
            normal,
            origin,
            axis,
            radius,
            minor_radius,
            edges: adj.face_edges.get(idx).cloned().unwrap_or_default(),
        });
    }

    let mut edges = Vec::with_capacity(record.edges.len());
    for (idx, edge) in record.edges.iter().enumerate() {
        let start = record
            .vertices
            .get(edge.vertices[0] as usize)
            .map(|v| v.point)
            .unwrap_or([0.0, 0.0, 0.0]);
        let end = record
            .vertices
            .get(edge.vertices[1] as usize)
            .map(|v| v.point)
            .unwrap_or([0.0, 0.0, 0.0]);
        let midpoint = body.edge_middle(order, idx).unwrap_or([
            (start[0] + end[0]) * 0.5,
            (start[1] + end[1]) * 0.5,
            (start[2] + end[2]) * 0.5,
        ]);
        let length = body.edge_length(order, idx, 1e-4).unwrap_or(0.0);

        let (kind, radius, center, axis) = match &edge.curve {
            Curve::Line { .. } => ("line", None, None, None),
            Curve::Circle { frame, radius } => (
                "circle",
                Some(*radius),
                Some(frame.origin),
                Some(frame_axis(frame)),
            ),
            Curve::Ellipse { frame, radii } => (
                "ellipse",
                Some(radii[0]),
                Some(frame.origin),
                Some(frame_axis(frame)),
            ),
            Curve::Polyline { .. } => ("polyline", None, None, None),
            // Extruded circles and their seams are splines in the kernel: report what they are
            Curve::Spline { knots, points } => {
                let homogeneous: Vec<[f64; 4]> = points.iter().map(|q| [q[0], q[1], q[2], 1.0]).collect();
                fitted_curve(spline_curve(knots, &homogeneous))
            }
            Curve::RationalSpline { knots, homogeneous } => fitted_curve(spline_curve(knots, homogeneous)),
            Curve::SurfaceIntersection { .. } => ("intersection", None, None, None),
        };

        edges.push(EdgeInfo {
            index: idx,
            kind,
            start,
            midpoint,
            end,
            length,
            radius,
            center,
            axis,
            faces: adj.edge_faces.get(idx).cloned().unwrap_or_default(),
        });
    }

    Ok(TopologyInfo { faces, edges })
}
