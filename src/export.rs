use solidcore_ops::body::Body;
use solidcore_record::brep::Brep;
use solidcore_step::write::product::{Colour, ExportBody, Header};
use solidcore_tess::{Mesh, MeshTolerance};

pub fn body_diagonal(body: &Body) -> f64 {
    if let Ok((min, max)) = body.bounds() {
        let dx = max[0] - min[0];
        let dy = max[1] - min[1];
        let dz = max[2] - min[2];
        let d = (dx * dx + dy * dy + dz * dz).sqrt();
        if d.is_finite() && d > 1e-6 {
            return d;
        }
    }
    10.0
}

pub fn tessellate_record(record: &Brep, diag: f64, chord: Option<f64>) -> Result<Mesh, String> {
    let tol = match chord {
        Some(c) if c.is_finite() && c > 0.0 => MeshTolerance::display(c),
        _ => MeshTolerance::display_of(diag),
    };
    let (plan, _stats) = solidcore_tess::plan(record, &tol, diag)
        .map_err(|e| format!("tessellation failed: {e}"))?;
    let (mesh, _refused) = plan.evaluate();
    Ok(mesh)
}

pub fn export_step_single(
    record: &Brep,
    name: &str,
    color: Option<[u8; 3]>,
) -> Result<String, String> {
    let body = ExportBody {
        name: if name.is_empty() {
            "Part".to_string()
        } else {
            name.to_string()
        },
        record,
        color: color.map(|[r, g, b]| Colour {
            rgb: [r as f32 / 255.0, g as f32 / 255.0, b as f32 / 255.0],
            opacity: 1.0,
            name: String::new(),
        }),
        faces: Vec::new(),
        layer: String::new(),
    };
    let header = Header {
        file_name: format!("{}.step", body.name),
        originating_system: format!("solidcraft-wasm {}", env!("CARGO_PKG_VERSION")),
        preprocessor_version: "solidcore".to_string(),
        ..Header::default()
    };
    solidcore_step::write::product::bodies(vec![body], &header)
        .map_err(|e| format!("STEP export failed: {e}"))
}

pub fn export_step_multi(
    items: &[(&str, &Brep, Option<[u8; 3]>)],
    file_name: &str,
) -> Result<String, String> {
    let bodies: Vec<ExportBody<'_>> = items
        .iter()
        .enumerate()
        .map(|(i, (name, record, color))| ExportBody {
            name: if name.is_empty() {
                format!("Body{}", i + 1)
            } else {
                (*name).to_string()
            },
            record,
            color: color.map(|[r, g, b]| Colour {
                rgb: [r as f32 / 255.0, g as f32 / 255.0, b as f32 / 255.0],
                opacity: 1.0,
                name: String::new(),
            }),
            faces: Vec::new(),
            layer: String::new(),
        })
        .collect();
    let header = Header {
        file_name: if file_name.is_empty() {
            "assembly.step".to_string()
        } else {
            file_name.to_string()
        },
        originating_system: format!("solidcraft-wasm {}", env!("CARGO_PKG_VERSION")),
        preprocessor_version: "solidcore".to_string(),
        ..Header::default()
    };
    solidcore_step::write::product::bodies(bodies, &header)
        .map_err(|e| format!("STEP assembly export failed: {e}"))
}

pub fn import_step_text(text: &str) -> Result<Vec<(String, Body)>, String> {
    let ex = solidcore_step::p21::parse(text).map_err(|e| format!("STEP parse error: {e}"))?;
    let solids = solidcore_step::topology::read_solids(&ex);
    if solids.solids.is_empty() {
        let detail = solids
            .failures
            .iter()
            .take(3)
            .map(|f| format!("#{}: {}", f.item, f.message))
            .collect::<Vec<_>>()
            .join("; ");
        return Err(if detail.is_empty() {
            "STEP file contained no solids".to_string()
        } else {
            format!("STEP import failed: {detail}")
        });
    }
    let mut out = Vec::with_capacity(solids.solids.len());
    for (i, s) in solids.solids.into_iter().enumerate() {
        let (body, _order) =
            Body::from_record(&s.brep, false).map_err(|e| format!("STEP body build failed: {e}"))?;
        let name = if s.name.is_empty() {
            s.product.unwrap_or_else(|| format!("Body{}", i + 1))
        } else {
            s.name
        };
        out.push((name, body));
    }
    Ok(out)
}

pub fn write_binary_stl(mesh: &Mesh) -> Vec<u8> {
    let tri_count = mesh.triangles.len();
    let mut out = Vec::with_capacity(84 + tri_count * 50);
    let mut header = [0u8; 80];
    let tag = b"solidcraft-wasm binary STL";
    header[..tag.len()].copy_from_slice(tag);
    out.extend_from_slice(&header);
    out.extend_from_slice(&(tri_count as u32).to_le_bytes());

    for &[i0, i1, i2] in &mesh.triangles {
        let p0 = mesh.positions[i0 as usize];
        let p1 = mesh.positions[i1 as usize];
        let p2 = mesh.positions[i2 as usize];
        let ux = p1.x - p0.x;
        let uy = p1.y - p0.y;
        let uz = p1.z - p0.z;
        let vx = p2.x - p0.x;
        let vy = p2.y - p0.y;
        let vz = p2.z - p0.z;
        let nx = uy * vz - uz * vy;
        let ny = uz * vx - ux * vz;
        let nz = ux * vy - uy * vx;
        let len = (nx * nx + ny * ny + nz * nz).sqrt();
        let (nx, ny, nz) = if len > 1e-12 {
            ((nx / len) as f32, (ny / len) as f32, (nz / len) as f32)
        } else {
            (0.0f32, 0.0f32, 1.0f32)
        };
        for f in [
            nx,
            ny,
            nz,
            p0.x as f32,
            p0.y as f32,
            p0.z as f32,
            p1.x as f32,
            p1.y as f32,
            p1.z as f32,
            p2.x as f32,
            p2.y as f32,
            p2.z as f32,
        ] {
            out.extend_from_slice(&f.to_le_bytes());
        }
        out.extend_from_slice(&0u16.to_le_bytes());
    }
    out
}
