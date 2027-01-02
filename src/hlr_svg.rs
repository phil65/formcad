use std::fmt::Write as _;

use serde::Serialize;
use solidcore_ops::hlr::{self, Options, Placement, View, Visibility};
use solidcore_record::brep::Brep;
use solidcore_record::{Seg2, Vec2, Vec3};

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ProjectedSvg {
    pub svg: String,
    pub visible_count: usize,
    pub hidden_count: usize,
    pub width_mm: f64,
    pub height_mm: f64,
    pub bounds_2d: [[f64; 2]; 2],
}

fn named_view(name: &str) -> Result<View, String> {
    let (dir, up) = match name.to_ascii_lowercase().as_str() {
        "top" => (Vec3::new(0.0, 0.0, -1.0), Vec3::new(0.0, 1.0, 0.0)),
        "bottom" => (Vec3::new(0.0, 0.0, 1.0), Vec3::new(0.0, -1.0, 0.0)),
        "front" => (Vec3::new(0.0, 1.0, 0.0), Vec3::new(0.0, 0.0, 1.0)),
        "back" => (Vec3::new(0.0, -1.0, 0.0), Vec3::new(0.0, 0.0, 1.0)),
        "right" => (Vec3::new(-1.0, 0.0, 0.0), Vec3::new(0.0, 0.0, 1.0)),
        "left" => (Vec3::new(1.0, 0.0, 0.0), Vec3::new(0.0, 0.0, 1.0)),
        "iso" | "isometric" => (Vec3::new(-1.0, 1.0, -0.82), Vec3::new(0.0, 0.0, 1.0)),
        other => {
            return Err(format!(
                "unknown view '{other}' (use top, bottom, front, back, left, right, iso)"
            ));
        }
    };
    View::new(dir, up).map_err(|e| format!("invalid view: {e}"))
}

fn extend_bounds(bounds: &mut [[f64; 2]; 2], x: f64, y: f64) {
    if !x.is_finite() || !y.is_finite() {
        return;
    }
    if x < bounds[0][0] {
        bounds[0][0] = x;
    }
    if y < bounds[0][1] {
        bounds[0][1] = y;
    }
    if x > bounds[1][0] {
        bounds[1][0] = x;
    }
    if y > bounds[1][1] {
        bounds[1][1] = y;
    }
}

fn seg2_to_svg_path(seg: &Seg2, out: &mut String, bounds: &mut [[f64; 2]; 2]) {
    // Flip Y for SVG screen coordinates (SVG +Y is down, HLR +Y is up)
    match *seg {
        Seg2::Line { a, b } => {
            extend_bounds(bounds, a.x, -a.y);
            extend_bounds(bounds, b.x, -b.y);
            let _ = write!(out, "M{:.3} {:.3}L{:.3} {:.3}", a.x, -a.y, b.x, -b.y);
        }
        Seg2::Arc {
            center,
            radius,
            start,
            sweep,
        } => {
            // Split arcs > 170° into two halves so full circles render reliably in SVG
            let steps = if sweep.abs() > 2.9 { 2 } else { 1 };
            let ds = sweep / (steps as f64);
            for i in 0..steps {
                let a0 = start + ds * (i as f64);
                let a1 = a0 + ds;
                let x0 = center.x + radius * a0.cos();
                let y0 = center.y + radius * a0.sin();
                let x1 = center.x + radius * a1.cos();
                let y1 = center.y + radius * a1.sin();
                let xm = center.x + radius * ((a0 + a1) * 0.5).cos();
                let ym = center.y + radius * ((a0 + a1) * 0.5).sin();
                extend_bounds(bounds, x0, -y0);
                extend_bounds(bounds, x1, -y1);
                extend_bounds(bounds, xm, -ym);
                let large = if ds.abs() > std::f64::consts::PI { 1 } else { 0 };
                // Because Y is negated, CCW sweep (>0) becomes clockwise in SVG (sweep_flag = 0)
                let sweep_flag = if ds >= 0.0 { 0 } else { 1 };
                let _ = write!(
                    out,
                    "M{:.3} {:.3}A{:.3} {:.3} 0 {} {} {:.3} {:.3}",
                    x0, -y0, radius, radius, large, sweep_flag, x1, -y1
                );
            }
        }
        Seg2::Cubic { p0, p1, p2, p3 } => {
            for p in [p0, p1, p2, p3] {
                extend_bounds(bounds, p.x, -p.y);
            }
            let _ = write!(
                out,
                "M{:.3} {:.3}C{:.3} {:.3} {:.3} {:.3} {:.3} {:.3}",
                p0.x, -p0.y, p1.x, -p1.y, p2.x, -p2.y, p3.x, -p3.y
            );
        }
        Seg2::Conic { a, apex, b, w } => {
            // Approximate rational quadratic as 12-segment polyline for universal SVG rendering
            let n = 12usize;
            for i in 0..=n {
                let t = (i as f64) / (n as f64);
                let mt = 1.0 - t;
                let w0 = mt * mt;
                let w1 = 2.0 * mt * t * w;
                let w2 = t * t;
                let denom = w0 + w1 + w2;
                let x = (w0 * a.x + w1 * apex.x + w2 * b.x) / denom;
                let y = (w0 * a.y + w1 * apex.y + w2 * b.y) / denom;
                extend_bounds(bounds, x, -y);
                if i == 0 {
                    let _ = write!(out, "M{:.3} {:.3}", x, -y);
                } else {
                    let _ = write!(out, "L{:.3} {:.3}", x, -y);
                }
            }
        }
        Seg2::Bezier { n, p } => {
            let deg = n as usize;
            let samples = 16usize;
            for i in 0..=samples {
                let t = (i as f64) / (samples as f64);
                let mut pts: Vec<Vec2> = p[..=deg].to_vec();
                for r in 1..=deg {
                    for j in 0..=(deg - r) {
                        pts[j] = Vec2::new(
                            pts[j].x * (1.0 - t) + pts[j + 1].x * t,
                            pts[j].y * (1.0 - t) + pts[j + 1].y * t,
                        );
                    }
                }
                let pt = pts[0];
                extend_bounds(bounds, pt.x, -pt.y);
                if i == 0 {
                    let _ = write!(out, "M{:.3} {:.3}", pt.x, -pt.y);
                } else {
                    let _ = write!(out, "L{:.3} {:.3}", pt.x, -pt.y);
                }
            }
        }
    }
}

fn default_up(dir: [f64; 3]) -> Vec3 {
    let len = (dir[0] * dir[0] + dir[1] * dir[1] + dir[2] * dir[2]).sqrt();
    if len > 1e-12 && (dir[2] / len).abs() > 0.99 {
        if dir[2] > 0.0 {
            Vec3::new(0.0, -1.0, 0.0)
        } else {
            Vec3::new(0.0, 1.0, 0.0)
        }
    } else {
        Vec3::new(0.0, 0.0, 1.0)
    }
}

pub fn project_record_svg(
    record: &Brep,
    view_name: Option<&str>,
    custom_dir: Option<[f64; 3]>,
    custom_up: Option<[f64; 3]>,
    show_hidden: bool,
) -> Result<ProjectedSvg, String> {
    let view = match (custom_dir, custom_up) {
        (Some(d), Some(u)) => {
            View::new(Vec3::new(d[0], d[1], d[2]), Vec3::new(u[0], u[1], u[2]))
                .map_err(|e| format!("invalid custom view: {e}"))?
        }
        (Some(d), None) => {
            View::new(Vec3::new(d[0], d[1], d[2]), default_up(d))
                .map_err(|e| format!("invalid custom view: {e}"))?
        }
        (None, _) => named_view(view_name.unwrap_or("iso"))?,
    };

    let opts = Options::default();
    let prepared = hlr::prepare(record, &opts).map_err(|e| format!("HLR prepare failed: {e}"))?;
    let placement = Placement {
        body: 0,
        rotation: [Vec3::X, Vec3::Y, Vec3::Z],
        translation: Vec3::ZERO,
    };
    let drawing = hlr::hidden_lines(&[prepared], &[placement], &view, &opts, &|| false)
        .map_err(|e| format!("HLR projection failed: {e}"))?;

    let mut visible_d = String::new();
    let mut hidden_d = String::new();
    let mut visible_count = 0usize;
    let mut hidden_count = 0usize;
    let mut bounds = [[f64::INFINITY, f64::INFINITY], [f64::NEG_INFINITY, f64::NEG_INFINITY]];

    for line in &drawing.lines {
        for piece in &line.pieces {
            if piece.covered || piece.geometry.is_empty() {
                continue;
            }
            match piece.visibility {
                Visibility::Visible => {
                    visible_count += piece.geometry.len();
                    for seg in &piece.geometry {
                        seg2_to_svg_path(seg, &mut visible_d, &mut bounds);
                    }
                }
                Visibility::Hidden | Visibility::Uncertain => {
                    if !show_hidden {
                        continue;
                    }
                    hidden_count += piece.geometry.len();
                    for seg in &piece.geometry {
                        seg2_to_svg_path(seg, &mut hidden_d, &mut bounds);
                    }
                }
            }
        }
    }

    if !bounds[0][0].is_finite() {
        bounds = [[0.0, 0.0], [10.0, 10.0]];
    }
    let width_mm = (bounds[1][0] - bounds[0][0]).max(1e-3);
    let height_mm = (bounds[1][1] - bounds[0][1]).max(1e-3);
    let pad = width_mm.max(height_mm) * 0.08;
    let vx = bounds[0][0] - pad;
    let vy = bounds[0][1] - pad;
    let vw = width_mm + pad * 2.0;
    let vh = height_mm + pad * 2.0;
    let stroke_w = (vw.max(vh) * 0.0045).max(0.12);
    let dash = stroke_w * 3.2;

    let mut svg = String::with_capacity(visible_d.len() + hidden_d.len() + 512);
    let _ = writeln!(
        svg,
        r#"<svg xmlns="http://www.w3.org/2000/svg" viewBox="{vx:.3} {vy:.3} {vw:.3} {vh:.3}" width="{vw:.2}mm" height="{vh:.2}mm">"#
    );
    let _ = writeln!(
        svg,
        r#"  <g fill="none" stroke-linecap="round" stroke-linejoin="round">"#
    );
    if !hidden_d.is_empty() {
        let _ = writeln!(
            svg,
            r##"    <path d="{hidden_d}" stroke="#94a3b8" stroke-width="{:.3}" stroke-dasharray="{dash:.3} {dash:.3}" opacity="0.65" />"##,
            stroke_w * 0.72
        );
    }
    if !visible_d.is_empty() {
        let _ = writeln!(
            svg,
            r##"    <path d="{visible_d}" stroke="#0f172a" stroke-width="{stroke_w:.3}" />"##
        );
    }
    let _ = writeln!(svg, "  </g>");
    let _ = write!(svg, "</svg>");

    Ok(ProjectedSvg {
        svg,
        visible_count,
        hidden_count,
        width_mm,
        height_mm,
        bounds_2d: bounds,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn default_up_picks_non_parallel_axis() {
        let top_up = default_up([0.0, 0.0, -1.0]);
        assert!((top_up.y - 1.0).abs() < 1e-12 && top_up.z.abs() < 1e-12);

        let bottom_up = default_up([0.0, 0.0, 1.0]);
        assert!((bottom_up.y + 1.0).abs() < 1e-12 && bottom_up.z.abs() < 1e-12);

        let front_up = default_up([0.0, 1.0, 0.0]);
        assert!((front_up.z - 1.0).abs() < 1e-12);
    }

    #[test]
    fn custom_direction_without_up_uses_derived_up() {
        let body = solidcore_ops::body::make_box([0.0, 0.0, 0.0], [20.0, 10.0, 5.0]).unwrap();
        let (record, _) = body.to_record().unwrap();
        let top = project_record_svg(&record, Some("top"), None, None, true).unwrap();
        let custom = project_record_svg(&record, Some("iso"), Some([0.0, 0.0, -1.0]), None, true).unwrap();
        let iso = project_record_svg(&record, Some("iso"), None, None, true).unwrap();
        assert_eq!(custom.svg, top.svg);
        assert_ne!(custom.svg, iso.svg);
    }
}
