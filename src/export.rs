use solidcore_ops::body::Body;
use solidcore_record::brep::Brep;
use solidcore_step::write::product::{Colour, ExportBody, ExportProduct, Header};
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
        material: None,
    };
    let header = Header {
        file_name: format!("{}.step", body.name),
        originating_system: format!("formcad {}", env!("CARGO_PKG_VERSION")),
        preprocessor_version: "solidcore".to_string(),
        ..Header::default()
    };
    solidcore_step::write::product::bodies(vec![body], &header)
        .map_err(|e| format!("STEP export failed: {e}"))
}

/// The name of face `face` of body `body` from per-body `(face index, name)` lists; empty for
/// an unnamed face (the writer leaves it unnamed).
fn face_name(names: &[&[(usize, String)]], body: usize, face: usize) -> String {
    names
        .get(body)
        .and_then(|list| list.iter().find(|(i, _)| *i == face))
        .map(|(_, n)| n.clone())
        .unwrap_or_default()
}

/// Bodies of one product, each with its colour and its named faces (`(face index, name)`: a
/// cosmetic thread's hole or shaft face, `M5x0.8 tapped 8`).
pub fn export_step_multi(
    items: &[(&str, &Brep, Option<[u8; 3]>, &[(usize, String)])],
    file_name: &str,
) -> Result<String, String> {
    let names: Vec<&[(usize, String)]> = items.iter().map(|(_, _, _, n)| *n).collect();
    let bodies: Vec<ExportBody<'_>> = items
        .iter()
        .enumerate()
        .map(|(i, (name, record, color, _))| ExportBody {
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
            material: None,
        })
        .collect();
    let header = Header {
        file_name: if file_name.is_empty() {
            "assembly.step".to_string()
        } else {
            file_name.to_string()
        },
        originating_system: format!("formcad {}", env!("CARGO_PKG_VERSION")),
        preprocessor_version: "solidcore".to_string(),
        ..Header::default()
    };
    solidcore_step::write::product::bodies_with_face_names(bodies, &header, |body, face| {
        face_name(&names, body, face)
    })
    .map(|written| written.text)
    .map_err(|e| format!("STEP assembly export failed: {e}"))
}

/// One product of an assembly tree: its name, its own bodies (in its frame) and its placed
/// children (child product index, column-major rigid 4x4 placement, occurrence name).
pub struct ProductItem {
    pub name: String,
    /// (name, record, colour, named faces as `(face index, name)`).
    pub bodies: Vec<(String, Brep, Option<[u8; 3]>, Vec<(usize, String)>)>,
    pub children: Vec<(usize, [[f64; 4]; 4], String)>,
}

fn colour(color: Option<[u8; 3]>) -> Option<Colour> {
    color.map(|[r, g, b]| Colour {
        rgb: [r as f32 / 255.0, g as f32 / 255.0, b as f32 / 255.0],
        opacity: 1.0,
        name: String::new(),
    })
}

/// Writes a product tree (`products[root]` is the top assembly): a product used by several
/// children is written once and placed by each (`NEXT_ASSEMBLY_USAGE_OCCURRENCE`).
pub fn export_step_products(
    items: &[ProductItem],
    root: usize,
    file_name: &str,
) -> Result<String, String> {
    let products: Vec<ExportProduct<'_>> = items
        .iter()
        .map(|p| ExportProduct {
            // recipes have no part numbers; empty means unspecified
            part_number: String::new(),
            revision: String::new(),
            name: p.name.clone(),
            bodies: p
                .bodies
                .iter()
                .enumerate()
                .map(|(i, (name, record, color, _))| ExportBody {
                    name: if name.is_empty() {
                        format!("Body{}", i + 1)
                    } else {
                        name.clone()
                    },
                    record,
                    color: colour(*color),
                    faces: Vec::new(),
                    layer: String::new(),
                    material: None,
                })
                .collect(),
            children: p.children.clone(),
        })
        .collect();
    let header = Header {
        file_name: if file_name.is_empty() {
            "assembly.step".to_string()
        } else {
            file_name.to_string()
        },
        originating_system: format!("formcad {}", env!("CARGO_PKG_VERSION")),
        preprocessor_version: "solidcore".to_string(),
        ..Header::default()
    };
    solidcore_step::write::product::products_with_face_names(&products, root, &header, |product, body, face| {
        items
            .get(product)
            .and_then(|p| p.bodies.get(body))
            .and_then(|(_, _, _, names)| names.iter().find(|(i, _)| *i == face))
            .map(|(_, n)| n.clone())
            .unwrap_or_default()
    })
    .map(|written| written.text)
    .map_err(|e| format!("STEP product tree export failed: {e}"))
}

/// Where the product structure places each read solid (by its entity id), when the file is an
/// assembly: `None` for a file whose every solid is placed once and unmoved (a plain list of
/// parts), so such a file reads exactly as it always did. Also `None` when the product structure
/// can't be read or expanded: the solids then read as they did before assemblies were placed
/// (each once, in its own frame), rather than failing a file whose geometry is fine. Placements
/// come in millimetres, like the solids (`product::read` applies each context's length unit).
fn assembly_placements(
    ex: &solidcore_step::p21::Exchange,
    items: &[u64],
) -> Option<Vec<(u64, [[f64; 4]; 4])>> {
    let structure = solidcore_record::step::product::read(ex).ok()?;
    let placed = solidcore_ops::placed_bodies(&structure).ok()?;
    let placed: Vec<(u64, [[f64; 4]; 4])> = placed
        .into_iter()
        .filter(|p| items.contains(&p.entity))
        .map(|p| (p.entity, p.transform))
        .collect();
    if placed.is_empty() {
        return None;
    }
    let identity = |m: &[[f64; 4]; 4]| {
        (0..4).all(|r| (0..4).all(|c| (m[r][c] - if r == c { 1.0 } else { 0.0 }).abs() < 1e-12))
    };
    let once = items.iter().all(|id| placed.iter().filter(|(e, _)| e == id).count() <= 1);
    if once && placed.iter().all(|(_, m)| identity(m)) {
        return None;
    }
    Some(placed)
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
    let name_of = |i: usize, s: &solidcore_step::topology::Solid| {
        if s.name.is_empty() {
            s.product.clone().unwrap_or_else(|| format!("Body{}", i + 1))
        } else {
            s.name.clone()
        }
    };
    let items: Vec<u64> = solids.solids.iter().map(|s| s.item).collect();
    // An assembly: each body as often and where the product tree places it (an instance used
    // four times reads as four bodies); a body the tree does not reach stays where it is
    if let Some(placed) = assembly_placements(&ex, &items) {
        let mut out = Vec::with_capacity(placed.len());
        for (entity, matrix) in &placed {
            let Some((i, s)) = solids.solids.iter().enumerate().find(|(_, s)| s.item == *entity)
            else {
                continue;
            };
            let (body, _order) = Body::from_record(&s.brep, false)
                .map_err(|e| format!("STEP body build failed: {e}"))?;
            body.transform(matrix)
                .map_err(|e| format!("STEP assembly placement failed: {e}"))?;
            out.push((name_of(i, s), body));
        }
        for (i, s) in solids.solids.iter().enumerate() {
            if !placed.iter().any(|(e, _)| *e == s.item) {
                let (body, _order) = Body::from_record(&s.brep, false)
                    .map_err(|e| format!("STEP body build failed: {e}"))?;
                out.push((name_of(i, s), body));
            }
        }
        return Ok(out);
    }
    let mut out = Vec::with_capacity(solids.solids.len());
    for (i, s) in solids.solids.iter().enumerate() {
        let (body, _order) =
            Body::from_record(&s.brep, false).map_err(|e| format!("STEP body build failed: {e}"))?;
        out.push((name_of(i, s), body));
    }
    Ok(out)
}

pub fn write_binary_stl(mesh: &Mesh) -> Vec<u8> {
    let tri_count = mesh.triangles.len();
    let mut out = Vec::with_capacity(84 + tri_count * 50);
    let mut header = [0u8; 80];
    let tag = b"formcad binary STL";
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
