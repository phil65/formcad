//! Recognizes analytic geometry stored as NURBS. solidcore makes the side of an extruded circle or
//! arc (a sketch hole, a rounded rectangle's corner) a rational spline surface, its rims rational
//! spline curves and its seams straight splines; reporting them as a cylinder, circles and lines
//! lets selectors (`cylindrical`, `radius`, `circles`, `vertical`), drawings and DFM treat them like
//! the faces and edges of a `cylinder` primitive.

/// A cylinder found in a spline surface: a point on its axis, the unit axis and the radius (mm).
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct CylinderFit {
    pub origin: [f64; 3],
    pub axis: [f64; 3],
    pub radius: f64,
}

/// Samples per direction for checking a candidate (the circle points come from the same grid).
const GRID: usize = 7;

fn sub(a: [f64; 3], b: [f64; 3]) -> [f64; 3] {
    [a[0] - b[0], a[1] - b[1], a[2] - b[2]]
}

fn dot(a: [f64; 3], b: [f64; 3]) -> f64 {
    a[0] * b[0] + a[1] * b[1] + a[2] * b[2]
}

fn cross(a: [f64; 3], b: [f64; 3]) -> [f64; 3] {
    [
        a[1] * b[2] - a[2] * b[1],
        a[2] * b[0] - a[0] * b[2],
        a[0] * b[1] - a[1] * b[0],
    ]
}

fn len(a: [f64; 3]) -> f64 {
    dot(a, a).sqrt()
}

/// The knot span index `i` with `knots[i] <= t < knots[i + 1]` (the last non-empty span at the end).
fn find_span(knots: &[f64], degree: usize, t: f64) -> usize {
    let n = knots.len() - degree - 2; // last control point index
    if t >= knots[n + 1] {
        return n;
    }
    let mut span = degree;
    while span < n && t >= knots[span + 1] {
        span += 1;
    }
    span
}

/// The B-spline basis functions of `degree` that are non-zero at `t` (Piegl & Tiller A2.2).
fn basis(knots: &[f64], degree: usize, span: usize, t: f64) -> Vec<f64> {
    let mut n = vec![0.0; degree + 1];
    let mut left = vec![0.0; degree + 1];
    let mut right = vec![0.0; degree + 1];
    n[0] = 1.0;
    for j in 1..=degree {
        left[j] = t - knots[span + 1 - j];
        right[j] = knots[span + j] - t;
        let mut saved = 0.0;
        for r in 0..j {
            let denom = right[r + 1] + left[j - r];
            let temp = if denom.abs() > 0.0 { n[r] / denom } else { 0.0 };
            n[r] = saved + right[r + 1] * temp;
            saved = left[j - r] * temp;
        }
        n[j] = saved;
    }
    n
}

/// A rational tensor-product surface (`homogeneous[i][j]`, i along u), ready to evaluate.
struct Rational<'a> {
    u_knots: &'a [f64],
    v_knots: &'a [f64],
    points: &'a [Vec<[f64; 4]>],
    pu: usize,
    pv: usize,
}

impl<'a> Rational<'a> {
    fn new(u_knots: &'a [f64], v_knots: &'a [f64], points: &'a [Vec<[f64; 4]>]) -> Option<Self> {
        let nu = points.len();
        let nv = points.first()?.len();
        if nu == 0 || nv == 0 || points.iter().any(|row| row.len() != nv) {
            return None;
        }
        // knots = control points + degree + 1
        let pu = u_knots.len().checked_sub(nu + 1)?;
        let pv = v_knots.len().checked_sub(nv + 1)?;
        if pu == 0 || pv == 0 || pu >= nu || pv >= nv {
            return None;
        }
        Some(Self { u_knots, v_knots, points, pu, pv })
    }

    fn u_range(&self) -> (f64, f64) {
        (self.u_knots[self.pu], self.u_knots[self.u_knots.len() - self.pu - 1])
    }

    fn v_range(&self) -> (f64, f64) {
        (self.v_knots[self.pv], self.v_knots[self.v_knots.len() - self.pv - 1])
    }

    fn eval(&self, u: f64, v: f64) -> Option<[f64; 3]> {
        let su = find_span(self.u_knots, self.pu, u);
        let sv = find_span(self.v_knots, self.pv, v);
        let bu = basis(self.u_knots, self.pu, su, u);
        let bv = basis(self.v_knots, self.pv, sv, v);
        let mut acc = [0.0; 4];
        for (a, nu) in bu.iter().enumerate() {
            let row = &self.points[su - self.pu + a];
            for (b, nv) in bv.iter().enumerate() {
                let p = row[sv - self.pv + b];
                let w = nu * nv;
                for k in 0..4 {
                    acc[k] += w * p[k];
                }
            }
        }
        if !(acc[3].abs() > 1e-300) {
            return None;
        }
        let p = [acc[0] / acc[3], acc[1] / acc[3], acc[2] / acc[3]];
        p.iter().all(|c| c.is_finite()).then_some(p)
    }
}

/// The circle through three points: centre, radius and unit normal, `None` when they are
/// (nearly) on one line.
fn circumcircle(a: [f64; 3], b: [f64; 3], c: [f64; 3]) -> Option<([f64; 3], f64, [f64; 3])> {
    let ab = sub(b, a);
    let ac = sub(c, a);
    let n = cross(ab, ac);
    let n2 = dot(n, n);
    let scale = dot(ab, ab).max(dot(ac, ac));
    if !(n2 > 1e-18 * scale * scale) {
        return None;
    }
    // centre = a + ((|ac|² (n × ab)) + (|ab|² (ac × n))) / (2 |n|²)
    let t1 = cross(n, ab);
    let t2 = cross(ac, n);
    let (lac, lab) = (dot(ac, ac), dot(ab, ab));
    let centre = [
        a[0] + (lac * t1[0] + lab * t2[0]) / (2.0 * n2),
        a[1] + (lac * t1[1] + lab * t2[1]) / (2.0 * n2),
        a[2] + (lac * t1[2] + lab * t2[2]) / (2.0 * n2),
    ];
    let nl = n2.sqrt();
    Some((centre, len(sub(a, centre)), [n[0] / nl, n[1] / nl, n[2] / nl]))
}

/// Whether the rational surface is (a piece of) a circular cylinder, and which: the circles run
/// along u or v, the rulings along the other direction. Every sample of a 7 x 7 grid must lie at
/// the radius from the axis within 1e-7 of the radius (exact NURBS circles are far closer).
pub fn rational_cylinder(
    u_knots: &[f64],
    v_knots: &[f64],
    homogeneous: &[Vec<[f64; 4]>],
) -> Option<CylinderFit> {
    let s = Rational::new(u_knots, v_knots, homogeneous)?;
    let (u0, u1) = s.u_range();
    let (v0, v1) = s.v_range();
    if !(u1 > u0 && v1 > v0) {
        return None;
    }
    let at = |i: usize, lo: f64, hi: f64| lo + (hi - lo) * i as f64 / (GRID - 1) as f64;
    let mut grid = vec![[0.0; 3]; GRID * GRID];
    for i in 0..GRID {
        for j in 0..GRID {
            grid[i * GRID + j] = s.eval(at(i, u0, u1), at(j, v0, v1))?;
        }
    }
    let point = |i: usize, j: usize| grid[i * GRID + j];
    // Circles along u (fixed v = column 0) or along v (fixed u = row 0); points at 0, 1/3 and 2/3
    // of the range, so a full circle (first sample = last) still gives three distinct points
    let candidates = [
        (point(0, 0), point(2, 0), point(4, 0)),
        (point(0, 0), point(0, 2), point(0, 4)),
    ];
    for (a, b, c) in candidates {
        let Some((centre, radius, axis)) = circumcircle(a, b, c) else {
            continue;
        };
        if !(radius.is_finite() && radius > 1e-9 && radius < 1e9) {
            continue;
        }
        let tol = 1e-7 * radius.max(1.0);
        let on = grid.iter().all(|&p| {
            let d = sub(p, centre);
            let along = dot(d, axis);
            let off = [d[0] - along * axis[0], d[1] - along * axis[1], d[2] - along * axis[2]];
            (len(off) - radius).abs() <= tol
        });
        if on {
            return Some(CylinderFit { origin: centre, axis, radius });
        }
    }
    None
}

/// What a spline edge curve really is.
#[derive(Debug, Clone, Copy, PartialEq)]
pub enum CurveFit {
    /// A straight segment.
    Line,
    /// A circle or arc: centre, unit axis (normal of its plane) and radius (mm).
    Circle { center: [f64; 3], axis: [f64; 3], radius: f64 },
}

/// Samples along a curve for checking it.
const CURVE_SAMPLES: usize = 9;

/// Whether a (rational) spline curve is a straight line or a circular arc, from 9 samples within
/// 1e-7 of its size. `homogeneous` holds `[x*w, y*w, z*w, w]` (`w = 1` for a plain spline).
pub fn spline_curve(knots: &[f64], homogeneous: &[[f64; 4]]) -> Option<CurveFit> {
    let n = homogeneous.len();
    let p = knots.len().checked_sub(n + 1)?;
    if n < 2 || p == 0 || p >= n {
        return None;
    }
    let (t0, t1) = (knots[p], knots[knots.len() - p - 1]);
    if !(t1 > t0) {
        return None;
    }
    let mut pts = [[0.0; 3]; CURVE_SAMPLES];
    for (i, out) in pts.iter_mut().enumerate() {
        let t = t0 + (t1 - t0) * i as f64 / (CURVE_SAMPLES - 1) as f64;
        let span = find_span(knots, p, t);
        let b = basis(knots, p, span, t);
        let mut acc = [0.0; 4];
        for (a, nb) in b.iter().enumerate() {
            let c = homogeneous[span - p + a];
            for k in 0..4 {
                acc[k] += nb * c[k];
            }
        }
        if !(acc[3].abs() > 1e-300) {
            return None;
        }
        *out = [acc[0] / acc[3], acc[1] / acc[3], acc[2] / acc[3]];
        if !out.iter().all(|c| c.is_finite()) {
            return None;
        }
    }
    // Straight: every sample on the line through the first sample and the one farthest from it
    let far = pts.iter().copied().max_by(|a, b| {
        len(sub(*a, pts[0])).total_cmp(&len(sub(*b, pts[0])))
    })?;
    let span = len(sub(far, pts[0]));
    if !(span > 1e-9) {
        return None;
    }
    let dir = [(far[0] - pts[0][0]) / span, (far[1] - pts[0][1]) / span, (far[2] - pts[0][2]) / span];
    let tol = 1e-7 * span.max(1.0);
    let straight = pts.iter().all(|&q| {
        let d = sub(q, pts[0]);
        len(cross(d, dir)) <= tol
    });
    if straight {
        return Some(CurveFit::Line);
    }
    // Circular: samples at 0, 3/8 and 6/8 of the range give the circle (distinct on a full circle)
    let (center, radius, axis) = circumcircle(pts[0], pts[3], pts[6])?;
    if !(radius.is_finite() && radius > 1e-9 && radius < 1e9) {
        return None;
    }
    let tol = 1e-7 * radius.max(1.0);
    let round = pts.iter().all(|&q| {
        let d = sub(q, center);
        dot(d, axis).abs() <= tol && (len(d) - radius).abs() <= tol
    });
    round.then_some(CurveFit::Circle { center, axis, radius })
}

#[cfg(test)]
mod tests {
    use super::*;

    /// A quarter of the unit-radius cylinder around Z, z = 0..2: the exact rational quarter
    /// circle (degree 2, middle weight √½) along u, a line along v.
    fn quarter_cylinder(r: f64) -> (Vec<f64>, Vec<f64>, Vec<Vec<[f64; 4]>>) {
        let w = std::f64::consts::FRAC_1_SQRT_2;
        let circle = [[r, 0.0, 1.0], [r, r, w], [0.0, r, 1.0]];
        let rows = circle
            .iter()
            .map(|&[x, y, wt]| {
                vec![[x * wt, y * wt, 0.0, wt], [x * wt, y * wt, 2.0 * wt, wt]]
            })
            .collect();
        (vec![0.0, 0.0, 0.0, 1.0, 1.0, 1.0], vec![0.0, 0.0, 1.0, 1.0], rows)
    }

    #[test]
    fn finds_a_rational_quarter_cylinder() {
        let (uk, vk, pts) = quarter_cylinder(5.0);
        let fit = rational_cylinder(&uk, &vk, &pts).expect("a cylinder");
        assert!((fit.radius - 5.0).abs() < 1e-9);
        assert!((fit.axis[2].abs() - 1.0).abs() < 1e-9);
        assert!(fit.origin[0].abs() < 1e-9 && fit.origin[1].abs() < 1e-9);
    }

    #[test]
    fn rejects_a_non_circular_arc() {
        let (uk, vk, mut pts) = quarter_cylinder(5.0);
        // a middle weight of 1 makes a parabola, not a circle
        pts[1] = vec![[5.0, 5.0, 0.0, 1.0], [5.0, 5.0, 2.0, 1.0]];
        assert_eq!(rational_cylinder(&uk, &vk, &pts), None);
    }

    #[test]
    fn finds_a_rational_quarter_circle_and_a_line() {
        let w = std::f64::consts::FRAC_1_SQRT_2;
        let arc = [[3.0, 0.0, 1.0, 1.0], [3.0 * w, 3.0 * w, w, w], [0.0, 3.0, 1.0, 1.0]];
        match spline_curve(&[0.0, 0.0, 0.0, 1.0, 1.0, 1.0], &arc) {
            Some(CurveFit::Circle { center, radius, axis }) => {
                assert!((radius - 3.0).abs() < 1e-9);
                assert!((center[2] - 1.0).abs() < 1e-9 && (axis[2].abs() - 1.0).abs() < 1e-9);
            }
            other => panic!("expected a circle, got {other:?}"),
        }
        let line = [[0.0, 0.0, 0.0, 1.0], [0.0, 0.0, 5.0, 1.0]];
        assert_eq!(spline_curve(&[0.0, 0.0, 1.0, 1.0], &line), Some(CurveFit::Line));
        let parabola = [[0.0, 0.0, 0.0, 1.0], [1.0, 2.0, 0.0, 1.0], [2.0, 0.0, 0.0, 1.0]];
        assert_eq!(spline_curve(&[0.0, 0.0, 0.0, 1.0, 1.0, 1.0], &parabola), None);
    }

    #[test]
    fn rejects_degree_at_or_above_control_point_count() {
        // n = 2 control points, 5 knots -> p = 5 - 3 = 2 >= n (must not panic)
        let line = [[0.0, 0.0, 0.0, 1.0], [1.0, 0.0, 0.0, 1.0]];
        assert_eq!(spline_curve(&[0.0, 0.0, 0.0, 1.0, 1.0], &line), None);
        assert_eq!(spline_curve(&[0.0, 0.0, 0.0, 0.5, 1.0, 1.0], &line), None);

        // nu = 2, nv = 2 with pu = 2 >= nu or pv = 2 >= nv (must not panic)
        let grid = vec![
            vec![[0.0, 0.0, 0.0, 1.0], [0.0, 1.0, 0.0, 1.0]],
            vec![[1.0, 0.0, 0.0, 1.0], [1.0, 1.0, 0.0, 1.0]],
        ];
        assert_eq!(
            rational_cylinder(&[0.0, 0.0, 0.0, 1.0, 1.0], &[0.0, 0.0, 1.0, 1.0], &grid),
            None
        );
        assert_eq!(
            rational_cylinder(&[0.0, 0.0, 1.0, 1.0], &[0.0, 0.0, 0.0, 1.0, 1.0], &grid),
            None
        );
    }
}
