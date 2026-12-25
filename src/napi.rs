#![allow(non_camel_case_types, non_upper_case_globals)]

use std::cell::RefCell;
use std::collections::HashMap;
use std::ffi::{CString, c_char, c_void};
use std::panic::{AssertUnwindSafe, catch_unwind};
use std::ptr;

use serde::{Deserialize, Serialize};

use crate::core::{self, CoreSolid};

// -----------------------------------------------------------------------------
// Minimal zero-dependency Node-API v1/v8 C ABI declarations
// -----------------------------------------------------------------------------

type napi_env = *mut c_void;
type napi_value = *mut c_void;
type napi_callback_info = *mut c_void;
type napi_status = i32;
type napi_valuetype = i32;
type napi_typedarray_type = i32;

const napi_ok: napi_status = 0;
const napi_undefined: napi_valuetype = 0;
const napi_null: napi_valuetype = 1;

const napi_uint8_array: napi_typedarray_type = 1;
const napi_uint32_array: napi_typedarray_type = 6;
const napi_float32_array: napi_typedarray_type = 7;

type napi_callback = unsafe extern "C" fn(napi_env, napi_callback_info) -> napi_value;

unsafe extern "C" {
    fn napi_create_function(
        env: napi_env,
        utf8name: *const c_char,
        length: usize,
        cb: napi_callback,
        data: *mut c_void,
        result: *mut napi_value,
    ) -> napi_status;

    fn napi_set_named_property(
        env: napi_env,
        object: napi_value,
        utf8name: *const c_char,
        value: napi_value,
    ) -> napi_status;

    fn napi_get_cb_info(
        env: napi_env,
        cbinfo: napi_callback_info,
        argc: *mut usize,
        argv: *mut napi_value,
        this_arg: *mut napi_value,
        data: *mut *mut c_void,
    ) -> napi_status;

    fn napi_typeof(env: napi_env, value: napi_value, result: *mut napi_valuetype) -> napi_status;

    fn napi_get_value_string_utf8(
        env: napi_env,
        value: napi_value,
        buf: *mut c_char,
        bufsize: usize,
        result: *mut usize,
    ) -> napi_status;

    fn napi_get_value_uint32(
        env: napi_env,
        value: napi_value,
        result: *mut u32,
    ) -> napi_status;

    fn napi_get_value_double(
        env: napi_env,
        value: napi_value,
        result: *mut f64,
    ) -> napi_status;

    fn napi_create_string_utf8(
        env: napi_env,
        str: *const c_char,
        length: usize,
        result: *mut napi_value,
    ) -> napi_status;

    fn napi_create_uint32(env: napi_env, value: u32, result: *mut napi_value) -> napi_status;

    fn napi_create_object(env: napi_env, result: *mut napi_value) -> napi_status;

    fn napi_create_arraybuffer(
        env: napi_env,
        byte_length: usize,
        data: *mut *mut c_void,
        result: *mut napi_value,
    ) -> napi_status;

    fn napi_create_typedarray(
        env: napi_env,
        ty: napi_typedarray_type,
        length: usize,
        arraybuffer: napi_value,
        byte_offset: usize,
        result: *mut napi_value,
    ) -> napi_status;

    fn napi_get_undefined(env: napi_env, result: *mut napi_value) -> napi_status;

    fn napi_throw_error(
        env: napi_env,
        code: *const c_char,
        msg: *const c_char,
    ) -> napi_status;
}

// -----------------------------------------------------------------------------
// Thread-local handle store (one JS isolate / worker thread per store)
// -----------------------------------------------------------------------------

struct SolidStore {
    next_id: u32,
    solids: HashMap<u32, CoreSolid>,
}

impl SolidStore {
    fn new() -> Self {
        Self {
            next_id: 1,
            solids: HashMap::new(),
        }
    }

    fn insert(&mut self, solid: CoreSolid) -> u32 {
        let mut id = self.next_id;
        while id == 0 || self.solids.contains_key(&id) {
            id = id.wrapping_add(1);
        }
        self.next_id = id.wrapping_add(1);
        self.solids.insert(id, solid);
        id
    }

    fn get(&self, id: u32) -> Result<&CoreSolid, String> {
        self.solids
            .get(&id)
            .ok_or_else(|| format!("[VALIDATION_ERROR] native: invalid or disposed solid handle {id}"))
    }

    fn remove(&mut self, id: u32) {
        self.solids.remove(&id);
    }
}

thread_local! {
    static STORE: RefCell<SolidStore> = RefCell::new(SolidStore::new());
}

// -----------------------------------------------------------------------------
// Safe N-API marshaling helpers
// -----------------------------------------------------------------------------

unsafe fn js_undefined(env: napi_env) -> napi_value {
    let mut out = ptr::null_mut();
    unsafe { napi_get_undefined(env, &mut out) };
    out
}

unsafe fn throw_js_error(env: napi_env, msg: &str) -> napi_value {
    let clean = msg.replace('\0', " ");
    let c = CString::new(clean).unwrap_or_else(|_| CString::new("native kernel error").unwrap());
    unsafe { napi_throw_error(env, ptr::null(), c.as_ptr()) };
    ptr::null_mut()
}

unsafe fn get_args<const N: usize>(
    env: napi_env,
    info: napi_callback_info,
) -> Result<([napi_value; N], usize), String> {
    let mut argc = N;
    let mut argv = [ptr::null_mut(); N];
    let st = unsafe {
        napi_get_cb_info(
            env,
            info,
            &mut argc,
            argv.as_mut_ptr(),
            ptr::null_mut(),
            ptr::null_mut(),
        )
    };
    if st != napi_ok {
        return Err(format!("napi_get_cb_info failed ({st})"));
    }
    Ok((argv, argc))
}

unsafe fn read_string(env: napi_env, val: napi_value) -> Result<String, String> {
    let mut len: usize = 0;
    let st = unsafe { napi_get_value_string_utf8(env, val, ptr::null_mut(), 0, &mut len) };
    if st != napi_ok {
        return Err("expected string argument".into());
    }
    let mut buf = vec![0u8; len + 1];
    let mut written: usize = 0;
    let st = unsafe {
        napi_get_value_string_utf8(
            env,
            val,
            buf.as_mut_ptr() as *mut c_char,
            buf.len(),
            &mut written,
        )
    };
    if st != napi_ok {
        return Err("failed to read string argument".into());
    }
    buf.truncate(written);
    String::from_utf8(buf).map_err(|e| format!("invalid utf-8: {e}"))
}

unsafe fn read_u32(env: napi_env, val: napi_value) -> Result<u32, String> {
    let mut out = 0u32;
    let st = unsafe { napi_get_value_uint32(env, val, &mut out) };
    if st != napi_ok {
        return Err("expected u32 argument".into());
    }
    Ok(out)
}

unsafe fn read_opt_f64(env: napi_env, val: napi_value) -> Result<Option<f64>, String> {
    if val.is_null() {
        return Ok(None);
    }
    let mut ty = 0;
    if unsafe { napi_typeof(env, val, &mut ty) } != napi_ok {
        return Err("failed to inspect argument type".into());
    }
    if ty == napi_undefined || ty == napi_null {
        return Ok(None);
    }
    let mut out = 0.0f64;
    if unsafe { napi_get_value_double(env, val, &mut out) } != napi_ok {
        return Err("expected number argument".into());
    }
    Ok(Some(out))
}

unsafe fn make_string(env: napi_env, s: &str) -> Result<napi_value, String> {
    let mut out = ptr::null_mut();
    let st = unsafe {
        napi_create_string_utf8(env, s.as_ptr() as *const c_char, s.len(), &mut out)
    };
    if st != napi_ok {
        return Err(format!("napi_create_string_utf8 failed ({st})"));
    }
    Ok(out)
}

unsafe fn make_u32(env: napi_env, v: u32) -> Result<napi_value, String> {
    let mut out = ptr::null_mut();
    let st = unsafe { napi_create_uint32(env, v, &mut out) };
    if st != napi_ok {
        return Err(format!("napi_create_uint32 failed ({st})"));
    }
    Ok(out)
}

unsafe fn make_typed_array<T: Copy>(
    env: napi_env,
    ty: napi_typedarray_type,
    slice: &[T],
) -> Result<napi_value, String> {
    let byte_len = std::mem::size_of_val(slice);
    let mut data_ptr: *mut c_void = ptr::null_mut();
    let mut ab = ptr::null_mut();
    let st = unsafe { napi_create_arraybuffer(env, byte_len, &mut data_ptr, &mut ab) };
    if st != napi_ok {
        return Err(format!("napi_create_arraybuffer failed ({st})"));
    }
    if byte_len > 0 && !data_ptr.is_null() {
        unsafe {
            ptr::copy_nonoverlapping(slice.as_ptr() as *const u8, data_ptr as *mut u8, byte_len);
        }
    }
    let mut ta = ptr::null_mut();
    let st = unsafe { napi_create_typedarray(env, ty, slice.len(), ab, 0, &mut ta) };
    if st != napi_ok {
        return Err(format!("napi_create_typedarray failed ({st})"));
    }
    Ok(ta)
}

unsafe fn set_prop(env: napi_env, obj: napi_value, name: &str, val: napi_value) -> Result<(), String> {
    let cname = CString::new(name).map_err(|_| "invalid property name".to_string())?;
    let st = unsafe { napi_set_named_property(env, obj, cname.as_ptr(), val) };
    if st != napi_ok {
        return Err(format!("napi_set_named_property({name}) failed ({st})"));
    }
    Ok(())
}

// -----------------------------------------------------------------------------
// JSON RPC dispatcher for all solidcore modeling/inspection ops
// -----------------------------------------------------------------------------

#[derive(Deserialize)]
#[serde(tag = "op", rename_all = "camelCase")]
enum InvokeReq {
    MakeBox {
        ox: f64,
        oy: f64,
        oz: f64,
        dx: f64,
        dy: f64,
        dz: f64,
    },
    MakeCylinder {
        ox: f64,
        oy: f64,
        oz: f64,
        radius: f64,
        height: f64,
    },
    MakeCone {
        ox: f64,
        oy: f64,
        oz: f64,
        base_radius: f64,
        top_radius: f64,
        height: f64,
    },
    MakeSphere {
        cx: f64,
        cy: f64,
        cz: f64,
        radius: f64,
    },
    MakeTorus {
        cx: f64,
        cy: f64,
        cz: f64,
        major_radius: f64,
        minor_radius: f64,
    },
    ExtrudeProfile {
        profile_json: String,
        distance: f64,
        options_json: Option<String>,
    },
    RevolveProfile {
        profile_json: String,
        ox: f64,
        oy: f64,
        oz: f64,
        ax: f64,
        ay: f64,
        az: f64,
        angle_rad: f64,
    },
    SweepProfile {
        profile_json: String,
        path_json: String,
        options_json: Option<String>,
    },
    LoftProfiles {
        sections_json: String,
        degree: u32,
    },
    LoftToPoint {
        section_json: String,
        tip: [f64; 3],
        round: bool,
    },
    ScrewSweep {
        profile_json: String,
        ox: f64,
        oy: f64,
        oz: f64,
        ax: f64,
        ay: f64,
        az: f64,
        pitch: f64,
        turns: f64,
        tolerance: Option<f64>,
    },
    FromBrepJson {
        json: String,
    },
    Name {
        handle: u32,
    },
    WithName {
        handle: u32,
        name: String,
    },
    WithColor {
        handle: u32,
        r: u8,
        g: u8,
        b: u8,
    },
    Color {
        handle: u32,
    },
    CloneSolid {
        handle: u32,
    },
    Union {
        handle: u32,
        other: u32,
    },
    Beside {
        handle: u32,
        others: Vec<u32>,
    },
    LooseBounds {
        handle: u32,
    },
    Subtract {
        handle: u32,
        other: u32,
    },
    Intersect {
        handle: u32,
        other: u32,
    },
    FilletEdges {
        handle: u32,
        edge_indices: Vec<u32>,
        radius: f64,
        follow_tangent: Option<bool>,
        smooth: Option<bool>,
    },
    FullRound {
        handle: u32,
        face_indices: Vec<u32>,
    },
    EdgesSmooth {
        handle: u32,
        edge_indices: Vec<u32>,
        angle_rad: Option<f64>,
    },
    TangentChain {
        handle: u32,
        edge_indices: Vec<u32>,
        angle_rad: Option<f64>,
    },
    FilletByPoints {
        handle: u32,
        points_json: String,
        radius: f64,
        tolerance: f64,
    },
    ChamferEdges {
        handle: u32,
        edge_indices: Vec<u32>,
        distance: f64,
        follow_tangent: Option<bool>,
    },
    ChamferAsymmetric {
        handle: u32,
        edge_indices: Vec<u32>,
        along_faces: Vec<u32>,
        distance: f64,
        second: f64,
        mode: String,
    },
    SplitByPlane {
        handle: u32,
        ox: f64,
        oy: f64,
        oz: f64,
        nx: f64,
        ny: f64,
        nz: f64,
    },
    ChamferByPoints {
        handle: u32,
        points_json: String,
        distance: f64,
        tolerance: f64,
    },
    ShellFaces {
        handle: u32,
        open_face_indices: Vec<u32>,
        thickness: f64,
        #[serde(default)]
        inner_name: String,
    },
    OffsetFaces {
        handle: u32,
        face_indices: Vec<u32>,
        distance: f64,
    },
    OffsetSolid {
        handle: u32,
        distance: f64,
        round: bool,
    },
    DraftFaces {
        handle: u32,
        face_indices: Vec<u32>,
        neutral_origin: [f64; 3],
        neutral_normal: [f64; 3],
        pull: [f64; 3],
        angle_rad: f64,
    },
    Translate {
        handle: u32,
        dx: f64,
        dy: f64,
        dz: f64,
    },
    Rotate {
        handle: u32,
        ox: f64,
        oy: f64,
        oz: f64,
        ax: f64,
        ay: f64,
        az: f64,
        angle_rad: f64,
    },
    Scale {
        handle: u32,
        cx: f64,
        cy: f64,
        cz: f64,
        factor: f64,
    },
    ScaleXyz {
        handle: u32,
        sx: f64,
        sy: f64,
        sz: f64,
    },
    Mirror {
        handle: u32,
        ox: f64,
        oy: f64,
        oz: f64,
        nx: f64,
        ny: f64,
        nz: f64,
    },
    MeasureJson {
        handle: u32,
    },
    TopologyJson {
        handle: u32,
    },
    NameFaces {
        handle: u32,
        pairs_json: String,
    },
    NameUnnamed {
        handle: u32,
        name: String,
    },
    FaceNamesJson {
        handle: u32,
    },
    ScopeNames {
        handle: u32,
        scope: String,
    },
    OuterLoopsJson {
        handle: u32,
    },
    ClassifyPoint {
        handle: u32,
        x: f64,
        y: f64,
        z: f64,
    },
    CheckJson {
        handle: u32,
        level: Option<String>,
    },
    ExportStep {
        handle: u32,
        name: Option<String>,
    },
    ToBrepJson {
        handle: u32,
    },
    ProjectSvgJson {
        handle: u32,
        view_name: Option<String>,
        dir_json: Option<String>,
        up_json: Option<String>,
        show_hidden: Option<bool>,
    },
    ExportStepAssembly {
        entries_json: String,
        file_name: Option<String>,
    },
    ExportStepProducts {
        products_json: String,
        root: usize,
        file_name: Option<String>,
    },
    ImportStep {
        step_text: String,
    },
    ExtrudeProfileBoolean {
        profile_a_json: String,
        profile_b_json: String,
        bool_op: String,
        distance: f64,
    },
    BooleanProfilesJson {
        profile_a_json: String,
        profile_b_json: String,
        bool_op: String,
    },
    ThreadJson {
        request_json: String,
    },
}

#[derive(Serialize)]
#[serde(untagged)]
enum InvokeResp {
    Handle { handle: u32 },
    StepImport { handles: Vec<u32>, unread_json: String },
    Handles { handles: Vec<u32> },
    Str { value: String },
    Rgb { rgb: Option<[u8; 3]> },
    U8 { bytes: Vec<u8> },
    U32 { values: Vec<u32> },
    F64 { values: Vec<f64> },
}

fn dispatch_invoke(req_json: &str) -> Result<String, String> {
    let req: InvokeReq = serde_json::from_str(req_json)
        .map_err(|e| format!("[VALIDATION_ERROR] native invoke: {e}"))?;

    let resp = STORE.with(|cell| -> Result<InvokeResp, String> {
        let mut store = cell.borrow_mut();
        match req {
            InvokeReq::MakeBox { ox, oy, oz, dx, dy, dz } => {
                let s = CoreSolid::make_box(ox, oy, oz, dx, dy, dz)?;
                Ok(InvokeResp::Handle { handle: store.insert(s) })
            }
            InvokeReq::MakeCylinder { ox, oy, oz, radius, height } => {
                let s = CoreSolid::make_cylinder(ox, oy, oz, radius, height)?;
                Ok(InvokeResp::Handle { handle: store.insert(s) })
            }
            InvokeReq::MakeCone { ox, oy, oz, base_radius, top_radius, height } => {
                let s = CoreSolid::make_cone(ox, oy, oz, base_radius, top_radius, height)?;
                Ok(InvokeResp::Handle { handle: store.insert(s) })
            }
            InvokeReq::MakeSphere { cx, cy, cz, radius } => {
                let s = CoreSolid::make_sphere(cx, cy, cz, radius)?;
                Ok(InvokeResp::Handle { handle: store.insert(s) })
            }
            InvokeReq::MakeTorus { cx, cy, cz, major_radius, minor_radius } => {
                let s = CoreSolid::make_torus(cx, cy, cz, major_radius, minor_radius)?;
                Ok(InvokeResp::Handle { handle: store.insert(s) })
            }
            InvokeReq::ExtrudeProfile { profile_json, distance, options_json } => {
                let s = CoreSolid::extrude_profile(&profile_json, distance, options_json.as_deref())?;
                Ok(InvokeResp::Handle { handle: store.insert(s) })
            }
            InvokeReq::RevolveProfile { profile_json, ox, oy, oz, ax, ay, az, angle_rad } => {
                let s = CoreSolid::revolve_profile(&profile_json, ox, oy, oz, ax, ay, az, angle_rad)?;
                Ok(InvokeResp::Handle { handle: store.insert(s) })
            }
            InvokeReq::SweepProfile { profile_json, path_json, options_json } => {
                let s = CoreSolid::sweep_profile(&profile_json, &path_json, options_json.as_deref())?;
                Ok(InvokeResp::Handle { handle: store.insert(s) })
            }
            InvokeReq::LoftProfiles { sections_json, degree } => {
                let s = CoreSolid::loft_profiles(&sections_json, degree)?;
                Ok(InvokeResp::Handle { handle: store.insert(s) })
            }
            InvokeReq::LoftToPoint { section_json, tip, round } => {
                let s = CoreSolid::loft_to_point(&section_json, tip, round)?;
                Ok(InvokeResp::Handle { handle: store.insert(s) })
            }
            InvokeReq::ScrewSweep {
                profile_json, ox, oy, oz, ax, ay, az, pitch, turns, tolerance,
            } => {
                let s = CoreSolid::screw_sweep(
                    &profile_json, ox, oy, oz, ax, ay, az, pitch, turns, tolerance,
                )?;
                Ok(InvokeResp::Handle { handle: store.insert(s) })
            }
            InvokeReq::FromBrepJson { json } => {
                let s = CoreSolid::from_brep_json(&json)?;
                Ok(InvokeResp::Handle { handle: store.insert(s) })
            }
            InvokeReq::Name { handle } => {
                Ok(InvokeResp::Str { value: store.get(handle)?.name() })
            }
            InvokeReq::WithName { handle, name } => {
                let s = store.get(handle)?.with_name(&name)?;
                Ok(InvokeResp::Handle { handle: store.insert(s) })
            }
            InvokeReq::WithColor { handle, r, g, b } => {
                let s = store.get(handle)?.with_color(r, g, b)?;
                Ok(InvokeResp::Handle { handle: store.insert(s) })
            }
            InvokeReq::Color { handle } => {
                Ok(InvokeResp::Rgb { rgb: store.get(handle)?.color() })
            }
            InvokeReq::CloneSolid { handle } => {
                let s = store.get(handle)?.clone_solid()?;
                Ok(InvokeResp::Handle { handle: store.insert(s) })
            }
            InvokeReq::Union { handle, other } => {
                let s = store.get(handle)?.union(store.get(other)?)?;
                Ok(InvokeResp::Handle { handle: store.insert(s) })
            }
            InvokeReq::Beside { handle, others } => {
                let others = others
                    .into_iter()
                    .map(|h| store.get(h))
                    .collect::<Result<Vec<_>, _>>()?;
                let s = store.get(handle)?.beside(&others)?;
                Ok(InvokeResp::Handle { handle: store.insert(s) })
            }
            InvokeReq::LooseBounds { handle } => Ok(InvokeResp::F64 {
                values: store.get(handle)?.loose_bounds()?.to_vec(),
            }),
            InvokeReq::Subtract { handle, other } => {
                let s = store.get(handle)?.subtract(store.get(other)?)?;
                Ok(InvokeResp::Handle { handle: store.insert(s) })
            }
            InvokeReq::Intersect { handle, other } => {
                let s = store.get(handle)?.intersect(store.get(other)?)?;
                Ok(InvokeResp::Handle { handle: store.insert(s) })
            }
            InvokeReq::FilletEdges { handle, edge_indices, radius, follow_tangent, smooth } => {
                let s = store.get(handle)?.fillet_edges(&edge_indices, radius, follow_tangent, smooth)?;
                Ok(InvokeResp::Handle { handle: store.insert(s) })
            }
            InvokeReq::FullRound { handle, face_indices } => {
                let s = store.get(handle)?.full_round(&face_indices)?;
                Ok(InvokeResp::Handle { handle: store.insert(s) })
            }
            InvokeReq::EdgesSmooth { handle, edge_indices, angle_rad } => {
                let bytes = store.get(handle)?.edges_smooth(&edge_indices, angle_rad)?;
                Ok(InvokeResp::U8 { bytes })
            }
            InvokeReq::TangentChain { handle, edge_indices, angle_rad } => {
                let values = store.get(handle)?.tangent_chain(&edge_indices, angle_rad)?;
                Ok(InvokeResp::U32 { values })
            }
            InvokeReq::FilletByPoints { handle, points_json, radius, tolerance } => {
                let s = store.get(handle)?.fillet_by_points(&points_json, radius, tolerance)?;
                Ok(InvokeResp::Handle { handle: store.insert(s) })
            }
            InvokeReq::ChamferEdges { handle, edge_indices, distance, follow_tangent } => {
                let s = store.get(handle)?.chamfer_edges(&edge_indices, distance, follow_tangent)?;
                Ok(InvokeResp::Handle { handle: store.insert(s) })
            }
            InvokeReq::ChamferAsymmetric { handle, edge_indices, along_faces, distance, second, mode } => {
                let s = store.get(handle)?.chamfer_asymmetric(
                    &edge_indices, &along_faces, distance, second, &mode,
                )?;
                Ok(InvokeResp::Handle { handle: store.insert(s) })
            }
            InvokeReq::SplitByPlane { handle, ox, oy, oz, nx, ny, nz } => {
                let parts = store.get(handle)?.split_by_plane(ox, oy, oz, nx, ny, nz)?;
                let handles = parts.into_iter().map(|s| store.insert(s)).collect();
                Ok(InvokeResp::Handles { handles })
            }
            InvokeReq::ChamferByPoints { handle, points_json, distance, tolerance } => {
                let s = store.get(handle)?.chamfer_by_points(&points_json, distance, tolerance)?;
                Ok(InvokeResp::Handle { handle: store.insert(s) })
            }
            InvokeReq::ShellFaces { handle, open_face_indices, thickness, inner_name } => {
                let s = store.get(handle)?.shell_faces(&open_face_indices, thickness, &inner_name)?;
                Ok(InvokeResp::Handle { handle: store.insert(s) })
            }
            InvokeReq::OffsetFaces { handle, face_indices, distance } => {
                let s = store.get(handle)?.offset_faces(&face_indices, distance)?;
                Ok(InvokeResp::Handle { handle: store.insert(s) })
            }
            InvokeReq::OffsetSolid { handle, distance, round } => {
                let s = store.get(handle)?.offset_solid(distance, round)?;
                Ok(InvokeResp::Handle { handle: store.insert(s) })
            }
            InvokeReq::DraftFaces { handle, face_indices, neutral_origin, neutral_normal, pull, angle_rad } => {
                let s = store.get(handle)?.draft_faces(
                    &face_indices, neutral_origin, neutral_normal, pull, angle_rad,
                )?;
                Ok(InvokeResp::Handle { handle: store.insert(s) })
            }
            InvokeReq::Translate { handle, dx, dy, dz } => {
                let s = store.get(handle)?.translate(dx, dy, dz)?;
                Ok(InvokeResp::Handle { handle: store.insert(s) })
            }
            InvokeReq::Rotate { handle, ox, oy, oz, ax, ay, az, angle_rad } => {
                let s = store.get(handle)?.rotate(ox, oy, oz, ax, ay, az, angle_rad)?;
                Ok(InvokeResp::Handle { handle: store.insert(s) })
            }
            InvokeReq::Scale { handle, cx, cy, cz, factor } => {
                let s = store.get(handle)?.scale(cx, cy, cz, factor)?;
                Ok(InvokeResp::Handle { handle: store.insert(s) })
            }
            InvokeReq::ScaleXyz { handle, sx, sy, sz } => {
                let s = store.get(handle)?.scale_xyz(sx, sy, sz)?;
                Ok(InvokeResp::Handle { handle: store.insert(s) })
            }
            InvokeReq::Mirror { handle, ox, oy, oz, nx, ny, nz } => {
                let s = store.get(handle)?.mirror(ox, oy, oz, nx, ny, nz)?;
                Ok(InvokeResp::Handle { handle: store.insert(s) })
            }
            InvokeReq::MeasureJson { handle } => {
                Ok(InvokeResp::Str { value: store.get(handle)?.measure_json()? })
            }
            InvokeReq::TopologyJson { handle } => {
                Ok(InvokeResp::Str { value: store.get(handle)?.topology_json()? })
            }
            InvokeReq::NameFaces { handle, pairs_json } => {
                store.get(handle)?.name_faces(&pairs_json)?;
                Ok(InvokeResp::U32 { values: Vec::new() })
            }
            InvokeReq::NameUnnamed { handle, name } => {
                Ok(InvokeResp::U32 { values: vec![store.get(handle)?.name_unnamed(&name)?] })
            }
            InvokeReq::FaceNamesJson { handle } => {
                Ok(InvokeResp::Str { value: store.get(handle)?.face_names_json()? })
            }
            InvokeReq::ScopeNames { handle, scope } => {
                store.get(handle)?.scope_names(&scope)?;
                Ok(InvokeResp::U32 { values: Vec::new() })
            }
            InvokeReq::OuterLoopsJson { handle } => {
                Ok(InvokeResp::Str { value: store.get(handle)?.outer_loops_json()? })
            }
            InvokeReq::ClassifyPoint { handle, x, y, z } => {
                Ok(InvokeResp::Str { value: store.get(handle)?.classify_point(x, y, z)? })
            }
            InvokeReq::CheckJson { handle, level } => {
                Ok(InvokeResp::Str { value: store.get(handle)?.check_json(level.as_deref())? })
            }
            InvokeReq::ExportStep { handle, name } => {
                Ok(InvokeResp::Str { value: store.get(handle)?.export_step(name.as_deref())? })
            }
            InvokeReq::ToBrepJson { handle } => {
                Ok(InvokeResp::Str { value: store.get(handle)?.to_brep_json()? })
            }
            InvokeReq::ProjectSvgJson { handle, view_name, dir_json, up_json, show_hidden } => {
                let value = store.get(handle)?.project_svg_json(
                    view_name.as_deref(),
                    dir_json.as_deref(),
                    up_json.as_deref(),
                    show_hidden,
                )?;
                Ok(InvokeResp::Str { value })
            }
            InvokeReq::ExportStepAssembly { entries_json, file_name } => {
                let value = core::export_step_assembly(&entries_json, file_name.as_deref())?;
                Ok(InvokeResp::Str { value })
            }
            InvokeReq::ExportStepProducts { products_json, root, file_name } => {
                let value = core::export_step_products(&products_json, root, file_name.as_deref())?;
                Ok(InvokeResp::Str { value })
            }
            InvokeReq::ImportStep { step_text } => {
                let (solids, unread_json) = core::import_step(&step_text)?;
                let handles = solids.into_iter().map(|s| store.insert(s)).collect();
                Ok(InvokeResp::StepImport { handles, unread_json })
            }
            InvokeReq::ExtrudeProfileBoolean { profile_a_json, profile_b_json, bool_op, distance } => {
                let s = core::extrude_profile_boolean(&profile_a_json, &profile_b_json, &bool_op, distance)?;
                Ok(InvokeResp::Handle { handle: store.insert(s) })
            }
            InvokeReq::BooleanProfilesJson { profile_a_json, profile_b_json, bool_op } => {
                let value = core::boolean_profiles_json(&profile_a_json, &profile_b_json, &bool_op)?;
                Ok(InvokeResp::Str { value })
            }
            InvokeReq::ThreadJson { request_json } => {
                Ok(InvokeResp::Str { value: crate::threads::thread_json(&request_json)? })
            }
        }
    })?;

    serde_json::to_string(&resp).map_err(|e| format!("[IO_ERROR] native serialize: {e}"))
}

// -----------------------------------------------------------------------------
// Exported N-API callbacks
// -----------------------------------------------------------------------------

unsafe extern "C" fn cb_invoke(env: napi_env, info: napi_callback_info) -> napi_value {
    let res = catch_unwind(AssertUnwindSafe(|| -> Result<napi_value, String> {
        let (argv, argc) = unsafe { get_args::<1>(env, info)? };
        if argc < 1 {
            return Err("[VALIDATION_ERROR] native invoke: expected JSON request argument".into());
        }
        let req_json = unsafe { read_string(env, argv[0])? };
        let resp_json = dispatch_invoke(&req_json)?;
        unsafe { make_string(env, &resp_json) }
    }));
    match res {
        Ok(Ok(val)) => val,
        Ok(Err(msg)) => unsafe { throw_js_error(env, &msg) },
        Err(_) => unsafe { throw_js_error(env, "[GEOMETRY_ERROR] native kernel panicked") },
    }
}

unsafe extern "C" fn cb_tessellate(env: napi_env, info: napi_callback_info) -> napi_value {
    let res = catch_unwind(AssertUnwindSafe(|| -> Result<napi_value, String> {
        let (argv, argc) = unsafe { get_args::<2>(env, info)? };
        if argc < 1 {
            return Err("[VALIDATION_ERROR] tessellate: expected handle".into());
        }
        let handle = unsafe { read_u32(env, argv[0])? };
        let tol = if argc >= 2 {
            unsafe { read_opt_f64(env, argv[1])? }
        } else {
            None
        };
        let mesh = STORE.with(|cell| cell.borrow().get(handle)?.tessellate(tol))?;

        let mut obj = ptr::null_mut();
        if unsafe { napi_create_object(env, &mut obj) } != napi_ok {
            return Err("napi_create_object failed".into());
        }
        unsafe {
            set_prop(env, obj, "positions", make_typed_array(env, napi_float32_array, &mesh.positions)?)?;
            set_prop(env, obj, "normals", make_typed_array(env, napi_float32_array, &mesh.normals)?)?;
            set_prop(env, obj, "indices", make_typed_array(env, napi_uint32_array, &mesh.indices)?)?;
            set_prop(env, obj, "faceIds", make_typed_array(env, napi_uint32_array, &mesh.face_ids)?)?;
            set_prop(env, obj, "edgePolylinesJson", make_string(env, &mesh.edge_polylines_json)?)?;
            set_prop(env, obj, "triangleCount", make_u32(env, mesh.triangle_count as u32)?)?;
            set_prop(env, obj, "vertexCount", make_u32(env, mesh.vertex_count as u32)?)?;
        }
        Ok(obj)
    }));
    match res {
        Ok(Ok(val)) => val,
        Ok(Err(msg)) => unsafe { throw_js_error(env, &msg) },
        Err(_) => unsafe { throw_js_error(env, "[GEOMETRY_ERROR] native tessellate panicked") },
    }
}

unsafe extern "C" fn cb_export_stl(env: napi_env, info: napi_callback_info) -> napi_value {
    let res = catch_unwind(AssertUnwindSafe(|| -> Result<napi_value, String> {
        let (argv, argc) = unsafe { get_args::<2>(env, info)? };
        if argc < 1 {
            return Err("[VALIDATION_ERROR] exportStl: expected handle".into());
        }
        let handle = unsafe { read_u32(env, argv[0])? };
        let tol = if argc >= 2 {
            unsafe { read_opt_f64(env, argv[1])? }
        } else {
            None
        };
        let bytes = STORE.with(|cell| cell.borrow().get(handle)?.export_stl_binary(tol))?;
        unsafe { make_typed_array(env, napi_uint8_array, &bytes) }
    }));
    match res {
        Ok(Ok(val)) => val,
        Ok(Err(msg)) => unsafe { throw_js_error(env, &msg) },
        Err(_) => unsafe { throw_js_error(env, "[GEOMETRY_ERROR] native exportStl panicked") },
    }
}

unsafe extern "C" fn cb_free(env: napi_env, info: napi_callback_info) -> napi_value {
    let res = catch_unwind(AssertUnwindSafe(|| -> Result<napi_value, String> {
        let (argv, argc) = unsafe { get_args::<1>(env, info)? };
        if argc >= 1 {
            let handle = unsafe { read_u32(env, argv[0])? };
            STORE.with(|cell| cell.borrow_mut().remove(handle));
        }
        Ok(unsafe { js_undefined(env) })
    }));
    match res {
        Ok(Ok(val)) => val,
        Ok(Err(msg)) => unsafe { throw_js_error(env, &msg) },
        Err(_) => unsafe { throw_js_error(env, "[GEOMETRY_ERROR] native free panicked") },
    }
}

unsafe extern "C" fn cb_live_solid_count(env: napi_env, _info: napi_callback_info) -> napi_value {
    match unsafe { make_u32(env, core::live_solid_count() as u32) } {
        Ok(v) => v,
        Err(msg) => unsafe { throw_js_error(env, &msg) },
    }
}

unsafe extern "C" fn cb_version(env: napi_env, _info: napi_callback_info) -> napi_value {
    let ver = core::version();
    match unsafe { make_string(env, &ver) } {
        Ok(v) => v,
        Err(msg) => unsafe { throw_js_error(env, &msg) },
    }
}

unsafe fn export_fn(env: napi_env, exports: napi_value, name: &str, cb: napi_callback) {
    let cname = CString::new(name).unwrap();
    let mut fn_val = ptr::null_mut();
    let st = unsafe {
        napi_create_function(env, cname.as_ptr(), name.len(), cb, ptr::null_mut(), &mut fn_val)
    };
    if st == napi_ok {
        unsafe { napi_set_named_property(env, exports, cname.as_ptr(), fn_val) };
    }
}

#[unsafe(no_mangle)]
pub unsafe extern "C" fn napi_register_module_v1(
    env: napi_env,
    exports: napi_value,
) -> napi_value {
    crate::core::setup_kernel();
    unsafe {
        export_fn(env, exports, "invoke", cb_invoke);
        export_fn(env, exports, "tessellate", cb_tessellate);
        export_fn(env, exports, "exportStlBinary", cb_export_stl);
        export_fn(env, exports, "free", cb_free);
        export_fn(env, exports, "liveSolidCount", cb_live_solid_count);
        export_fn(env, exports, "version", cb_version);
    }
    exports
}
