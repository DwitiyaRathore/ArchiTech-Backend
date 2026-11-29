// ============================================================
// ArchiTech frontend
//   • 3D voxel editor (Three.js)
//   • 2D floor plan with named rooms
//   • live estimate from the Flask API (/estimate)
//   • Bill of Quantities + floor plan PDF export (jsPDF)
// One voxel = 0.3 m cube (matches calculator.py recipes).
// ============================================================

import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';

const VOXEL_M = 0.3;
const CELL_AREA = VOXEL_M * VOXEL_M;
const MAX_XZ = 60;           // 18 m
const MAX_Y = 20;            // 6 m of wall
const DOOR_LEVELS = 7;       // 2.1 m door
const WIN_FROM = 3, WIN_TO = 6; // sill 0.9 m → head 2.1 m (wall levels, 1-based)

const TYPES = ['wall', 'floor', 'roof', 'window', 'door'];
const TYPE_INFO = {
  wall:   { label: 'Wall',   color: '#c8734a' },
  floor:  { label: 'Floor',  color: '#a3a29c' },
  roof:   { label: 'Roof',   color: '#7b4a3a' },
  window: { label: 'Window', color: '#7fc4e8' },
  door:   { label: 'Door',   color: '#8b5a2b' },
};
const ROOM_COLORS = ['#f2b880', '#9fd3c7', '#c3b1e1', '#f7d06b', '#a8c8f0', '#f4a7a7', '#b8d98a', '#e6c3a5'];
const STORE_KEY = 'architech.project.v1';

const $ = (id) => document.getElementById(id);
const inr = new Intl.NumberFormat('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const inr0 = new Intl.NumberFormat('en-IN', { maximumFractionDigits: 0 });
const qty = new Intl.NumberFormat('en-IN', { maximumFractionDigits: 2 });
const m = (cells) => (cells * VOXEL_M).toFixed(2).replace(/\.?0+$/, '');

// ── App state ───────────────────────────────────────────────
const S = {
  nx: 30, nz: 25, ny: 10,           // grid: x = length, z = width, ny = wall levels
  voxels: new Map(),                // "x,y,z" → type
  rooms: [],                        // {id, name, x0, z0, x1, z1, color}
  view: '3d',
  tool3d: 'add',
  paintType: 'wall',
  tool2d: 'room',
  showRoof: true,
  cutLevel: 11,
  selectedRoom: null,
  estimate: null,
  history: [],
  rates: {},                        // user overrides of DEFAULT_RATES
};

const key = (x, y, z) => `${x},${y},${z}`;
const parse = (k) => k.split(',').map(Number);
const inBounds = (x, y, z) => x >= 0 && x < S.nx && z >= 0 && z < S.nz && y >= 0 && y <= S.ny + 1;

// ── Model generation ────────────────────────────────────────
function generate(Lm, Wm, Hm) {
  S.nx = clamp(Math.round(Lm / VOXEL_M), 4, MAX_XZ);
  S.nz = clamp(Math.round(Wm / VOXEL_M), 4, MAX_XZ);
  S.ny = clamp(Math.round(Hm / VOXEL_M), 3, MAX_Y);
  const { nx, nz, ny } = S;
  const v = S.voxels;
  v.clear();

  for (let x = 0; x < nx; x++) for (let z = 0; z < nz; z++) {
    v.set(key(x, 0, z), 'floor');
    v.set(key(x, ny + 1, z), 'roof');
  }
  for (let y = 1; y <= ny; y++) {
    for (let x = 0; x < nx; x++) { v.set(key(x, y, 0), 'wall'); v.set(key(x, y, nz - 1), 'wall'); }
    for (let z = 0; z < nz; z++) { v.set(key(0, y, z), 'wall'); v.set(key(nx - 1, y, z), 'wall'); }
  }

  // Sensible default openings: a front door and a window on each other wall.
  const cx = Math.floor(nx / 2), cz = Math.floor(nz / 2);
  if (nx >= 6) setColumn(cx - 1, nz - 1, 'door', 3);
  if (nx >= 8) setColumn(cx - 2, 0, 'window', 4);
  if (nz >= 8) { setColumnZ(0, cz - 2, 'window', 4); setColumnZ(nx - 1, cz - 2, 'window', 4); }

  S.rooms = [{ id: uid(), name: 'Living Room', x0: 1, z0: 1, x1: nx - 2, z1: nz - 2, color: ROOM_COLORS[0] }];
  S.selectedRoom = null;
  S.cutLevel = ny + 1;
  S.history = [];
  syncControls();
  onModelChanged({ refit: true });
}

// Set an opening along x, `run` cells wide, starting at (x, z).
function setColumn(x, z, type, run) { for (let i = 0; i < run; i++) applyColumn(x + i, z, type); }
function setColumnZ(x, z, type, run) { for (let i = 0; i < run; i++) applyColumn(x, z + i, type); }

// Plan-tool operation on a full-height wall column.
function applyColumn(x, z, type) {
  if (x < 0 || z < 0 || x >= S.nx || z >= S.nz) return;
  for (let y = 1; y <= S.ny; y++) {
    const k = key(x, y, z);
    if (type === 'erase') { S.voxels.delete(k); continue; }
    let t = 'wall';
    if (type === 'door' && y <= Math.min(DOOR_LEVELS, S.ny)) t = 'door';
    if (type === 'window' && y >= WIN_FROM && y <= Math.min(WIN_TO, S.ny)) t = 'window';
    S.voxels.set(k, t);
  }
}

function counts() {
  const c = { wall: 0, floor: 0, roof: 0, window: 0, door: 0 };
  for (const t of S.voxels.values()) c[t]++;
  return c;
}

// ── History (undo) ──────────────────────────────────────────
function snapshot() {
  return JSON.stringify({ v: [...S.voxels], r: S.rooms });
}
function pushHistory() {
  S.history.push(snapshot());
  if (S.history.length > 60) S.history.shift();
  $('undoBtn').disabled = false;
}
function undo() {
  const snap = S.history.pop();
  if (!snap) return;
  const d = JSON.parse(snap);
  S.voxels = new Map(d.v);
  S.rooms = d.r;
  if (!S.rooms.some((r) => r.id === S.selectedRoom)) S.selectedRoom = null;
  onModelChanged();
}

// ── Persistence (per-browser convenience only) ──────────────
function save() {
  try {
    localStorage.setItem(STORE_KEY, JSON.stringify({
      ...projectData(),
    }));
  } catch { /* storage unavailable: fine */ }
}
function load() {
  try {
    const d = JSON.parse(localStorage.getItem(STORE_KEY) || 'null');
    if (!d || !Array.isArray(d.v)) return null;
    return d;
  } catch { return null; }
}

// ============================================================
// 3D VIEW
// ============================================================
const view3d = $('view3d');
const renderer = new THREE.WebGLRenderer({ antialias: true });
renderer.setPixelRatio(Math.min(devicePixelRatio, 2));
renderer.setClearColor(0xeef0f2);
view3d.appendChild(renderer.domElement);

const scene = new THREE.Scene();
const camera = new THREE.PerspectiveCamera(45, 1, 0.1, 2000);
const controls = new OrbitControls(camera, renderer.domElement);
controls.enableDamping = true;
controls.dampingFactor = 0.12;
controls.maxPolarAngle = Math.PI * 0.495;

scene.add(new THREE.HemisphereLight(0xffffff, 0x8a8170, 1.1));
const sun = new THREE.DirectionalLight(0xffffff, 1.4);
sun.position.set(40, 80, 30);
scene.add(sun);

const voxelGroup = new THREE.Group();
scene.add(voxelGroup);
let grid = null;
const groundPlane = new THREE.Mesh(
  new THREE.PlaneGeometry(1, 1).rotateX(-Math.PI / 2),
  new THREE.MeshBasicMaterial({ visible: false }),
);
scene.add(groundPlane);

const boxGeo = new THREE.BoxGeometry(0.96, 0.96, 0.96);
const materials = Object.fromEntries(TYPES.map((t) => [t, new THREE.MeshLambertMaterial({
  color: TYPE_INFO[t].color,
  transparent: t === 'window',
  opacity: t === 'window' ? 0.55 : 1,
})]));

const ghost = new THREE.LineSegments(
  new THREE.EdgesGeometry(new THREE.BoxGeometry(1.02, 1.02, 1.02)),
  new THREE.LineBasicMaterial({ color: 0x1f2328 }),
);
ghost.visible = false;
scene.add(ghost);

const toWorld = (x, y, z) => new THREE.Vector3(x - S.nx / 2 + 0.5, y + 0.5, z - S.nz / 2 + 0.5);

function rebuild3d() {
  for (const child of [...voxelGroup.children]) { child.dispose?.(); voxelGroup.remove(child); }
  const buckets = Object.fromEntries(TYPES.map((t) => [t, []]));
  for (const [k, t] of S.voxels) {
    const [, y] = parse(k);
    if (t === 'roof' && !S.showRoof) continue;
    if (y > S.cutLevel) continue;
    buckets[t].push(k);
  }
  const mtx = new THREE.Matrix4();
  for (const t of TYPES) {
    const keys = buckets[t];
    if (!keys.length) continue;
    const mesh = new THREE.InstancedMesh(boxGeo, materials[t], keys.length);
    keys.forEach((k, i) => {
      const [x, y, z] = parse(k);
      mtx.setPosition(toWorld(x, y, z));
      mesh.setMatrixAt(i, mtx);
    });
    mesh.instanceMatrix.needsUpdate = true;
    mesh.computeBoundingSphere();
    mesh.userData.keys = keys;
    if (t === 'window') mesh.renderOrder = 1;
    voxelGroup.add(mesh);
  }

  if (grid) { scene.remove(grid); grid.geometry.dispose(); }
  const size = Math.max(S.nx, S.nz) + 8;
  grid = new THREE.GridHelper(size, size, 0xb9bcc2, 0xd6d8dc);
  grid.position.y = -0.001;
  scene.add(grid);
  groundPlane.scale.set(size * 4, 1, size * 4);
}

function fitCamera() {
  const span = Math.max(S.nx, S.nz, S.ny * 1.5);
  camera.position.set(span * 0.9, span * 0.85, span * 1.25);
  controls.target.set(0, S.ny * 0.4, 0);
  controls.update();
}

function resize3d() {
  const { clientWidth: w, clientHeight: h } = view3d;
  if (!w || !h) return;
  renderer.setSize(w, h, false);
  camera.aspect = w / h;
  camera.updateProjectionMatrix();
}

renderer.setAnimationLoop(() => {
  if (S.view !== '3d') return;
  controls.update();
  renderer.render(scene, camera);
});

// Picking
const raycaster = new THREE.Raycaster();
const pointer = new THREE.Vector2();
function pick(ev) {
  const r = renderer.domElement.getBoundingClientRect();
  pointer.set(((ev.clientX - r.left) / r.width) * 2 - 1, -((ev.clientY - r.top) / r.height) * 2 + 1);
  raycaster.setFromCamera(pointer, camera);
  const hit = raycaster.intersectObjects(voxelGroup.children, false)[0];
  if (hit) {
    const [x, y, z] = parse(hit.object.userData.keys[hit.instanceId]);
    const n = hit.face.normal;
    return { cell: [x, y, z], adj: [x + Math.round(n.x), y + Math.round(n.y), z + Math.round(n.z)] };
  }
  const g = raycaster.intersectObject(groundPlane, false)[0];
  if (g) {
    const x = Math.floor(g.point.x + S.nx / 2), z = Math.floor(g.point.z + S.nz / 2);
    return { cell: null, adj: [x, 0, z] };
  }
  return null;
}

function targetFor(p, mode) {
  if (!p) return null;
  if (mode === 'add') return inBounds(...p.adj) && !S.voxels.has(key(...p.adj)) ? p.adj : null;
  return p.cell;
}

let downAt = null;
renderer.domElement.addEventListener('pointerdown', (e) => { downAt = { x: e.clientX, y: e.clientY, b: e.button }; });
renderer.domElement.addEventListener('pointermove', (e) => {
  const mode = e.shiftKey ? 'remove' : S.tool3d;
  const t = targetFor(pick(e), mode);
  ghost.visible = !!t;
  if (t) {
    ghost.position.copy(toWorld(...t));
    ghost.material.color.set(mode === 'remove' ? 0xc0392b : mode === 'paint' ? TYPE_INFO[S.paintType].color : 0x1f2328);
    const cur = S.voxels.get(key(...t));
    setHud(`${mode === 'add' ? 'Add ' + TYPE_INFO[S.paintType].label : mode === 'remove' ? 'Remove' : 'Paint ' + TYPE_INFO[S.paintType].label}`
      + ` · cell ${t[0]}, ${t[2]} · level ${t[1]}${cur ? ' · ' + TYPE_INFO[cur].label : ''}`);
  } else setHud('');
});
renderer.domElement.addEventListener('pointerleave', () => { ghost.visible = false; setHud(''); });
renderer.domElement.addEventListener('pointerup', (e) => {
  if (!downAt || downAt.b !== 0) return;
  const moved = Math.hypot(e.clientX - downAt.x, e.clientY - downAt.y);
  downAt = null;
  if (moved > 5) return;
  const mode = e.shiftKey ? 'remove' : S.tool3d;
  const t = targetFor(pick(e), mode);
  if (!t) return;
  const k = key(...t);
  if (mode === 'paint' && S.voxels.get(k) === S.paintType) return;
  pushHistory();
  if (mode === 'add' || mode === 'paint') S.voxels.set(k, S.paintType);
  else S.voxels.delete(k);
  onModelChanged();
});

// ============================================================
// 2D PLAN
// ============================================================
const planCanvas = $('planCanvas');
const view2d = $('view2d');
let planLayout = null;   // {s, ox, oy} for the on-screen canvas
let planDrag = null;     // {x0, z0, x1, z1} while drawing a room
let planHover = null;

// What sits in each wall column: door > window > wall > (empty).
function planCells() {
  const cells = new Map();
  for (const [k, t] of S.voxels) {
    const [x, y, z] = parse(k);
    const ck = x + ',' + z;
    if (y === 0) {
      if (t === 'floor' && !cells.has(ck)) cells.set(ck, 'floor');
      continue;
    }
    if (y > S.ny || t === 'roof' || t === 'floor') continue;
    const prev = cells.get(ck);
    const rank = { door: 3, window: 2, wall: 1 };
    if (!prev || prev === 'floor' || rank[t] > rank[prev]) cells.set(ck, t);
  }
  return cells;
}

function layoutFor(w, h, margin) {
  const s = Math.max(4, Math.min((w - margin * 2) / S.nx, (h - margin * 2) / S.nz));
  return { s, ox: (w - s * S.nx) / 2, oy: (h - s * S.nz) / 2 };
}

/**
 * Draws the floor plan. Used for the screen and for PDF export.
 * opts: { print: bool, selected: id, drag: rect, hover: [x,z] }
 */
function drawPlan(ctx, w, h, opts = {}) {
  const margin = opts.print ? Math.min(w, h) * 0.09 : 64;
  const fs = opts.print ? w / 900 : 1;   // scale text and strokes for high-res print
  const L = layoutFor(w, h, margin);
  const { s, ox, oy } = L;
  const cells = planCells();
  const X = (x) => ox + x * s, Y = (z) => oy + z * s;

  ctx.save();
  ctx.fillStyle = opts.print ? '#ffffff' : '#fbfaf7';
  ctx.fillRect(0, 0, w, h);

  // floor slab
  for (const [ck, t] of cells) {
    if (t !== 'floor') continue;
    const [x, z] = ck.split(',').map(Number);
    ctx.fillStyle = '#efe9df';
    ctx.fillRect(X(x), Y(z), s + 0.5, s + 0.5);
  }

  // rooms
  for (const r of S.rooms) {
    ctx.fillStyle = r.color + (opts.print ? '55' : '66');
    ctx.fillRect(X(r.x0), Y(r.z0), (r.x1 - r.x0 + 1) * s, (r.z1 - r.z0 + 1) * s);
  }

  // grid
  if (!opts.print) {
    ctx.strokeStyle = 'rgba(0,0,0,.06)';
    ctx.lineWidth = 1;
    ctx.beginPath();
    for (let x = 0; x <= S.nx; x++) { ctx.moveTo(X(x) + .5, Y(0)); ctx.lineTo(X(x) + .5, Y(S.nz)); }
    for (let z = 0; z <= S.nz; z++) { ctx.moveTo(X(0), Y(z) + .5); ctx.lineTo(X(S.nx), Y(z) + .5); }
    ctx.stroke();
  }

  // walls, windows, doors
  const isWallish = (x, z) => { const t = cells.get(x + ',' + z); return t && t !== 'floor'; };
  for (const [ck, t] of cells) {
    if (t === 'floor') continue;
    const [x, z] = ck.split(',').map(Number);
    const px = X(x), py = Y(z);
    if (t === 'wall') {
      ctx.fillStyle = '#2b2b2b';
      ctx.fillRect(px, py, s + 0.5, s + 0.5);
    } else if (t === 'window') {
      ctx.fillStyle = '#ffffff';
      ctx.fillRect(px, py, s, s);
      ctx.strokeStyle = '#2b6f99';
      ctx.lineWidth = Math.max(1, s * 0.08);
      ctx.strokeRect(px + ctx.lineWidth / 2, py + ctx.lineWidth / 2, s - ctx.lineWidth, s - ctx.lineWidth);
      const horiz = isWallish(x - 1, z) || isWallish(x + 1, z);
      ctx.beginPath();
      if (horiz) { ctx.moveTo(px, py + s / 2); ctx.lineTo(px + s, py + s / 2); }
      else { ctx.moveTo(px + s / 2, py); ctx.lineTo(px + s / 2, py + s); }
      ctx.stroke();
    } else if (t === 'door') {
      ctx.fillStyle = '#f3e3cf';
      ctx.fillRect(px, py, s, s);
      ctx.strokeStyle = '#8b5a2b';
      ctx.lineWidth = Math.max(1, s * 0.08);
      ctx.strokeRect(px + ctx.lineWidth / 2, py + ctx.lineWidth / 2, s - ctx.lineWidth, s - ctx.lineWidth);
    }
  }
  drawDoorSwings(ctx, cells, X, Y, s, fs);

  // room outlines + labels
  for (const r of S.rooms) {
    const sel = r.id === opts.selected;
    ctx.strokeStyle = sel ? '#c8572c' : shade(r.color, -0.35);
    ctx.lineWidth = (sel ? 2.5 : 1.25) * fs;
    ctx.setLineDash(sel ? [] : [5, 4]);
    ctx.strokeRect(X(r.x0) + 1, Y(r.z0) + 1, (r.x1 - r.x0 + 1) * s - 2, (r.z1 - r.z0 + 1) * s - 2);
    ctx.setLineDash([]);
    drawRoomLabel(ctx, r, X, Y, s, fs);
  }

  // in-progress room rectangle
  if (opts.drag) {
    const d = normRect(opts.drag);
    ctx.fillStyle = 'rgba(200,87,44,.12)';
    ctx.strokeStyle = '#c8572c';
    ctx.lineWidth = 2;
    ctx.fillRect(X(d.x0), Y(d.z0), (d.x1 - d.x0 + 1) * s, (d.z1 - d.z0 + 1) * s);
    ctx.strokeRect(X(d.x0), Y(d.z0), (d.x1 - d.x0 + 1) * s, (d.z1 - d.z0 + 1) * s);
    const label = `${m(d.x1 - d.x0 + 1)} × ${m(d.z1 - d.z0 + 1)} m`;
    ctx.font = '600 12px Inter, sans-serif';
    ctx.fillStyle = '#c8572c';
    ctx.textAlign = 'left';
    ctx.textBaseline = 'bottom';
    ctx.fillText(label, X(d.x0), Y(d.z0) - 4);
  }
  if (opts.hover && !opts.drag) {
    ctx.strokeStyle = '#c8572c';
    ctx.lineWidth = 1.5;
    ctx.strokeRect(X(opts.hover[0]), Y(opts.hover[1]), s, s);
  }

  drawDimensions(ctx, L, fs);
  drawNorthAndScale(ctx, w, h, L, fs);
  ctx.restore();
  return L;
}

// Quarter-circle swing for each contiguous door run, opening into the building.
function drawDoorSwings(ctx, cells, X, Y, s, fs = 1) {
  const seen = new Set();
  const isDoor = (x, z) => cells.get(x + ',' + z) === 'door';
  for (const [ck, t] of cells) {
    if (t !== 'door' || seen.has(ck)) continue;
    const [x, z] = ck.split(',').map(Number);
    const horiz = isDoor(x + 1, z) || isDoor(x - 1, z) || (!isDoor(x, z + 1) && !isDoor(x, z - 1)
      && (cells.get((x - 1) + ',' + z) === 'wall' || cells.get((x + 1) + ',' + z) === 'wall'));
    let run = 0;
    if (horiz) {
      let x0 = x; while (isDoor(x0 - 1, z)) x0--;
      while (isDoor(x0 + run, z)) { seen.add((x0 + run) + ',' + z); run++; }
      const inward = z >= S.nz / 2 ? -1 : 1;
      const hingeY = inward < 0 ? Y(z) : Y(z + 1);
      const r = run * s;
      ctx.strokeStyle = '#8b5a2b'; ctx.lineWidth = fs;
      ctx.beginPath();
      ctx.moveTo(X(x0), hingeY); ctx.lineTo(X(x0), hingeY + inward * r);
      ctx.arc(X(x0), hingeY, r, inward < 0 ? -Math.PI / 2 : Math.PI / 2, 0, inward > 0);
      ctx.stroke();
    } else {
      let z0 = z; while (isDoor(x, z0 - 1)) z0--;
      while (isDoor(x, z0 + run)) { seen.add(x + ',' + (z0 + run)); run++; }
      const inward = x >= S.nx / 2 ? -1 : 1;
      const hingeX = inward < 0 ? X(x) : X(x + 1);
      const r = run * s;
      ctx.strokeStyle = '#8b5a2b'; ctx.lineWidth = fs;
      ctx.beginPath();
      ctx.moveTo(hingeX, Y(z0)); ctx.lineTo(hingeX + inward * r, Y(z0));
      ctx.arc(hingeX, Y(z0), r, inward < 0 ? Math.PI : 0, Math.PI / 2, inward < 0);
      ctx.stroke();
    }
  }
}

function drawRoomLabel(ctx, r, X, Y, s, fs = 1) {
  const wC = r.x1 - r.x0 + 1, hC = r.z1 - r.z0 + 1;
  const cx = X(r.x0) + (wC * s) / 2, cy = Y(r.z0) + (hC * s) / 2;
  const boxW = wC * s;
  const size = clamp(Math.min(boxW / Math.max(6, r.name.length * 0.62), s * 1.4), 9 * fs, 22 * fs);
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillStyle = '#1f2328';
  ctx.font = `700 ${size}px Inter, sans-serif`;
  ctx.fillText(r.name.toUpperCase(), cx, cy - size * 0.55, boxW - 6);
  ctx.font = `400 ${size * 0.72}px Inter, sans-serif`;
  ctx.fillStyle = '#4a4e55';
  ctx.fillText(`${m(wC)} × ${m(hC)} m  ·  ${(wC * hC * CELL_AREA).toFixed(1)} m²`, cx, cy + size * 0.6, boxW - 6);
}

function drawDimensions(ctx, { s, ox, oy }, fs = 1) {
  const w = S.nx * s, h = S.nz * s;
  const off = 28 * fs;
  ctx.strokeStyle = '#555';
  ctx.fillStyle = '#333';
  ctx.lineWidth = fs;
  ctx.font = `600 ${12 * fs}px Inter, sans-serif`;
  // top: length
  const ty = oy - off;
  line(ctx, ox, ty, ox + w, ty);
  tick(ctx, ox, ty, fs); tick(ctx, ox + w, ty, fs);
  line(ctx, ox, ty - 6 * fs, ox, oy - 4 * fs); line(ctx, ox + w, ty - 6 * fs, ox + w, oy - 4 * fs);
  ctx.textAlign = 'center'; ctx.textBaseline = 'bottom';
  ctx.fillText(`${m(S.nx)} m`, ox + w / 2, ty - 4 * fs);
  // left: width
  const lx = ox - off;
  line(ctx, lx, oy, lx, oy + h);
  tick(ctx, lx, oy, fs); tick(ctx, lx, oy + h, fs);
  line(ctx, lx - 6 * fs, oy, ox - 4 * fs, oy); line(ctx, lx - 6 * fs, oy + h, ox - 4 * fs, oy + h);
  ctx.save();
  ctx.translate(lx - 4 * fs, oy + h / 2);
  ctx.rotate(-Math.PI / 2);
  ctx.textAlign = 'center'; ctx.textBaseline = 'bottom';
  ctx.fillText(`${m(S.nz)} m`, 0, 0);
  ctx.restore();
  // FRONT marker
  ctx.font = `600 ${11 * fs}px Inter, sans-serif`;
  ctx.fillStyle = '#888';
  ctx.textAlign = 'center'; ctx.textBaseline = 'top';
  ctx.fillText('FRONT', ox + w / 2, oy + h + 10 * fs);
}

function drawNorthAndScale(ctx, W, H, { s }, k = 1) {
  // north arrow (top of plan = back = north)
  const nx = W - 34 * k, ny = 40 * k;
  ctx.fillStyle = '#1f2328';
  ctx.beginPath();
  ctx.moveTo(nx, ny - 18 * k); ctx.lineTo(nx + 8 * k, ny + 8 * k); ctx.lineTo(nx, ny + 3 * k); ctx.lineTo(nx - 8 * k, ny + 8 * k);
  ctx.closePath(); ctx.fill();
  ctx.font = `700 ${12 * k}px Inter, sans-serif`;
  ctx.textAlign = 'center'; ctx.textBaseline = 'top';
  ctx.fillText('N', nx, ny + 11 * k);
  // scale bar: 1 m segments
  const metre = s / VOXEL_M;
  const segs = metre * 3 > W * 0.4 ? 1 : 3;
  const sx = 20 * k, sy = H - 22 * k;
  for (let i = 0; i < segs; i++) {
    ctx.fillStyle = i % 2 ? '#ffffff' : '#1f2328';
    ctx.fillRect(sx + i * metre, sy, metre, 6 * k);
  }
  ctx.strokeStyle = '#1f2328'; ctx.lineWidth = k;
  ctx.strokeRect(sx, sy, segs * metre, 6 * k);
  ctx.fillStyle = '#1f2328';
  ctx.font = `500 ${11 * k}px Inter, sans-serif`;
  ctx.textAlign = 'left'; ctx.textBaseline = 'bottom';
  ctx.fillText(`0`, sx, sy - 2);
  ctx.textAlign = 'right';
  ctx.fillText(`${segs} m`, sx + segs * metre, sy - 2);
}

function line(ctx, x1, y1, x2, y2) { ctx.beginPath(); ctx.moveTo(x1, y1); ctx.lineTo(x2, y2); ctx.stroke(); }
function tick(ctx, x, y, k = 1) { line(ctx, x - 4 * k, y + 4 * k, x + 4 * k, y - 4 * k); }

function renderPlan() {
  if (S.view !== '2d') return;
  const dpr = Math.min(devicePixelRatio, 2);
  const { clientWidth: w, clientHeight: h } = view2d;
  if (!w || !h) return;
  if (planCanvas.width !== Math.round(w * dpr) || planCanvas.height !== Math.round(h * dpr)) {
    planCanvas.width = Math.round(w * dpr);
    planCanvas.height = Math.round(h * dpr);
  }
  const ctx = planCanvas.getContext('2d');
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  planLayout = drawPlan(ctx, w, h, { selected: S.selectedRoom, drag: planDrag, hover: planHover });
}

function planCellAt(ev, clampToGrid = false) {
  if (!planLayout) return null;
  const r = planCanvas.getBoundingClientRect();
  let x = Math.floor((ev.clientX - r.left - planLayout.ox) / planLayout.s);
  let z = Math.floor((ev.clientY - r.top - planLayout.oy) / planLayout.s);
  if (clampToGrid) { x = clamp(x, 0, S.nx - 1); z = clamp(z, 0, S.nz - 1); }
  else if (x < 0 || z < 0 || x >= S.nx || z >= S.nz) return null;
  return [x, z];
}
const roomAt = (x, z) => [...S.rooms].reverse().find((r) => x >= r.x0 && x <= r.x1 && z >= r.z0 && z <= r.z1);

let painting = false;
let paintedThisStroke = null;
planCanvas.addEventListener('pointerdown', (e) => {
  const c = planCellAt(e);
  if (!c) { S.selectedRoom = null; renderRooms(); renderPlan(); return; }
  planCanvas.setPointerCapture(e.pointerId);
  if (S.tool2d === 'room') {
    planDrag = { x0: c[0], z0: c[1], x1: c[0], z1: c[1] };
  } else {
    pushHistory();
    painting = true;
    paintedThisStroke = new Set();
    lastPaint = null;
    paintCell(c);
  }
  renderPlan();
});
planCanvas.addEventListener('pointermove', (e) => {
  if (planDrag) {
    const c = planCellAt(e, true);
    planDrag.x1 = c[0]; planDrag.z1 = c[1];
    const d = normRect(planDrag);
    setHud(`Room ${m(d.x1 - d.x0 + 1)} × ${m(d.z1 - d.z0 + 1)} m · ${((d.x1 - d.x0 + 1) * (d.z1 - d.z0 + 1) * CELL_AREA).toFixed(1)} m²`);
  } else {
    const c = planCellAt(e, painting);
    planHover = c;
    if (painting && c) paintCell(c);
    if (c) {
      const r = roomAt(...c);
      setHud(`${m(c[0])} m, ${m(c[1])} m${r ? ' · ' + r.name : ''}`);
    } else setHud('');
  }
  renderPlan();
});
planCanvas.addEventListener('pointerup', () => {
  if (planDrag) {
    const d = normRect(planDrag);
    planDrag = null;
    const single = d.x0 === d.x1 && d.z0 === d.z1;
    const existing = single ? roomAt(d.x0, d.z0) : null;
    if (existing) {
      S.selectedRoom = existing.id;
    } else if (!single) {
      pushHistory();
      const room = { id: uid(), name: `Room ${S.rooms.length + 1}`, ...d, color: ROOM_COLORS[S.rooms.length % ROOM_COLORS.length] };
      S.rooms.push(room);
      S.selectedRoom = room.id;
      save();
    }
    renderRooms();
    renderPlan();
    if (S.selectedRoom && !existing) {
      const input = document.querySelector(`[data-room="${S.selectedRoom}"] input`);
      input?.focus(); input?.select();
    }
    setHud('');
  }
  if (painting) {
    painting = false;
    if (!paintedThisStroke.size) S.history.pop();
    paintedThisStroke = null;
    onModelChanged({ skip3dFit: true });
  }
});
planCanvas.addEventListener('pointerleave', () => { planHover = null; if (!planDrag) setHud(''); renderPlan(); });

// Paints every cell between the previous pointer cell and this one,
// so fast drags still leave a continuous wall.
let lastPaint = null;
function paintCell([x, z]) {
  const from = lastPaint || [x, z];
  const steps = Math.max(Math.abs(x - from[0]), Math.abs(z - from[1]), 1);
  for (let i = 1; i <= steps; i++) {
    const cx = Math.round(from[0] + ((x - from[0]) * i) / steps);
    const cz = Math.round(from[1] + ((z - from[1]) * i) / steps);
    const ck = cx + ',' + cz;
    if (paintedThisStroke.has(ck)) continue;
    paintedThisStroke.add(ck);
    applyColumn(cx, cz, S.tool2d);
  }
  lastPaint = [x, z];
  renderPlan();
  renderCounts();
}

function renderRooms() {
  const list = $('roomList');
  list.innerHTML = '';
  let total = 0;
  for (const r of S.rooms) {
    const area = (r.x1 - r.x0 + 1) * (r.z1 - r.z0 + 1) * CELL_AREA;
    total += area;
    const li = document.createElement('li');
    li.dataset.room = r.id;
    if (r.id === S.selectedRoom) li.classList.add('selected');
    li.innerHTML = `<span class="dot" style="background:${r.color}"></span>
      <input list="roomNames" aria-label="Room name">
      <span class="area">${area.toFixed(1)} m²</span>
      <button class="del" title="Delete room" aria-label="Delete room">×</button>`;
    const input = li.querySelector('input');
    input.value = r.name;
    input.addEventListener('focus', () => { S.selectedRoom = r.id; markSelected(); renderPlan(); });
    input.addEventListener('input', () => { r.name = input.value || 'Room'; renderPlan(); save(); });
    li.querySelector('.del').addEventListener('click', () => {
      pushHistory();
      S.rooms = S.rooms.filter((x) => x.id !== r.id);
      if (S.selectedRoom === r.id) S.selectedRoom = null;
      renderRooms(); renderPlan(); save();
    });
    list.appendChild(li);
  }
  $('roomEmpty').hidden = S.rooms.length > 0;
  $('roomTotal').textContent = S.rooms.length ? `· ${total.toFixed(1)} m²` : '';
}
function markSelected() {
  for (const li of $('roomList').children) li.classList.toggle('selected', li.dataset.room === S.selectedRoom);
}

// ============================================================
// ESTIMATE (detailed, from estimator.py)
// ============================================================
let estimateTimer = null;
let estimateSeq = 0;
let DEFAULT_RATES = {};
function scheduleEstimate() {
  clearTimeout(estimateTimer);
  estimateTimer = setTimeout(refreshEstimate, 300);
}

const voxelList = () => [...S.voxels].map(([k, t]) => [...parse(k), t]);

async function refreshEstimate() {
  const seq = ++estimateSeq;
  if (!S.voxels.size) { S.estimate = null; renderEstimate(); return null; }
  const body = { voxels: voxelList(), rooms: S.rooms.map((r) => r.name), rates: S.rates };
  const st = $('stateSelect').value;
  const budget = parseFloat($('budget').value);
  if (st) body.state = st;
  if (budget > 0) body.budget = budget;
  try {
    const res = await fetch('/estimate/detailed', {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
    });
    const data = await res.json();
    if (seq !== estimateSeq) return S.estimate;
    if (!res.ok) throw new Error(data.error || 'Estimate failed');
    S.estimate = data;
    $('estimateError').hidden = true;
  } catch (err) {
    if (seq !== estimateSeq) return S.estimate;
    S.estimate = null;
    $('estimateError').hidden = false;
    $('estimateError').textContent = `Could not reach the estimator: ${err.message}. Is "python app.py" running?`;
  }
  renderEstimate();
  return S.estimate;
}

function renderCounts() {
  const c = counts();
  $('counts').innerHTML = TYPES.map((t) =>
    `<div class="count"><b>${c[t]}</b><span><i style="background:${TYPE_INFO[t].color}"></i>${TYPE_INFO[t].label}</span></div>`).join('');
}

const unitFmt = (n, unit) => `${qty.format(n)} ${unit}`;

// D1, D2… for doors and W1, W2… for windows.
function scheduleMarks(schedule) {
  const n = { door: 0, window: 0 };
  return schedule.map((o) => `${o.type === 'door' ? 'D' : 'W'}${++n[o.type]}`);
}

function renderEstimate() {
  const e = S.estimate;
  if (!e) {
    $('grandTotal').textContent = '—';
    for (const id of ['billBody', 'sectionBody', 'optimizer', 'benchmark', 'assumptions', 'scheduleTable']) $(id).innerHTML = '';
    return;
  }
  const s = e.summary;
  $('grandTotal').textContent = `₹${inr0.format(s.total)}`;
  $('totalNote').textContent = `${s.state ? `${s.state} prices (×${s.regional_multiplier})` : 'Base prices'} · `
    + `${inr0.format(s.built_up_sqft)} sq ft built-up · ₹${inr0.format(s.cost_per_sqft)}/sq ft`;

  // where this design sits against typical all-in costs
  const { low, high } = s.benchmark_per_sqft;
  const lo = low * 0.6, hi = high * 1.3;
  const pos = (v) => `${clamp(((v - lo) / (hi - lo)) * 100, 0, 100)}%`;
  const verdict = s.cost_per_sqft < low ? 'Below the typical range — check that local rates and finishes are realistic.'
    : s.cost_per_sqft > high ? 'Above the typical range — premium spec, or the design can be optimised.'
      : 'Within the typical range for standard-spec houses.';
  $('benchmark').innerHTML = `<div class="bar"><div class="band" style="left:${pos(low)};right:calc(100% - ${pos(high)})"></div>
      <div class="mark" style="left:${pos(s.cost_per_sqft)}"></div></div>
    <div class="ends"><span>Typical ₹${inr0.format(low)}–${inr0.format(high)}/sq ft</span></div>${verdict}`;

  $('sectionBody').innerHTML = e.sections.map((sec) =>
    `<tr><td>${esc(sec.name)}</td><td class="num">₹${inr0.format(sec.amount)}</td></tr>`).join('')
    + `<tr class="sum"><td>Contractor overhead &amp; profit ${s.contractor_percent}%</td><td class="num">₹${inr0.format(s.contractor)}</td></tr>`
    + `<tr class="sum"><td>Contingency ${s.contingency_percent}%</td><td class="num">₹${inr0.format(s.contingency)}</td></tr>`
    + `<tr class="grand"><td>Total</td><td class="num">₹${inr0.format(s.total)}</td></tr>`;

  $('billBody').innerHTML = e.materials.map((it) =>
    `<tr><td>${esc(it.name)}</td><td class="num">${unitFmt(it.quantity, esc(it.unit))}</td><td class="num">₹${inr0.format(it.amount)}</td></tr>`).join('');

  $('assumptions').innerHTML = e.assumptions.map((a) => `<li>${esc(a)}</li>`).join('');

  $('scheduleTable').innerHTML = e.schedule.length
    ? `<thead><tr><th>Type</th><th class="num">W × H (m)</th><th class="num">Nos</th></tr></thead><tbody>`
      + e.schedule.map((o, i) => `<tr><td>${scheduleMarks(e.schedule)[i]} · ${o.type}</td>
        <td class="num">${o.width_m} × ${o.height_m}</td><td class="num">${o.count}</td></tr>`).join('') + '</tbody>'
    : '<tbody><tr><td class="muted">No doors or windows yet.</td></tr></tbody>';

  const o = e.optimization;
  const box = $('optimizer');
  if (!o) { box.innerHTML = '<p class="note">Enter a budget to get cheaper material suggestions.</p>'; return; }
  if (o.over_budget_by === 0) {
    box.innerHTML = `<div class="opt ok"><h3>Within budget</h3>₹${inr0.format(o.budget - o.original_total)} to spare.</div>`;
    return;
  }
  const items = o.suggestions.map((x) =>
    `<li>${esc(x.swap_from)} → <b>${esc(x.swap_to)}</b>: save ₹${inr0.format(x.saving)}<span class="tip">${esc(x.note)}</span></li>`).join('');
  box.innerHTML = `<div class="opt ${o.within_budget ? 'ok' : 'warn'}">
    <h3>Over budget by ₹${inr0.format(o.over_budget_by)}</h3>
    ${items ? `Suggested substitutions:<ul>${items}</ul>` : ''}
    After all swaps: <b>₹${inr0.format(o.total_after_all_substitutions)}</b> —
    ${o.within_budget ? 'fits your budget.' : `still ₹${inr0.format(o.total_after_all_substitutions - o.budget)} over. Reduce the built-up area, openings or finishes, or raise the budget.`}
  </div>`;
}

// ── Rates editor ────────────────────────────────────────────
const RATE_GROUPS = [
  ['material', 'Materials'], ['openings', 'Doors & windows'], ['services', 'Services'],
  ['earthwork', 'Earthwork'], ['labour', 'Labour'], ['margin', 'Margins'], ['alternative', 'Cheaper alternatives'],
];
function renderRates() {
  const form = $('ratesForm');
  form.innerHTML = '';
  for (const [group, title] of RATE_GROUPS) {
    const keys = Object.keys(DEFAULT_RATES).filter((k) => DEFAULT_RATES[k].group === group);
    if (!keys.length) continue;
    form.insertAdjacentHTML('beforeend', `<h4>${title}</h4>`);
    for (const k of keys) {
      const d = DEFAULT_RATES[k];
      const val = S.rates[k] ?? d.rate;
      const label = document.createElement('label');
      label.innerHTML = `${esc(d.label)}<small>${d.unit === '%' ? 'percent' : `₹ per ${esc(d.unit)}`}</small>`;
      const input = document.createElement('input');
      input.type = 'number'; input.min = '0'; input.step = 'any'; input.value = val;
      input.setAttribute('aria-label', d.label);
      input.classList.toggle('changed', k in S.rates);
      input.addEventListener('input', () => {
        const v = parseFloat(input.value);
        if (!(v >= 0) || v === d.rate) delete S.rates[k]; else S.rates[k] = v;
        input.classList.toggle('changed', k in S.rates);
        ratesChangedNote();
        scheduleEstimate(); save();
      });
      form.append(label, input);
    }
  }
  ratesChangedNote();
}
function ratesChangedNote() {
  const n = Object.keys(S.rates).length;
  $('ratesChanged').textContent = n ? `· ${n} changed` : '';
}

// ============================================================
// PDF EXPORT
// ============================================================
function pdfLib() {
  const lib = window.jspdf;
  if (!lib?.jsPDF) { alert('The PDF library did not load. Check your internet connection and reload.'); return null; }
  return lib.jsPDF;
}
const projectName = () => $('projectName').value.trim() || 'Untitled project';
const slug = () => projectName().toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'project';
// jsPDF's built-in fonts only cover Latin-1, so swap symbols they cannot draw.
const t = (s) => String(s).replace(/²/g, '2').replace(/³/g, '3').replace(/×/g, 'x').replace(/≤/g, '<=')
  .replace(/[–—]/g, '-').replace(/₹/g, 'Rs. ').replace(/→/g, '->');
const rs = (n) => `Rs. ${inr.format(n)}`;
const DISCLAIMER = 'This is an indicative estimate for early planning, prepared with ArchiTech from a simplified block model and '
  + 'standard thumb rules. It is not a structural design, a sanctioned building plan or a contractor quotation. Quantities '
  + 'and rates vary with soil, structural design, specifications and local market prices. Have a registered architect and '
  + 'a structural engineer prepare the working drawings and verify all quantities before construction or purchase.';

function pdfHeader(doc, title) {
  const W = doc.internal.pageSize.getWidth();
  doc.setFillColor(200, 87, 44);
  doc.rect(0, 0, W, 3, 'F');
  doc.setFont('helvetica', 'bold'); doc.setFontSize(16); doc.setTextColor(31, 35, 40);
  doc.text(title, 14, 16);
  doc.setFont('helvetica', 'normal'); doc.setFontSize(9); doc.setTextColor(107, 111, 118);
  doc.text(t(`ArchiTech  ·  ${projectName()}  ·  ${new Date().toLocaleDateString('en-IN', { day: 'numeric', month: 'long', year: 'numeric' })}`), 14, 22);
  doc.setDrawColor(227, 224, 218);
  doc.line(14, 25, W - 14, 25);
  doc.setTextColor(31, 35, 40);
  return 31;
}

function pdfFooters(doc) {
  const n = doc.getNumberOfPages();
  for (let i = 1; i <= n; i++) {
    doc.setPage(i);
    const W = doc.internal.pageSize.getWidth(), H = doc.internal.pageSize.getHeight();
    doc.setFontSize(7.5); doc.setTextColor(150);
    doc.text('Indicative estimate - not a structural design or sanctioned plan. Verify with a registered architect / engineer.', 14, H - 8);
    doc.text(`Page ${i} of ${n}`, W - 14, H - 8, { align: 'right' });
  }
}

function sectionTitle(doc, text, y) {
  if (y > doc.internal.pageSize.getHeight() - 40) { doc.addPage(); y = 20; }
  doc.setFont('helvetica', 'bold'); doc.setFontSize(12); doc.setTextColor(31, 35, 40);
  doc.text(text, 14, y);
  return y + 3;
}

function addPlanPage(doc, { first = false } = {}) {
  if (!first) doc.addPage('a4', 'landscape');
  const W = doc.internal.pageSize.getWidth(), H = doc.internal.pageSize.getHeight();
  const top = pdfHeader(doc, '2D Floor Plan');

  const imgWmm = W * 0.64, imgHmm = H - top - 16;
  const pxPerMm = 8;
  const c = document.createElement('canvas');
  c.width = Math.round(imgWmm * pxPerMm); c.height = Math.round(imgHmm * pxPerMm);
  drawPlan(c.getContext('2d'), c.width, c.height, { print: true });
  doc.addImage(c.toDataURL('image/png'), 'PNG', 14, top, imgWmm, imgHmm);
  doc.setDrawColor(227, 224, 218);
  doc.rect(14, top, imgWmm, imgHmm);

  const left = 14 + imgWmm + 8;
  const rooms = S.rooms.map((r, i) => {
    const w = r.x1 - r.x0 + 1, h = r.z1 - r.z0 + 1;
    return [i + 1, t(r.name), `${m(w)} x ${m(h)}`, (w * h * CELL_AREA).toFixed(2)];
  });
  const total = S.rooms.reduce((a, r) => a + (r.x1 - r.x0 + 1) * (r.z1 - r.z0 + 1) * CELL_AREA, 0);
  doc.setFont('helvetica', 'bold'); doc.setFontSize(11);
  doc.text('Room schedule', left, top + 4);
  doc.autoTable({
    startY: top + 7, margin: { left, right: 14 },
    head: [['#', 'Room', 'Size (m)', 'Area (m2)']],
    body: rooms.length ? rooms : [['', 'No rooms marked', '', '']],
    foot: rooms.length ? [['', 'Total room area', '', total.toFixed(2)]] : undefined,
    theme: 'grid', styles: { fontSize: 8.5, cellPadding: 1.6 },
    headStyles: { fillColor: [31, 35, 40] }, footStyles: { fillColor: [244, 242, 238], textColor: 20 },
    columnStyles: { 0: { cellWidth: 7 }, 3: { halign: 'right' } },
  });

  const sched = S.estimate?.schedule || [];
  let y = doc.lastAutoTable.finalY + 7;
  if (sched.length) {
    doc.setFont('helvetica', 'bold'); doc.setFontSize(11);
    doc.text('Door & window schedule', left, y);
    doc.autoTable({
      startY: y + 3, margin: { left, right: 14 },
      head: [['Mark', 'Type', 'W x H (m)', 'Nos']],
      body: sched.map((o, i) => [scheduleMarks(sched)[i], o.type, `${o.width_m} x ${o.height_m}`, o.count]),
      theme: 'grid', styles: { fontSize: 8.5, cellPadding: 1.6 }, headStyles: { fillColor: [31, 35, 40] },
      columnStyles: { 3: { halign: 'right' } },
    });
    y = doc.lastAutoTable.finalY + 7;
  }

  doc.setFont('helvetica', 'bold'); doc.setFontSize(11);
  doc.text('Building', left, y);
  doc.autoTable({
    startY: y + 3, margin: { left, right: 14 }, theme: 'plain', styles: { fontSize: 8.5, cellPadding: 1.2 },
    body: [
      ['Footprint', `${m(S.nx)} x ${m(S.nz)} m`],
      ['Built-up area', `${(S.nx * S.nz * CELL_AREA).toFixed(2)} m2 (${(S.nx * S.nz * CELL_AREA * 10.7639).toFixed(0)} sq ft)`],
      ['Wall height', `${m(S.ny)} m`],
    ],
    columnStyles: { 0: { textColor: 110 } },
  });

  y = doc.lastAutoTable.finalY + 6;
  const key = [['Wall', [43, 43, 43]], ['Window', [127, 196, 232]], ['Door', [243, 227, 207]], ['Floor', [239, 233, 223]]];
  doc.setFont('helvetica', 'normal'); doc.setFontSize(8.5);
  key.forEach(([label, col], i) => {
    const xx = left + i * 22;
    doc.setFillColor(...col); doc.setDrawColor(120);
    doc.rect(xx, y - 3, 4, 4, 'FD');
    doc.text(label, xx + 6, y);
  });
}

async function exportPlanPdf() {
  const jsPDF = pdfLib(); if (!jsPDF) return;
  clearTimeout(estimateTimer);
  await refreshEstimate();
  const doc = new jsPDF({ unit: 'mm', format: 'a4', orientation: 'landscape' });
  addPlanPage(doc, { first: true });
  pdfFooters(doc);
  doc.save(`${slug()}-floor-plan.pdf`);
}

async function exportBoqPdf() {
  const jsPDF = pdfLib(); if (!jsPDF) return;
  const btn = $('exportBoqBtn');
  btn.disabled = true;
  clearTimeout(estimateTimer);
  const e = await refreshEstimate();
  btn.disabled = false;
  if (!e) { alert('Could not calculate the estimate. Make sure the server is running.'); return; }
  const s = e.summary, o = e.optimization;
  const tbl = { theme: 'grid', styles: { fontSize: 8.5, cellPadding: 1.8 }, headStyles: { fillColor: [31, 35, 40] } };

  const doc = new jsPDF({ unit: 'mm', format: 'a4' });
  let y = pdfHeader(doc, 'Bill of Quantities & Cost Estimate');

  doc.autoTable({
    startY: y, theme: 'plain', styles: { fontSize: 9, cellPadding: 1.2 },
    columnStyles: { 0: { textColor: 110, cellWidth: 34 }, 2: { textColor: 110, cellWidth: 34 } },
    body: [
      ['Project', t(projectName()), 'Pricing region', s.state ? t(`${s.state} (x${s.regional_multiplier})`) : 'Base (national)'],
      ['Footprint', `${m(S.nx)} x ${m(S.nz)} m`, 'Wall height', `${m(S.ny)} m`],
      ['Built-up area', `${s.built_up_m2} m2 (${inr0.format(s.built_up_sqft)} sq ft)`, 'Rooms', String(S.rooms.length)],
      ['Structure', `RCC frame, ${e.geometry.columns} columns`, 'Cost per sq ft', rs(s.cost_per_sqft)],
    ],
  });

  y = sectionTitle(doc, 'Summary', doc.lastAutoTable.finalY + 7);
  doc.autoTable({
    ...tbl, startY: y + 2,
    head: [['Head', 'Amount (Rs.)']],
    body: [
      ...e.sections.map((sec) => [t(sec.name), inr.format(sec.amount)]),
      [`Contractor overhead & profit (${s.contractor_percent}%)`, inr.format(s.contractor)],
      [`Contingency (${s.contingency_percent}%)`, inr.format(s.contingency)],
    ],
    foot: [['TOTAL ESTIMATED COST', inr.format(s.total)]],
    footStyles: { fillColor: [244, 242, 238], textColor: 20, fontStyle: 'bold' },
    columnStyles: { 1: { halign: 'right' } },
  });

  y = sectionTitle(doc, 'Materials to procure', doc.lastAutoTable.finalY + 8);
  doc.autoTable({
    ...tbl, startY: y + 2,
    head: [['#', 'Material', 'Quantity', 'Unit', 'Rate', 'Amount']],
    body: e.materials.map((it, i) => [i + 1, t(it.name), qty.format(it.quantity), t(it.unit), inr.format(it.rate), inr.format(it.amount)]),
    columnStyles: { 0: { cellWidth: 8 }, 2: { halign: 'right' }, 4: { halign: 'right' }, 5: { halign: 'right' } },
  });

  y = sectionTitle(doc, 'Detailed bill of quantities', doc.lastAutoTable.finalY + 8);
  const body = [];
  let n = 0;
  for (const sec of e.sections) {
    body.push([{ content: t(sec.name), colSpan: 5, styles: { fontStyle: 'bold', fillColor: [244, 242, 238] } }]);
    for (const it of sec.items) body.push([++n, t(it.description), qty.format(it.qty), t(it.unit), inr.format(it.amount)]);
  }
  doc.autoTable({
    ...tbl, startY: y + 2,
    head: [['#', 'Item', 'Qty', 'Unit', 'Amount (Rs.)']],
    body,
    columnStyles: { 0: { cellWidth: 8 }, 2: { halign: 'right' }, 4: { halign: 'right' } },
  });

  if (e.schedule.length) {
    y = sectionTitle(doc, 'Door & window schedule', doc.lastAutoTable.finalY + 8);
    doc.autoTable({
      ...tbl, startY: y + 2,
      head: [['Mark', 'Type', 'Width (m)', 'Height (m)', 'Nos']],
      body: e.schedule.map((x, i) => [scheduleMarks(e.schedule)[i], x.type, x.width_m, x.height_m, x.count]),
      columnStyles: { 2: { halign: 'right' }, 3: { halign: 'right' }, 4: { halign: 'right' } },
    });
  }

  if (o) {
    y = sectionTitle(doc, 'Budget review', doc.lastAutoTable.finalY + 8);
    const rows = [['Budget', rs(o.budget)], ['Estimated total', rs(o.original_total)]];
    if (o.over_budget_by > 0) {
      rows.push(['Over budget by', rs(o.over_budget_by)]);
      rows.push(['Total after all substitutions', rs(o.total_after_all_substitutions)]);
      rows.push(['Fits budget after substitutions', o.within_budget ? 'Yes' : 'No']);
    } else rows.push(['Status', 'Within budget']);
    doc.autoTable({ startY: y + 2, theme: 'plain', styles: { fontSize: 9, cellPadding: 1.2 }, body: rows, columnStyles: { 0: { textColor: 110, cellWidth: 60 } } });
    if (o.suggestions?.length) {
      doc.autoTable({
        ...tbl, startY: doc.lastAutoTable.finalY + 3, headStyles: { fillColor: [200, 87, 44] },
        head: [['Substitute', 'With', 'Saving', 'Trade-off']],
        body: o.suggestions.map((x) => [t(x.swap_from), t(x.swap_to), inr.format(x.saving), t(x.note)]),
        columnStyles: { 2: { halign: 'right', cellWidth: 26 }, 3: { cellWidth: 80 } },
      });
    }
  }

  y = sectionTitle(doc, 'Assumptions', doc.lastAutoTable.finalY + 8);
  doc.autoTable({
    startY: y + 1, theme: 'plain', styles: { fontSize: 8.5, cellPadding: 1 },
    body: e.assumptions.map((a) => ['-', t(a)]), columnStyles: { 0: { cellWidth: 5 } },
  });

  y = sectionTitle(doc, 'Disclaimer', doc.lastAutoTable.finalY + 6);
  doc.setFont('helvetica', 'normal'); doc.setFontSize(8.5); doc.setTextColor(80);
  doc.text(doc.splitTextToSize(DISCLAIMER, doc.internal.pageSize.getWidth() - 28), 14, y + 3);

  addPlanPage(doc);
  pdfFooters(doc);
  doc.save(`${slug()}-bill-of-quantities.pdf`);
}

// ── Project files (share with a contractor, or keep a backup) ──
function projectData() {
  return {
    app: 'ArchiTech', version: 1, name: projectName(),
    nx: S.nx, nz: S.nz, ny: S.ny, v: [...S.voxels], rooms: S.rooms,
    state: $('stateSelect').value, budget: $('budget').value, rates: S.rates,
  };
}
function saveProjectFile() {
  const blob = new Blob([JSON.stringify(projectData())], { type: 'application/json' });
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = `${slug()}.architech.json`;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
}
function applyProject(d) {
  if (!d || !Array.isArray(d.v) || !(d.nx > 0 && d.nz > 0 && d.ny > 0)) throw new Error('Not an ArchiTech project file.');
  const ok = new Set(TYPES);
  S.nx = clamp(d.nx | 0, 4, MAX_XZ); S.nz = clamp(d.nz | 0, 4, MAX_XZ); S.ny = clamp(d.ny | 0, 3, MAX_Y);
  S.voxels = new Map(d.v.filter(([k, ty]) => typeof k === 'string' && ok.has(ty) && inBounds(...parse(k))));
  S.rooms = Array.isArray(d.rooms) ? d.rooms.filter((r) => r && typeof r.name === 'string'
    && ['x0', 'z0', 'x1', 'z1'].every((k) => Number.isInteger(r[k]))) : [];
  S.rates = d.rates && typeof d.rates === 'object' ? Object.fromEntries(
    Object.entries(d.rates).filter(([k, v]) => k in DEFAULT_RATES && typeof v === 'number' && v >= 0)) : {};
  if (d.name) $('projectName').value = d.name;
  $('budget').value = d.budget || '';
  if (d.state !== undefined) $('stateSelect').value = d.state;
  S.cutLevel = S.ny + 1;
  S.selectedRoom = null;
  S.history = [];
  syncControls();
  renderRates();
  onModelChanged({ refit: true });
}

// ============================================================
// UI WIRING
// ============================================================
function onModelChanged({ refit = false } = {}) {
  rebuild3d();
  if (refit) fitCamera();
  renderPlan();
  renderRooms();
  renderCounts();
  scheduleEstimate();
  $('undoBtn').disabled = !S.history.length;
  $('gridNote').textContent = `${S.nx} × ${S.nz} blocks, ${S.ny} wall levels · 1 block = ${VOXEL_M} m`;
  save();
}

function syncControls() {
  $('dimL').value = m(S.nx);
  $('dimW').value = m(S.nz);
  $('dimH').value = m(S.ny);
  const cut = $('cutLevel');
  cut.max = S.ny + 1;
  cut.value = S.cutLevel;
  $('cutVal').textContent = S.cutLevel >= S.ny + 1 ? '(all)' : `${S.cutLevel} (${m(S.cutLevel + 1)} m)`;
}

function setView(v) {
  S.view = v;
  document.querySelectorAll('.tabs [role=tab]').forEach((b) => b.classList.toggle('active', b.dataset.view === v));
  document.querySelectorAll('.panel.left section[data-view]').forEach((s) => { s.hidden = s.dataset.view !== v; });
  $('view3d').hidden = v !== '3d';
  $('view2d').hidden = v !== '2d';
  ghost.visible = false;
  setHud('');
  if (v === '3d') resize3d(); else renderPlan();
}

const TOOL2D_HINTS = {
  room: 'Drag a rectangle to mark a room, then name it in the list. Click a room to select it.',
  wall: 'Click or drag to build full-height walls.',
  door: `Click or drag on a wall to make a ${m(DOOR_LEVELS)} m high door opening.`,
  window: 'Click or drag on a wall to add a window (0.9 m sill, 2.1 m head).',
  erase: 'Click or drag to remove walls, doors and windows.',
};

function setHud(text) { $('hud').textContent = text; }
function clamp(v, a, b) { return Math.max(a, Math.min(b, v)); }
function uid() { return Math.random().toString(36).slice(2, 9); }
function normRect(d) {
  return { x0: Math.min(d.x0, d.x1), z0: Math.min(d.z0, d.z1), x1: Math.max(d.x0, d.x1), z1: Math.max(d.z0, d.z1) };
}
function esc(s) { return String(s).replace(/[&<>"]/g, (ch) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[ch])); }
function shade(hex, amt) {
  const n = parseInt(hex.slice(1), 16);
  const f = (c) => clamp(Math.round(c * (1 + amt)), 0, 255);
  return `rgb(${f(n >> 16)},${f((n >> 8) & 255)},${f(n & 255)})`;
}

function initUI() {
  // type picker
  $('typePicker').innerHTML = TYPES.map((t, i) =>
    `<button class="swatch${t === S.paintType ? ' active' : ''}" data-type="${t}" title="${TYPE_INFO[t].label} (${i + 1})">
      <i style="background:${TYPE_INFO[t].color}"></i>${TYPE_INFO[t].label}</button>`).join('');
  const setType = (t) => {
    S.paintType = t;
    document.querySelectorAll('.swatch').forEach((b) => b.classList.toggle('active', b.dataset.type === t));
  };
  $('typePicker').addEventListener('click', (e) => { const b = e.target.closest('.swatch'); if (b) setType(b.dataset.type); });

  const seg = (id, onPick) => $(id).addEventListener('click', (e) => {
    const b = e.target.closest('button'); if (!b) return;
    $(id).querySelectorAll('button').forEach((x) => x.classList.toggle('active', x === b));
    onPick(b.dataset.tool);
  });
  seg('tool3d', (t) => { S.tool3d = t; });
  seg('tool2d', (t) => { S.tool2d = t; $('tool2dHint').textContent = TOOL2D_HINTS[t]; });
  $('tool2dHint').textContent = TOOL2D_HINTS[S.tool2d];

  document.querySelectorAll('.tabs [role=tab]').forEach((b) => b.addEventListener('click', () => setView(b.dataset.view)));
  $('fitBtn').addEventListener('click', () => { if (S.view === '3d') fitCamera(); else renderPlan(); });

  $('showRoof').addEventListener('change', (e) => { S.showRoof = e.target.checked; rebuild3d(); });
  $('cutLevel').addEventListener('input', (e) => { S.cutLevel = +e.target.value; syncControls(); rebuild3d(); });

  $('generateBtn').addEventListener('click', () => {
    const L = parseFloat($('dimL').value), W = parseFloat($('dimW').value), H = parseFloat($('dimH').value);
    if (!(L > 0 && W > 0 && H > 0)) { alert('Enter a length, width and height in metres.'); return; }
    if (S.voxels.size && !confirm('Replace the current model and rooms with a new one?')) return;
    generate(L, W, H);
  });

  $('undoBtn').addEventListener('click', undo);
  $('exportBoqBtn').addEventListener('click', exportBoqPdf);
  $('exportPlanBtn').addEventListener('click', exportPlanPdf);
  $('saveBtn').addEventListener('click', saveProjectFile);
  $('openBtn').addEventListener('click', () => $('openFile').click());
  $('openFile').addEventListener('change', async (e) => {
    const file = e.target.files[0];
    e.target.value = '';
    if (!file) return;
    try { applyProject(JSON.parse(await file.text())); }
    catch (err) { alert(`Could not open this file: ${err.message}`); }
  });
  $('ratesReset').addEventListener('click', () => { S.rates = {}; renderRates(); scheduleEstimate(); save(); });
  try { $('notice').hidden = localStorage.getItem('architech.notice') === 'ok'; } catch { $('notice').hidden = false; }
  $('noticeOk').addEventListener('click', () => {
    $('notice').hidden = true;
    try { localStorage.setItem('architech.notice', 'ok'); } catch { /* fine */ }
    resize3d(); renderPlan();
  });
  $('stateSelect').addEventListener('change', () => { scheduleEstimate(); save(); });
  $('budget').addEventListener('input', () => { scheduleEstimate(); save(); });
  $('projectName').addEventListener('input', save);

  window.addEventListener('keydown', (e) => {
    const typing = /^(INPUT|SELECT|TEXTAREA)$/.test(document.activeElement?.tagName);
    if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'z' && !typing) { e.preventDefault(); undo(); return; }
    if (typing || e.metaKey || e.ctrlKey) return;
    const i = Number(e.key);
    if (i >= 1 && i <= 5) setType(TYPES[i - 1]);
    if ((e.key === 'Delete' || e.key === 'Backspace') && S.selectedRoom && S.view === '2d') {
      pushHistory();
      S.rooms = S.rooms.filter((r) => r.id !== S.selectedRoom);
      S.selectedRoom = null;
      renderRooms(); renderPlan(); save();
    }
  });

  new ResizeObserver(() => { resize3d(); renderPlan(); }).observe($('viewport'));
}

async function loadStates(selected) {
  try {
    const res = await fetch('/states');
    const { states } = await res.json();
    const sel = $('stateSelect');
    for (const s of states) {
      const opt = document.createElement('option');
      opt.value = s.name;
      opt.textContent = `${s.name} (×${s.multiplier})`;
      sel.appendChild(opt);
    }
    if (selected) sel.value = selected;
  } catch { /* estimate error message covers an unreachable server */ }
}

async function loadRates() {
  try { DEFAULT_RATES = (await (await fetch('/rates')).json()).rates; } catch { DEFAULT_RATES = {}; }
}

// ── Boot ────────────────────────────────────────────────────
initUI();
const saved = load();
await Promise.all([loadStates(saved?.state), loadRates()]);
renderRates();
resize3d();
let restored = false;
if (saved) {
  try { applyProject(saved); restored = true; } catch { /* corrupt autosave: start fresh */ }
}
if (!restored) {
  resize3d();
  generate(9, 7.5, 3);
}
