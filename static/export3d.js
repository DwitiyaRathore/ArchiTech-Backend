// ============================================================
// 3D model export: GLB (Blender, 3ds Max, Unreal, web), OBJ (most
// 3D and CAD tools) and STL (3D printing).
//
// The blocks become one closed surface per storey and material:
// faces between two solid blocks are dropped and coplanar faces are
// merged into large rectangles (greedy meshing), so a wall is a few
// quads instead of thousands of cubes and the print mesh is watertight.
// Furniture is left out on purpose: the base model goes to a
// professional tool where interiors are added.
// ============================================================
import * as THREE from 'three';
import { GLTFExporter } from 'three/addons/exporters/GLTFExporter.js';
import { OBJExporter } from 'three/addons/exporters/OBJExporter.js';
import { STLExporter } from 'three/addons/exporters/STLExporter.js';

const DIRS = [[1, 0, 0], [-1, 0, 0], [0, 1, 0], [0, -1, 0], [0, 0, 1], [0, 0, -1]];

// cells: [[x, y, z, type]] in block units. Returns {type: BufferGeometry}.
// merge = false keeps one quad per block face: more triangles, but no
// T-junctions, so slicers see a clean manifold shell.
export function greedyMesh(cells, merge = true) {
  const solid = new Map(cells.map(([x, y, z, t]) => [`${x},${y},${z}`, t]));
  const isSolid = (x, y, z) => solid.has(`${x},${y},${z}`);
  const out = {};
  for (const dir of DIRS) {
    const a = dir.findIndex((v) => v !== 0), s = dir[a];          // normal axis and sign
    const u = (a + 1) % 3, v = (a + 2) % 3;
    // faces grouped by slice (position along the normal) and type
    const slices = new Map();
    for (const [x, y, z, t] of cells) {
      const p = [x, y, z], n = [...p]; n[a] += s;
      if (isSolid(...n)) continue;
      const k = `${p[a]}|${t}`;
      if (!slices.has(k)) slices.set(k, new Set());
      slices.get(k).add(`${p[u]},${p[v]}`);
    }
    for (const [k, set] of slices) {
      const [layer, type] = k.split('|'), d = +layer;
      const pos = (out[type] ||= []);
      // greedy: take the lowest cell, grow along u, then along v
      const pts = [...set].map((c) => c.split(',').map(Number)).sort((p, q) => p[1] - q[1] || p[0] - q[0]);
      for (const [pu, pv] of pts) {
        if (!set.has(`${pu},${pv}`)) continue;
        let w = 1, h = 1;
        while (merge && set.has(`${pu + w},${pv}`)) w++;
        grow: while (merge) {
          for (let i = 0; i < w; i++) if (!set.has(`${pu + i},${pv + h}`)) break grow;
          h++;
        }
        for (let j = 0; j < h; j++) for (let i = 0; i < w; i++) set.delete(`${pu + i},${pv + j}`);
        const plane = d + (s > 0 ? 1 : 0);
        const corner = (du, dv) => { const c = [0, 0, 0]; c[a] = plane; c[u] = pu + du; c[v] = pv + dv; return c; };
        const q = [corner(0, 0), corner(w, 0), corner(w, h), corner(0, h)];
        // (u, v, a) is right-handed, so 0-1-2 faces +a; flip for -a
        const tri = s > 0 ? [0, 1, 2, 0, 2, 3] : [0, 2, 1, 0, 3, 2];
        for (const i of tri) pos.push(...q[i]);
      }
    }
  }
  return Object.fromEntries(Object.entries(out).map(([t, pos]) => {
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
    g.computeVertexNormals();
    return [t, g];
  }));
}

const COLORS = { wall: 0xe8e2d8, floor: 0xb8aea2, roof: 0x9c9187, window: 0x9fc4dc, door: 0x8a5d38 };
const NAMES = { wall: 'Walls', floor: 'Floor slab', roof: 'Roof slab', window: 'Glazing', door: 'Doors' };

/**
 * Builds the export scene.
 * storeys: [{name, cells: [[x, y, z, type]]}] in block units (y already stacked)
 * extras:  THREE.Object3D[] (stairs, domes, pitched roofs) in 3D-view units
 *          (blocks, centred); meshes carry userData.storey
 * opts:    {name, print, holes, spread, spreadGap, unit: output units per block,
 *           centre: [cx, cz] block offset that centres the voxels like the 3D view}
 */
export function buildModel(storeys, extras, opts) {
  const root = new THREE.Group();
  root.name = opts.name || 'Model';
  const mats = Object.fromEntries(Object.entries(COLORS).map(([t, c]) => [t, new THREE.MeshStandardMaterial({
    name: NAMES[t], color: c, roughness: 0.85, transparent: t === 'window' && !opts.print, opacity: t === 'window' && !opts.print ? 0.45 : 1,
  })]));
  const keep = (t) => !(opts.holes && (t === 'window' || t === 'door'));
  storeys.forEach((st, f) => {
    const cells = st.cells.filter(([, , , t]) => keep(t)).map(([x, y, z, t]) => [x, y, z, opts.print ? 'wall' : t]);
    const g = new THREE.Group();
    g.name = st.name;
    for (const [t, geo] of Object.entries(greedyMesh(cells, !opts.print))) {
      const mesh = new THREE.Mesh(geo, mats[t]);
      mesh.name = `${st.name} – ${opts.print ? 'Shell' : NAMES[t]}`;
      g.add(mesh);
    }
    const [cx, cz] = opts.centre || [0, 0];
    g.position.set(-cx + (opts.spread ? f * opts.spreadGap : 0), opts.spread ? -st.base : 0, -cz);
    root.add(g);
  });
  for (const ex of extras) {
    ex.updateMatrixWorld(true);
    ex.traverse((o) => {
      if (!o.isMesh || !o.visible) return;
      const m = new THREE.Mesh(o.geometry.clone().applyMatrix4(o.matrixWorld), o.material?.clone?.() || mats.wall);
      m.name = o.name || ex.name || 'Part';
      const f = o.userData.storey ?? 0;
      if (opts.spread && storeys[f]) m.position.set(f * opts.spreadGap, -storeys[f].base, 0);
      root.add(m);
    });
  }
  root.scale.setScalar(opts.unit);              // block units → metres (or print millimetres)
  const wrap = new THREE.Group();
  wrap.add(root);
  wrap.updateMatrixWorld(true);
  return wrap;
}

function download(data, name, type) {
  const a = document.createElement('a');
  a.href = URL.createObjectURL(new Blob([data], { type }));
  a.download = name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 2000);
}

export async function exportModel(format, model, base) {
  if (format === 'glb') {
    const buf = await new GLTFExporter().parseAsync(model, { binary: true });
    download(buf, `${base}.glb`, 'model/gltf-binary');
  } else if (format === 'obj') {
    download(new OBJExporter().parse(model), `${base}.obj`, 'text/plain');
  } else {
    download(new STLExporter().parse(model, { binary: true }), `${base}.stl`, 'model/stl');
  }
}

// Triangle count and bounding size (in the model's units) for the dialog.
export function modelStats(model) {
  let tris = 0;
  model.traverse((o) => { if (o.isMesh) tris += (o.geometry.index ? o.geometry.index.count : o.geometry.attributes.position.count) / 3; });
  const size = new THREE.Box3().setFromObject(model).getSize(new THREE.Vector3());
  return { tris: Math.round(tris), size };
}
