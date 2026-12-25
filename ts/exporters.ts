import type { ExportMeshEntry, MeshData, Rgb } from "./types.js";

const textEncoder = new TextEncoder();

// -----------------------------------------------------------------------------
// Minimal zero-dependency ZIP (STORE) writer for 3MF
// -----------------------------------------------------------------------------

const CRC_TABLE = (() => {
  const t = new Uint32Array(256);
  for (let i = 0; i < 256; i++) {
    let c = i;
    for (let k = 0; k < 8; k++) {
      c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    }
    t[i] = c >>> 0;
  }
  return t;
})();

function crc32(bytes: Uint8Array): number {
  let c = 0xffffffff;
  for (let i = 0; i < bytes.length; i++) {
    c = CRC_TABLE[(c ^ bytes[i]) & 0xff] ^ (c >>> 8);
  }
  return (c ^ 0xffffffff) >>> 0;
}

function buildZip(entries: { name: string; data: Uint8Array }[]): Uint8Array {
  const localChunks: Uint8Array[] = [];
  const centralChunks: Uint8Array[] = [];
  let offset = 0;

  for (const entry of entries) {
    const nameBytes = textEncoder.encode(entry.name);
    const crc = crc32(entry.data);
    const size = entry.data.length;

    const local = new Uint8Array(30 + nameBytes.length);
    const lv = new DataView(local.buffer);
    lv.setUint32(0, 0x04034b50, true);
    lv.setUint16(4, 20, true);
    lv.setUint16(6, 0, true);
    lv.setUint16(8, 0, true); // STORE
    lv.setUint16(10, 0, true);
    lv.setUint16(12, 0, true);
    lv.setUint32(14, crc, true);
    lv.setUint32(18, size, true);
    lv.setUint32(22, size, true);
    lv.setUint16(26, nameBytes.length, true);
    lv.setUint16(28, 0, true);
    local.set(nameBytes, 30);

    localChunks.push(local, entry.data);

    const central = new Uint8Array(46 + nameBytes.length);
    const cv = new DataView(central.buffer);
    cv.setUint32(0, 0x02014b50, true);
    cv.setUint16(4, 20, true);
    cv.setUint16(6, 20, true);
    cv.setUint16(8, 0, true);
    cv.setUint16(10, 0, true);
    cv.setUint16(12, 0, true);
    cv.setUint16(14, 0, true);
    cv.setUint32(16, crc, true);
    cv.setUint32(20, size, true);
    cv.setUint32(24, size, true);
    cv.setUint16(28, nameBytes.length, true);
    cv.setUint16(30, 0, true);
    cv.setUint16(32, 0, true);
    cv.setUint16(34, 0, true);
    cv.setUint16(36, 0, true);
    cv.setUint32(38, 0, true);
    cv.setUint32(42, offset, true);
    central.set(nameBytes, 46);
    centralChunks.push(central);

    offset += local.length + size;
  }

  let centralSize = 0;
  for (const c of centralChunks) centralSize += c.length;

  const eocd = new Uint8Array(22);
  const ev = new DataView(eocd.buffer);
  ev.setUint32(0, 0x06054b50, true);
  ev.setUint16(4, 0, true);
  ev.setUint16(6, 0, true);
  ev.setUint16(8, entries.length, true);
  ev.setUint16(10, entries.length, true);
  ev.setUint32(12, centralSize, true);
  ev.setUint32(16, offset, true);
  ev.setUint16(20, 0, true);

  const total = offset + centralSize + eocd.length;
  const out = new Uint8Array(total);
  let pos = 0;
  for (const chunk of localChunks) {
    out.set(chunk, pos);
    pos += chunk.length;
  }
  for (const chunk of centralChunks) {
    out.set(chunk, pos);
    pos += chunk.length;
  }
  out.set(eocd, pos);
  return out;
}

function xmlEscape(s: string): string {
  return s.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;").replaceAll('"', "&quot;");
}

function hexColor([r, g, b]: Rgb): string {
  const h = (n: number) =>
    Math.max(0, Math.min(255, Math.round(n)))
      .toString(16)
      .padStart(2, "0");
  return `#${h(r)}${h(g)}${h(b)}FF`.toUpperCase();
}

const BODY_PALETTE: readonly Rgb[] = [
  [96, 165, 250],
  [52, 211, 153],
  [251, 191, 36],
  [167, 139, 250],
  [248, 113, 113],
];

/**
 * The colour of a body without its own (`color`), by its place among the outputs: the previews
 * and the exports (3MF, GLB) use the same, so a model looks the same in a viewer as in its preview.
 * @internal
 */
export function defaultBodyColor(index: number): Rgb {
  return BODY_PALETTE[index % BODY_PALETTE.length];
}

/**
 * Exports one or more tessellated bodies as a multi-color 3MF archive (mm units).
 * Compatible with PrusaSlicer, OrcaSlicer, Bambu Studio, and standard 3MF readers.
 */
export function export3mf(
  entries: readonly ExportMeshEntry[],
  options: {
    /**
     * Objects made of several bodies (3MF components; a slicer keeps them together): each
     * lists the indices of its entries. An entry in no group is an object of its own.
     */
    groups?: readonly { name: string; members: readonly number[] }[];
  } = {},
): Uint8Array {
  const materials: string[] = [];
  const objects: string[] = [];
  const buildItems: string[] = [];
  const grouped = new Set((options.groups ?? []).flatMap((g) => g.members));

  for (let idx = 0; idx < entries.length; idx++) {
    const entry = entries[idx];
    const objId = idx + 2; // id=1 reserved for basematerials
    const name = entry.name?.trim() || `Body${idx + 1}`;
    const color = entry.color ?? defaultBodyColor(idx);
    materials.push(`        <base name="${xmlEscape(name)}" displaycolor="${hexColor(color)}" />`);

    const { positions, indices } = entry.mesh;
    // Each face of the body has its own copy of the points along its edges: 3MF wants one, so that
    // every edge belongs to two triangles. The copies are equal to the bit
    const vertexOf = new Map<string, number>();
    const merged = new Uint32Array(positions.length / 3);
    for (let i = 0; i < merged.length; i++) {
      const vertex = `          <vertex x="${positions[i * 3]}" y="${positions[i * 3 + 1]}" z="${positions[i * 3 + 2]}" />`;
      let at = vertexOf.get(vertex);
      if (at === undefined) {
        at = vertexOf.size;
        vertexOf.set(vertex, at);
      }
      merged[i] = at;
    }
    const verts = [...vertexOf.keys()];
    const tris: string[] = [];
    for (let i = 0; i < indices.length; i += 3) {
      const [a, b, c] = [merged[indices[i]], merged[indices[i + 1]], merged[indices[i + 2]]];
      if (a === b || b === c || c === a) continue; // two corners on one point: no area
      tris.push(`          <triangle v1="${a}" v2="${b}" v3="${c}" />`);
    }

    objects.push(
      `    <object id="${objId}" name="${xmlEscape(name)}" type="model" pid="1" pindex="${idx}">\n` +
        `      <mesh>\n` +
        `        <vertices>\n${verts.join("\n")}\n        </vertices>\n` +
        `        <triangles>\n${tris.join("\n")}\n        </triangles>\n` +
        `      </mesh>\n` +
        `    </object>`,
    );
    if (!grouped.has(idx)) buildItems.push(`    <item objectid="${objId}" />`);
  }
  // A group: an object of components (the member meshes, already where they sit)
  let nextId = entries.length + 2;
  for (const g of options.groups ?? []) {
    const members = g.members.filter((m) => m >= 0 && m < entries.length);
    if (members.length === 0) continue;
    const objId = nextId++;
    objects.push(
      `    <object id="${objId}" name="${xmlEscape(g.name.trim() || `Group${objId}`)}" type="model">\n` +
        `      <components>\n${members.map((m) => `        <component objectid="${m + 2}" />`).join("\n")}\n      </components>\n` +
        `    </object>`,
    );
    buildItems.push(`    <item objectid="${objId}" />`);
  }

  const contentTypes =
    `<?xml version="1.0" encoding="UTF-8"?>\n` +
    `<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">\n` +
    `  <Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml" />\n` +
    `  <Default Extension="model" ContentType="application/vnd.ms-package.3dmanufacturing-3dmodel+xml" />\n` +
    `</Types>\n`;

  const rels =
    `<?xml version="1.0" encoding="UTF-8"?>\n` +
    `<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">\n` +
    `  <Relationship Target="/3D/3dmodel.model" Id="rel0" Type="http://schemas.microsoft.com/3dmanufacturing/2013/01/3dmodel" />\n` +
    `</Relationships>\n`;

  const modelXml =
    `<?xml version="1.0" encoding="UTF-8"?>\n` +
    `<model unit="millimeter" xml:lang="en-US" xmlns="http://schemas.microsoft.com/3dmanufacturing/core/2015/02">\n` +
    `  <resources>\n` +
    `    <basematerials id="1">\n${materials.join("\n")}\n    </basematerials>\n` +
    `${objects.join("\n")}\n` +
    `  </resources>\n` +
    `  <build>\n${buildItems.join("\n")}\n  </build>\n` +
    `</model>\n`;

  return buildZip([
    { name: "[Content_Types].xml", data: textEncoder.encode(contentTypes) },
    { name: "_rels/.rels", data: textEncoder.encode(rels) },
    { name: "3D/3dmodel.model", data: textEncoder.encode(modelXml) },
  ]);
}

// -----------------------------------------------------------------------------
// Zero-dependency binary glTF 2.0 (GLB) exporter (Z-up mm -> Y-up meters)
// -----------------------------------------------------------------------------

function srgbToLinear(c: number): number {
  const s = c / 255;
  return s <= 0.04045 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
}

function pad4(n: number): number {
  return (n + 3) & ~3;
}

/** A node of `exportGlb`'s scene tree: an entry's mesh, or a named node over others. */
export type GlbNodeSpec = { entry: number } | { name: string; children: readonly GlbNodeSpec[] };

/**
 * Exports one or more tessellated bodies to binary glTF 2.0 (`.glb`).
 * Converts CAD Z-up millimetres to glTF Y-up metres by default (`scaleToMeters = true`).
 */
export function exportGlb(
  entries: readonly ExportMeshEntry[],
  options: {
    scaleToMeters?: boolean;
    convertZUpToYUp?: boolean;
    /**
     * The scene's node tree: `{ entry }` places that entry's mesh, `{ name, children }` is a
     * named node over others (a group). Default: one node per entry. An entry left out is not
     * in the scene.
     */
    nodes?: readonly GlbNodeSpec[];
  } = {},
): Uint8Array {
  const scale = options.scaleToMeters === false ? 1 : 0.001;
  const rotateZUp = options.convertZUpToYUp !== false;

  const binChunks: Uint8Array[] = [];
  const bufferViews: Record<string, unknown>[] = [];
  const accessors: Record<string, unknown>[] = [];
  const materials: Record<string, unknown>[] = [];
  const meshes: Record<string, unknown>[] = [];
  const nodes: Record<string, unknown>[] = [];
  let byteOffset = 0;

  const pushChunk = (bytes: Uint8Array, target: number): number => {
    const idx = bufferViews.length;
    bufferViews.push({
      buffer: 0,
      byteOffset,
      byteLength: bytes.byteLength,
      target,
    });
    binChunks.push(bytes);
    const padded = pad4(bytes.byteLength);
    if (padded > bytes.byteLength) {
      binChunks.push(new Uint8Array(padded - bytes.byteLength));
    }
    byteOffset += padded;
    return idx;
  };

  for (let i = 0; i < entries.length; i++) {
    const entry = entries[i];
    const name = entry.name?.trim() || `Body${i + 1}`;
    const [r, g, b] = entry.color ?? defaultBodyColor(i);
    const { positions, normals, indices } = entry.mesh;

    const posOut = new Float32Array(positions.length);
    const normOut = new Float32Array(normals.length);
    let minX = Infinity,
      minY = Infinity,
      minZ = Infinity;
    let maxX = -Infinity,
      maxY = -Infinity,
      maxZ = -Infinity;

    for (let k = 0; k < positions.length; k += 3) {
      const x = positions[k] * scale;
      const y = positions[k + 1] * scale;
      const z = positions[k + 2] * scale;
      const ox = x;
      const oy = rotateZUp ? z : y;
      const oz = rotateZUp ? -y : z;
      posOut[k] = ox;
      posOut[k + 1] = oy;
      posOut[k + 2] = oz;
      if (ox < minX) minX = ox;
      if (oy < minY) minY = oy;
      if (oz < minZ) minZ = oz;
      if (ox > maxX) maxX = ox;
      if (oy > maxY) maxY = oy;
      if (oz > maxZ) maxZ = oz;
    }

    for (let k = 0; k < normals.length; k += 3) {
      const nx = normals[k];
      const ny = normals[k + 1];
      const nz = normals[k + 2];
      normOut[k] = nx;
      normOut[k + 1] = rotateZUp ? nz : ny;
      normOut[k + 2] = rotateZUp ? -ny : nz;
    }

    const posView = pushChunk(new Uint8Array(posOut.buffer, posOut.byteOffset, posOut.byteLength), 34962);
    const posAcc = accessors.length;
    accessors.push({
      bufferView: posView,
      componentType: 5126, // FLOAT
      count: posOut.length / 3,
      type: "VEC3",
      min: [minX, minY, minZ],
      max: [maxX, maxY, maxZ],
    });

    const normView = pushChunk(new Uint8Array(normOut.buffer, normOut.byteOffset, normOut.byteLength), 34962);
    const normAcc = accessors.length;
    accessors.push({
      bufferView: normView,
      componentType: 5126,
      count: normOut.length / 3,
      type: "VEC3",
    });

    const idxView = pushChunk(new Uint8Array(indices.buffer, indices.byteOffset, indices.byteLength), 34963);
    const idxAcc = accessors.length;
    accessors.push({
      bufferView: idxView,
      componentType: 5125, // UNSIGNED_INT
      count: indices.length,
      type: "SCALAR",
    });

    const matIdx = materials.length;
    materials.push({
      name,
      pbrMetallicRoughness: {
        baseColorFactor: [srgbToLinear(r), srgbToLinear(g), srgbToLinear(b), 1],
        metallicFactor: 0.1,
        roughnessFactor: 0.55,
      },
    });

    const meshIdx = meshes.length;
    meshes.push({
      name,
      primitives: [
        {
          attributes: { POSITION: posAcc, NORMAL: normAcc },
          indices: idxAcc,
          material: matIdx,
        },
      ],
    });
    nodes.push({ name, mesh: meshIdx });
  }

  // The mesh nodes are 0..n-1; group nodes come after them
  let sceneNodes = nodes.map((_, i) => i);
  if (options.nodes) {
    const add = (spec: GlbNodeSpec): number => {
      if ("entry" in spec) {
        if (!(spec.entry >= 0 && spec.entry < entries.length)) {
          throw new RangeError(`exportGlb: node entry ${spec.entry} out of range (0..${entries.length - 1})`);
        }
        return spec.entry;
      }
      const children = spec.children.map(add);
      nodes.push({ name: spec.name, ...(children.length > 0 ? { children } : {}) });
      return nodes.length - 1;
    };
    sceneNodes = options.nodes.map(add);
  }

  const gltf = {
    asset: { version: "2.0", generator: "formcad" },
    scene: 0,
    scenes: [{ nodes: sceneNodes }],
    nodes,
    meshes,
    materials,
    accessors,
    bufferViews,
    buffers: [{ byteLength: byteOffset }],
  };

  const jsonRaw = textEncoder.encode(JSON.stringify(gltf));
  const jsonLen = pad4(jsonRaw.byteLength);
  const totalLen = 12 + 8 + jsonLen + 8 + byteOffset;

  const out = new Uint8Array(totalLen);
  const view = new DataView(out.buffer);
  // GLB Header
  view.setUint32(0, 0x46546c67, true); // "glTF"
  view.setUint32(4, 2, true);
  view.setUint32(8, totalLen, true);
  // JSON Chunk
  view.setUint32(12, jsonLen, true);
  view.setUint32(16, 0x4e4f534a, true); // "JSON"
  out.set(jsonRaw, 20);
  for (let i = jsonRaw.byteLength; i < jsonLen; i++) out[20 + i] = 0x20;
  // BIN Chunk
  const binStart = 20 + jsonLen;
  view.setUint32(binStart, byteOffset, true);
  view.setUint32(binStart + 4, 0x004e4942, true); // "BIN\0"
  let pos = binStart + 8;
  for (const chunk of binChunks) {
    out.set(chunk, pos);
    pos += chunk.byteLength;
  }
  return out;
}

/**
 * Unpacks an indexed `MeshData` into a flat unindexed `Float32Array` of 9 floats per triangle
 * (`[ax, ay, az, bx, by, bz, cx, cy, cz, ...]`), directly compatible with Three.js `BufferGeometry`
 * and flat-triangle rasterizers.
 */
export function toFlatTriangles(mesh: MeshData): Float32Array {
  const { positions, indices } = mesh;
  const out = new Float32Array(indices.length * 3);
  for (let i = 0; i < indices.length; i++) {
    const vi = indices[i] * 3;
    const oi = i * 3;
    out[oi] = positions[vi];
    out[oi + 1] = positions[vi + 1];
    out[oi + 2] = positions[vi + 2];
  }
  return out;
}
