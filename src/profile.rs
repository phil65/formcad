use std::f64::consts::{FRAC_PI_2, PI, TAU};

use serde::Deserialize;
use solidcore_ops::sweep::Curve as SweepCurve;
use solidcore_record::{Loop2, Plane, Region2, Seg2, Vec2, Vec3};

#[derive(Debug, Clone, Deserialize)]
#[serde(untagged)]
pub enum PlaneSpec {
    Named(String),
    Custom {
        origin: [f64; 3],
        x: [f64; 3],
        y: [f64; 3],
    },
}

impl Default for PlaneSpec {
    fn default() -> Self {
        Self::Named("XY".to_string())
    }
}

impl PlaneSpec {
    pub fn to_plane(&self) -> Result<Plane, String> {
        match self {
            PlaneSpec::Named(name) => {
                Plane::named(name).ok_or_else(|| format!("unknown plane '{name}' (use XY, XZ, YZ)"))
            }
            PlaneSpec::Custom { origin, x, y } => {
                if origin.iter().chain(x.iter()).chain(y.iter()).any(|v| !v.is_finite()) {
                    return Err("custom plane coordinates must be finite".into());
                }
                let xl = (x[0] * x[0] + x[1] * x[1] + x[2] * x[2]).sqrt();
                let yl = (y[0] * y[0] + y[1] * y[1] + y[2] * y[2]).sqrt();
                if xl <= 1e-12 || yl <= 1e-12 {
                    return Err("custom plane x and y axes must be non-zero".into());
                }
                let nx = x[1] * y[2] - x[2] * y[1];
                let ny = x[2] * y[0] - x[0] * y[2];
                let nz = x[0] * y[1] - x[1] * y[0];
                if (nx * nx + ny * ny + nz * nz).sqrt() <= 1e-12 {
                    return Err("custom plane x and y axes must not be collinear".into());
                }
                Ok(Plane {
                    origin: Vec3::new(origin[0], origin[1], origin[2]),
                    x: Vec3::new(x[0], x[1], x[2]),
                    y: Vec3::new(y[0], y[1], y[2]),
                })
            }
        }
    }
}

#[derive(Debug, Clone, Deserialize)]
#[serde(tag = "kind", rename_all = "camelCase")]
pub enum Seg2Spec {
    Line {
        a: [f64; 2],
        b: [f64; 2],
    },
    Arc {
        center: [f64; 2],
        radius: f64,
        start: f64,
        sweep: f64,
    },
    Cubic {
        p0: [f64; 2],
        p1: [f64; 2],
        p2: [f64; 2],
        p3: [f64; 2],
    },
}

#[derive(Debug, Clone, Deserialize)]
#[serde(tag = "kind", rename_all = "camelCase")]
pub enum LoopSpec {
    Rect {
        width: f64,
        height: f64,
        #[serde(default)]
        center: [f64; 2],
    },
    RoundedRect {
        width: f64,
        height: f64,
        radius: f64,
        #[serde(default)]
        center: [f64; 2],
    },
    Circle {
        radius: f64,
        #[serde(default)]
        center: [f64; 2],
    },
    Slot {
        length: f64,
        width: f64,
        #[serde(default)]
        center: [f64; 2],
    },
    Polygon {
        points: Vec<[f64; 2]>,
    },
    Segments {
        segments: Vec<Seg2Spec>,
    },
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ProfileSpec {
    #[serde(default)]
    pub plane: PlaneSpec,
    pub outer: LoopSpec,
    #[serde(default)]
    pub holes: Vec<LoopSpec>,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(tag = "kind", rename_all = "camelCase")]
pub enum Curve3Spec {
    Line {
        start: [f64; 3],
        end: [f64; 3],
    },
    Arc {
        center: [f64; 3],
        axis: [f64; 3],
        reference: [f64; 3],
        radius: f64,
        start: f64,
        end: f64,
    },
    Nurbs {
        degree: usize,
        points: Vec<[f64; 4]>,
        knots: Vec<f64>,
    },
}

impl Curve3Spec {
    pub fn to_sweep_curve(&self) -> SweepCurve {
        match self {
            Curve3Spec::Line { start, end } => SweepCurve::Line {
                start: *start,
                end: *end,
            },
            Curve3Spec::Arc {
                center,
                axis,
                reference,
                radius,
                start,
                end,
            } => SweepCurve::Arc {
                center: *center,
                axis: *axis,
                reference: *reference,
                radius: *radius,
                start: *start,
                end: *end,
            },
            Curve3Spec::Nurbs {
                degree,
                points,
                knots,
            } => SweepCurve::Nurbs {
                degree: *degree,
                points: points.clone(),
                knots: knots.clone(),
            },
        }
    }
}

fn reverse_seg2(seg: Seg2) -> Seg2 {
    match seg {
        Seg2::Line { a, b } => Seg2::Line { a: b, b: a },
        Seg2::Arc {
            center,
            radius,
            start,
            sweep,
        } => Seg2::Arc {
            center,
            radius,
            start: start + sweep,
            sweep: -sweep,
        },
        Seg2::Cubic { p0, p1, p2, p3 } => Seg2::Cubic {
            p0: p3,
            p1: p2,
            p2: p1,
            p3: p0,
        },
        Seg2::Conic { a, apex, b, w } => Seg2::Conic { a: b, apex, b: a, w },
        other => other,
    }
}

pub fn reverse_loop(l: Loop2) -> Loop2 {
    Loop2 {
        segs: l.segs.into_iter().rev().map(reverse_seg2).collect(),
    }
}

fn signed_area_pts(pts: &[[f64; 2]]) -> f64 {
    let n = pts.len();
    if n < 3 {
        return 0.0;
    }
    let mut sum = 0.0;
    for i in 0..n {
        let a = pts[i];
        let b = pts[(i + 1) % n];
        sum += a[0] * b[1] - b[0] * a[1];
    }
    0.5 * sum
}

fn build_rounded_rect_ccw(cx: f64, cy: f64, width: f64, height: f64, radius: f64) -> Result<Loop2, String> {
    if width <= 0.0 || height <= 0.0 {
        return Err("roundedRect width and height must be > 0".into());
    }
    let hw = width * 0.5;
    let hh = height * 0.5;
    let r = radius.clamp(0.0, hw.min(hh) * 0.999);
    if r <= 1e-9 {
        return Ok(Loop2::polygon(&[
            Vec2::new(cx - hw, cy - hh),
            Vec2::new(cx + hw, cy - hh),
            Vec2::new(cx + hw, cy + hh),
            Vec2::new(cx - hw, cy + hh),
        ]));
    }
    let x0 = cx - hw;
    let x1 = cx + hw;
    let y0 = cy - hh;
    let y1 = cy + hh;
    let mut segs = Vec::with_capacity(8);
    if hw - r > 1e-9 {
        segs.push(Seg2::Line {
            a: Vec2::new(x0 + r, y0),
            b: Vec2::new(x1 - r, y0),
        });
    }
    segs.push(Seg2::Arc {
        center: Vec2::new(x1 - r, y0 + r),
        radius: r,
        start: -FRAC_PI_2,
        sweep: FRAC_PI_2,
    });
    if hh - r > 1e-9 {
        segs.push(Seg2::Line {
            a: Vec2::new(x1, y0 + r),
            b: Vec2::new(x1, y1 - r),
        });
    }
    segs.push(Seg2::Arc {
        center: Vec2::new(x1 - r, y1 - r),
        radius: r,
        start: 0.0,
        sweep: FRAC_PI_2,
    });
    if hw - r > 1e-9 {
        segs.push(Seg2::Line {
            a: Vec2::new(x1 - r, y1),
            b: Vec2::new(x0 + r, y1),
        });
    }
    segs.push(Seg2::Arc {
        center: Vec2::new(x0 + r, y1 - r),
        radius: r,
        start: FRAC_PI_2,
        sweep: FRAC_PI_2,
    });
    if hh - r > 1e-9 {
        segs.push(Seg2::Line {
            a: Vec2::new(x0, y1 - r),
            b: Vec2::new(x0, y0 + r),
        });
    }
    segs.push(Seg2::Arc {
        center: Vec2::new(x0 + r, y0 + r),
        radius: r,
        start: PI,
        sweep: FRAC_PI_2,
    });
    Ok(Loop2 { segs })
}

fn build_slot_ccw(cx: f64, cy: f64, length: f64, width: f64) -> Result<Loop2, String> {
    if length <= 0.0 || width <= 0.0 {
        return Err("slot length and width must be > 0".into());
    }
    if length <= width {
        return Ok(Loop2::circle(Vec2::new(cx, cy), width * 0.5));
    }
    let r = width * 0.5;
    let half_straight = (length - width) * 0.5;
    let xl = cx - half_straight;
    let xr = cx + half_straight;
    Ok(Loop2 {
        segs: vec![
            Seg2::Line {
                a: Vec2::new(xl, cy - r),
                b: Vec2::new(xr, cy - r),
            },
            Seg2::Arc {
                center: Vec2::new(xr, cy),
                radius: r,
                start: -FRAC_PI_2,
                sweep: PI,
            },
            Seg2::Line {
                a: Vec2::new(xr, cy + r),
                b: Vec2::new(xl, cy + r),
            },
            Seg2::Arc {
                center: Vec2::new(xl, cy),
                radius: r,
                start: FRAC_PI_2,
                sweep: PI,
            },
        ],
    })
}

pub fn loop_spec_to_loop2(spec: &LoopSpec, want_ccw: bool) -> Result<Loop2, String> {
    let ccw_loop = match spec {
        LoopSpec::Rect {
            width,
            height,
            center,
        } => {
            if *width <= 0.0 || *height <= 0.0 {
                return Err("rect width and height must be > 0".into());
            }
            let hw = width * 0.5;
            let hh = height * 0.5;
            Loop2::polygon(&[
                Vec2::new(center[0] - hw, center[1] - hh),
                Vec2::new(center[0] + hw, center[1] - hh),
                Vec2::new(center[0] + hw, center[1] + hh),
                Vec2::new(center[0] - hw, center[1] + hh),
            ])
        }
        LoopSpec::RoundedRect {
            width,
            height,
            radius,
            center,
        } => build_rounded_rect_ccw(center[0], center[1], *width, *height, *radius)?,
        LoopSpec::Circle { radius, center } => {
            if *radius <= 0.0 {
                return Err("circle radius must be > 0".into());
            }
            Loop2 {
                segs: vec![Seg2::Arc {
                    center: Vec2::new(center[0], center[1]),
                    radius: *radius,
                    start: 0.0,
                    sweep: TAU,
                }],
            }
        }
        LoopSpec::Slot {
            length,
            width,
            center,
        } => build_slot_ccw(center[0], center[1], *length, *width)?,
        LoopSpec::Polygon { points } => {
            if points.len() < 3 {
                return Err("polygon requires at least 3 points".into());
            }
            let area = signed_area_pts(points);
            let mut pts: Vec<Vec2> = points.iter().map(|p| Vec2::new(p[0], p[1])).collect();
            // A point on the one before it, or the first point again at the end, as `path` takes it
            let same = |a: Vec2, b: Vec2| (a.x - b.x).hypot(a.y - b.y) <= 1e-9;
            pts.dedup_by(|b, a| same(*a, *b));
            while pts.len() > 1 && same(pts[0], pts[pts.len() - 1]) {
                pts.pop();
            }
            if pts.len() < 3 {
                return Err("polygon requires at least 3 different points".into());
            }
            if area < 0.0 {
                pts.reverse();
            }
            Loop2::polygon(&pts)
        }
        LoopSpec::Segments { segments } => {
            if segments.is_empty() {
                return Err("segments loop cannot be empty".into());
            }
            let segs = segments
                .iter()
                .map(|s| match s {
                    Seg2Spec::Line { a, b } => Seg2::Line {
                        a: Vec2::new(a[0], a[1]),
                        b: Vec2::new(b[0], b[1]),
                    },
                    Seg2Spec::Arc {
                        center,
                        radius,
                        start,
                        sweep,
                    } => Seg2::Arc {
                        center: Vec2::new(center[0], center[1]),
                        radius: *radius,
                        start: *start,
                        sweep: *sweep,
                    },
                    Seg2Spec::Cubic { p0, p1, p2, p3 } => Seg2::Cubic {
                        p0: Vec2::new(p0[0], p0[1]),
                        p1: Vec2::new(p1[0], p1[1]),
                        p2: Vec2::new(p2[0], p2[1]),
                        p3: Vec2::new(p3[0], p3[1]),
                    },
                })
                .collect();
            return Ok(Loop2 { segs });
        }
    };

    Ok(if want_ccw {
        ccw_loop
    } else {
        reverse_loop(ccw_loop)
    })
}

pub fn profile_to_region(spec: &ProfileSpec) -> Result<(Plane, Region2), String> {
    let plane = spec.plane.to_plane()?;
    let outer = loop_spec_to_loop2(&spec.outer, true)?;
    let mut holes = Vec::with_capacity(spec.holes.len());
    for h in &spec.holes {
        holes.push(loop_spec_to_loop2(h, false)?);
    }
    Ok((plane, Region2 { outer, holes }))
}

pub fn profile_to_sweep_curves(spec: &ProfileSpec) -> Result<(Plane, Vec<SweepCurve>), String> {
    let (plane, region) = profile_to_region(spec)?;
    let mut curves = Vec::new();
    for seg in &region.outer.segs {
        let c = SweepCurve::from_seg2(seg, &plane)
            .ok_or_else(|| "failed to convert 2D profile segment to 3D curve".to_string())?;
        curves.push(c);
    }
    for hole in &region.holes {
        for seg in &hole.segs {
            let c = SweepCurve::from_seg2(seg, &plane)
                .ok_or_else(|| "failed to convert 2D hole segment to 3D curve".to_string())?;
            curves.push(c);
        }
    }
    Ok((plane, curves))
}
