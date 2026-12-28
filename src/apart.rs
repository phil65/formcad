//! Whether the walls of a body are clear of each other, shown from their control points.
//!
//! The kernel's `Body::first_crossing` intersects every edge with every face near it, and in a loft
//! each edge has faces near it that only share a corner: about a millisecond for each of several per
//! edge. A curve or a surface lies in the hull of its control points, so two of them with a plane
//! between their hulls can't cross, which takes about a microsecond to see.

use solidcore_record::brep::{Brep, Curve, Loop, Surface};

type P3 = [f64; 3];
/// Homogeneous: `[x w, y w, z w, w]`.
type P4 = [f64; 4];

/// Points nearer than this are one (mm): far below the tolerance of the kernel's edges.
const SAME: f64 = 1e-8;
/// Parts this short (mm) are not cut further: what still meets there does meet.
const SHORTEST: f64 = 1e-4;
/// How many parts of a pair, and of all pairs, are looked at before it counts as not shown.
const MAX_PARTS: usize = 200;
const MAX_ALL_PARTS: usize = 20_000;

/// Whether no edge runs through a face it does not bound. `false` where that is not shown, so the
/// kernel has to look: walls that do cross, or a kind of surface that is not read here.
pub fn shown_apart(record: &Brep) -> bool {
    let edges: Option<Vec<(Vec<u32>, Piece)>> = record
        .edges
        .iter()
        .map(|e| {
            let net = curve_net(e.nurbs.as_deref().unwrap_or(&e.curve))?;
            let piece = Piece { ends: [true; 2], ..Piece::new(net.within_v(e.interval)?, None)? };
            Some((e.uses.iter().map(|u| u.face).collect(), piece))
        })
        .collect();
    let Some(edges) = edges else { return false };
    let faces: Option<Vec<Piece>> = record
        .faces
        .iter()
        .map(|f| match f.nurbs.as_deref().unwrap_or(&f.surface) {
            Surface::Plane { origin, u_axis, v_axis } => {
                // A flat face lies in the hull of its boundary
                let rim = f
                    .loops
                    .iter()
                    .filter_map(|l| match l {
                        Loop::Edges { edges } => Some(edges),
                        Loop::Vertex { .. } => None,
                    })
                    .flatten()
                    .flat_map(|e| edges[e.edge as usize].1.net.rows[0].iter().copied())
                    .collect();
                Piece::new(Net { rows: vec![rim], knots: [vec![], vec![]] }, Some((*origin, unit(cross(*u_axis, *v_axis))?)))
            }
            surface => {
                let net = surface_net(surface)?;
                let net = net.within_v(f.domain[1])?.turned().within_v(f.domain[0])?.turned();
                Piece::new(net, None)
            }
        })
        .collect();
    let Some(faces) = faces else { return false };

    // Pairs with overlapping boxes, by a sweep along the body's longest side
    let ends = |k: usize| faces.iter().fold((f64::MAX, f64::MIN), |(l, h), f| (l.min(f.low[k]), h.max(f.high[k])));
    let length = |k: usize| ends(k).1 - ends(k).0;
    let axis = (0..3).max_by(|&a, &b| length(a).total_cmp(&length(b))).unwrap_or(0);
    let mut order: Vec<usize> = (0..faces.len()).collect();
    order.sort_by(|&a, &b| faces[a].low[axis].total_cmp(&faces[b].low[axis]));
    let mut parts = 0;
    edges.iter().all(|(own, edge)| {
        order
            .iter()
            .take_while(|&&f| faces[f].low[axis] <= edge.high[axis])
            .filter(|&&f| edge.boxes_meet(&faces[f]) && !own.contains(&(f as u32)))
            .all(|&f| beside(edge, &faces[f]) || clear(edge, &faces[f], &mut parts))
    })
}

/// Whether a plane lies between an edge and a face, or between all their parts.
fn clear(edge: &Piece, face: &Piece, parts: &mut usize) -> bool {
    let limit = (*parts + MAX_PARTS).min(MAX_ALL_PARTS);
    let mut open = vec![(edge.clone(), face.clone())];
    while let Some((e, f)) = open.pop() {
        if *parts >= limit {
            return false;
        }
        *parts += 1;
        // The longer one in two; a flat face stays whole
        let halves = if f.flat.is_some() || e.size() > f.size() {
            e.halves().map(|h| h.map(|e| (e, f.clone())))
        } else {
            f.halves().map(|h| h.map(|f| (e.clone(), f)))
        };
        let Some(halves) = halves else { return false };
        open.extend(halves.into_iter().filter(|(e, f)| e.boxes_meet(f) && !beside(e, f)));
    }
    true
}

/// Whether a plane has an edge on one side and a face on the other: then so have the hulls of their
/// control points, and the two don't cross. They may touch where the edge ends, which is no
/// crossing, but not where it was only cut in two: it could go on through the face there.
fn beside(edge: &Piece, face: &Piece) -> bool {
    let (e, f) = (&edge.points, &face.points);
    let cut = [(0, edge.ends[0]), (e.len() - 1, edge.ends[1])];
    if let Some((at, n)) = face.flat {
        let height: Vec<f64> = e.iter().map(|p| dot(sub(*p, at), n)).collect();
        let over = |side: f64| {
            height.iter().all(|h| h * side > -SAME) && cut.iter().all(|&(i, end)| end || height[i] * side > SAME)
        };
        if over(1.0) || over(-1.0) || height.iter().all(|h| h.abs() < SAME) {
            return true;
        }
    }
    let near = |p: P3, q: P3| (0..3).all(|k| (p[k] - q[k]).abs() < SAME);
    match cut.iter().find(|&&(i, end)| end && f.iter().any(|q| near(e[i], *q))) {
        // From the shared corner: the face's points on the one side, the edge's on the other
        Some(&(i, _)) => {
            let ray = |p: &P3| if near(*p, e[i]) { None } else { unit(sub(*p, e[i])) };
            let (from, to): (Vec<P3>, Vec<P3>) = (e.iter().filter_map(ray).collect(), f.iter().filter_map(ray).collect());
            let away: Vec<P3> = to.into_iter().chain(from.iter().map(|r| scale(*r, -1.0))).collect();
            one_side(&[[0.0; 3]], &away)
        }
        None => one_side(e, f),
    }
}

/// Whether some direction has all of `b` beyond all of `a`: the shortest way from the hull of `a` to
/// that of `b` is one unless they meet (Gilbert's algorithm, stopped early).
fn one_side(a: &[P3], b: &[P3]) -> bool {
    let far = |points: &[P3], d: P3, side: f64| {
        let first = (points[0], dot(points[0], d) * side);
        points.iter().fold(first, |best, p| {
            let h = dot(*p, d) * side;
            if h > best.1 { (*p, h) } else { best }
        }).0
    };
    if a.is_empty() || b.is_empty() {
        return true;
    }
    let mut x = sub(b[0], a[0]);
    for _ in 0..60 {
        let worst = sub(far(b, x, -1.0), far(a, x, 1.0));
        if dot(worst, x) > 1e-7 * dot(x, x).sqrt() {
            return true;
        }
        let step = sub(worst, x);
        let s = (-dot(x, step) / dot(step, step)).clamp(0.0, 1.0);
        x = [x[0] + s * step[0], x[1] + s * step[1], x[2] + s * step[2]];
        if s <= 0.0 || dot(x, x) < 1e-16 {
            return false;
        }
    }
    false
}

/// A curve (one row) or a surface, or a part of one, by its control points.
#[derive(Clone)]
struct Net {
    /// Rows along u, each along v.
    rows: Vec<Vec<P4>>,
    /// Along u and along v.
    knots: [Vec<f64>; 2],
}

impl Net {
    /// The part between two parameters along v.
    fn within_v(self, [from, to]: [f64; 2]) -> Option<Self> {
        let k = &self.knots[1];
        let (first, last) = (*k.first()?, *k.last()?);
        let near = 1e-12 * (last - first).abs();
        let mut net = self;
        if from > first + near {
            net = net.split_v(from)?.1;
        }
        if to < last - near {
            net = net.split_v(to)?.0;
        }
        Some(net)
    }

    /// The same surface with u and v exchanged.
    fn turned(self) -> Self {
        let [u, v] = self.knots;
        let rows = (0..self.rows[0].len()).map(|j| self.rows.iter().map(|r| r[j]).collect()).collect();
        Net { rows, knots: [v, u] }
    }

    /// Both parts at the parameter `t` along v (Boehm's knot insertion, up to the full multiplicity).
    fn split_v(&self, t: f64) -> Option<(Self, Self)> {
        let mut knots = self.knots[1].clone();
        let mut rows = self.rows.clone();
        let degree = knots.len().checked_sub(rows[0].len() + 1).filter(|d| *d > 0)?;
        let there = knots.iter().filter(|k| **k == t).count();
        for _ in there..degree {
            let span = knots.iter().rposition(|k| *k <= t)?;
            for row in &mut rows {
                *row = (0..=row.len())
                    .map(|i| {
                        if i + degree <= span {
                            return row[i];
                        }
                        let (Some(&a), Some(&b)) = (knots.get(i), knots.get(i + degree)) else { return row[i - 1] };
                        if i > span || b <= a {
                            return row[i - 1];
                        }
                        let s = (t - a) / (b - a);
                        [0, 1, 2, 3].map(|c| (1.0 - s) * row[i - 1][c] + s * row[i][c])
                    })
                    .collect();
            }
            knots.insert(span + 1, t);
        }
        let first = knots.iter().position(|k| *k >= t)?;
        let last = knots.iter().rposition(|k| *k <= t)?;
        // The control point on the curve at `t` ends the one part and starts the other
        let on = last.checked_sub(degree)?;
        if first == 0 || on == 0 || on + 1 >= rows[0].len() {
            return None;
        }
        let part = |from: usize, to: usize, k: Vec<f64>| Net {
            rows: rows.iter().map(|r| r[from..to].to_vec()).collect(),
            knots: [self.knots[0].clone(), k],
        };
        let ends = |t: f64| std::iter::repeat_n(t, degree + 1);
        let before = knots[..first].iter().copied().chain(ends(t)).collect();
        let after = ends(t).chain(knots[last + 1..].iter().copied()).collect();
        Some((part(0, on + 1, before), part(on, rows[0].len(), after)))
    }
}

/// A net with its points in space, their box, and the plane of a flat face.
#[derive(Clone)]
struct Piece {
    net: Net,
    points: Vec<P3>,
    low: P3,
    high: P3,
    flat: Option<(P3, P3)>,
    /// Of an edge: whether its first and last point are ends of the edge, not cuts.
    ends: [bool; 2],
}

impl Piece {
    /// `None` for weights that let the shape out of the hull of its points.
    fn new(net: Net, flat: Option<(P3, P3)>) -> Option<Self> {
        let points: Option<Vec<P3>> = net
            .rows
            .iter()
            .flatten()
            .map(|&[x, y, z, w]| {
                let p = [x / w, y / w, z / w];
                (w > 0.0 && p.iter().all(|c| c.is_finite())).then_some(p)
            })
            .collect();
        let points = points.filter(|p| !p.is_empty())?;
        let (mut low, mut high) = (points[0], points[0]);
        for p in &points {
            for k in 0..3 {
                low[k] = low[k].min(p[k]);
                high[k] = high[k].max(p[k]);
            }
        }
        Some(Self { net, points, low, high, flat, ends: [false; 2] })
    }

    fn size(&self) -> f64 {
        let d = sub(self.high, self.low);
        dot(d, d)
    }

    fn boxes_meet(&self, other: &Self) -> bool {
        (0..3).all(|k| self.low[k] <= other.high[k] && other.low[k] <= self.high[k])
    }

    /// Its two parts, cut across the longer side of a surface; `None` when it is too small to cut.
    fn halves(&self) -> Option<[Self; 2]> {
        if self.size() < SHORTEST * SHORTEST {
            return None;
        }
        let rows = &self.net.rows;
        let reach = |a: P4, b: P4| {
            let d = sub([a[0] / a[3], a[1] / a[3], a[2] / a[3]], [b[0] / b[3], b[1] / b[3], b[2] / b[3]]);
            dot(d, d)
        };
        let along_v: f64 = rows.iter().map(|r| r.windows(2).map(|p| reach(p[0], p[1]).sqrt()).sum()).fold(0.0, f64::max);
        let along_u: f64 = rows.windows(2).map(|r| r[0].iter().zip(&r[1]).map(|(a, b)| reach(*a, *b).sqrt()).fold(0.0, f64::max)).sum();
        let (a, b) = if along_u > along_v {
            let (a, b) = self.net.clone().turned().halves_v()?;
            (a.turned(), b.turned())
        } else {
            self.net.halves_v()?
        };
        let [start, end] = self.ends;
        Some([
            Self { ends: [start, false], ..Self::new(a, self.flat)? },
            Self { ends: [false, end], ..Self::new(b, self.flat)? },
        ])
    }
}

impl Net {
    /// Both parts along v, cut at the middle one of its inner knots, else a little off the middle: there
    /// a symmetric part is likely to touch something.
    fn halves_v(&self) -> Option<(Self, Self)> {
        let k = &self.knots[1];
        let (first, last) = (*k.first()?, *k.last()?);
        let mut inner: Vec<f64> = k.iter().copied().filter(|t| *t > first && *t < last).collect();
        inner.dedup();
        self.split_v(inner.get(inner.len() / 2).copied().unwrap_or(first + 0.47 * (last - first)))
    }
}

fn curve_net(c: &Curve) -> Option<Net> {
    let row = |points: Vec<P4>, knots: &[f64]| Net { rows: vec![points], knots: [vec![], knots.to_vec()] };
    Some(match c {
        Curve::Line { start, end } => row(vec![plain(start), plain(end)], &[0.0, 0.0, 1.0, 1.0]),
        Curve::Spline { knots, points } => row(points.iter().map(plain).collect(), knots),
        Curve::RationalSpline { knots, homogeneous } => row(homogeneous.clone(), knots),
        _ => return None,
    })
}

fn surface_net(s: &Surface) -> Option<Net> {
    let (rows, u, v) = match s {
        Surface::Spline { u_knots, v_knots, points } => {
            (points.iter().map(|r| r.iter().map(plain).collect()).collect(), u_knots, v_knots)
        }
        Surface::RationalSpline { u_knots, v_knots, homogeneous } => (homogeneous.clone(), u_knots, v_knots),
        _ => return None,
    };
    Some(Net { rows, knots: [u.clone(), v.clone()] })
}

fn plain(p: &P3) -> P4 {
    [p[0], p[1], p[2], 1.0]
}

fn sub(a: P3, b: P3) -> P3 {
    [a[0] - b[0], a[1] - b[1], a[2] - b[2]]
}

fn scale(a: P3, k: f64) -> P3 {
    a.map(|c| c * k)
}

fn dot(a: P3, b: P3) -> f64 {
    a[0] * b[0] + a[1] * b[1] + a[2] * b[2]
}

fn cross(a: P3, b: P3) -> P3 {
    [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]]
}

fn unit(a: P3) -> Option<P3> {
    let l = dot(a, a).sqrt();
    (l > 0.0).then(|| scale(a, 1.0 / l))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::loft::section_curves;
    use solidcore_ops::sweep;
    use solidcore_record::{Loop2, Plane, Region2, Seg2, Vec2, Vec3};

    /// A regular polygon of `n` corners, its first at `turn` radians, on the level `z`.
    fn ngon(n: usize, radius: f64, turn: f64, z: f64) -> (Plane, Region2) {
        let corner = |i: usize| {
            let t = turn + std::f64::consts::TAU * i as f64 / n as f64;
            Vec2::new(radius * t.cos(), radius * t.sin())
        };
        let segs = (0..n).map(|i| Seg2::Line { a: corner(i), b: corner(i + 1) }).collect();
        let plane = Plane { origin: Vec3::new(0.0, 0.0, z), x: Vec3::new(1.0, 0.0, 0.0), y: Vec3::new(0.0, 1.0, 0.0) };
        (plane, Region2 { outer: Loop2 { segs }, holes: vec![] })
    }

    /// Whether the walls are shown apart, and whether the kernel finds a crossing.
    fn both(sections: &[(Plane, Region2)], degree: u32) -> (bool, bool) {
        let body = sweep::loft(&section_curves(sections).unwrap(), degree, true).unwrap();
        let (record, order) = body.to_record().unwrap();
        (shown_apart(&record), body.first_crossing(&order).unwrap().is_some())
    }

    #[test]
    fn walls_that_keep_clear_are_shown_apart() {
        for degree in [1, 3] {
            let twisted: Vec<_> = (0..5).map(|i| ngon(6, 10.0 + f64::from(i).sin(), 0.1 * f64::from(i), 4.0 * f64::from(i))).collect();
            assert_eq!(both(&twisted, degree), (true, false));
        }
    }

    #[test]
    fn walls_that_cross_are_not() {
        for degree in [1, 3] {
            // The third section back between the first two
            let back = [ngon(4, 10.0, 0.0, 0.0), ngon(4, 5.0, 0.0, 20.0), ngon(4, 8.0, 0.0, 10.0)];
            assert_eq!(both(&back, degree), (false, true));
        }
    }

    #[test]
    fn an_edge_through_the_spot_where_a_face_is_cut_is_seen() {
        let line = |a: P3, b: P3| {
            let net = curve_net(&Curve::Line { start: a, end: b }).unwrap();
            Piece { ends: [true; 2], ..Piece::new(net, None).unwrap() }
        };
        let patch = |flat: bool| {
            let points = vec![vec![[0.0, 0.0, 0.0], [0.0, 10.0, 0.0]], vec![[10.0, 0.0, 0.0], [10.0, 10.0, 0.0]]];
            let knots = vec![0.0, 0.0, 1.0, 1.0];
            let net = surface_net(&Surface::Spline { u_knots: knots.clone(), v_knots: knots, points }).unwrap();
            Piece::new(net, flat.then_some(([0.0; 3], [0.0, 0.0, 1.0]))).unwrap()
        };
        for flat in [false, true] {
            let face = patch(flat);
            // through the middle, and through the points where the two are cut
            for (x, y, below) in [(5.0, 5.0, 5.0), (4.7, 4.7, 4.7), (4.7, 5.3, 5.3)] {
                assert!(!clear(&line([x, y, -below], [x, y, 10.0 - below]), &face, &mut 0));
            }
            let shown = |a: P3, b: P3| beside(&line(a, b), &face) || clear(&line(a, b), &face, &mut 0);
            // beside it, from a corner of it, and ending in it: that is left to the kernel unless it is flat
            assert!(shown([11.0, 5.0, -5.0], [11.0, 5.0, 5.0]));
            assert!(shown([0.0; 3], [-3.0, -2.0, 1.0]));
            assert_eq!(shown([5.0, 5.0, 0.0], [5.0, 5.0, 9.0]), flat);
        }
    }
}
