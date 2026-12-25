//! The sections of a loft, matched so that its walls join the points that belong together.
//!
//! `sweep::loft` joins the curves of the sections in the order given: a wall runs from curve `i` of
//! one section to curve `i` of the next. Sections drawn separately seldom agree in that: a rectangle
//! has four curves and a circle one, a polygon may start at another corner, and a section on a plane
//! that faces the other way runs round the other way.

use solidcore_ops::sweep::{Curve as SweepCurve, LoftSection, match_loft_sections};
use solidcore_record::{Loop2, Plane, Region2, Seg2, Vec2, Vec3};

use crate::profile::reverse_loop;

/// The most curves a matched section may have.
const MAX_SEGMENTS: usize = 4096;

/// The curves of each section for `sweep::loft`, its loops (outer, then the holes) matched one by
/// one. Sections with unlike numbers of loops are passed on as they are: the loft refuses them.
pub fn section_curves(sections: &[(Plane, Region2)]) -> Result<Vec<Vec<SweepCurve>>, String> {
    let mut loops: Vec<Vec<Loop2>> = sections
        .iter()
        .map(|(_, r)| std::iter::once(&r.outer).chain(&r.holes).cloned().collect())
        .collect();
    let planes: Vec<Plane> = sections.iter().map(|(p, _)| *p).collect();
    if loops.iter().all(|l| l.len() == loops[0].len()) {
        for i in 0..loops[0].len() {
            let given: Vec<Loop2> = loops.iter().map(|l| l[i].clone()).collect();
            for (section, matched) in loops.iter_mut().zip(match_loops(&planes, given)?) {
                section[i] = matched;
            }
        }
    }
    planes
        .iter()
        .zip(&loops)
        .map(|(plane, loops)| {
            loops
                .iter()
                .flat_map(|l| &l.segs)
                .map(|seg| SweepCurve::from_seg2(seg, plane))
                .collect::<Option<Vec<_>>>()
                .ok_or_else(|| "failed to convert 2D profile segment to 3D curve".to_string())
        })
        .collect()
}

/// One loop of every section, matched. Loops of as many curves each are only turned round and
/// started where their corners lie nearest to those of the loop before; others are cut to the
/// same number of curves by the kernel.
fn match_loops(planes: &[Plane], loops: Vec<Loop2>) -> Result<Vec<Loop2>, String> {
    if loops.iter().all(|l| l.segs.len() == loops[0].segs.len()) {
        return Ok(line_up(planes, loops));
    }
    let sections: Vec<LoftSection> = planes
        .iter()
        .zip(&loops)
        .map(|(plane, l)| LoftSection { plane: orthonormal(plane), segs: l.segs.clone() })
        .collect();
    match match_loft_sections(&sections, MAX_SEGMENTS).map_err(|e| e.to_string())? {
        Some(matched) => Ok(matched.into_iter().map(|m| Loop2 { segs: m.segs }).collect()),
        None => Err(format!(
            "the sections have too many corners to match (at most {MAX_SEGMENTS}): draw them with fewer points, or with as many each"
        )),
    }
}

/// Loops of as many curves each, wound the same way round the loft and started at the corners that
/// lie nearest to those of the loop before. A loop that already does stays as it is.
fn line_up(planes: &[Plane], loops: Vec<Loop2>) -> Vec<Loop2> {
    let mut out: Vec<Loop2> = Vec::with_capacity(loops.len());
    // How the loop before faces, a direction in its plane carried along the loft, its middle, and
    // its corners from there
    let mut before: Option<(Vec3, Vec3, Vec3, Vec<[f64; 2]>)> = None;
    for (plane, given) in planes.iter().zip(loops) {
        let mut lp = given;
        let n = lp.segs.len();
        let mut normal = unit(cross(plane.x, plane.y));
        let mut axis = unit(plane.x);
        let middle = middle_of(plane, &lp);
        if let Some((normal_before, axis_before, middle_before, _)) = &before {
            // The normals point to opposite sides of the step between the sections: this one is
            // drawn from the other side
            let step = sub(middle, *middle_before);
            if dot(*normal_before, step) * dot(normal, step) < 0.0 {
                normal = scale(normal, -1.0);
                lp = reverse_loop(lp);
            }
            axis = carried(*axis_before, *normal_before, normal);
        }
        let side = cross(normal, axis);
        let mut corners: Vec<[f64; 2]> = lp
            .segs
            .iter()
            .map(|s| {
                let d = sub(at(plane, start_of(s)), middle);
                [dot(d, axis), dot(d, side)]
            })
            .collect();
        if let Some((_, _, _, corners_before)) = &before {
            // Nearest: the least sum of squared distances, which is the greatest sum of products
            let fit = |k: usize| -> f64 {
                (0..n).map(|i| {
                    let (a, b) = (corners_before[i], corners[(i + k) % n]);
                    a[0] * b[0] + a[1] * b[1]
                }).sum()
            };
            let given_fit = fit(0);
            let (mut start, mut best) = (0, given_fit + 1e-9 * given_fit.abs().max(1.0));
            for k in 1..n {
                let f = fit(k);
                if f > best {
                    (start, best) = (k, f + 1e-9 * f.abs().max(1.0));
                }
            }
            lp.segs.rotate_left(start);
            corners.rotate_left(start);
        }
        before = Some((normal, axis, middle, corners));
        out.push(lp);
    }
    out
}

/// Where two neighbouring sections run through each other, if any do: their planes cross on a line
/// that both outlines reach across. Outlines that only touch, as at the inside of a bend, do not.
pub fn sections_cross(sections: &[(Plane, Region2)]) -> Option<Vec3> {
    let outlines: Vec<(Vec3, Vec<Vec3>)> = sections
        .iter()
        .map(|(p, r)| (unit(cross(p.x, p.y)), r.outer.segs.iter().flat_map(|s| points_of(s, p)).collect()))
        .collect();
    outlines.windows(2).find_map(|pair| {
        let [(na, a), (nb, b)] = pair else { return None };
        let line = cross(*na, *nb);
        if dot(line, line).sqrt() < 1e-6 {
            return None;
        }
        let line = unit(line);
        let size = a.iter().chain(b).map(|p| dot(sub(*p, a[0]), sub(*p, a[0]))).fold(0.0, f64::max).sqrt();
        let near = 1e-6 * size;
        let (on_a, on_b) = (stretches(a, *nb, b[0], line, near), stretches(b, *na, a[0], line, near));
        on_a.iter().find_map(|(a0, a1, at)| {
            let shared = |&&(b0, b1, _): &&(f64, f64, Vec3)| a1.min(b1) - a0.max(b0) > near;
            let (b0, b1, _) = on_b.iter().find(shared)?;
            Some(add(*at, scale(line, 0.5 * (a0.max(*b0) + a1.min(*b1)))))
        })
    })
}

/// The stretches of the plane through `on` with the normal `n` inside a closed outline that lies in
/// a plane of its own, along the unit direction `line` both planes share: from, to, and the point
/// at 0. None where the outline has no points clearly on both sides.
fn stretches(outline: &[Vec3], n: Vec3, on: Vec3, line: Vec3, near: f64) -> Vec<(f64, f64, Vec3)> {
    let height = |p: Vec3| dot(sub(p, on), n);
    let (low, high) = outline.iter().map(|p| height(*p)).fold((0.0f64, 0.0f64), |(l, h), d| (l.min(d), h.max(d)));
    if low > -near || high < near {
        return Vec::new();
    }
    let mut hits: Vec<(f64, Vec3)> = Vec::new();
    for (i, &p) in outline.iter().enumerate() {
        let q = outline[(i + 1) % outline.len()];
        let (dp, dq) = (height(p), height(q));
        if (dp < 0.0) != (dq < 0.0) {
            let hit = add(p, scale(sub(q, p), dp / (dp - dq)));
            hits.push((dot(hit, line), hit));
        }
    }
    hits.sort_by(|a, b| a.0.total_cmp(&b.0));
    hits.chunks_exact(2).map(|h| (h[0].0, h[1].0, sub(h[0].1, scale(line, h[0].0)))).collect()
}

/// Points along a segment from its start, without its end: its corners, or as many on a curve that
/// they stand for it.
fn points_of(s: &Seg2, plane: &Plane) -> Vec<Vec3> {
    let on = |x: f64, y: f64| at(plane, Vec2::new(x, y));
    match s {
        Seg2::Arc { center, radius, start, sweep } => (0..32)
            .map(|i| start + sweep * f64::from(i) / 32.0)
            .map(|t| on(center.x + radius * t.cos(), center.y + radius * t.sin()))
            .collect(),
        Seg2::Cubic { p0, p1, p2, p3 } => (0..32)
            .map(|i| f64::from(i) / 32.0)
            .map(|t| {
                let u = 1.0 - t;
                let mix = |a: f64, b: f64, c: f64, d: f64| {
                    u * u * u * a + 3.0 * u * u * t * b + 3.0 * u * t * t * c + t * t * t * d
                };
                on(mix(p0.x, p1.x, p2.x, p3.x), mix(p0.y, p1.y, p2.y, p3.y))
            })
            .collect(),
        _ => vec![at(plane, start_of(s))],
    }
}

/// `axis` turned by the least rotation that takes the unit normal `from` onto `to`.
fn carried(axis: Vec3, from: Vec3, to: Vec3) -> Vec3 {
    let (turn, c) = (cross(from, to), dot(from, to));
    if c <= -1.0 + 1e-9 {
        // Half a turn has no least rotation: about the axis itself
        return axis;
    }
    let a = add(add(scale(axis, c), cross(turn, axis)), scale(turn, dot(turn, axis) / (1.0 + c)));
    unit(a)
}

/// The plane with perpendicular unit axes: the kernel matches sections in such planes only.
fn orthonormal(p: &Plane) -> Plane {
    let x = unit(p.x);
    Plane { origin: p.origin, x, y: cross(unit(cross(p.x, p.y)), x) }
}

/// The middle of the loop's corners, or of its circle.
fn middle_of(plane: &Plane, l: &Loop2) -> Vec3 {
    if let [Seg2::Arc { center, .. }] = l.segs.as_slice() {
        return at(plane, *center);
    }
    let sum = l.segs.iter().fold(Vec3::new(0.0, 0.0, 0.0), |s, seg| add(s, at(plane, start_of(seg))));
    scale(sum, 1.0 / l.segs.len().max(1) as f64)
}

fn start_of(s: &Seg2) -> Vec2 {
    match s {
        Seg2::Line { a, .. } | Seg2::Conic { a, .. } => *a,
        Seg2::Arc { center, radius, start, .. } => {
            Vec2::new(center.x + radius * start.cos(), center.y + radius * start.sin())
        }
        Seg2::Cubic { p0, .. } => *p0,
        Seg2::Bezier { p, .. } => p[0],
    }
}

fn at(p: &Plane, v: Vec2) -> Vec3 {
    add(p.origin, add(scale(p.x, v.x), scale(p.y, v.y)))
}

fn add(a: Vec3, b: Vec3) -> Vec3 {
    Vec3::new(a.x + b.x, a.y + b.y, a.z + b.z)
}

fn sub(a: Vec3, b: Vec3) -> Vec3 {
    add(a, scale(b, -1.0))
}

fn scale(a: Vec3, k: f64) -> Vec3 {
    Vec3::new(a.x * k, a.y * k, a.z * k)
}

fn dot(a: Vec3, b: Vec3) -> f64 {
    a.x * b.x + a.y * b.y + a.z * b.z
}

fn cross(a: Vec3, b: Vec3) -> Vec3 {
    Vec3::new(a.y * b.z - a.z * b.y, a.z * b.x - a.x * b.z, a.x * b.y - a.y * b.x)
}

fn unit(a: Vec3) -> Vec3 {
    scale(a, 1.0 / dot(a, a).sqrt())
}
