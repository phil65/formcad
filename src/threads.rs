//! Screw threads from the kernel's catalogue (`solidcore_ops::threads`), as JSON for the
//! TypeScript side: one entry point, `thread_json`, that answers a request by its `kind`.
//!
//! A refusal of the kernel (an unknown designation, a thread it builds no groove for) is data in
//! the answer (`ok: false` with the kernel's `refusal`): the TypeScript side words it for agents,
//! with did-you-mean candidates from `designations`.

use serde::{Deserialize, Serialize};
use solidcore_ops::threads;
use solidcore_record::threads::{
    CatalogueThread, DrillTable, FitRule, ThreadClass, ThreadItem, ThreadProfile, ThreadRefusal,
    ThreadSide, ThreadUnit,
};

#[derive(Deserialize)]
#[serde(tag = "kind", rename_all = "camelCase")]
enum Request {
    /// The thread a designation names, with its sizes in mm and its tap drill.
    Find { designation: String },
    /// Every designation the catalogue lists (for did-you-mean).
    Designations,
    /// Whether a face of `diameter` takes the thread on `side`, and the size of the thread's
    /// series that a face of that diameter takes.
    Fits {
        designation: String,
        side: ThreadSide,
        diameter: f64,
    },
    /// The groove a modelled thread is cut with: the diameter its face is set to first and the
    /// section a screw sweep carries, from a face of radius `face_radius` (default the crest).
    Groove {
        designation: String,
        side: ThreadSide,
        class: Option<String>,
        face_radius: Option<f64>,
    },
}

/// A thread as formcad reads it: the catalogue's view, its sizes in mm, and the drill.
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct ThreadView {
    designation: String,
    listed: bool,
    item: ThreadItem,
    item_name: String,
    nominal: String,
    unit: ThreadUnit,
    starts: u32,
    left_hand: bool,
    class: Option<String>,
    classes: Vec<ThreadClass>,
    profile: ThreadProfile,
    included_angle: Option<f64>,
    taper: Option<f64>,
    major_mm: f64,
    pitch_mm: f64,
    pitch_diameter_mm: Option<f64>,
    minor_internal_mm: Option<f64>,
    root_external_mm: Option<f64>,
    thread_height_mm: Option<f64>,
    external: bool,
    internal: bool,
    /// The one drill a tapped hole takes; `None` with `tap_drill_refusal` where the kernel gives none.
    tap_drill_mm: Option<f64>,
    tap_drill_table: Option<DrillTable>,
    tap_drill_refusal: Option<ThreadRefusal>,
    /// The drills a tapped hole accepts (smallest, largest), with no class.
    tap_drill_range_mm: Option<[f64; 2]>,
    /// The radii the internal thread spans (minor, root), from its basic dimensions.
    internal_span_mm: Option<[f64; 2]>,
    /// The radii the external thread spans (root, major).
    external_span_mm: Option<[f64; 2]>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct GrooveView {
    crest_diameter: f64,
    root_radius: f64,
    pitch: f64,
    taper: Option<f64>,
    /// (radius, axial) points of the cutting section, the root flat centred on z = 0.
    section: Vec<[f64; 2]>,
    /// The section's axial width at its outermost radius into the air.
    width: f64,
}

fn view(t: CatalogueThread) -> ThreadView {
    let item = threads::item(t.item);
    let drill = threads::default_drill(&t.designation);
    let range = threads::tap_drill_range(&t.designation, None).ok();
    let span = |side| threads::span(&t.designation, side).ok().map(|(a, b)| [a, b]);
    let mm = t.dimensions_mm;
    ThreadView {
        listed: t.listed,
        item: t.item,
        item_name: item.name,
        nominal: t.nominal.clone(),
        unit: t.unit,
        starts: t.starts,
        left_hand: t.left_hand,
        class: t.class.clone(),
        classes: t.classes.clone(),
        profile: t.form.profile,
        included_angle: t.form.included_angle,
        taper: t.form.taper,
        major_mm: mm.major,
        pitch_mm: mm.pitch,
        pitch_diameter_mm: mm.pitch_diameter,
        minor_internal_mm: mm.minor_internal,
        root_external_mm: mm.root_external,
        thread_height_mm: mm.thread_height,
        external: item.sides.external,
        internal: item.sides.internal,
        tap_drill_mm: drill.as_ref().ok().map(|d| d.diameter_mm),
        tap_drill_table: drill.as_ref().ok().and_then(|d| d.from_table),
        tap_drill_refusal: drill.err(),
        tap_drill_range_mm: range.map(|(a, b)| [a, b]),
        internal_span_mm: span(ThreadSide::Internal),
        external_span_mm: span(ThreadSide::External),
        designation: t.designation,
    }
}

fn refused(r: ThreadRefusal) -> serde_json::Value {
    serde_json::json!({ "ok": false, "refusal": r })
}

/// Answers one catalogue request (`{ "kind": "find" | "designations" | "fits" | "groove", ... }`)
/// as JSON: `{ ok: true, ... }` or `{ ok: false, refusal }` with the kernel's refusal.
pub fn thread_json(request_json: &str) -> Result<String, String> {
    let req: Request = serde_json::from_str(request_json)
        .map_err(|e| format!("[VALIDATION_ERROR] thread: {e}"))?;
    let out = match req {
        Request::Find { designation } => match threads::find(&designation) {
            Ok(t) => serde_json::json!({ "ok": true, "thread": view(t) }),
            Err(r) => refused(r),
        },
        Request::Designations => {
            let all: Vec<String> = threads::items()
                .into_iter()
                .flat_map(|i| threads::designations(i.item))
                .collect();
            serde_json::json!({ "ok": true, "designations": all })
        }
        Request::Fits {
            designation,
            side,
            diameter,
        } => match (threads::find(&designation), threads::fits(&designation, side, diameter)) {
            (Ok(t), Ok(fits)) => {
                let size = threads::fit(t.item, diameter, side, FitRule::Nominal);
                serde_json::json!({ "ok": true, "fits": fits, "size": size })
            }
            (Err(r), _) | (_, Err(r)) => refused(r),
        },
        Request::Groove {
            designation,
            side,
            class,
            face_radius,
        } => {
            let class = class.map(|name| ThreadClass { name, side });
            let made = threads::modelled_groove(&designation, side, class.as_ref()).and_then(|g| {
                threads::modelled_crest_diameter(&designation, side, class.as_ref()).map(|d| (g, d))
            });
            match made {
                Ok((g, crest)) => {
                    let (section, width) = threads::groove_section(&g, face_radius.unwrap_or(crest / 2.0));
                    let groove = GrooveView {
                        crest_diameter: crest,
                        root_radius: g.root_r,
                        pitch: g.pitch,
                        taper: g.taper,
                        section,
                        width,
                    };
                    serde_json::json!({ "ok": true, "groove": groove })
                }
                Err(r) => refused(r),
            }
        }
    };
    serde_json::to_string(&out).map_err(|e| format!("[IO_ERROR] thread: {e}"))
}
