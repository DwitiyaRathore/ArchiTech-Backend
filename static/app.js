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
import { initHub } from './hub.js';
import { buildModel, exportModel, modelStats } from './export3d.js';
import { initProjects } from './projects.js';

const VOXEL_M = 0.3;
const CELL_AREA = VOXEL_M * VOXEL_M;
const MAX_XZ = 100;          // 30 m
const MAX_Y = 20;            // 6 m of wall

const TYPES = ['wall', 'floor', 'roof', 'window', 'door'];
const TYPE_INFO = {
  wall:   { label: 'Wall',   color: '#e6e2dc' },
  floor:  { label: 'Floor',  color: '#c4bfb7' },
  roof:   { label: 'Roof',   color: '#a9a49c' },
  window: { label: 'Window', color: '#9cc9de' },
  door:   { label: 'Door',   color: '#8a6e55' },
};
// Colours that follow the chosen theme (ui.css sets them per theme and mode).
function cssVar(name, fallback) {
  const v = getComputedStyle(document.documentElement).getPropertyValue(name).trim();
  return v || fallback;
}
let DRAW_ACCENT = cssVar('--draw-accent', '#3E5C76');   // selection, section marks and pins on drawings
const accentA = (a) => { const n = parseInt(DRAW_ACCENT.slice(1), 16); return `rgba(${n >> 16 & 255},${n >> 8 & 255},${n & 255},${a})`; };
const accentRgb = () => { const n = parseInt(DRAW_ACCENT.slice(1), 16); return [n >> 16 & 255, n >> 8 & 255, n & 255]; };
const ROOM_COLORS = ['#e9d9bf', '#b9e0d6', '#d3cbef', '#f1e2a6', '#c3d8f3', '#efc8c8', '#cde4b6', '#e3d3c6'];
const STORE_KEY = 'architech.project.v1';

const $ = (id) => document.getElementById(id);
const inr = new Intl.NumberFormat('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const inr0 = new Intl.NumberFormat('en-IN', { maximumFractionDigits: 0 });
const qty = new Intl.NumberFormat('en-IN', { maximumFractionDigits: 2 });
const m = (cells) => (cells * VOXEL_M).toFixed(2).replace(/\.?0+$/, '');

// ── App state ───────────────────────────────────────────────
const S = {
  nx: 30, nz: 25, ny: 10,           // grid: x = length, z = width, ny = wall levels
  // One entry per storey, each with its own layout in local coordinates
  // (y = 0 floor slab, walls from y = 1, ceiling/roof at ny + 1).
  floors: [{ voxels: new Map(), rooms: [], stairs: [] }],   // rooms: {id, name, x0, z0, x1, z1, color, type?, finish?}
  selectedStair: null,
  selectedRoof: null,
  hoverPt: null,                    // pointer position on the plan, in blocks (for shape previews)
  shapeOpts: { kind: 'circle', r: 2.4, w: 4.8, d: 3.6, sides: 8, rot: 0, action: 'room', thick: 1 },
  roofOpts: { form: 'dome', foot: 'ellipse', r: 2.4, sides: 8, rise: 2.4, riseAuto: true, cover: 'rcc', axis: 'x', axisAuto: true, replace: true },
  drawMode: 'plan',                 // 2D view: plan | elevation | section
  elevSide: 'front',
  sectionZ: null,                   // plan row of section A–A (null = automatic)
  edge: 'parapet',                  // terrace & balcony edges: parapet | ms | ss | glass
  floor: 0,                         // floor being edited
  openingSpecs: {},                 // "floor|x,z" → door/window type chosen by the user
  newSpec: { door: '', window: '' },// type for newly placed openings ('' = automatic)
  view: '3d',
  tool3d: 'add',
  paintType: 'wall',
  tool2d: 'select',
  showRoof: true,
  showDims: (() => { try { return localStorage.getItem('architech.dims') !== 'off'; } catch { return true; } })(),
  look: (() => { try { return localStorage.getItem('architech.look') || 'smooth'; } catch { return 'smooth'; } })(),
  cutLevel: 11,
  selectedRoom: null,
  estimate: null,
  history: [],
  rates: {},                        // user overrides: key → {rate, unit}
  internalWall: 0.115,              // inner wall thickness in metres
  // Opening sizes in blocks (1 block = 0.3 m). Door 0.9 × 2.1 m;
  // window 1.2 × 1.2 m with a 0.9 m sill.
  openingSize: { door: { w: 3, h: 7, sill: 0 }, window: { w: 4, h: 4, sill: 3 } },
  selectedOpening: null,            // {type, cells: [[x,z]…], dir: [dx,dz]}
};

// S.voxels / S.rooms always mean the floor being edited; S.storeys is the floor count.
Object.defineProperty(S, 'voxels', { get: () => S.floors[S.floor].voxels, set: (v) => { S.floors[S.floor].voxels = v; } });
Object.defineProperty(S, 'rooms', { get: () => S.floors[S.floor].rooms, set: (r) => { S.floors[S.floor].rooms = r; } });
Object.defineProperty(S, 'storeys', { get: () => S.floors.length });
const FLOOR_NAMES = ['Ground floor', 'First floor', 'Second floor', 'Third floor'];
const FLOOR_SHORT = ['GF', 'FF', 'SF', 'TF'];

const key = (x, y, z) => `${x},${y},${z}`;
const parse = (k) => k.split(',').map(Number);
const inBounds = (x, y, z) => x >= 0 && x < S.nx && z >= 0 && z < S.nz && y >= 0 && y <= S.ny + 1;

// ── Model generation ────────────────────────────────────────
// The starting house can be any of these footprints; round and polygonal
// ones keep their true outline, so their radius can be changed later.
const FOOTPRINTS = { rect: 'Rectangle', l: 'L-shape', u: 'U-shape', bay: 'Rounded front', circle: 'Circle', oval: 'Oval', hexagon: 'Hexagon', octagon: 'Octagon' };
const ROUND_FOOT = { circle: 1, hexagon: 1, octagon: 1 };            // one size: diameter = length
function footprintPlan(kind, nx, nz) {
  const all = (keep) => { const out = []; for (let x = 0; x < nx; x++) for (let z = 0; z < nz; z++) if (keep(x, z)) out.push([x, z]); return out; };
  const room = (name, x0, z0, x1, z1, extra = {}) => ({ name, x0, z0, x1, z1, ...extra });
  const sh = { circle: { kind: 'ellipse', cx: nx / 2, cz: nz / 2, rx: nx / 2, rz: nx / 2 }, oval: { kind: 'ellipse', cx: nx / 2, cz: nz / 2, rx: nx / 2, rz: nz / 2 },
    hexagon: { kind: 'polygon', cx: nx / 2, cz: nz / 2, r: nx / 2, sides: 6, rot: 0 }, octagon: { kind: 'polygon', cx: nx / 2, cz: nz / 2, r: nx / 2, sides: 8, rot: 22.5 } }[kind];
  if (sh) {
    const inner = shapeOffset(sh, -1), [x0, z0, x1, z1] = shapeBounds(inner);
    return { cells: shapeCells(sh), ring: true, rooms: [room('Living Room', x0, z0, x1, z1, { shape: inner, thick: 1 })] };
  }
  if (kind === 'l') {
    const cx = Math.round(nx * 0.55), cz = Math.round(nz * 0.45);
    return { cells: all((x, z) => !(x >= cx && z < cz)), rooms: [room('Living Room', 1, 1, cx - 2, nz - 2), room('Dining', cx - 1, cz + 1, nx - 2, nz - 2)] };
  }
  if (kind === 'u') {
    const a = Math.round(nx * 0.34), b = Math.round(nx * 0.66), cz = Math.round(nz * 0.45);
    return { cells: all((x, z) => !(x >= a && x < b && z < cz)),
      rooms: [room('Bedroom', 1, 1, a - 2, nz - 2), room('Living Room', a - 1, cz + 1, b, nz - 2), room('Bedroom 2', b + 1, 1, nx - 2, nz - 2)] };
  }
  if (kind === 'bay') {
    const r = Math.min(nx / 2, nz / 2), bay = { kind: 'semicircle', cx: nx / 2, cz: nz - r, r, rot: 90 };
    const inside = new Set(shapeCells(bay).map(([x, z]) => x + ',' + z));
    return { cells: all((x, z) => z < nz - r || inside.has(x + ',' + z)),
      rooms: [room('Living Room', 1, 1, nx - 2, Math.ceil(nz - r) - 1), room('Bay', ...shapeBounds(shapeOffset(bay, -1)), { shape: shapeOffset(bay, -1) })] };
  }
  return { cells: all(() => true), rooms: [room('Living Room', 1, 1, nx - 2, nz - 2)] };
}
const FOOT_ICONS = { rect: '<rect x="3" y="5" width="18" height="14"/>', l: '<path d="M3 5h9v6h9v8H3z"/>', u: '<path d="M3 5h6v7h6V5h6v14H3z"/>',
  bay: '<path d="M3 4h18v7a9 8 0 0 1-18 0z"/>', circle: '<circle cx="12" cy="12" r="9"/>', oval: '<ellipse cx="12" cy="12" rx="10" ry="7"/>',
  hexagon: '<path d="M21 12 16.5 4.2h-9L3 12l4.5 7.8h9z"/>', octagon: '<path d="M8.3 3h7.4L21 8.3v7.4L15.7 21H8.3L3 15.7V8.3z"/>' };
function setFoot(k) {
  $('footSel').value = FOOTPRINTS[k] ? k : 'rect';
  $('footPick').querySelectorAll('button').forEach((b) => b.setAttribute('aria-checked', String(b.dataset.foot === k)));
  $('dimLLabel').textContent = ROUND_FOOT[k] ? 'Diameter (m)' : 'Length (m)';
  $('dimWWrap').hidden = !!ROUND_FOOT[k];
}
function generate(Lm, Wm, Hm) {
  const kind = $('footSel')?.value || 'rect';
  S.nx = clamp(Math.round(Lm / VOXEL_M), 4, MAX_XZ);
  S.nz = ROUND_FOOT[kind] ? S.nx : clamp(Math.round(Wm / VOXEL_M), 4, MAX_XZ);
  S.ny = clamp(Math.round(Hm / VOXEL_M), 3, MAX_Y);
  const { nx, nz, ny } = S;
  S.floors = [{ voxels: new Map(), rooms: [], stairs: [], walls: [] }];
  S.floor = 0;
  S.openingSpecs = {};
  S.sectionZ = null;
  S.selectedStair = null;
  S.wallSel = null;
  const v = S.voxels, fp = footprintPlan(kind, nx, nz), inside = new Set(fp.cells.map(([x, z]) => x + ',' + z));
  // outer walls: the footprint's edge (a shape's ring matches the room outline, so its radius stays editable)
  const inner = fp.ring ? new Set(shapeCells(fp.rooms[0].shape).map(([x, z]) => x + ',' + z)) : null;
  const edge = ([x, z]) => (inner ? !inner.has(x + ',' + z)
    : [[-1, -1], [-1, 0], [-1, 1], [0, -1], [0, 1], [1, -1], [1, 0], [1, 1]].some(([dx, dz]) => !inside.has(x + dx + ',' + (z + dz))));
  for (const c of fp.cells) {
    v.set(key(c[0], 0, c[1]), 'floor');
    v.set(key(c[0], ny + 1, c[1]), 'roof');
    if (edge(c)) stampColumn(...c);
  }

  // Sensible default openings: a front door and a window on each other side,
  // on the first wall met coming in from outside.
  const cx = Math.floor(nx / 2), cz = Math.floor(nz / 2);
  const firstWall = (x, z, dx, dz) => { while (x >= 0 && z >= 0 && x < nx && z < nz && !isWallish(x, z)) { x += dx; z += dz; } return x >= 0 && z >= 0 && x < nx && z < nz ? [x, z] : null; };
  const put = (p, type) => p && placeOpening(...p, type);
  if (nx >= 6) put(firstWall(cx, nz - 1, 0, -1), 'door');
  if (nx >= 8) put(firstWall(cx, 0, 0, 1), 'window');
  if (nz >= 8) { put(firstWall(0, cz, 1, 0), 'window'); put(firstWall(nx - 1, cz, -1, 0), 'window'); }

  S.rooms = fp.rooms.map((r, i) => ({ id: uid(), color: ROOM_COLORS[i % ROOM_COLORS.length], ...r }));
  // Upper floors start as copies of the ground floor, with the front door
  // turned into a window (there is nothing to walk out to up there).
  const count = clamp(parseInt($('storeys').value, 10) || 1, 1, 4);
  for (let f = 1; f < count; f++) {
    S.floors.push(copyFloor(S.floors[0]));
    S.floor = f;
    for (const op of listOpenings().filter((o) => o.type === 'door')) {
      removeOpening(op);
      placeOpening(0, 0, 'window', S.openingSize.window, op.dir, op.cells[0]);
    }
  }
  S.floor = 0;
  S.selectedRoom = null;
  S.cutLevel = totalLevels();
  S.selectedOpening = null;
  S.history = [];
  syncControls();
  onModelChanged({ refit: true });
}

// ── Walls and openings (plan tools) ─────────────────────────
// Rebuilds one full-height wall column; `opening` = {type, h, sill}
// in blocks puts a door or window into it.
function stampColumn(x, z, opening = null) {
  if (x < 0 || z < 0 || x >= S.nx || z >= S.nz) return;
  for (let y = 1; y <= S.ny; y++) {
    const inOpening = opening && y > opening.sill && y <= opening.sill + opening.h;
    S.voxels.set(key(x, y, z), inOpening ? opening.type : 'wall');
  }
}
function applyColumn(x, z, type) {
  if (x < 0 || z < 0 || x >= S.nx || z >= S.nz) return;
  if (type === 'erase') { for (let y = 1; y <= S.ny; y++) S.voxels.delete(key(x, y, z)); return; }
  stampColumn(x, z);
}

// What fills a wall column: 'door' > 'window' > 'wall' > null.
function colType(x, z) {
  let best = null;
  const rank = { wall: 1, window: 2, door: 3 };
  for (let y = 1; y <= S.ny; y++) {
    const t = S.voxels.get(key(x, y, z));
    if (rank[t] && (!best || rank[t] > rank[best])) best = t;
  }
  return best;
}
const isWallish = (x, z) => !!colType(x, z);

// Openings run along the wall: along x if the wall continues left/right.
function wallDir(x, z) {
  if (isWallish(x - 1, z) || isWallish(x + 1, z)) return [1, 0];
  if (isWallish(x, z - 1) || isWallish(x, z + 1)) return [0, 1];
  return [1, 0];
}

// Clamp a requested size to what fits in the wall height.
function fitSize(type, size) {
  const h = clamp(size.h, 1, S.ny);
  const sill = type === 'door' ? 0 : clamp(size.sill, 0, S.ny - h);
  return { w: Math.max(1, size.w), h, sill };
}

// Places a door/window of the current size centred on (x, z).
function placeOpening(x, z, type, size = S.openingSize[type], dir = wallDir(x, z), anchor = null) {
  const f = fitSize(type, size);
  const [dx, dz] = dir;
  const start = anchor || [x - dx * Math.floor((f.w - 1) / 2), z - dz * Math.floor((f.w - 1) / 2)];
  const cells = [];
  for (let i = 0; i < f.w; i++) {
    const cx = start[0] + dx * i, cz = start[1] + dz * i;
    if (!isWallish(cx, cz)) continue;
    stampColumn(cx, cz, { type, h: f.h, sill: f.sill });
    cells.push([cx, cz]);
  }
  return cells.length ? { type, cells, dir } : null;
}

// Finds the opening that contains column (x, z), with its size.
function findOpening(x, z) {
  const type = colType(x, z);
  if (type !== 'door' && type !== 'window') return null;
  const same = (a, b) => colType(a, b) === type;
  const dir = same(x - 1, z) || same(x + 1, z) ? [1, 0]
    : same(x, z - 1) || same(x, z + 1) ? [0, 1] : wallDir(x, z);
  let sx = x, sz = z;
  while (same(sx - dir[0], sz - dir[1])) { sx -= dir[0]; sz -= dir[1]; }
  const cells = [];
  for (let cx = sx, cz = sz; same(cx, cz); cx += dir[0], cz += dir[1]) cells.push([cx, cz]);
  const ys = [];
  for (let y = 1; y <= S.ny; y++) if (S.voxels.get(key(sx, y, sz)) === type) ys.push(y);
  const size = { w: cells.length, h: ys.length, sill: Math.min(...ys) - 1 };
  return { type, cells, dir, size };
}

function removeOpening(op) {
  delete S.openingSpecs[specKey(op)];
  for (const [x, z] of op.cells) stampColumn(x, z);
}

// Door/window types are keyed by floor and the opening's first cell,
// matching the estimator ("0|12,24").
const specKey = (op, f = S.floor) => `${f}|${op.cells[0][0]},${op.cells[0][1]}`;
// What the last estimate says about an opening: its mark and resolved type.
function openingInfo(op, f = S.floor) {
  const k = specKey(op, f);
  return S.estimate?.openings?.find((o) => `${o.floor}|${o.key}` === k) || null;
}

// ── Stairs ──────────────────────────────────────────────────
// A dog-legged stair in a rectangle: two flights side by side along the
// long side, with a landing at the far end. It rises from this floor to
// the next, so the slab above it is cut out (the stairwell).
const RISE_M = 0.15;
function stairGeom(st) {
  const w = st.x1 - st.x0 + 1, d = st.z1 - st.z0 + 1;
  const alongX = w >= d;                              // flights run along the long side
  const long = alongX ? w : d, short = alongX ? d : w;
  const landing = Math.max(1, Math.round(short / 2));
  const risers = Math.max(4, Math.round(((S.ny + 1) * VOXEL_M) / RISE_M));
  const perFlight = Math.ceil(risers / 2);
  return { alongX, long, short, landing, risers, perFlight, run: long - landing };
}
// Cut (or restore) the slab over a stair: this floor's roof and the next floor's floor.
function stairwell(st, f, cut) {
  if (f >= S.storeys - 1) return;                      // top floor: stair leads to a covered terrace
  for (let x = st.x0; x <= st.x1; x++) for (let z = st.z0; z <= st.z1; z++) {
    if (cut) {
      S.floors[f].voxels.delete(key(x, S.ny + 1, z));
      S.floors[f + 1].voxels.delete(key(x, 0, z));
    } else {
      S.floors[f].voxels.set(key(x, S.ny + 1, z), 'roof');
      S.floors[f + 1].voxels.set(key(x, 0, z), 'floor');
    }
  }
}
const stairAt = (x, z, f = S.floor) => (S.floors[f].stairs || []).find((st) => x >= st.x0 && x <= st.x1 && z >= st.z0 && z <= st.z1);
function addStairs(d) {
  const st = { id: uid(), x0: d.x0, z0: d.z0, x1: d.x1, z1: d.z1, type: S.stairType };
  if (st.x1 - st.x0 < 3 || st.z1 - st.z0 < 3) { setHud('Stairs need at least 1.2 × 1.2 m — drag a bigger rectangle (about 2.4 × 4.5 m is typical).'); return; }
  pushHistory();
  (S.floors[S.floor].stairs ||= []).push(st);
  stairwell(st, S.floor, true);
  S.selectedStair = st.id;
  onModelChanged();
  renderStairPanel();
}
// Every stair below the top floor opens the slab above it.
function applyStairwells() {
  S.floors.forEach((fl, f) => (fl.stairs || []).forEach((st) => stairwell(st, f, true)));
}
function removeStairs(id) {
  const fl = S.floors[S.floor];
  const st = (fl.stairs || []).find((x) => x.id === id);
  if (!st || !editable()) return;
  pushHistory();
  stairwell(st, S.floor, false);
  fl.stairs = fl.stairs.filter((x) => x.id !== id);
  S.selectedStair = null;
  onModelChanged();
  renderStairPanel();
}
function renderStairPanel() {
  const box = $('stairPanel');
  box.hidden = S.tool2d !== 'stairs';
  if (box.hidden) return;
  const st = (S.floors[S.floor].stairs || []).find((x) => x.id === S.selectedStair);
  if (!st) {
    box.innerHTML = `<label class="op-type">New staircase<select id="stairTypeNew">${Object.entries(STAIR_TYPES).map(([k, l]) => `<option value="${k}">${esc(l)}</option>`).join('')}</select></label>
      <p class="note">Drag a rectangle where the staircase goes. For a ${m(S.ny + 1)} m floor height: dog-legged about 2.4 × 4.5 m,
      straight about 1.0 × 5.4 m, L-shaped about 3.3 × 3.3 m, spiral about 2.1 × 2.1 m.
      ${S.floor < S.storeys - 1 ? 'The slab above it is cut out automatically.' : 'On the top floor it leads up to the terrace.'}</p>`;
    $('stairTypeNew').value = S.stairType;
    $('stairTypeNew').addEventListener('change', (e) => { S.stairType = e.target.value; });
    return;
  }
  const dr = stairDrawing(st), warn = stairWarningsFor(st);
  box.innerHTML = `<h3>Staircase ${m(st.x1 - st.x0 + 1)} × ${m(st.z1 - st.z0 + 1)} m</h3>
    <label class="op-type">Type<select id="stairTypeSel">${Object.entries(STAIR_TYPES).map(([k, l]) => `<option value="${k}">${esc(l)}</option>`).join('')}</select></label>
    <p class="note">${dr.risers} risers of about ${Math.round((S.ny + 1) * VOXEL_M / dr.risers * 1000)} mm, treads about ${Math.round(dr.tread * 1000)} mm,
      ${dr.width.toFixed(2)} m wide.</p>
    ${warn.length ? `<p class="error">Check: ${warn.map(esc).join('; ')}.</p>` : ''}
    <div class="sel-actions">${st.type === 'lshape' ? '<button class="btn small" id="stairFlip">Mirror</button>' : ''}<button class="btn small" id="stairRemove">Remove staircase</button></div>`;
  $('stairTypeSel').value = st.type || 'dogleg';
  $('stairTypeSel').addEventListener('change', (e) => {
    if (!editable()) { renderStairPanel(); return; }
    pushHistory(); st.type = e.target.value; S.stairType = st.type;
    onModelChanged({ skip3dFit: true }); renderStairPanel();
  });
  $('stairFlip')?.addEventListener('click', () => { if (!editable()) return; pushHistory(); st.flip = !st.flip; onModelChanged({ skip3dFit: true }); });
  $('stairRemove').addEventListener('click', () => removeStairs(st.id));
}

// The stair void on the floor above a staircase.
function drawStairVoid(ctx, st, X, Y, fs) {
  const x0 = X(st.x0), y0 = Y(st.z0), x1 = X(st.x1 + 1), y1 = Y(st.z1 + 1);
  ctx.save();
  ctx.lineWidth = fs; ctx.strokeStyle = 'rgba(60,60,60,.55)'; ctx.setLineDash([5 * fs, 4 * fs]);
  ctx.fillStyle = 'rgba(255,255,255,.4)';
  ctx.fillRect(x0, y0, x1 - x0, y1 - y0); ctx.strokeRect(x0, y0, x1 - x0, y1 - y0);
  ctx.beginPath(); ctx.moveTo(x0, y0); ctx.lineTo(x1, y1); ctx.moveTo(x1, y0); ctx.lineTo(x0, y1); ctx.stroke();
  ctx.fillStyle = '#555'; ctx.font = `600 ${11 * fs}px Inter, sans-serif`; ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
  ctx.fillText('STAIR VOID', (x0 + x1) / 2, (y0 + y1) / 2);
  ctx.restore();
}

// 3D: solid stepped flights and a landing for every stair on every floor.
const stairGroup = new THREE.Group();
const stairMat = new THREE.MeshLambertMaterial({ color: 0xb9b3aa });
const stepGeo = new THREE.BoxGeometry(1, 1, 1);
function rebuildStairs3d() {
  for (const c of [...stairGroup.children]) stairGroup.remove(c);
  S.floors.forEach((fl, f) => (fl.stairs || []).forEach((st) => {
    if (f * storeyLevels() + 1 <= S.cutLevel) stairs3dTyped(st, f, (m3) => { m3.userData.storey = f; stairGroup.add(m3); });
  }));
}

// ============================================================
// SHAPES & ROOF FORMS (same formulas as geometry.py)
// Coordinates in blocks; cell (x, z) has its centre at x + 0.5.
// ============================================================
function shapeT(sh, px, pz) {
  if (sh.kind === 'rect') {
    const [x0, x1] = [Math.min(sh.x0, sh.x1), Math.max(sh.x0, sh.x1)], [z0, z1] = [Math.min(sh.z0, sh.z1), Math.max(sh.z0, sh.z1)];
    const a = (x1 - x0 + 1) / 2, b = (z1 - z0 + 1) / 2;
    return Math.max(Math.abs(px - x0 - a) / a, Math.abs(pz - z0 - b) / b);
  }
  const dx = px - sh.cx, dz = pz - sh.cz;
  if (sh.kind === 'ellipse') return Math.hypot(dx / sh.rx, dz / sh.rz);
  const rot = ((sh.rot || 0) * Math.PI) / 180;
  if (sh.kind === 'semicircle') {
    if (dx * Math.cos(rot) + dz * Math.sin(rot) < 0) return Infinity;
    return Math.hypot(dx, dz) / sh.r;
  }
  const n = sh.sides, ap = sh.r * Math.cos(Math.PI / n);
  let best = -Infinity;
  for (let i = 0; i < n; i++) {
    const th = rot + ((2 * i + 1) * Math.PI) / n;
    best = Math.max(best, dx * Math.cos(th) + dz * Math.sin(th));
  }
  return best / ap;
}
const shapeContains = (sh, px, pz) => shapeT(sh, px, pz) <= 1;
function shapeBounds(sh) {
  if (sh.kind === 'rect') return [Math.min(sh.x0, sh.x1), Math.min(sh.z0, sh.z1), Math.max(sh.x0, sh.x1), Math.max(sh.z0, sh.z1)];
  const rx = sh.rx ?? sh.r, rz = sh.rz ?? sh.r;
  return [Math.floor(sh.cx - rx), Math.floor(sh.cz - rz), Math.ceil(sh.cx + rx) - 1, Math.ceil(sh.cz + rz) - 1];
}
function shapeCells(sh) {
  const [x0, z0, x1, z1] = shapeBounds(sh), out = [];
  for (let x = x0; x <= x1; x++) for (let z = z0; z <= z1; z++) if (shapeContains(sh, x + 0.5, z + 0.5)) out.push([x, z]);
  return out;
}
function shapeArea(sh) {      // m²
  const k = sh.kind, a = CELL_AREA;
  if (k === 'rect') { const [x0, z0, x1, z1] = shapeBounds(sh); return (x1 - x0 + 1) * (z1 - z0 + 1) * a; }
  if (k === 'ellipse') return Math.PI * sh.rx * sh.rz * a;
  if (k === 'semicircle') return (Math.PI * sh.r * sh.r) / 2 * a;
  return 0.5 * sh.sides * sh.r * sh.r * Math.sin((2 * Math.PI) / sh.sides) * a;
}
// The same shape grown or shrunk by `d` blocks (for wall rings).
function shapeOffset(sh, d) {
  if (sh.kind === 'ellipse') return { ...sh, rx: Math.max(0.5, sh.rx + d), rz: Math.max(0.5, sh.rz + d) };
  if (sh.kind === 'rect') return { ...sh, x0: sh.x0 - d, z0: sh.z0 - d, x1: sh.x1 + d, z1: sh.z1 + d };
  return { ...sh, r: Math.max(0.5, sh.r + d / (sh.kind === 'polygon' ? Math.cos(Math.PI / sh.sides) : 1)) };
}
function shapeLabel(sh) {
  if (sh.kind === 'ellipse') return Math.abs(sh.rx - sh.rz) < 0.01 ? `⌀ ${(sh.rx * 2 * VOXEL_M).toFixed(1)} m` : `${(sh.rx * 2 * VOXEL_M).toFixed(1)} × ${(sh.rz * 2 * VOXEL_M).toFixed(1)} m oval`;
  if (sh.kind === 'semicircle') return `bay R ${(sh.r * VOXEL_M).toFixed(1)} m`;
  if (sh.kind === 'polygon') return `${POLY_NAMES[sh.sides] || sh.sides + '-sided'} R ${(sh.r * VOXEL_M).toFixed(1)} m`;
  const [x0, z0, x1, z1] = shapeBounds(sh); return `${m(x1 - x0 + 1)} × ${m(z1 - z0 + 1)} m`;
}
const POLY_NAMES = { 3: 'triangle', 4: 'square', 5: 'pentagon', 6: 'hexagon', 7: 'heptagon', 8: 'octagon', 9: 'nonagon', 10: 'decagon', 12: 'dodecagon' };
function shapePath(ctx, sh, X, Y, s) {
  ctx.beginPath();
  if (sh.kind === 'rect') { const [x0, z0, x1, z1] = shapeBounds(sh); ctx.rect(X(x0), Y(z0), (x1 - x0 + 1) * s, (z1 - z0 + 1) * s); return; }
  const cx = X(sh.cx), cy = Y(sh.cz), rot = ((sh.rot || 0) * Math.PI) / 180;
  if (sh.kind === 'ellipse') { ctx.ellipse(cx, cy, sh.rx * s, sh.rz * s, 0, 0, Math.PI * 2); return; }
  if (sh.kind === 'semicircle') { ctx.arc(cx, cy, sh.r * s, rot - Math.PI / 2, rot + Math.PI / 2); ctx.closePath(); return; }
  for (let i = 0; i <= sh.sides; i++) {
    const a = rot + (2 * Math.PI * i) / sh.sides;
    ctx[i ? 'lineTo' : 'moveTo'](cx + Math.cos(a) * sh.r * s, cy + Math.sin(a) * sh.r * s);
  }
  ctx.closePath();
}

// ── roof forms: height (m) of the roof surface above its base ──
const ROOF_DEFAULT_RISE = {
  dome: (sh) => (sh.r ?? sh.rx ?? 5) * VOXEL_M, cone: (sh) => (sh.r ?? sh.rx) * VOXEL_M * 0.8,
  spire: (sh) => (sh.r ?? 5) * VOXEL_M * 1.6,
};
function roofHeight(rf, px, pz) {
  const sh = rf.shape, rise = rf.rise;
  let t = shapeT(sh, px, pz);
  if (t > 1) return null;
  if (rf.form === 'dome') {
    let baseR = (sh.r ?? sh.rx ?? 1) * VOXEL_M;
    if (sh.kind === 'rect') {
      const [x0, z0, x1, z1] = shapeBounds(sh), a = (x1 - x0 + 1) / 2, b = (z1 - z0 + 1) / 2;
      t = Math.hypot((px - x0 - a) / a, (pz - z0 - b) / b);
      if (t > 1) return null;
      baseR = a * VOXEL_M;
    }
    if (rise >= baseR * 0.999) return rise * Math.sqrt(Math.max(0, 1 - t * t));
    const rs = (baseR * baseR + rise * rise) / (2 * rise);
    return Math.max(0, Math.sqrt(Math.max(0, rs * rs - (t * baseR) ** 2)) - (rs - rise));
  }
  if (rf.form === 'cone' || rf.form === 'spire') return rise * (1 - t);
  const [x0, z0, x1, z1] = shapeBounds(sh);
  const ha = (x1 - x0 + 1) / 2, hb = (z1 - z0 + 1) / 2, dx = px - x0 - ha, dz = pz - z0 - hb;
  const [along, a, across, b] = (rf.axis || 'x') === 'x' ? [dx, ha, dz, hb] : [dz, hb, dx, ha];
  if (rf.form === 'gable') return rise * (1 - Math.abs(across) / b);
  if (rf.form === 'hip') return rise * Math.max(0, Math.min((b - Math.abs(across)) / b, (a - Math.abs(along)) / b));
  if (rf.form === 'shed') return rise * (across + b) / (2 * b);
  if (rf.form === 'vault') return rise * Math.sqrt(Math.max(0, 1 - (across / b) ** 2));
  return null;
}
function defaultRise(form, sh) {
  if (ROOF_DEFAULT_RISE[form]) return Math.round(ROOF_DEFAULT_RISE[form](sh) * 10) / 10;
  const [x0, z0, x1, z1] = shapeBounds(sh), span = Math.min(x1 - x0 + 1, z1 - z0 + 1) * VOXEL_M;
  const k = { gable: 0.25, hip: 0.25, shed: 0.15, vault: 0.35 }[form] || 0.25;
  return Math.max(0.3, Math.round(span * k * 10) / 10);
}

// ── Shape tool: round / oval / polygonal / bay rooms, walls, cuts, slabs ──
const SHAPE_ACTIONS = { room: 'Room with walls', walls: 'Walls only', cut: 'Cut out (courtyard, setback)', slab: 'Add slab (balcony, deck)' };
function currentShape(cx, cz) {
  const o = S.shapeOpts, r = o.r / VOXEL_M;
  if (o.kind === 'ellipse') return { kind: 'ellipse', cx, cz, rx: o.w / 2 / VOXEL_M, rz: o.d / 2 / VOXEL_M };
  if (o.kind === 'circle') return { kind: 'ellipse', cx, cz, rx: r, rz: r };
  if (o.kind === 'semicircle') return { kind: 'semicircle', cx, cz, r, rot: o.rot };
  return { kind: 'polygon', cx, cz, r, sides: o.sides, rot: o.rot };
}
// Grow the site so a shape fits; existing work shifts with it.
function fitSite(sh) {
  const [x0, z0, x1, z1] = shapeBounds(sh);
  const left = Math.max(0, -x0 + 1), top = Math.max(0, -z0 + 1);
  const right = Math.max(0, x1 - (S.nx - 1) + 1), bottom = Math.max(0, z1 - (S.nz - 1) + 1);
  if (!(left || top || right || bottom)) return [0, 0];
  if (S.nx + left + right > MAX_XZ || S.nz + top + bottom > MAX_XZ) {
    setHud(`That shape needs a site over ${m(MAX_XZ)} m — make it smaller or move it inwards.`);
    return null;
  }
  shiftModel(left, top);
  S.nx += left + right; S.nz += top + bottom;
  return [left, top];
}
function shiftModel(dx, dz) {
  if (!dx && !dz) return;
  const mv = (sh) => (sh.kind === 'rect' ? { ...sh, x0: sh.x0 + dx, x1: sh.x1 + dx, z0: sh.z0 + dz, z1: sh.z1 + dz } : { ...sh, cx: sh.cx + dx, cz: sh.cz + dz });
  for (const fl of S.floors) {
    fl.voxels = new Map([...fl.voxels].map(([k, t]) => { const [x, y, z] = parse(k); return [key(x + dx, y, z + dz), t]; }));
    for (const r of fl.rooms) { r.x0 += dx; r.x1 += dx; r.z0 += dz; r.z1 += dz; if (r.shape) r.shape = mv(r.shape); }
    for (const st of fl.stairs || []) { st.x0 += dx; st.x1 += dx; st.z0 += dz; st.z1 += dz; }
    for (const rf of fl.roofs || []) { rf.shape = mv(rf.shape); rf.cut = (rf.cut || []).map(([x, z]) => [x + dx, z + dz]); }
    for (const w of fl.walls || []) {
      [w.a, w.b] = [[w.a[0] + dx, w.a[1] + dz], [w.b[0] + dx, w.b[1] + dz]];
      w.cells = (w.cells || []).map(([x, z]) => [x + dx, z + dz]);
      w.base = Object.fromEntries(Object.entries(w.base).map(([k, c]) => { const [x, z] = k.split(',').map(Number); return [`${x + dx},${z + dz}`, c]; }));
    }
  }
  S.openingSpecs = Object.fromEntries(Object.entries(S.openingSpecs).map(([k, v]) => {
    const [f, xz] = k.split('|'); const [x, z] = xz.split(',').map(Number);
    return [`${f}|${x + dx},${z + dz}`, v];
  }));
  if (S.sectionZ != null) S.sectionZ += dz;
}
function applyShape(cx, cz) {
  if (!editable()) return;
  pushHistory();
  let sh = currentShape(cx, cz);
  const shift = fitSite(sh);
  if (!shift) { S.history.pop(); return; }
  if (shift[0] || shift[1]) sh = currentShape(cx + shift[0], cz + shift[1]);
  const o = S.shapeOpts, cells = shapeCells(sh);
  const inner = new Set(shapeCells(shapeOffset(sh, -o.thick)).map(([x, z]) => x + ',' + z));
  const ring = cells.filter(([x, z]) => !inner.has(x + ',' + z));
  const slab = ([x, z]) => {
    if (!S.voxels.has(key(x, 0, z))) S.voxels.set(key(x, 0, z), 'floor');
    if (!S.voxels.has(key(x, S.ny + 1, z))) S.voxels.set(key(x, S.ny + 1, z), 'roof');
  };
  if (o.action === 'cut') {
    for (const [x, z] of cells) for (let y = 0; y <= S.ny + 1; y++) S.voxels.delete(key(x, y, z));
    const [bx0, bz0, bx1, bz1] = shapeBounds(sh);
    S.rooms = S.rooms.filter((r) => !(r.x0 >= bx0 && r.x1 <= bx1 && r.z0 >= bz0 && r.z1 <= bz1));
  } else if (o.action === 'slab') {
    cells.forEach(slab);
  } else {
    if (o.action === 'room') {
      cells.forEach(slab);
      for (const [x, z] of cells) if (inner.has(x + ',' + z)) for (let y = 1; y <= S.ny; y++) S.voxels.delete(key(x, y, z));
    }
    for (const [x, z] of ring) stampColumn(x, z);
    if (o.action === 'room') {
      const [bx0, bz0, bx1, bz1] = shapeBounds(shapeOffset(sh, -o.thick));
      const name = { circle: 'Round room', ellipse: 'Oval room', semicircle: 'Bay', polygon: `${(POLY_NAMES[o.sides] || 'Polygonal')[0].toUpperCase()}${(POLY_NAMES[o.sides] || 'polygonal').slice(1)} room` }[o.kind];
      const room = { id: uid(), name, x0: bx0, z0: bz0, x1: bx1, z1: bz1, shape: shapeOffset(sh, -o.thick), color: ROOM_COLORS[S.rooms.length % ROOM_COLORS.length] };
      S.rooms.push(room);
      S.selectedRoom = room.id;
    }
  }
  applyStairwells();
  syncControls();
  onModelChanged({ refit: !!(shift[0] || shift[1]) });
  if (o.action === 'room') { const input = document.querySelector(`[data-room="${S.selectedRoom}"] input`); input?.focus(); input?.select(); }
}
function renderShapePanel() {
  const box = $('shapePanel');
  box.hidden = S.tool2d !== 'shape';
  if (box.hidden) return;
  const o = S.shapeOpts;
  const opt = (map, cur) => Object.entries(map).map(([k, l]) => `<option value="${k}" ${k === String(cur) ? 'selected' : ''}>${l}</option>`).join('');
  box.innerHTML = `<h3>Shape</h3>
    <div class="dims two">
      <label>Shape<select data-o="kind">${opt({ circle: 'Circle', ellipse: 'Oval (ellipse)', polygon: 'Polygon', semicircle: 'Semicircle (bay)' }, o.kind)}</select></label>
      ${o.kind === 'polygon' ? `<label>Sides<select data-o="sides">${opt(Object.fromEntries([3, 4, 5, 6, 7, 8, 9, 10, 12].map((n) => [n, `${n} — ${POLY_NAMES[n]}`])), o.sides)}</select></label>` : '<span></span>'}
      ${o.kind === 'ellipse'
    ? `<label>Width (m)<input type="number" data-o="w" min="0.9" max="30" step="0.3" value="${o.w}"></label><label>Depth (m)<input type="number" data-o="d" min="0.9" max="30" step="0.3" value="${o.d}"></label>`
    : `<label>Radius (m)<input type="number" data-o="r" min="0.6" max="15" step="0.15" value="${o.r}"></label>`}
      ${o.kind === 'polygon' || o.kind === 'semicircle' ? `<label>${o.kind === 'semicircle' ? 'Faces' : 'Rotation'}<select data-o="rot">${opt(o.kind === 'semicircle' ? { 270: 'Up (back)', 90: 'Down (front)', 180: 'Left', 0: 'Right' } : { 0: '0°', 15: '15°', 22.5: '22.5°', 30: '30°', 45: '45°', 90: '90°' }, o.rot)}</select></label>` : ''}
      <label>Action<select data-o="action">${opt(SHAPE_ACTIONS, o.action)}</select></label>
      ${o.action === 'room' || o.action === 'walls' ? `<label>Wall<select data-o="thick">${opt({ 1: '0.3 m', 2: '0.6 m' }, o.thick)}</select></label>` : ''}
    </div>
    <p class="note">${shapeLabel(currentShape(0, 0))}, ${shapeArea(currentShape(0, 0)).toFixed(1)} m². Click the plan to place its centre — the outline follows the pointer. Curves follow the 0.3 m grid; rooms keep their true outline for areas and finishes. The site grows if the shape goes past its edge.</p>`;
  box.querySelectorAll('[data-o]').forEach((el) => el.addEventListener('change', () => {
    const k = el.dataset.o, v = el.value;
    o[k] = ['sides', 'thick'].includes(k) ? parseInt(v, 10) : ['kind', 'action'].includes(k) ? v : parseFloat(v);
    if (k === 'kind') o.rot = o.kind === 'semicircle' ? 90 : 0;
    renderShapePanel(); renderPlan();
  }));
}

// ── Roof tool: domes, cones, spires, gables, hips, sheds, vaults ──
function roofFootprint(cx, cz) {
  const o = S.roofOpts, r = o.r / VOXEL_M;
  if (o.foot === 'polygon') return { kind: 'polygon', cx, cz, r, sides: o.sides, rot: o.sides === 4 ? 45 : 0 };
  return { kind: 'ellipse', cx, cz, rx: r, rz: r };
}
function addRoof(sh) {
  if (!editable()) return;
  const o = S.roofOpts;
  pushHistory();
  const rf = { id: uid(), form: o.form, shape: sh, rise: o.riseAuto ? defaultRise(o.form, sh) : o.rise, cover: o.cover, axis: o.axis, cut: [] };
  if (sh.kind === 'rect' && o.axisAuto) {
    const [x0, z0, x1, z1] = shapeBounds(sh);
    rf.axis = x1 - x0 >= z1 - z0 ? 'x' : 'z';               // ridge along the long side
  }
  if (o.replace) {
    for (const [x, z] of shapeCells(sh)) if (S.voxels.get(key(x, S.ny + 1, z)) === 'roof') { S.voxels.delete(key(x, S.ny + 1, z)); rf.cut.push([x, z]); }
  }
  (S.floors[S.floor].roofs ||= []).push(rf);
  S.selectedRoof = rf.id;
  onModelChanged();
  renderRoofPanel();
}
function removeRoof(id) {
  const fl = S.floors[S.floor], rf = (fl.roofs || []).find((x) => x.id === id);
  if (!rf || !editable()) return;
  pushHistory();
  for (const [x, z] of rf.cut || []) S.voxels.set(key(x, S.ny + 1, z), 'roof');
  fl.roofs = fl.roofs.filter((x) => x.id !== id);
  S.selectedRoof = null;
  onModelChanged();
  renderRoofPanel();
}
const roofAt = (px, pz) => [...(S.floors[S.floor].roofs || [])].reverse().find((rf) => shapeContains(rf.shape, px, pz));
function renderRoofPanel() {
  const box = $('roofPanel');
  box.hidden = S.tool2d !== 'roof';
  if (box.hidden || !FINISHES?.roof_forms) return;
  const o = S.roofOpts, forms = FINISHES.roof_forms;
  const sel = (S.floors[S.floor].roofs || []).find((x) => x.id === S.selectedRoof);
  const opt = (map, cur) => Object.entries(map).map(([k, l]) => `<option value="${k}" ${k === String(cur) ? 'selected' : ''}>${esc(l)}</option>`).join('');
  if (sel) {
    box.innerHTML = `<h3>${esc(forms[sel.form].label)} — ${esc(shapeLabel(sel.shape))}</h3>
      <div class="dims two">
        <label>Rise (m)<input type="number" data-s="rise" min="0.3" max="15" step="0.1" value="${sel.rise}"></label>
        <label>Covering<select data-s="cover">${opt(FINISHES.roof_covers, sel.cover)}</select></label>
        ${sel.shape.kind === 'rect' && ['gable', 'hip', 'shed', 'vault'].includes(sel.form) ? `<label>Ridge runs<select data-s="axis">${opt({ x: 'Left–right', z: 'Front–back' }, sel.axis)}</select></label>` : ''}
      </div>
      <p class="note">${sel.cut?.length ? 'The flat roof under it was removed.' : 'Sits on the flat roof.'} Click another roof to select it, or empty plan to add a new one.</p>
      <button class="btn small" id="roofRemove">Remove this roof</button>`;
    box.querySelectorAll('[data-s]').forEach((el) => el.addEventListener('change', () => {
      if (!editable()) { renderRoofPanel(); return; }
      pushHistory();
      sel[el.dataset.s] = el.dataset.s === 'rise' ? clamp(parseFloat(el.value) || 1, 0.3, 15) : el.value;
      onModelChanged(); renderRoofPanel();
    }));
    $('roofRemove').addEventListener('click', () => removeRoof(sel.id));
    return;
  }
  const foots = forms[o.form].footprints;
  if (!foots.includes(o.foot)) o.foot = foots[0];
  const sample = o.foot === 'rect' ? null : roofFootprint(0, 0);
  box.innerHTML = `<h3>New roof form</h3>
    <div class="dims two">
      <label>Form<select data-o="form">${opt(Object.fromEntries(Object.entries(forms).map(([k, v]) => [k, v.label])), o.form)}</select></label>
      <label>Footprint<select data-o="foot">${opt(Object.fromEntries(foots.map((f) => [f, { ellipse: 'Circle', polygon: 'Polygon', rect: 'Rectangle (drag)' }[f]])), o.foot)}</select></label>
      ${o.foot === 'rect' ? '' : `<label>Radius (m)<input type="number" data-o="r" min="0.6" max="15" step="0.15" value="${o.r}"></label>`}
      ${o.foot === 'polygon' ? `<label>Sides<select data-o="sides">${opt(Object.fromEntries([4, 5, 6, 8, 10, 12].map((n) => [n, `${n} — ${POLY_NAMES[n]}`])), o.sides)}</select></label>` : ''}
      <label>Rise (m)<input type="number" data-o="rise" min="0.3" max="15" step="0.1" value="${o.riseAuto ? '' : o.rise}" placeholder="auto${sample ? ' ' + defaultRise(o.form, sample) : ''}"></label>
      <label>Covering<select data-o="cover">${opt(FINISHES.roof_covers, o.cover)}</select></label>
    </div>
    <label class="check"><input type="checkbox" data-o="replace" ${o.replace ? 'checked' : ''}> Replace the flat roof under it</label>
    <p class="note">${o.foot === 'rect' ? 'Drag a rectangle over the roof; the ridge runs along the long side.' : 'Click the plan to place its centre.'}
      It sits on this floor's roof (${FLOOR_NAMES[S.floor].toLowerCase()}). Leave rise empty for a typical one.</p>`;
  box.querySelectorAll('[data-o]').forEach((el) => el.addEventListener('change', () => {
    const k = el.dataset.o;
    if (k === 'replace') o.replace = el.checked;
    else if (k === 'rise') { o.riseAuto = el.value === ''; o.rise = clamp(parseFloat(el.value) || 1, 0.3, 15); }
    else o[k] = ['r'].includes(k) ? parseFloat(el.value) : k === 'sides' ? parseInt(el.value, 10) : el.value;
    renderRoofPanel(); renderPlan();
  }));
}

// Plan symbol for a roof form: dashed outline, ridge / hip / radial lines, label.
function drawRoofPlan(ctx, rf, X, Y, s, fs, selected) {
  ctx.save();
  ctx.strokeStyle = selected ? DRAW_ACCENT : '#6a4c93';
  ctx.lineWidth = (selected ? 2 : 1.2) * fs;
  ctx.setLineDash([6 * fs, 4 * fs]);
  shapePath(ctx, rf.shape, X, Y, s); ctx.stroke();
  ctx.setLineDash([]);
  const sh = rf.shape, [x0, z0, x1, z1] = shapeBounds(sh);
  const cx = sh.kind === 'rect' ? (x0 + x1 + 1) / 2 : sh.cx, cz = sh.kind === 'rect' ? (z0 + z1 + 1) / 2 : sh.cz;
  ctx.beginPath();
  if (rf.form === 'dome' || rf.form === 'cone') {
    for (const k of [0.66, 0.33]) { const inner = sh.kind === 'rect' ? { ...sh } : shapeOffset(sh, -(sh.r ?? sh.rx) * (1 - k)); if (sh.kind !== 'rect') { shapePath(ctx, inner, X, Y, s); ctx.stroke(); } }
    ctx.beginPath(); ctx.arc(X(cx), Y(cz), 2.5 * fs, 0, Math.PI * 2); ctx.fillStyle = ctx.strokeStyle; ctx.fill();
  } else if (rf.form === 'spire') {
    if (sh.kind === 'polygon') for (let i = 0; i < sh.sides; i++) { const a = ((sh.rot || 0) * Math.PI) / 180 + (2 * Math.PI * i) / sh.sides; ctx.moveTo(X(cx), Y(cz)); ctx.lineTo(X(cx + Math.cos(a) * sh.r), Y(cz + Math.sin(a) * sh.r)); }
    else for (const [px, pz] of [[x0, z0], [x1 + 1, z0], [x0, z1 + 1], [x1 + 1, z1 + 1]]) { ctx.moveTo(X(cx), Y(cz)); ctx.lineTo(X(px), Y(pz)); }
    ctx.stroke();
  } else {
    const ax = (rf.axis || 'x') === 'x', a = ax ? (x1 - x0 + 1) / 2 : (z1 - z0 + 1) / 2, b = ax ? (z1 - z0 + 1) / 2 : (x1 - x0 + 1) / 2;
    const P = (along, across) => (ax ? [X(cx + along), Y(cz + across)] : [X(cx + across), Y(cz + along)]);
    if (rf.form === 'gable' || rf.form === 'vault') { ctx.moveTo(...P(-a, 0)); ctx.lineTo(...P(a, 0)); }
    if (rf.form === 'hip') {
      const r = Math.max(0, a - b);
      ctx.moveTo(...P(-r, 0)); ctx.lineTo(...P(r, 0));
      for (const sx of [-1, 1]) for (const sy of [-1, 1]) { ctx.moveTo(...P(sx * r, 0)); ctx.lineTo(...P(sx * a, sy * b)); }
    }
    if (rf.form === 'shed') { ctx.moveTo(...P(0, b * 0.6)); ctx.lineTo(...P(0, -b * 0.6)); ctx.moveTo(...P(-0.4, -b * 0.4)); ctx.lineTo(...P(0, -b * 0.6)); ctx.lineTo(...P(0.4, -b * 0.4)); }
    ctx.stroke();
  }
  ctx.fillStyle = ctx.strokeStyle;
  ctx.font = `700 ${10 * fs}px Inter, sans-serif`; ctx.textAlign = 'center'; ctx.textBaseline = 'top';
  const label = FINISHES?.roof_forms?.[rf.form]?.label || rf.form;
  // label towards the top of the footprint so it does not sit on the room name
  const ly = sh.kind === 'rect' ? Y(z0) + (z1 - z0 + 1) * s * 0.18 : Y(cz) + 5 * fs;
  ctx.fillText(`${label.toUpperCase()} · rise ${rf.rise} m`, X(cx), ly);
  ctx.restore();
}

// 3D: smooth roof surfaces (and gable/end walls) from the height function.
const roofGroup = new THREE.Group();
const ROOF_MATS = {
  rcc: new THREE.MeshLambertMaterial({ color: 0xd6d2cb, side: THREE.DoubleSide }),
  tiles: new THREE.MeshLambertMaterial({ color: 0xb9a596, side: THREE.DoubleSide }),
  metal: new THREE.MeshLambertMaterial({ color: 0x9ba6ae, side: THREE.DoubleSide }),
};
const ROOF_COLORS = { plain: { rcc: 0xd6d2cb, tiles: 0xb9a596, metal: 0x9ba6ae }, materials: { rcc: 0xcfc9bf, tiles: 0xa9553c, metal: 0x8b9aa6 } };
const gableMat = new THREE.MeshLambertMaterial({ color: TYPE_INFO.wall.color, side: THREE.DoubleSide });
function rebuildRoofs3d() {
  for (const c of [...roofGroup.children]) { c.geometry?.dispose(); roofGroup.remove(c); }
  const L = storeyLevels();
  S.floors.forEach((fl, f) => {
    for (const rf of fl.roofs || []) {
      const first = roofGroup.children.length;
      const base = f * L + S.ny + 1 + (rf.cut?.length ? 0 : 1);
      if (base > S.cutLevel || (f === S.storeys - 1 && !S.showRoof)) continue;
      const [x0, z0, x1, z1] = shapeBounds(rf.shape), step = 0.25;
      const nx = Math.round((x1 - x0 + 1) / step), nz = Math.round((z1 - z0 + 1) / step);
      const pos = [], idx = [], id = (i, j) => i * (nz + 1) + j, H = [];
      // Grid points outside the footprint are pulled onto its outline, so the
      // rim of a dome or cone is a clean curve rather than a jagged edge.
      const ccx = rf.shape.kind === 'rect' ? (x0 + x1 + 1) / 2 : rf.shape.cx, ccz = rf.shape.kind === 'rect' ? (z0 + z1 + 1) / 2 : rf.shape.cz;
      for (let i = 0; i <= nx; i++) for (let j = 0; j <= nz; j++) {
        let px = x0 + i * step, pz = z0 + j * step;
        const tt = shapeT(rf.shape, px, pz);
        if (tt > 1 && Number.isFinite(tt)) { px = ccx + (px - ccx) / tt; pz = ccz + (pz - ccz) / tt; }
        else if (!Number.isFinite(tt)) { px = ccx; pz = ccz; }          // behind a semicircle's flat side
        const h = roofHeight(rf, ccx + (px - ccx) * 0.999, ccz + (pz - ccz) * 0.999) ?? 0;
        H.push(h);
        pos.push(px - S.nx / 2, base + h / VOXEL_M, pz - S.nz / 2);
      }
      for (let i = 0; i < nx; i++) for (let j = 0; j < nz; j++) {
        const a = id(i, j), b = id(i + 1, j), c = id(i + 1, j + 1), d = id(i, j + 1);
        if ([a, b, c, d].every((k) => H[k] != null)) idx.push(a, b, c, a, c, d);
      }
      const geo = new THREE.BufferGeometry();
      geo.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
      geo.setIndex(idx); geo.computeVertexNormals();
      roofGroup.add(shadowed(new THREE.Mesh(geo, ROOF_MATS[rf.cover] || ROOF_MATS.rcc)));
      // vertical end walls (gable ends, shed high side, vault ends)
      if (rf.shape.kind === 'rect') {
        const wp = [], wi = [];
        const edge = (pts) => pts.forEach(([px, pz, h], k) => {
          if (k === 0) return;
          const [qx, qz, g] = pts[k - 1];
          if (h < 0.01 && g < 0.01) return;
          const n = wp.length / 3;
          for (const [ax, az, ay] of [[qx, qz, 0], [px, pz, 0], [px, pz, h], [qx, qz, g]]) wp.push(ax - S.nx / 2, base + ay / VOXEL_M, az - S.nz / 2);
          wi.push(n, n + 1, n + 2, n, n + 2, n + 3);
        });
        const e = 0.01, hh = (px, pz) => roofHeight(rf, px, pz) ?? 0;
        for (const pz of [z0 + e, z1 + 1 - e]) edge(Array.from({ length: nx + 1 }, (_, i) => [x0 + i * step, pz, hh(Math.min(x1 + 1 - e, Math.max(x0 + e, x0 + i * step)), pz)]));
        for (const px of [x0 + e, x1 + 1 - e]) edge(Array.from({ length: nz + 1 }, (_, j) => [px, z0 + j * step, hh(px, Math.min(z1 + 1 - e, Math.max(z0 + e, z0 + j * step)))]));
        if (wi.length) {
          const g = new THREE.BufferGeometry();
          g.setAttribute('position', new THREE.Float32BufferAttribute(wp, 3)); g.setIndex(wi); g.computeVertexNormals();
          roofGroup.add(shadowed(new THREE.Mesh(g, gableMat)));
        }
      }
      roofGroup.children.slice(first).forEach((c) => { c.userData.storey = f; });
    }
  });
}

// Elevations/section: the roof's silhouette (and its cut line in a section).
function roofSilhouettes(view) {
  const L = storeyLevels(), out = [];
  const sec = view.kind === 'section', zc = sec ? view.z + 0.5 : 0;
  const map = {
    front: (x, z) => [x, S.nz - z], back: (x, z) => [S.nx - x, z], left: (x, z) => [z, x], right: (x, z) => [S.nz - z, S.nx - x],
  };
  S.floors.forEach((fl, f) => {
    for (const rf of fl.roofs || []) {
      const base = f * L + S.ny + 1 + (rf.cut?.length ? 0 : 1);
      const [x0, z0, x1, z1] = shapeBounds(rf.shape), step = 0.25, buckets = new Map();
      for (let px = x0 + step / 2; px < x1 + 1; px += step) for (let pz = z0 + step / 2; pz < z1 + 1; pz += step) {
        if (sec && pz > zc) continue;
        const h = roofHeight(rf, px, pz);
        if (h == null) continue;
        const [u, d] = sec ? [px, zc - pz] : map[view.side](px, pz);
        const k = Math.floor(u / step), cur = buckets.get(k);
        if (!cur) buckets.set(k, { h, d });
        else { cur.h = Math.max(cur.h, h); cur.d = Math.min(cur.d, d); }
      }
      const cut = [];
      if (sec && zc >= z0 && zc <= z1 + 1) for (let px = x0; px <= x1 + 1; px += step / 2) { const h = roofHeight(rf, px, zc); if (h != null) cut.push([px, base + h / VOXEL_M]); }
      out.push({ rf, base, cols: [...buckets.entries()].sort((a, b) => a[0] - b[0]).map(([k, v]) => [k * step, k * step + step, base + v.h / VOXEL_M, v.d]), cut });
    }
  });
  return out;
}
// `at(u, v)` is the drawing's block grid, so walls in front hide the roof behind them.
function drawRoofSilhouettes(ctx, view, X, Y, s, fs, at) {
  for (const { rf, base, cols, cut } of roofSilhouettes(view)) {
    if (!cols.length) continue;
    const col = rf.cover === 'tiles' ? [180, 85, 58] : rf.cover === 'metal' ? [139, 154, 166] : [214, 207, 196];
    const hidden = (u, v, d) => { const c = at(Math.floor(u), v); return c && c.d < d; };
    ctx.save();
    ctx.strokeStyle = '#2e2c2a'; ctx.lineWidth = 1.2 * fs;
    for (const [u0, u1, top, d] of cols) {
      ctx.fillStyle = rgb(fade(col, Math.min(0.55, d * 0.03)));
      for (let v = Math.floor(base); v < Math.ceil(top); v++) {
        if (hidden(u0, v, d)) continue;
        const y0 = Math.max(base, v), y1 = Math.min(top, v + 1);
        ctx.fillRect(X(u0), Y(y1), (u1 - u0) * s + 0.5, (y1 - y0) * s + 0.5);
      }
    }
    // outline along the visible top and sides
    ctx.beginPath();
    cols.forEach(([u0, u1, top, d], i) => {
      if (hidden(u0, Math.floor(top - 1e-6), d)) return;
      ctx.moveTo(X(u0), Y(top)); ctx.lineTo(X(u1), Y(top));
      const prev = cols[i - 1], next = cols[i + 1];
      if (prev && prev[2] !== top) { ctx.moveTo(X(u0), Y(prev[2])); ctx.lineTo(X(u0), Y(top)); }
      if (!prev) { ctx.moveTo(X(u0), Y(base)); ctx.lineTo(X(u0), Y(top)); }
      if (!next) { ctx.moveTo(X(u1), Y(top)); ctx.lineTo(X(u1), Y(base)); }
    });
    ctx.stroke();
    if (cut.length > 1) {
      ctx.strokeStyle = 'rgb(62,60,58)'; ctx.lineWidth = Math.max(2, ROOF_SHELL_M / VOXEL_M * s);
      ctx.beginPath(); cut.forEach(([u, v], i) => ctx[i ? 'lineTo' : 'moveTo'](X(u), Y(v))); ctx.stroke();
    }
    ctx.restore();
  }
}
const ROOF_SHELL_M = 0.12;

// ── Floors ──────────────────────────────────────────────────
function copyFloor(fl) {
  const c = floorIn(JSON.parse(JSON.stringify(floorOut(fl))));
  for (const k of FLOOR_LISTS) for (const it of c[k]) it.id = uid();
  return c;
}
function copySpecs(from, to) {
  for (const k of Object.keys(S.openingSpecs)) if (k.startsWith(`${to}|`)) delete S.openingSpecs[k];
  for (const [k, v] of Object.entries(S.openingSpecs)) {
    if (k.startsWith(`${from}|`)) S.openingSpecs[`${to}|${k.split('|')[1]}`] = v;
  }
}
// Cut: remove a whole rectangle of this floor. Slab: add floor + roof there.
function areaEdit(d, mode) {
  pushHistory();
  let changed = 0;
  for (let x = d.x0; x <= d.x1; x++) for (let z = d.z0; z <= d.z1; z++) {
    if (mode === 'cut') {
      for (let y = 0; y <= S.ny + 1; y++) changed += S.voxels.delete(key(x, y, z)) ? 1 : 0;
      for (const k of Object.keys(S.openingSpecs)) if (k === `${S.floor}|${x},${z}`) delete S.openingSpecs[k];
    } else {
      for (const [y, t] of [[0, 'floor'], [S.ny + 1, 'roof']]) {
        if (!S.voxels.has(key(x, y, z))) { S.voxels.set(key(x, y, z), t); changed++; }
      }
    }
  }
  const roomsBefore = JSON.stringify(S.rooms);
  if (mode === 'cut') {
    // Rooms entirely inside the cut go; rooms cut across one side are shortened.
    S.rooms = S.rooms.filter((r) => !(r.x0 >= d.x0 && r.x1 <= d.x1 && r.z0 >= d.z0 && r.z1 <= d.z1));
    for (const r of S.rooms) {
      const spansX = d.x0 <= r.x0 && d.x1 >= r.x1, spansZ = d.z0 <= r.z0 && d.z1 >= r.z1;
      if (spansX && d.z0 > r.z0 && d.z0 <= r.z1 && d.z1 >= r.z1) r.z1 = d.z0 - 1;
      else if (spansX && d.z1 < r.z1 && d.z1 >= r.z0 && d.z0 <= r.z0) r.z0 = d.z1 + 1;
      else if (spansZ && d.x0 > r.x0 && d.x0 <= r.x1 && d.x1 >= r.x1) r.x1 = d.x0 - 1;
      else if (spansZ && d.x1 < r.x1 && d.x1 >= r.x0 && d.x0 <= r.x0) r.x0 = d.x1 + 1;
    }
  }
  if (!changed && JSON.stringify(S.rooms) === roomsBefore) { S.history.pop(); return; }
  S.selectedOpening = null;
  onModelChanged();
}

function setFloor(f) {
  S.wallSel = null;
  S.floor = clamp(f, 0, S.storeys - 1);
  S.selectedRoom = null;
  S.selectedOpening = null;
  S.selectedRoof = null;
  S.selectedStair = null;
  if (S.estimate) renderEstimate();
  syncFloorPicker();
  renderRooms(); renderOpeningPanel(); renderPlan();
  hub?.renderCommentPanel();
}
// Adds floors as copies of the top floor, or removes floors from the top.
function setStoreys(n) {
  n = clamp(n, 1, 4);
  if (n < S.storeys) {
    const lost = FLOOR_NAMES.slice(n, S.storeys).join(', ');
    if (!confirm(`Remove ${lost}? Their walls, rooms and finishes will be deleted.`)) { syncControls(); return false; }
    pushHistory();
    for (const st of S.floors[n - 1].stairs || []) stairwell(st, n - 1, false);   // new roof closes over the stairs
    S.floors = S.floors.slice(0, n);
    for (const k of Object.keys(S.openingSpecs)) if (+k.split('|')[0] >= n) delete S.openingSpecs[k];
  } else if (n > S.storeys) {
    pushHistory();
    while (S.storeys < n) {
      S.floors.push(copyFloor(S.floors[S.storeys - 1]));
      copySpecs(S.storeys - 2, S.storeys - 1);
    }
  }
  S.floor = Math.min(S.floor, S.storeys - 1);
  S.cutLevel = totalLevels();
  applyStairwells();
  return true;
}
function copyFloorBelow() {
  if (S.floor === 0 || !editable()) return;
  if (!confirm(`Replace the ${FLOOR_NAMES[S.floor].toLowerCase()} with a copy of the ${FLOOR_NAMES[S.floor - 1].toLowerCase()}?`)) return;
  pushHistory();
  S.floors[S.floor] = copyFloor(S.floors[S.floor - 1]);
  copySpecs(S.floor - 1, S.floor);
  applyStairwells();
  S.selectedRoom = null; S.selectedOpening = null;
  onModelChanged();
}
function syncFloorPicker() {
  const sel = $('floorSel');
  sel.innerHTML = S.floors.map((_, i) => `<option value="${i}">${FLOOR_NAMES[i]}</option>`).join('');
  sel.value = String(S.floor);
  $('copyFloorBtn').hidden = S.floor === 0;
  $('floorPick').hidden = S.storeys < 2;
}

// Re-draws a selected opening at a new size, keeping its start point.
function resizeOpening(op, size) {
  const spec = S.openingSpecs[specKey(op)];
  removeOpening(op);
  const placed = placeOpening(0, 0, op.type, size, op.dir, op.cells[0]);
  if (placed && spec) S.openingSpecs[specKey(placed)] = spec;
  return placed;
}

function counts() {
  const c = { wall: 0, floor: 0, roof: 0, window: 0, door: 0 };
  for (const fl of S.floors) for (const t of fl.voxels.values()) c[t]++;
  return c;
}

// ── History (undo) ──────────────────────────────────────────
// Per-floor collections besides the blocks; undo, autosave and project files all use these.
const FLOOR_LISTS = ['rooms', 'stairs', 'roofs', 'furniture', 'walls'];
const floorOut = (fl) => ({ v: [...fl.voxels], ...Object.fromEntries(FLOOR_LISTS.map((k) => [k, fl[k] || []])) });
const floorIn = (d) => ({ voxels: new Map(d.v), ...Object.fromEntries(FLOOR_LISTS.map((k) => [k, d[k] || []])) });
function snapshot() {
  return JSON.stringify({
    f: S.floors.map(floorOut),
    at: S.floor, sp: S.openingSpecs, sh: S.openingShapes, site: S.site, nx: S.nx, nz: S.nz,
  });
}
// Undo goes back one step; redo goes forward again until the next new edit.
S.future = [];
function pushHistory() {
  S.history.push(snapshot());
  if (S.history.length > 60) S.history.shift();
  S.future = [];
  $('undoBtn').disabled = false;
  $('redoBtn').disabled = true;
}
function applySnapshot(snap) {
  const d = JSON.parse(snap);
  S.floors = d.f.map(floorIn);
  S.wallSel = null;
  if (d.nx) { S.nx = d.nx; S.nz = d.nz; }
  S.floor = Math.min(d.at, S.floors.length - 1);
  S.openingSpecs = d.sp || {};
  S.openingShapes = d.sh || {};
  S.site = d.site || null;
  if (!S.rooms.some((r) => r.id === S.selectedRoom)) S.selectedRoom = null;
  S.selectedOpening = null;
  S.selectedFurn = null;
  syncControls();
  onModelChanged();
  renderSitePanel();
}
function undo() {
  if (!editable()) return;
  const snap = S.history.pop();
  if (!snap) return;
  S.future.push(snapshot());
  applySnapshot(snap);
}
function redo() {
  if (!editable()) return;
  const snap = S.future.pop();
  if (!snap) return;
  S.history.push(snapshot());
  applySnapshot(snap);
}

// ── Team lock: approved revisions cannot be edited ─────────
let hub = null;                      // team workspace (hub.js), set at boot
function setLocked(locked, msg) {
  S.locked = locked; S.lockMsg = msg;
  $('lockBanner').hidden = !locked;
  $('lockBanner').textContent = msg;
  document.body.classList.toggle('locked', locked);
  renderRates(); renderRooms(); renderOpeningPanel();
}
function editable() {
  if (!S.locked) return true;
  setHud(S.lockMsg);
  $('lockBanner').animate([{ background: '#c8f0d4' }, { background: '#e8f4ec' }], 600);
  return false;
}

// ── Persistence (per-browser convenience only) ──────────────
function save() {
  hub?.markDirty();
  projects?.autosave();
  try {
    localStorage.setItem(STORE_KEY, JSON.stringify({
      ...projectData(),
    }));
  } catch { /* storage unavailable: fine */ }
}
function load() {
  try {
    const d = JSON.parse(localStorage.getItem(STORE_KEY) || 'null');
    if (!d || !(Array.isArray(d.v) || Array.isArray(d.floors))) return null;
    return d;
  } catch { return null; }
}

// ============================================================
// 3D VIEW
// ============================================================
const view3d = $('view3d');
const renderer = new THREE.WebGLRenderer({ antialias: true });
renderer.setPixelRatio(Math.min(devicePixelRatio, 2));
renderer.shadowMap.enabled = true;
renderer.shadowMap.type = THREE.PCFSoftShadowMap;
// 3D background and grid follow the light / dark theme.
const theme3d = () => ({
  bg: new THREE.Color(cssVar('--scene-bg', '#F7F7F5')),
  grid: [new THREE.Color(cssVar('--scene-grid-1', '#D6D6D2')), new THREE.Color(cssVar('--scene-grid-2', '#E6E6E2'))],
});
renderer.setClearColor(theme3d().bg);
view3d.appendChild(renderer.domElement);
renderer.domElement.setAttribute('role', 'img');
renderer.domElement.setAttribute('aria-label', '3D model of the design. Drag to orbit, scroll to zoom.');

const scene = new THREE.Scene();
const camera = new THREE.PerspectiveCamera(45, 1, 0.1, 2000);
const controls = new OrbitControls(camera, renderer.domElement);
controls.enableDamping = true;
controls.dampingFactor = 0.12;
controls.maxPolarAngle = Math.PI * 0.495;

scene.add(new THREE.HemisphereLight(0xffffff, 0xbab4aa, 2.3));
const sun = new THREE.DirectionalLight(0xfff8ef, 1.9);
sun.position.set(40, 80, 30);
sun.castShadow = true;
sun.shadow.mapSize.set(2048, 2048);
sun.shadow.bias = -0.0004;
sun.shadow.normalBias = 0.03;
sun.shadow.radius = 4;
scene.add(sun, sun.target);
// soft contact shadow on the ground
const shadowFloor = new THREE.Mesh(new THREE.PlaneGeometry(1, 1).rotateX(-Math.PI / 2), new THREE.ShadowMaterial({ opacity: 0.16 }));
shadowFloor.receiveShadow = true;
shadowFloor.position.y = -0.002;
scene.add(shadowFloor);

const voxelGroup = new THREE.Group();
// (stair meshes live in stairGroup, added to the scene below)
scene.add(voxelGroup);
scene.add(stairGroup);
scene.add(roofGroup);
let grid = null;
const groundPlane = new THREE.Mesh(
  new THREE.PlaneGeometry(1, 1).rotateX(-Math.PI / 2),
  new THREE.MeshBasicMaterial({ visible: false }),
);
scene.add(groundPlane);

// How the model looks (a viewer preference, not part of the project):
//  smooth    — plain architectural model, blocks merge into continuous surfaces
//  blocks    — the same colours with every 0.3 m block visible
//  materials — brick, concrete, terrace tiles and wood textures
const LOOKS = { smooth: 'Smooth', blocks: 'Blocks', materials: 'Materials' };
const boxGeos = { smooth: new THREE.BoxGeometry(1.002, 1.002, 1.002), blocks: new THREE.BoxGeometry(0.94, 0.94, 0.94) };
const materials = Object.fromEntries(TYPES.map((t) => [t, new THREE.MeshLambertMaterial({
  color: TYPE_INFO[t].color,
  transparent: t === 'window',
  opacity: t === 'window' ? 0.5 : 1,
})]));
function shadowed(mesh) { mesh.castShadow = true; mesh.receiveShadow = true; return mesh; }

// Procedural textures for the Materials look; each tiles across one 0.3 m block face.
const textures = {};
function makeTexture(type) {
  const c = document.createElement('canvas');
  c.width = c.height = 128;
  const g = c.getContext('2d');
  let seed = 7;
  const rnd = () => { seed = (seed * 16807) % 2147483647; return seed / 2147483647; };
  const jitter = (base, amt) => {
    const [r, gg, b] = base.match(/\w\w/g).map((h) => parseInt(h, 16));
    const k = 1 + (rnd() - 0.5) * amt;
    return `rgb(${Math.min(255, r * k) | 0},${Math.min(255, gg * k) | 0},${Math.min(255, b * k) | 0})`;
  };
  if (type === 'wall') {                       // stretcher-bond brick: 4 courses of 75 mm per block
    g.fillStyle = '#d6cdc1'; g.fillRect(0, 0, 128, 128);
    for (let row = 0; row < 4; row++) {
      const off = row % 2 ? 32 : 0;
      for (let col = -1; col < 3; col++) {
        g.fillStyle = jitter('b0603f', 0.22);
        g.fillRect(col * 64 + off + 2, row * 32 + 2, 60, 28);
      }
    }
  } else if (type === 'door') {               // wood grain
    g.fillStyle = '#8a5d38'; g.fillRect(0, 0, 128, 128);
    for (let i = 0; i < 40; i++) {
      g.strokeStyle = jitter('6e4628', 0.4); g.lineWidth = 1 + rnd() * 2;
      const x = rnd() * 128;
      g.beginPath(); g.moveTo(x, 0); g.bezierCurveTo(x + 4, 40, x - 4, 90, x, 128); g.stroke();
    }
  } else {                                    // concrete slab / terrace tiles
    g.fillStyle = type === 'roof' ? '#bfb8ae' : '#b9b6b0'; g.fillRect(0, 0, 128, 128);
    for (let i = 0; i < 900; i++) {
      g.fillStyle = `rgba(${rnd() > 0.5 ? '255,255,255' : '0,0,0'},${0.05 + rnd() * 0.06})`;
      g.fillRect(rnd() * 128, rnd() * 128, 2, 2);
    }
    if (type === 'roof') { g.strokeStyle = 'rgba(0,0,0,.18)'; g.lineWidth = 2; g.strokeRect(1, 1, 126, 126); }
  }
  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = 4;
  return tex;
}
const lookOf = () => (LOOKS[S.look] ? S.look : 'smooth');
function applyLook() {
  const tex = lookOf() === 'materials';
  for (const t of TYPES) {
    const m = materials[t];
    if (tex && t !== 'window') {
      textures[t] ||= makeTexture(t);
      m.map = textures[t];
      m.color.set(0xffffff);
    } else {
      m.map = null;
      m.color.set(TYPE_INFO[t].color);
    }
    m.needsUpdate = true;
  }
  const rc = ROOF_COLORS[tex ? 'materials' : 'plain'];
  for (const k in ROOF_MATS) ROOF_MATS[k].color.set(rc[k]);
  gableMat.map = tex ? (textures.wall ||= makeTexture('wall')) : null;
  gableMat.color.set(tex ? 0xffffff : TYPE_INFO.wall.color);
  gableMat.needsUpdate = true;
  document.querySelectorAll('#lookSel').forEach((sel) => { sel.value = lookOf(); });
}

const ghost = new THREE.LineSegments(
  new THREE.EdgesGeometry(new THREE.BoxGeometry(1.02, 1.02, 1.02)),
  new THREE.LineBasicMaterial({ color: 0x1f2328 }),
);
ghost.visible = false;
scene.add(ghost);

const toWorld = (x, y, z) => new THREE.Vector3(x - S.nx / 2 + 0.5, y + 0.5, z - S.nz / 2 + 0.5);
const storeyLevels = () => S.ny + 1;               // world levels per storey (slab + walls)
const totalLevels = () => S.storeys * storeyLevels() + 1;

// Floor f sits f × (ny + 1) levels up. Its floor slab is the roof slab of
// the floor below (drawn in floor colour), except where it overhangs.
function toModel(x, yw, z) {
  const L = storeyLevels();
  let f = Math.floor(yw / L), y = yw - f * L;
  if (y === 0 && f > 0 && (f >= S.storeys || S.floors[f - 1].voxels.has(key(x, S.ny + 1, z)))) { y = S.ny + 1; f -= 1; }
  if (f >= S.storeys || yw < 0) return null;
  return { cell: [x, y, z], f };
}

// Every block as it shows in 3D, per storey: [[x, world level, z, type]].
// A slab with a floor above reads as floor; an open terrace stays roof.
function storeyCells({ cut = S.cutLevel, roof = S.showRoof } = {}) {
  const N = S.storeys, L = storeyLevels();
  return S.floors.map((fl, f) => {
    const below = f > 0 ? S.floors[f - 1].voxels : null, out = [];
    for (const [k, t] of fl.voxels) {
      const [x, y, z] = parse(k);
      if (f > 0 && y === 0 && below.has(key(x, S.ny + 1, z))) continue;
      const yw = y + f * L;
      if (yw > cut) continue;
      const covered = f < N - 1 && S.floors[f + 1].voxels.has(key(x, 0, z));
      if (t === 'roof' && !covered && f === N - 1 && !roof) continue;
      out.push([x, yw, z, t === 'roof' && covered ? 'floor' : t]);
    }
    return out;
  });
}

function rebuild3d() {
  for (const child of [...voxelGroup.children]) { child.dispose?.(); voxelGroup.remove(child); }
  const buckets = Object.fromEntries(TYPES.map((t) => [t, []]));
  for (const cells of storeyCells()) for (const [x, y, z, t] of cells) buckets[t].push([x, y, z]);
  const mtx = new THREE.Matrix4();
  for (const t of TYPES) {
    const cells = buckets[t];
    if (!cells.length) continue;
    const mesh = new THREE.InstancedMesh(boxGeos[lookOf()] || boxGeos.smooth, materials[t], cells.length);
    mesh.castShadow = t !== 'window';
    mesh.receiveShadow = true;
    cells.forEach((c, i) => {
      mtx.setPosition(toWorld(...c));
      mesh.setMatrixAt(i, mtx);
    });
    mesh.instanceMatrix.needsUpdate = true;
    mesh.computeBoundingSphere();
    mesh.userData.cells = cells;
    if (t === 'window') mesh.renderOrder = 1;
    voxelGroup.add(mesh);
  }

  if (grid) { scene.remove(grid); grid.geometry.dispose(); }
  const size = Math.max(S.nx, S.nz) + 8;
  rebuildStairs3d();
  rebuildRoofs3d();
  rebuildFurniture3d();
  grid = new THREE.GridHelper(size, size, ...theme3d().grid);
  grid.position.y = -0.001;
  grid.material.transparent = true;
  grid.material.opacity = 0.6;
  scene.add(grid);
  groundPlane.scale.set(size * 4, 1, size * 4);
  shadowFloor.scale.set(size * 3, 1, size * 3);
  // fit the sun's shadow box to the model
  const reach = Math.max(S.nx, S.nz, totalLevels()) * 0.9 + 4;
  Object.assign(sun.shadow.camera, { left: -reach, right: reach, top: reach, bottom: -reach, near: 1, far: 400 });
  sun.shadow.camera.updateProjectionMatrix();
}

function fitCamera(view = S.camView || 'iso') {
  S.camView = view;
  const h = S.storeys * storeyLevels();
  // narrow (portrait) views need the camera further back to fit the width
  const span = Math.max(S.nx, S.nz, h * 1.5) * Math.max(1, 1.45 / Math.max(camera.aspect, 0.3));
  const d = span * 1.7;
  const pos = {
    iso: [span * 0.9, span * 0.85, span * 1.25],
    top: [0, d * 1.1, 0.001],            // a hair off vertical keeps the orbit controls stable
    front: [0, h * 0.5, d],
    side: [d, h * 0.5, 0],
  }[view];
  camera.position.set(...pos);
  controls.target.set(0, view === 'top' ? 0 : h * 0.4, 0);
  controls.update();
  document.querySelectorAll('[data-cam]').forEach((b) => b.classList.toggle('active', b.dataset.cam === view));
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

// Picking — returns world cells (for the cursor) and model cells (to edit).
const raycaster = new THREE.Raycaster();
const pointer = new THREE.Vector2();
function pick(ev) {
  const r = renderer.domElement.getBoundingClientRect();
  pointer.set(((ev.clientX - r.left) / r.width) * 2 - 1, -((ev.clientY - r.top) / r.height) * 2 + 1);
  raycaster.setFromCamera(pointer, camera);
  const hit = raycaster.intersectObjects(voxelGroup.children, false)[0];
  if (hit) {
    const [x, y, z] = hit.object.userData.cells[hit.instanceId];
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

// → { world: [x,yw,z] for the cursor, model: [x,y,z] to edit } or null
function targetFor(p, mode) {
  if (!p) return null;
  const world = mode === 'add' ? p.adj : p.cell;
  if (!world) return null;
  const m = toModel(...world);
  if (!m || !inBounds(...m.cell)) return null;
  const vox = S.floors[m.f].voxels;
  if (mode === 'add' && vox.has(key(...m.cell))) return null;
  if (mode !== 'add' && !vox.has(key(...m.cell))) return null;
  return { world, model: m.cell, f: m.f, vox };
}

let downAt = null;
renderer.domElement.addEventListener('pointerdown', (e) => { downAt = { x: e.clientX, y: e.clientY, b: e.button }; });
renderer.domElement.addEventListener('pointermove', (e) => {
  const mode = e.shiftKey ? 'remove' : S.tool3d;
  const t = targetFor(pick(e), mode);
  ghost.visible = !!t;
  if (t) {
    ghost.position.copy(toWorld(...t.world));
    ghost.material.color.set(mode === 'remove' ? 0xc0392b : mode === 'paint' ? TYPE_INFO[S.paintType].color : 0x1f2328);
    const cur = t.vox.get(key(...t.model));
    setHud(`${mode === 'add' ? 'Add ' + TYPE_INFO[S.paintType].label : mode === 'remove' ? 'Remove' : 'Paint ' + TYPE_INFO[S.paintType].label}`
      + ` · cell ${t.model[0]}, ${t.model[2]} · level ${t.model[1]}${cur ? ' · ' + TYPE_INFO[cur].label : ''}`
      + (S.storeys > 1 ? ` · ${FLOOR_NAMES[t.f]}` : ''));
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
  if (!t || !editable()) return;
  const k = key(...t.model);
  if (mode === 'paint' && t.vox.get(k) === S.paintType) return;
  pushHistory();
  if (mode === 'add' || mode === 'paint') t.vox.set(k, S.paintType);
  else t.vox.delete(k);
  if (t.f !== S.floor) setFloor(t.f);      // the plan follows the floor you edit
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
function planCells(vox = S.voxels) {
  const cells = new Map();
  for (const [k, t] of vox) {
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

function layoutFor(w, h, margin, fixedS = null) {
  const s = fixedS || Math.max(4, Math.min((w - margin * 2) / S.nx, (h - margin * 2) / S.nz));
  return { s, ox: (w - s * S.nx) / 2, oy: (h - s * S.nz) / 2 };
}

/**
 * Draws the floor plan. Used for the screen and for PDF export.
 * opts: { print: bool, selected: id, drag: rect, hover: [x,z] }
 */
function drawPlan(ctx, w, h, opts = {}) {
  // room around the plan for the dimension chains and the section marks
  const fs = opts.fs ?? (opts.print ? w / 900 : 1);   // scale text and strokes for high-res print
  const margin = (DIM.mark + 14) * fs;
  const L = layoutFor(w, h, margin, opts.fixedS);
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

  // walls of the floor below, faintly, so walls and columns line up
  if (!opts.print && S.floor > 0) {
    ctx.fillStyle = 'rgba(43,43,43,.16)';
    for (const [ck, t] of planCells(S.floors[S.floor - 1].voxels)) {
      if (t === 'floor' || cells.get(ck) && cells.get(ck) !== 'floor') continue;
      const [x, z] = ck.split(',').map(Number);
      ctx.fillRect(X(x), Y(z), s + 0.5, s + 0.5);
    }
  }

  // rooms
  for (const r of S.rooms) {
    ctx.fillStyle = r.color + (opts.print ? '55' : '66');
    if (r.shape) { shapePath(ctx, r.shape, X, Y, s); ctx.fill(); }
    else ctx.fillRect(X(r.x0), Y(r.z0), (r.x1 - r.x0 + 1) * s, (r.z1 - r.z0 + 1) * s);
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

  // stairs on this floor, and the stairwell of the stairs coming up from below
  for (const st of S.floors[S.floor].stairs || []) drawStairsTyped(ctx, st, X, Y, s, fs, opts.print);
  if (S.floor > 0) for (const st of S.floors[S.floor - 1].stairs || []) {
    if (!stairAt(st.x0, st.z0)) drawStairVoid(ctx, st, X, Y, fs);
  }
  const furnGhost = !opts.print && S.tool2d === 'furniture' && !S.selectedFurn && S.hoverPt && !planDrag
    ? { id: '_ghost', kind: S.furnKind, x: snapFurn(S.hoverPt[0]), z: snapFurn(S.hoverPt[1]), rot: S.furnRot } : null;
  drawFurniture(ctx, X, Y, s, fs, { print: opts.print, ghost: furnGhost });
  for (const rf of S.floors[S.floor].roofs || []) drawRoofPlan(ctx, rf, X, Y, s, fs, !opts.print && rf.id === S.selectedRoof && S.tool2d === 'roof');
  if (!opts.print && S.hoverPt && !planDrag && (S.tool2d === 'shape' || (S.tool2d === 'roof' && S.roofOpts.foot !== 'rect'))) {
    const [hx, hz] = S.hoverPt;
    const prev = S.tool2d === 'shape' ? currentShape(hx, hz) : roofFootprint(hx, hz);
    ctx.save();
    ctx.strokeStyle = S.tool2d === 'shape' && S.shapeOpts.action === 'cut' ? '#c0392b' : DRAW_ACCENT;
    ctx.fillStyle = accentA(0.08); ctx.lineWidth = 2; ctx.setLineDash([6, 4]);
    shapePath(ctx, prev, X, Y, s); ctx.fill(); ctx.stroke();
    ctx.restore();
  }

  // room outlines + labels
  for (const r of S.rooms) {
    const sel = r.id === opts.selected;
    ctx.strokeStyle = sel ? DRAW_ACCENT : shade(r.color, -0.35);
    ctx.lineWidth = (sel ? 2.5 : 1.25) * fs;
    ctx.setLineDash(sel ? [] : [5, 4]);
    if (r.shape) { shapePath(ctx, r.shape, X, Y, s); ctx.stroke(); }
    else ctx.strokeRect(X(r.x0) + 1, Y(r.z0) + 1, (r.x1 - r.x0 + 1) * s - 2, (r.z1 - r.z0 + 1) * s - 2);
    ctx.setLineDash([]);
    drawRoomLabel(ctx, r, X, Y, s, fs);
  }

  // in-progress room rectangle
  if (opts.drag) {
    const d = normRect(opts.drag);
    const tint = S.tool2d === 'cut' ? ['rgba(192,57,43,.18)', '#c0392b'] : S.tool2d === 'slab' ? ['rgba(47,125,79,.16)', '#2f7d4f'] : [accentA(0.12), DRAW_ACCENT];
    ctx.fillStyle = tint[0];
    ctx.strokeStyle = tint[1];
    ctx.lineWidth = 2;
    ctx.fillRect(X(d.x0), Y(d.z0), (d.x1 - d.x0 + 1) * s, (d.z1 - d.z0 + 1) * s);
    ctx.strokeRect(X(d.x0), Y(d.z0), (d.x1 - d.x0 + 1) * s, (d.z1 - d.z0 + 1) * s);
    const label = `${m(d.x1 - d.x0 + 1)} × ${m(d.z1 - d.z0 + 1)} m`;
    ctx.font = '600 12px Inter, sans-serif';
    ctx.fillStyle = DRAW_ACCENT;
    ctx.textAlign = 'left';
    ctx.textBaseline = 'bottom';
    ctx.fillText(label, X(d.x0), Y(d.z0) - 4);
  }
  if (opts.hover && !opts.drag) {
    ctx.strokeStyle = DRAW_ACCENT;
    ctx.lineWidth = 1.5;
    ctx.strokeRect(X(opts.hover[0]), Y(opts.hover[1]), s, s);
  }

  // door / window marks (D1, W1 …) — same numbering as the schedule
  const openings = listOpenings();
  const marks = openings.map((op) => openingInfo(op)?.mark || '');
  ctx.font = `700 ${clamp(s * 0.55, 8, 12) * fs}px Inter, sans-serif`;
  ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
  openings.forEach((op, i) => {
    const [x0, z0] = op.cells[0], [x1, z1] = op.cells[op.cells.length - 1];
    const cx = (X(x0) + X(x1 + 1)) / 2, cz = (Y(z0) + Y(z1 + 1)) / 2;
    const outer = op.cells.some(([x, z]) => x === 0 || z === 0 || x === S.nx - 1 || z === S.nz - 1);
    ctx.fillStyle = op.type === 'door' ? '#8b5a2b' : '#2b6f99';
    if (outer) {
      // outside the building, next to the opening
      const out = op.dir[0] ? [0, z0 < S.nz / 2 ? -1 : 1] : [x0 < S.nx / 2 ? -1 : 1, 0];
      const d = Math.min(s * 1.1, s * 0.5 + 15 * fs);
      ctx.fillText(marks[i], cx + out[0] * d, cz + out[1] * d);
    } else if (marks[i]) {
      // inside: on the opening itself, on a small tag so it never sits on a room label
      const tw = ctx.measureText(marks[i]).width + 6 * fs, th = clamp(s * 0.55, 8, 12) * fs + 4 * fs;
      ctx.save(); ctx.fillStyle = '#ffffff'; ctx.fillRect(cx - tw / 2, cz - th / 2, tw, th); ctx.restore();
      ctx.fillText(marks[i], cx, cz + 0.5);
    }
  });

  if (opts.opening) {
    const cellsSel = opts.opening.cells;
    const [x0, z0] = cellsSel[0], [x1, z1] = cellsSel[cellsSel.length - 1];
    ctx.strokeStyle = DRAW_ACCENT;
    ctx.lineWidth = 2.5;
    ctx.strokeRect(X(x0) - 2, Y(z0) - 2, X(x1 + 1) - X(x0) + 4, Y(z1 + 1) - Y(z0) + 4);
  }

  // review comment pins (never printed on issued drawings)
  if (!opts.print && hub) {
    for (const p of hub.pins().filter((c) => (c.floor || 0) === S.floor)) drawPin(ctx, X(p.x) + s / 2, Y(p.z) + s / 2, p.n, p.status === 'Open', p.selected);
    const pp = hub.pendingPin();
    if (pp) drawPin(ctx, X(pp[0]) + s / 2, Y(pp[1]) + s / 2, '+', true, true);
  }

  if (!opts.print) {
    ctx.font = '600 12px Inter, sans-serif';
    ctx.fillStyle = '#6b6f76';
    ctx.textAlign = 'left'; ctx.textBaseline = 'top';
    ctx.fillText(`${FLOOR_NAMES[S.floor]} plan${S.storeys > 1 ? ` — floor ${S.floor + 1} of ${S.storeys}${S.floor > 0 ? ' · grey: walls of the floor below' : ''}` : ''}`, 12, 10);
  }

  if (!opts.print && S.tool2d === 'select') drawSelection(ctx, X, Y, s, planDrag && S.tool2d === 'select' ? normRect(planDrag) : null);
  if (!opts.print) drawWallEdit(ctx, X, Y, s);
  drawSectionMarker(ctx, X, Y, s, fs);
  drawDimensions(ctx, L, fs, opts.print || S.showDims !== false);
  drawNorthAndScale(ctx, w, h, L, fs, opts.scaleLabel);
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
  // Label the part of the room not taken by a staircase, if there is one.
  let [lx0, lz0, lx1, lz1] = [r.x0, r.z0, r.x1, r.z1];
  for (const st of S.floors[S.floor].stairs || []) {
    if (st.x0 < r.x0 || st.x1 > r.x1 || st.z0 < r.z0 || st.z1 > r.z1) continue;
    const spaces = [
      [st.x1 + 1, r.z0, r.x1, r.z1], [r.x0, r.z0, st.x0 - 1, r.z1],
      [r.x0, st.z1 + 1, r.x1, r.z1], [r.x0, r.z0, r.x1, st.z0 - 1],
    ].filter(([a, b, c, d]) => c >= a && d >= b);
    const best = spaces.sort((p, q) => (q[2] - q[0] + 1) * (q[3] - q[1] + 1) - (p[2] - p[0] + 1) * (p[3] - p[1] + 1))[0];
    if (best) [lx0, lz0, lx1, lz1] = best;
  }
  const cx = (X(lx0) + X(lx1 + 1)) / 2, cy = (Y(lz0) + Y(lz1 + 1)) / 2;
  const boxW = (lx1 - lx0 + 1) * s;
  const size = clamp(Math.min(boxW / Math.max(6, r.name.length * 0.62), s * 1.4), 9 * fs, 22 * fs);
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillStyle = '#1f2328';
  ctx.font = `700 ${size}px Inter, sans-serif`;
  ctx.fillText(r.name.toUpperCase(), cx, cy - size * 0.55, boxW - 6);
  ctx.font = `400 ${size * 0.72}px Inter, sans-serif`;
  ctx.fillStyle = '#4a4e55';
  const area = `${(r.shape ? shapeArea(r.shape) : wC * hC * CELL_AREA).toFixed(1)} m²`;
  const dims = r.shape ? shapeLabel(r.shape) : `${m(wC)} × ${m(hC)} m`;
  const full = `${dims}  ·  ${area}`;
  // narrow rooms get two short lines instead of one squeezed line
  if (ctx.measureText(full).width <= boxW - 6) ctx.fillText(full, cx, cy + size * 0.6);
  else {
    ctx.fillText(dims, cx, cy + size * 0.6, boxW - 6);
    ctx.fillText(area, cx, cy + size * 1.45, boxW - 6);
  }
}

// ── Dimension chains ────────────────────────────────────────
// Distances of the drawing: from the building's outer faces. For each side the
// face is scanned cell by cell; a new segment starts wherever the face steps in or
// out or a door / window starts or ends. Positions are cell boundaries (blocks).
const DIM = { t1: 34, t2: 58, mark: 84 };          // offsets outside the building (px at fs = 1)
function dimChains(cells) {
  let x0 = Infinity, x1 = -Infinity, z0 = Infinity, z1 = -Infinity;
  for (const [ck, t] of cells) {
    if (t === 'floor') continue;
    const [x, z] = ck.split(',').map(Number);
    x0 = Math.min(x0, x); x1 = Math.max(x1, x); z0 = Math.min(z0, z); z1 = Math.max(z1, z);
  }
  if (x0 === Infinity) return null;
  const b = { x0, x1, z0, z1 };
  const kindAt = (x, z) => { const t = cells.get(x + ',' + z); return !t || t === 'floor' ? null : (t === 'wall' ? 'w' : 'o'); };
  const side = (name) => {
    const horiz = name === 'top' || name === 'bottom';
    const [a0, a1] = horiz ? [x0, x1] : [z0, z1];
    const [c0, c1, step] = name === 'top' ? [z0, z1, 1] : name === 'bottom' ? [z1, z0, -1] : name === 'left' ? [x0, x1, 1] : [x1, x0, -1];
    const face = [], kind = [];
    for (let a = a0; a <= a1; a++) {
      let f = null, k = null;
      for (let c = c0; step > 0 ? c <= c1 : c >= c1; c += step) {
        const kk = horiz ? kindAt(a, c) : kindAt(c, a);
        if (kk) { f = c; k = kk; break; }
      }
      face.push(f); kind.push(k);
    }
    let breaks = [a0];
    for (let i = 1; i < face.length; i++) if (face[i] !== face[i - 1] || kind[i] !== kind[i - 1]) breaks.push(a0 + i);
    breaks.push(a1 + 1);
    // curved and diagonal walls step every block: keep only real offsets
    // (both neighbouring segments at least 0.9 m) and opening edges
    breaks = breaks.filter((p, j) => j === 0 || j === breaks.length - 1 || kind[p - a0] !== kind[p - a0 - 1]
      || (p - breaks[j - 1] >= 3 && breaks[j + 1] - p >= 3));
    // where each break meets the building (the face nearest the dimension line)
    const meet = breaks.map((p) => {
      const near = [face[p - 1 - a0], face[p - a0]].filter((v) => v != null);
      if (!near.length) return null;
      return step > 0 ? Math.min(...near) : Math.max(...near) + 1;
    });
    return { breaks, meet };
  };
  return { b, top: side('top'), bottom: side('bottom'), left: side('left'), right: side('right') };
}
const dimText = (cells) => (cells * VOXEL_M).toFixed(2);

function drawDimensions(ctx, { s, ox, oy }, fs = 1, show = true) {
  const X = (x) => ox + x * s, Y = (z) => oy + z * s;
  const ch = dimChains(planCells());
  ctx.save();
  if (ch && show) {
    const { b } = ch;
    ctx.strokeStyle = '#555'; ctx.fillStyle = '#333'; ctx.lineWidth = fs;
    const chain = (name, breaks, meet, off, big) => {
      const horiz = name === 'top' || name === 'bottom';
      const at = name === 'top' ? Y(b.z0) - off * fs : name === 'bottom' ? Y(b.z1 + 1) + off * fs
        : name === 'left' ? X(b.x0) - off * fs : X(b.x1 + 1) + off * fs;
      const P = (p) => (horiz ? X(p) : Y(p));
      const first = P(breaks[0]), last = P(breaks[breaks.length - 1]);
      if (horiz) line(ctx, first, at, last, at); else line(ctx, at, first, at, last);
      ctx.font = `${big ? 700 : 600} ${11 * fs}px Inter, sans-serif`;
      breaks.forEach((p, i) => {
        const q = P(p);
        if (horiz) tick(ctx, q, at, fs); else tick(ctx, at, q, fs);
        // extension line from the building face to just past the dimension line
        const m0 = meet ? meet[i] : null;
        if (m0 != null) {
          const face = horiz ? Y(m0) : X(m0), dir = Math.sign(at - face);
          if (horiz) line(ctx, q, face + dir * 3 * fs, q, at + dir * 5 * fs);
          else line(ctx, face + dir * 3 * fs, q, at + dir * 5 * fs, q);
        }
        if (i === breaks.length - 1) return;
        const len = breaks[i + 1] - p, mid = (P(p) + P(breaks[i + 1])) / 2, room = Math.abs(P(breaks[i + 1]) - q);
        const txt = dimText(len), tw = ctx.measureText(txt).width;
        const lift = tw + 4 * fs > room ? (i % 2 ? 13 : 1) * fs : fs;   // tight segments alternate height
        const outward = name === 'top' || name === 'left' ? -1 : 1;
        ctx.save();
        if (horiz) {
          ctx.textAlign = 'center'; ctx.textBaseline = outward < 0 ? 'bottom' : 'top';
          ctx.fillText(txt, mid, at + outward * (3 * fs + lift - fs));
        } else {
          ctx.translate(at + outward * (3 * fs + lift - fs), mid); ctx.rotate(-Math.PI / 2);
          ctx.textAlign = 'center'; ctx.textBaseline = outward < 0 ? 'bottom' : 'top';
          ctx.fillText(txt, 0, 0);
        }
        ctx.restore();
      });
    };
    for (const name of ['top', 'bottom', 'left', 'right']) {
      const c = ch[name];
      if (c.breaks.length > 2) chain(name, c.breaks, c.meet, DIM.t1, false);
    }
    // overall lengths on the top and left
    chain('top', [b.x0, b.x1 + 1], null, DIM.t2, true);
    chain('left', [b.z0, b.z1 + 1], null, DIM.t2, true);
  }
  // FRONT marker below everything on the bottom side
  const yb = ch ? Y(ch.b.z1 + 1) : oy + S.nz * s;
  ctx.font = `600 ${11 * fs}px Inter, sans-serif`;
  ctx.fillStyle = '#888';
  ctx.textAlign = 'center'; ctx.textBaseline = 'top';
  ctx.fillText('FRONT', ox + (S.nx * s) / 2, yb + (show && ch ? DIM.t1 + 16 : 10) * fs);
  ctx.restore();
}

function drawNorthAndScale(ctx, W, H, { s }, k = 1, scaleLabel = '') {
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
  if (scaleLabel) {
    ctx.font = `700 ${11 * k}px Inter, sans-serif`; ctx.textAlign = 'left'; ctx.textBaseline = 'middle';
    ctx.fillText(scaleLabel, sx + segs * metre + 10 * k, sy + 3 * k);
  }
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
  ctx.fillStyle = '#fbfaf7';
  ctx.fillRect(0, 0, w, h);
  // keep the drawing clear of the floating bars at the top and bottom of the viewport
  const bar = (sel) => { const el = document.querySelector(sel); return el && el.offsetParent ? el.offsetHeight : 0; };
  const top = bar('.drawbar') ? bar('.drawbar') + 12 : 0;
  const bottom = Math.min(h * 0.3, bar('.dock') + 8);
  const dh = Math.max(120, h - top - bottom);
  ctx.setTransform(dpr, 0, 0, dpr, 0, top * dpr);
  if (S.drawMode === 'site') { planLayout = null; drawSitePlan(ctx, w, dh); return; }
  if (S.drawMode !== 'plan') {
    planLayout = null;
    drawElevation(ctx, w, dh, S.drawMode === 'section' ? { kind: 'section', z: sectionZ() } : { kind: 'elevation', side: S.elevSide });
    return;
  }
  planLayout = drawPlan(ctx, w, dh, {
    selected: S.selectedRoom, drag: planDrag, hover: planHover,
    opening: (S.tool2d === 'door' || S.tool2d === 'window') ? S.selectedOpening : null,
  });
  planLayout = { ...planLayout, oy: planLayout.oy + top };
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
const roomAt = (x, z) => [...S.rooms].reverse().find((r) => (r.shape ? shapeContains(r.shape, x + 0.5, z + 0.5)
  : x >= r.x0 && x <= r.x1 && z >= r.z0 && z <= r.z1));
// Pointer position on the plan in blocks, snapped to half a block.
function planPointAt(ev) {
  if (!planLayout) return null;
  const r = planCanvas.getBoundingClientRect();
  const snap = (v) => Math.round(v * 2) / 2;
  return [snap((ev.clientX - r.left - planLayout.ox) / planLayout.s), snap((ev.clientY - r.top - planLayout.oy) / planLayout.s)];
}

let painting = false;
let paintedThisStroke = null;
planCanvas.addEventListener('pointerdown', (e) => {
  // a press just outside the site (within ~1.5 blocks) snaps to its edge
  let c = planCellAt(e);
  if (!c && planLayout) {
    const r = planCanvas.getBoundingClientRect();
    const fx = (e.clientX - r.left - planLayout.ox) / planLayout.s, fz = (e.clientY - r.top - planLayout.oy) / planLayout.s;
    if (fx > -1.5 && fz > -1.5 && fx < S.nx + 1.5 && fz < S.nz + 1.5) c = planCellAt(e, true);
  }
  if (!c) { S.selectedRoom = null; renderRooms(); renderPlan(); return; }
  if (S.tool2d === 'comment') { hub?.planClick(...c); return; }
  if (!editable()) return;
  if (S.tool2d === 'door' || S.tool2d === 'window') { openingClick(c); return; }
  if (S.tool2d === 'furniture') {
    const p = planPointAt(e), hit = furnAt(...p);
    if (hit) {
      S.selectedFurn = hit.id; renderFurniturePanel();
      planCanvas.setPointerCapture(e.pointerId);
      moveDrag = { kind: 'furn', id: hit.id, start: p, orig: [hit.x, hit.z], pushed: false };
    } else if (S.selectedFurn) { S.selectedFurn = null; renderFurniturePanel(); }
    else placeFurniture(...p);
    renderPlan(); return;
  }
  if (S.tool2d === 'wall') {
    planCanvas.setPointerCapture(e.pointerId);
    wallDraw = { a: c, b: c }; wallDrawHud(); renderPlan(); return;
  }
  if (S.tool2d === 'select' && !e.shiftKey && !(S.selection && inRect(S.selection, ...c))) {
    const onSel = S.wallSel && wallSelCells().some(([x, z]) => x === c[0] && z === c[1]);
    const hit = onSel ? S.wallSel : wallHit(...c);
    if (hit) {
      if (!onSel) { S.wallSel = hit; S.selection = null; renderSelectPanel(); }
      planCanvas.setPointerCapture(e.pointerId);
      wallDrag = { start: planPointAt(e), value: null };
      renderPlan(); return;
    }
    if (S.wallSel) { S.wallSel = null; renderSelectPanel(); }
  }
  if (S.tool2d === 'select' && S.selection && inRect(S.selection, ...c)) {
    planCanvas.setPointerCapture(e.pointerId);
    moveDrag = { kind: 'sel', start: c, d: [0, 0] };
    return;
  }
  if (S.tool2d === 'shape') { const p = planPointAt(e); applyShape(p[0], p[1]); return; }
  if (S.tool2d === 'roof') {
    const p = planPointAt(e), hit = roofAt(p[0], p[1]);
    if (hit) { S.selectedRoof = hit.id; renderRoofPanel(); renderPlan(); return; }
    if (S.selectedRoof) {
      S.selectedRoof = null; renderRoofPanel(); renderPlan();
      if (S.roofOpts.foot !== 'rect') return;            // a click just deselects; a drag still draws
    } else if (S.roofOpts.foot !== 'rect') { addRoof(roofFootprint(p[0], p[1])); return; }
  }
  planCanvas.setPointerCapture(e.pointerId);
  if (S.tool2d === 'stairs' && stairAt(...c)) { S.selectedStair = stairAt(...c).id; renderStairPanel(); renderPlan(); return; }
  if (S.tool2d === 'room' || S.tool2d === 'cut' || S.tool2d === 'slab' || S.tool2d === 'stairs' || S.tool2d === 'roof' || S.tool2d === 'select') {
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
let moveDrag = null;     // dragging furniture or the selection
planCanvas.addEventListener('pointermove', (e) => {
  S.hoverPt = planPointAt(e);
  if (wallDraw) {
    wallDraw.b = fixLength(wallDraw.a, snapWall(wallDraw.a, planCellAt(e, true), e.shiftKey));
    wallDrawHud(); renderPlan(); return;
  }
  if (wallDrag) { if (S.hoverPt) wallDragUpdate(S.hoverPt); renderPlan(); return; }
  if (moveDrag) {
    if (moveDrag.kind === 'furn') {
      const it = (S.floors[S.floor].furniture || []).find((x) => x.id === moveDrag.id), p = S.hoverPt;
      if (it && p) {
        if (!moveDrag.pushed) { pushHistory(); moveDrag.pushed = true; }
        it.x = snapFurn(moveDrag.orig[0] + p[0] - moveDrag.start[0]); it.z = snapFurn(moveDrag.orig[1] + p[1] - moveDrag.start[1]);
      }
    } else {
      const c = planCellAt(e, true);
      moveDrag.d = [c[0] - moveDrag.start[0], c[1] - moveDrag.start[1]];
      setHud(`Move ${m(moveDrag.d[0])} m, ${m(moveDrag.d[1])} m — release to drop`);
    }
    renderPlan();
    if (moveDrag.kind === 'sel' && (moveDrag.d[0] || moveDrag.d[1])) {
      const ctx = planCanvas.getContext('2d'), L2 = planLayout, r = S.selection;
      ctx.save(); ctx.strokeStyle = DRAW_ACCENT; ctx.setLineDash([4, 4]); ctx.lineWidth = 2;
      ctx.setTransform(Math.min(devicePixelRatio, 2), 0, 0, Math.min(devicePixelRatio, 2), 0, 0);
      ctx.strokeRect(L2.ox + (r.x0 + moveDrag.d[0]) * L2.s, L2.oy + (r.z0 + moveDrag.d[1]) * L2.s, (r.x1 - r.x0 + 1) * L2.s, (r.z1 - r.z0 + 1) * L2.s);
      ctx.restore();
    }
    return;
  }
  if (planDrag) {
    const c = planCellAt(e, true);
    planDrag.x1 = c[0]; planDrag.z1 = c[1];
    const d = normRect(planDrag);
    setHud(`${S.tool2d === 'cut' ? 'Cut' : S.tool2d === 'slab' ? 'Slab' : 'Room'} ${m(d.x1 - d.x0 + 1)} × ${m(d.z1 - d.z0 + 1)} m · ${((d.x1 - d.x0 + 1) * (d.z1 - d.z0 + 1) * CELL_AREA).toFixed(1)} m²`);
  } else {
    const c = planCellAt(e, painting);
    planHover = c;
    if (painting && c) paintCell(c);
    if (c) {
      const r = roomAt(...c);
      const op = (S.tool2d === 'door' || S.tool2d === 'window') ? findOpening(...c) : null;
      const hint = op ? ` · ${op.type} ${m(op.size.w)} × ${m(op.size.h)} m — click to edit`
        : (S.tool2d === 'door' || S.tool2d === 'window') && isWallish(...c) ? ` · click to add a ${S.tool2d}` : '';
      setHud(`${m(c[0])} m, ${m(c[1])} m${r ? ' · ' + r.name : ''}${hint}`);
    } else setHud('');
  }
  renderPlan();
});
planCanvas.addEventListener('pointerup', () => {
  if (wallDraw) {
    if (S.wallOpts.len && wallDraw.a[0] === wallDraw.b[0] && wallDraw.a[1] === wallDraw.b[1]) wallDraw.b = [wallDraw.a[0] + S.wallOpts.len - 1, wallDraw.a[1]];
    commitWallDraw(); renderSelectPanel(); renderPlan(); return;
  }
  if (wallDrag) { finishWallDrag(); renderPlan(); return; }
  if (moveDrag) {
    const md = moveDrag; moveDrag = null;
    if (md.kind === 'furn') { if (md.pushed) onModelChanged({ skip3dFit: true }); renderFurniturePanel(); }
    else if (md.d[0] || md.d[1]) transformSelection('move', { dx: md.d[0], dz: md.d[1] });
    setHud(''); renderPlan();
    return;
  }
  if (planDrag && S.tool2d === 'select') {
    const d = normRect(planDrag); planDrag = null;
    S.selection = d.x0 === d.x1 && d.z0 === d.z1 ? null : d;
    renderSelectPanel(); renderPlan(); setHud('');
    return;
  }
  if (planDrag && (S.tool2d === 'cut' || S.tool2d === 'slab' || S.tool2d === 'stairs' || S.tool2d === 'roof')) {
    const d = normRect(planDrag);
    planDrag = null;
    if (S.tool2d === 'stairs') addStairs(d);
    else if (S.tool2d === 'roof') { if (d.x1 - d.x0 >= 2 && d.z1 - d.z0 >= 2) addRoof({ kind: 'rect', ...d }); else setHud('Drag a bigger rectangle for the roof.'); }
    else areaEdit(d, S.tool2d);
    setHud('');
    return;
  }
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

// Every door/window in the typical floor, found from the wall columns.
function listOpenings() {
  const seen = new Set(), out = [];
  for (const [ck, t] of planCells()) {
    if ((t !== 'door' && t !== 'window') || seen.has(ck)) continue;
    const [x, z] = ck.split(',').map(Number);
    const op = findOpening(x, z);
    if (!op) continue;
    op.cells.forEach(([a, b]) => seen.add(a + ',' + b));
    out.push(op);
  }
  return out;
}

const storeyName = (n) => (n === 1 ? 'G' : `G+${n - 1}`);

// Door/window tool: click an opening to select it, or a wall to add one.
function openingClick([x, z]) {
  const existing = findOpening(x, z);
  if (existing) {
    selectOpening(existing);
  } else if (isWallish(x, z)) {
    pushHistory();
    const op = placeOpening(x, z, S.tool2d);
    if (op && S.newSpec[S.tool2d]) S.openingSpecs[specKey(op)] = S.newSpec[S.tool2d];
    if (op) selectOpening(findOpening(...op.cells[0]));
    onModelChanged();
  } else {
    setHud(`Click on a wall to place a ${S.tool2d}.`);
  }
  renderPlan();
}

function selectOpening(op) {
  S.selectedOpening = op;
  if (op) {
    if (S.tool2d !== op.type) setTool2d(op.type);
    S.openingSize[op.type] = { ...op.size };
  }
  renderOpeningPanel();
}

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
    const area = r.shape ? shapeArea(r.shape) : (r.x1 - r.x0 + 1) * (r.z1 - r.z0 + 1) * CELL_AREA;
    total += area;
    const li = document.createElement('li');
    li.dataset.room = r.id;
    if (r.id === S.selectedRoom) li.classList.add('selected');
    li.innerHTML = `<span class="dot" style="background:${r.color}"></span>
      <input list="roomNames" aria-label="Room name">
      <span class="area">${area.toFixed(1)} m²<small>${inr0.format(area * 10.7639)} sq ft</small></span>
      <button class="del" title="Delete room" aria-label="Delete room">×</button>`;
    const input = li.querySelector('input');
    input.value = r.name;
    input.disabled = !!S.locked;
    input.addEventListener('focus', () => { S.selectedRoom = r.id; markSelected(); renderPlan(); });
    input.addEventListener('input', () => { r.name = input.value || 'Room'; renderPlan(); save(); scheduleEstimate(); renderRoomFinish(); renderChecks(); });
    li.querySelector('.del').addEventListener('click', () => {
      if (!editable()) return;
      pushHistory();
      S.rooms = S.rooms.filter((x) => x.id !== r.id);
      if (S.selectedRoom === r.id) S.selectedRoom = null;
      renderRooms(); renderPlan(); save();
    });
    list.appendChild(li);
  }
  $('roomEmpty').hidden = S.rooms.length > 0;
  $('roomTotal').textContent = S.rooms.length ? `· ${total.toFixed(1)} m²` : '';
  renderRoomFinish();
}
function markSelected() {
  for (const li of $('roomList').children) li.classList.toggle('selected', li.dataset.room === S.selectedRoom);
  renderRoomFinish();
}

// ── Design checks (guidelines, not approval) ────────────────
// Minimums follow the National Building Code of India 2016 (Part 3) for
// residential buildings; local bye-laws can be stricter.
const NBC_MIN = {
  living: { area: 9.5, width: 2.4, label: 'habitable room' }, bedroom: { area: 9.5, width: 2.4, label: 'habitable room' },
  study: { area: 9.5, width: 2.4, label: 'habitable room' }, dining: { area: 9.5, width: 2.4, label: 'habitable room' },
  kitchen: { area: 5.0, width: 1.8, label: 'kitchen' }, bathroom: { area: 1.8, width: 1.2, label: 'bathroom' },
};
const HABITABLE = new Set(['living', 'bedroom', 'study', 'dining', 'kitchen']);

function designChecks() {
  const out = [];
  const add = (level, text, floor = null, roomId = null) => out.push({ level, text, floor, roomId });
  const keep = S.floor;
  S.floors.forEach((fl, f) => {
    S.floor = f;
    const where = S.storeys > 1 ? `${FLOOR_NAMES[f]}: ` : '';
    if (!fl.voxels.size) { add('warn', `${where}floor is empty.`, f); return; }
    const openings = listOpenings();
    const near = (r, op) => op.cells.some(([x, z]) => x >= r.x0 - 1 && x <= r.x1 + 1 && z >= r.z0 - 1 && z <= r.z1 + 1);
    for (const r of fl.rooms) {
      const type = roomTypeOf(r);
      const w = (r.x1 - r.x0 + 1) * VOXEL_M, d = (r.z1 - r.z0 + 1) * VOXEL_M, area = w * d;
      const inside = (st) => st.x0 <= r.x1 && st.x1 >= r.x0 && st.z0 <= r.z1 && st.z1 >= r.z0;
      const byStairs = (fl.stairs || []).some(inside) || (f > 0 && (S.floors[f - 1].stairs || []).some(inside));
      if (!byStairs && !openings.some((op) => op.type === 'door' && near(r, op)) && !['balcony', 'parking'].includes(type)) {
        add('warn', `${where}${r.name} has no door.`, f, r.id);
      }
      const min = NBC_MIN[type];
      if (min && (area < min.area || Math.min(w, d) < min.width)) {
        add('warn', `${where}${r.name} is ${area.toFixed(1)} m², ${m(Math.round(Math.min(w, d) / VOXEL_M))} m wide — NBC minimum for a ${min.label} is ${min.area} m² and ${min.width} m wide.`, f, r.id);
      }
      if (HABITABLE.has(type)) {
        const glass = openings.filter((op) => op.type === 'window' && near(r, op))
          .reduce((a, op) => a + op.size.w * op.size.h * CELL_AREA, 0);
        if (glass < area / 10) add('warn', `${where}${r.name} has ${glass.toFixed(1)} m² of windows; at least ${(area / 10).toFixed(1)} m² (1/10 of the floor) is needed for light and air.`, f, r.id);
      } else if (type === 'bathroom' && !openings.some((op) => op.type === 'window' && near(r, op))) {
        add('info', `${where}${r.name} has no window — plan a ventilator or exhaust duct.`, f, r.id);
      }
    }
    if (f > 0) {
      const below = planCells(S.floors[f - 1].voxels);
      let unsupported = 0;
      for (const [ck, t] of planCells(fl.voxels)) {
        if (t === 'floor') continue;
        const b = below.get(ck);
        if (!b || b === 'floor') unsupported++;
      }
      if (unsupported) add('info', `${where}${m(unsupported)} m of wall is not above a wall below — it needs a beam; check with your structural engineer.`, f);
    }
  });
  S.floor = keep;
  if (S.storeys > 1 && !S.floors.some((fl) => (fl.stairs || []).length)) add('warn', 'No staircase drawn — use the Stairs tool on the ground floor.', 0);
  if (!S.floors.some((fl) => fl.rooms.length)) add('info', 'Mark rooms on the plan to get room checks and a finish schedule.', 0);
  siteChecks(add);
  return out;
}

function renderChecks() {
  const list = designChecks();
  const warn = list.filter((c) => c.level === 'warn').length;
  $('checksCount').textContent = list.length ? `· ${warn} to fix${list.length - warn ? `, ${list.length - warn} note${list.length - warn > 1 ? 's' : ''}` : ''}` : '· all clear';
  $('checksList').innerHTML = list.length
    ? list.map((c, i) => `<li class="${c.level}" data-i="${i}">${esc(c.text)}</li>`).join('')
    : '<li class="ok">No problems found in rooms, doors, windows and stairs.</li>';
  $('checksList').onclick = (e) => {
    const li = e.target.closest('li[data-i]');
    if (!li) return;
    const c = list[+li.dataset.i];
    if (S.view !== '2d') setView('2d');
    if (S.drawMode !== 'plan') { S.drawMode = 'plan'; renderDrawingControls(); updateToolSections(); }
    if (c.floor != null && c.floor !== S.floor) setFloor(c.floor);
    if (c.roomId) { S.selectedRoom = c.roomId; renderRooms(); }
    renderPlan();
  };
}

// ── Room finishes (per room, overriding the room type's defaults) ──
let FINISHES = null;   // catalogue from GET /rates
function detectRoomType(name) {
  const n = String(name || '').toLowerCase();
  for (const [k, t] of Object.entries(FINISHES?.room_types || {})) {
    if ((t.words || []).some((w) => n.includes(w))) return k;
  }
  return 'other';
}
const roomTypeOf = (r) => r.type || detectRoomType(r.name);

function renderRoomFinish() {
  const r = S.rooms.find((x) => x.id === S.selectedRoom);
  updateToolSections();
  const box = $('roomFinish');
  if (!r || !FINISHES) { box.innerHTML = ''; return; }
  $('rfName').textContent = `· ${r.name}`;
  const typeKey = roomTypeOf(r);
  const def = FINISHES.room_types[typeKey].finish;
  const own = r.finish || {};
  const opt = (map, cur, defKey) => `<option value="">Default — ${esc(map[defKey])}</option>`
    + Object.entries(map).map(([k, l]) => `<option value="${k}" ${cur === k ? 'selected' : ''}>${esc(l)}</option>`).join('');
  const sched = S.estimate?.finish_schedule?.find((f) => f.floor === S.floor && f.name === r.name);
  box.innerHTML = `
    <label class="wide">Room type
      <select data-k="type"><option value="">Auto — ${esc(FINISHES.room_types[detectRoomType(r.name)].label)}</option>
      ${Object.entries(FINISHES.room_types).map(([k, t]) => `<option value="${k}" ${r.type === k ? 'selected' : ''}>${esc(t.label)}</option>`).join('')}</select></label>
    <label>Flooring<select data-k="floor">${opt(FINISHES.floors, own.floor, def.floor)}</select></label>
    <label>Skirting<select data-k="skirting">
      <option value="">Default — ${def.skirting ? 'yes' : 'no'}</option>
      <option value="yes" ${own.skirting === true ? 'selected' : ''}>Yes</option><option value="no" ${own.skirting === false ? 'selected' : ''}>No</option></select></label>
    <label>Wall tiles (dado)<select data-k="dado">
      <option value="">Default — ${def.dado ? def.dado + ' m' : 'none'}</option>
      ${FINISHES.dado_heights.map((h) => `<option value="${h}" ${own.dado === h ? 'selected' : ''}>${h ? h + ' m high' : 'None'}</option>`).join('')}</select></label>
    <label>Paint<select data-k="paint">${opt(FINISHES.paints, own.paint, def.paint)}</select></label>
    <label class="wide">Ceiling<select data-k="ceiling">${opt(FINISHES.ceilings, own.ceiling, def.ceiling)}</select></label>
    ${sched ? `<div class="cost">${sched.area_m2} m² carpet · ${esc(sched.flooring)}${sched.dado_m ? `, ${sched.dado_m} m wall tiles` : ''}
      · finishes ≈ <b>₹${inr0.format(sched.amount)}</b></div>` : ''}`;
  box.querySelectorAll('select').forEach((sel) => {
    sel.disabled = !!S.locked;
    sel.addEventListener('change', () => {
      if (!editable()) { renderRoomFinish(); return; }
      pushHistory();
      const k = sel.dataset.k, v = sel.value;
      if (k === 'type') {
        if (v) r.type = v; else delete r.type;
      } else {
        const f = { ...(r.finish || {}) };
        if (v === '') delete f[k];
        else f[k] = k === 'skirting' ? v === 'yes' : k === 'dado' ? Number(v) : v;
        if (Object.keys(f).length) r.finish = f; else delete r.finish;
      }
      save(); scheduleEstimate(); renderRoomFinish();
    });
  });
}



// ============================================================
// ESTIMATE (detailed, from estimator.py)
// ============================================================
let estimateTimer = null;
let estimateSeq = 0;
let DEFAULT_RATES = {};
let RATE_UNITS = {};   // key → [{unit, factor}]
let PRESETS = {};
function scheduleEstimate() {
  clearTimeout(estimateTimer);
  estimateTimer = setTimeout(refreshEstimate, 300);
}

const voxelList = (vox = S.voxels) => [...vox].map(([k, t]) => [...parse(k), t]);
// What the estimator needs to know about a room.
const roomPayload = (r) => ({
  name: r.name, x0: r.x0, z0: r.z0, x1: r.x1, z1: r.z1, ...(r.shape ? { shape: r.shape } : {}),
  ...(r.type ? { type: r.type } : {}), ...(r.finish ? { finish: r.finish } : {}),
});

async function refreshEstimate() {
  const seq = ++estimateSeq;
  if (S.floors.some((fl) => !fl.voxels.size)) {
    S.estimate = null; renderEstimate();
    $('estimateError').hidden = false;
    $('estimateError').textContent = 'A floor is empty — add walls to every floor, or reduce the number of floors.';
    return null;
  }
  const body = {
    floors: S.floors.map((fl) => ({
      voxels: voxelList(fl.voxels), rooms: fl.rooms.map(roomPayload),
      stairs: (fl.stairs || []).map(({ x0, z0, x1, z1 }) => ({ x0, z0, x1, z1 })),
      roofs: (fl.roofs || []).map(({ form, shape, rise, cover, axis }) => ({ form, shape, rise, cover, axis })),
    })),
    opening_specs: S.openingSpecs, rates: S.rates,
    options: { internal_wall: S.internalWall, edge: S.edge },
  };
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
  if (S.view === 'hub') hub?.render();
  return S.estimate;
}

function renderCounts() {
  const c = counts();
  $('counts').innerHTML = TYPES.map((t) =>
    `<div class="count"><b>${c[t]}</b><span><i style="background:${TYPE_INFO[t].color}"></i>${TYPE_INFO[t].label}</span></div>`).join('');
}

const unitFmt = (n, unit) => `${qty.format(n)} ${unit}`;


function renderEstimate() {
  const e = S.estimate;
  if (!e) {
    $('grandTotal').textContent = '—';
    for (const id of ['billBody', 'sectionBody', 'totalBars', 'optimizer', 'benchmark', 'assumptions', 'scheduleTable', 'stageBody']) $(id).innerHTML = '';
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

  // each head gets a bar for its share, scaled to the largest head
  const maxSec = Math.max(1, ...e.sections.map((x) => x.amount));
  $('sectionBody').innerHTML = e.sections.map((sec) =>
    `<tr class="sec"><td><span class="sec-name">${esc(sec.name)}</span>`
    + `<span class="sec-bar" aria-hidden="true"><i style="width:${(sec.amount / maxSec * 100).toFixed(1)}%"></i></span></td>`
    + `<td class="num">₹${inr0.format(sec.amount)}<small>${s.total ? Math.round(sec.amount / s.total * 100) : 0}%</small></td></tr>`).join('')
    + `<tr class="sum"><td>Contractor overhead &amp; profit ${s.contractor_percent}%</td><td class="num">₹${inr0.format(s.contractor)}</td></tr>`
    + `<tr class="sum"><td>Contingency ${s.contingency_percent}%</td><td class="num">₹${inr0.format(s.contingency)}</td></tr>`
    + `<tr class="grand"><td>Total</td><td class="num">₹${inr0.format(s.total)}</td></tr>`;

  // the cost card's mini chart: one bar per cost head, taller and darker = more money
  $('totalBars').innerHTML = e.sections.map((sec) => {
    const r = sec.amount / maxSec;
    return `<i title="${esc(sec.name)}" style="height:${Math.max(10, r * 100).toFixed(0)}%;opacity:${(0.28 + 0.72 * r).toFixed(2)}"></i>`;
  }).join('');

  $('billBody').innerHTML = e.materials.map((it) =>
    `<tr><td>${esc(it.name)}</td><td class="num">${unitFmt(it.quantity, esc(it.unit))}</td><td class="num">₹${inr0.format(it.amount)}</td></tr>`).join('');

  $('assumptions').innerHTML = e.assumptions.map((a) => `<li>${esc(a)}</li>`).join('');

  $('stageBody').innerHTML = e.stages.map((st, i) =>
    `<tr><td>${i + 1}. ${esc(st.stage)}</td><td class="num">${st.percent}%</td><td class="num">₹${inr0.format(st.amount)}</td></tr>`).join('');

  const here = e.schedule.filter((o) => o.per_floor[S.floor] > 0);
  $('schedFloor').textContent = S.storeys > 1 ? `· ${FLOOR_NAMES[S.floor]}` : '';
  $('scheduleTable').innerHTML = here.length
    ? `<thead><tr><th>Mark · type</th><th class="num">W × H</th><th class="num">Sill</th><th class="num">Nos</th></tr></thead><tbody>`
      + here.map((o) => `<tr><td><b>${o.mark}</b> · ${esc(o.spec_label)}</td>
        <td class="num">${o.width_m} × ${o.height_m}</td><td class="num">${o.type === 'door' ? '—' : o.sill_m}</td>
        <td class="num">${o.per_floor[S.floor]}</td></tr>`).join('') + '</tbody>'
    : '<tbody><tr><td class="muted">No doors or windows on this floor.</td></tr></tbody>';

  const fsched = e.finish_schedule || [];
  $('finishBody').innerHTML = fsched.length
    ? S.floors.map((_, f) => {
      const rows = fsched.filter((x) => x.floor === f);
      if (!rows.length) return '';
      return (S.storeys > 1 ? `<tr class="floor-head"><td colspan="2">${FLOOR_NAMES[f]}</td></tr>` : '')
        + rows.map((x) => `<tr><td>${esc(x.name)}<div class="muted small">${esc(x.flooring)}${x.dado_m ? ` · ${x.dado_m} m tiles` : ''} · ${esc(x.paint)}${x.ceiling !== 'Plaster & paint' ? ' · ' + esc(x.ceiling) : ''}</div></td>
          <td class="num">₹${inr0.format(x.amount)}</td></tr>`).join('');
    }).join('')
    : '<tr><td class="muted">Mark rooms on the 2D plan to get a finish schedule.</td></tr>';
  renderRoomFinish();
  renderPlan();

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
// How many base units one `unit` holds (e.g. sand: 1 brass = 2.83 m³).
const unitFactor = (k, unit) => (RATE_UNITS[k] || []).find((u) => u.unit === unit)?.factor ?? 1;
// Current override as {rate, unit}, or null; older saves stored plain numbers.
function rateOverride(k) {
  const v = S.rates[k];
  if (v == null) return null;
  return typeof v === 'number' ? { rate: v, unit: DEFAULT_RATES[k].unit } : v;
}
const roundRate = (v) => Math.round(v * 100) / 100;

function setRate(k, rate, unit) {
  const d = DEFAULT_RATES[k];
  const same = unit === d.unit && Math.abs(rate - d.rate) < 1e-9;
  if (!(rate >= 0) || same) delete S.rates[k]; else S.rates[k] = { rate, unit };
}

function renderRates() {
  const form = $('ratesForm');
  form.innerHTML = '';
  for (const [group, title] of RATE_GROUPS) {
    const keys = Object.keys(DEFAULT_RATES).filter((k) => DEFAULT_RATES[k].group === group);
    if (!keys.length) continue;
    form.insertAdjacentHTML('beforeend', `<h4>${title}</h4>`);
    for (const k of keys) {
      const d = DEFAULT_RATES[k];
      const ov = rateOverride(k);
      let unit = ov?.unit ?? d.unit;
      const label = document.createElement('label');
      label.innerHTML = `${esc(d.label)}<small>default ₹${inr0.format(d.rate)} / ${esc(d.unit)}</small>`;
      const input = document.createElement('input');
      input.type = 'number'; input.min = '0'; input.step = 'any';
      input.value = ov ? ov.rate : d.rate;
      input.setAttribute('aria-label', `${d.label} rate`);
      input.classList.toggle('changed', k in S.rates);
      const units = RATE_UNITS[k] || [{ unit: d.unit, factor: 1 }];
      let unitEl;
      if (units.length > 1) {
        unitEl = document.createElement('select');
        unitEl.setAttribute('aria-label', `${d.label} unit`);
        unitEl.innerHTML = units.map((u) => `<option value="${esc(u.unit)}">${d.unit === '%' ? '%' : `per ${esc(u.unit)}`}</option>`).join('');
        unitEl.value = unit;
        // Switching unit converts the price so it still means the same thing.
        unitEl.addEventListener('change', () => {
          const v = parseFloat(input.value);
          const base = (v >= 0 ? v : d.rate) / unitFactor(k, unit);
          unit = unitEl.value;
          input.value = roundRate(base * unitFactor(k, unit));
          commit();
        });
      } else {
        unitEl = document.createElement('span');
        unitEl.className = 'unit-fixed';
        unitEl.textContent = d.unit === '%' ? '%' : `per ${d.unit}`;
      }
      const commit = () => {
        setRate(k, parseFloat(input.value), unit);
        input.classList.toggle('changed', k in S.rates);
        ratesChangedNote(); markPreset();
        scheduleEstimate(); save();
      };
      input.addEventListener('input', commit);
      form.append(label, input, unitEl);
    }
  }
  ratesChangedNote(); markPreset();
  form.querySelectorAll('input, select').forEach((x) => { x.disabled = !!S.locked; });
}
function ratesChangedNote() {
  const n = Object.keys(S.rates).length;
  $('ratesChanged').textContent = n ? `· ${n} changed` : '';
}

// Finish presets only touch the keys they list; "standard" resets them.
function applyPreset(name) {
  const finishKeys = new Set(Object.values(PRESETS).flatMap((p) => Object.keys(p.rates)));
  for (const k of finishKeys) delete S.rates[k];
  for (const [k, v] of Object.entries(PRESETS[name]?.rates || {})) setRate(k, v, DEFAULT_RATES[k].unit);
  renderRates(); scheduleEstimate(); save();
}
function currentPreset() {
  for (const [name, p] of Object.entries(PRESETS)) {
    const finishKeys = new Set(Object.values(PRESETS).flatMap((q) => Object.keys(q.rates)));
    const ok = [...finishKeys].every((k) => {
      const want = p.rates[k] ?? DEFAULT_RATES[k].rate;
      const ov = rateOverride(k);
      const have = ov ? ov.rate / unitFactor(k, ov.unit) : DEFAULT_RATES[k].rate;
      return Math.abs(want - have) < 0.01;
    });
    if (ok) return name;
  }
  return null;
}
function markPreset() {
  const cur = currentPreset();
  document.querySelectorAll('#presets button').forEach((b) => b.classList.toggle('active', b.dataset.preset === cur));
}

// ── Door / window size panel ────────────────────────────────
const sizeOptions = (from, to) => Array.from({ length: to - from + 1 }, (_, i) => from + i);
const fmtM = (blocks) => `${m(blocks)} m`;
function fillSelect(el, values, current, label = fmtM) {
  el.innerHTML = values.map((v) => `<option value="${v}">${label(v)}</option>`).join('');
  el.value = values.includes(current) ? current : values[values.length - 1];
}
function renderOpeningPanel() {
  const type = S.tool2d;
  const panel = $('openingPanel');
  panel.hidden = !(type === 'door' || type === 'window');
  if (panel.hidden) return;
  const sel = S.selectedOpening && S.selectedOpening.type === type ? S.selectedOpening : null;
  const size = fitSize(type, S.openingSize[type]);
  $('openingTitle').textContent = sel ? `Selected ${type} — change its size` : `New ${type} size`;
  fillSelect($('opW'), sizeOptions(2, Math.min(12, Math.max(S.nx, S.nz))), size.w);
  if (type === 'door') {
    fillSelect($('opH'), sizeOptions(6, Math.max(6, S.ny)).filter((h) => h <= S.ny), size.h);
    $('opSillWrap').hidden = true;
  } else {
    fillSelect($('opH'), sizeOptions(2, Math.min(8, S.ny - 1)), size.h);
    fillSelect($('opSill'), sizeOptions(0, Math.max(0, S.ny - size.h)), size.sill);
    $('opSillWrap').hidden = false;
  }
  const head = size.sill + size.h;
  $('openingNote').textContent = sel
    ? `${fmtM(size.w)} wide × ${fmtM(size.h)} high${type === 'window' ? `, sill ${fmtM(size.sill)}, head ${fmtM(head)}` : ''}. Sizes snap to 0.3 m.`
    : `Click a wall to place it, or click an existing ${type} to edit it. Sizes snap to 0.3 m.`;
  $('opRemove').hidden = !sel;
  const specs = (type === 'door' ? FINISHES?.doors : FINISHES?.windows) || {};
  const resolved = sel ? openingInfo(sel) : null;
  const cur = sel ? (S.openingSpecs[specKey(sel)] || '') : S.newSpec[type];
  $('opType').innerHTML = `<option value="">Automatic${resolved && !S.openingSpecs[specKey(sel)] ? ` — ${esc(resolved.spec_label)}` : ''}</option>`
    + Object.entries(specs).map(([k, l]) => `<option value="${k}">${esc(l)}</option>`).join('');
  $('opType').value = cur;
  $('opType').disabled = !!S.locked;
  $('opArchWrap').hidden = !sel;
  if (sel) $('opArch').checked = S.openingShapes[specKey(sel)] === 'arch';
}
function onOpeningTypeChange() {
  const type = S.tool2d, v = $('opType').value;
  const sel = S.selectedOpening && S.selectedOpening.type === type ? S.selectedOpening : null;
  if (!sel) { S.newSpec[type] = v; return; }
  if (!editable()) { renderOpeningPanel(); return; }
  pushHistory();
  if (v) S.openingSpecs[specKey(sel)] = v; else delete S.openingSpecs[specKey(sel)];
  save(); scheduleEstimate();
}
function onOpeningSizeChange() {
  if (!editable()) { renderOpeningPanel(); return; }
  const type = S.tool2d;
  const size = { w: +$('opW').value, h: +$('opH').value, sill: type === 'door' ? 0 : +$('opSill').value };
  S.openingSize[type] = fitSize(type, size);
  const sel = S.selectedOpening && S.selectedOpening.type === type ? S.selectedOpening : null;
  if (sel) {
    pushHistory();
    const op = resizeOpening(sel, S.openingSize[type]);
    S.selectedOpening = op ? findOpening(...op.cells[0]) : null;
    onModelChanged();
  }
  renderOpeningPanel();
}
const TOOL_GROUP = { wall: 'draw', room: 'draw', shape: 'draw', erase: 'draw', door: 'open', window: 'open', stairs: 'build', roof: 'build', slab: 'build', cut: 'build' };
const TOOL_LAST = { draw: 'wall', open: 'door', build: 'stairs' };
function setTool2d(t) {
  S.tool2d = t;
  const g = TOOL_GROUP[t];
  if (g) TOOL_LAST[g] = t;
  document.querySelectorAll('#tool2d [data-tool], .dock-sub [data-tool]').forEach((x) => x.classList.toggle('active', x.dataset.tool === t));
  document.querySelectorAll('#tool2d [data-group]').forEach((x) => x.classList.toggle('active', x.dataset.group === g));
  document.querySelectorAll('.dock-sub').forEach((x) => x.classList.toggle('show', x.dataset.sub === g));
  $('tool2dHint').textContent = TOOL2D_HINTS[t];
  if (S.selectedOpening && S.selectedOpening.type !== t) S.selectedOpening = null;
  renderOpeningPanel();
  renderStairPanel();
  renderShapePanel();
  renderRoofPanel();
  renderSelectPanel();
  renderFurniturePanel();
  renderWallToolPanel();
  updateToolSections();
  renderPlan();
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
  .replace(/[–—]/g, '-').replace(/₹/g, 'Rs. ').replace(/→/g, '->').replace(/⌀/g, 'dia. ');
const rs = (n) => `Rs. ${inr.format(n)}`;
const DISCLAIMER = 'This is an indicative estimate for early planning, prepared with Vayastu from a simplified block model and '
  + 'standard thumb rules. It is not a structural design, a sanctioned building plan or a contractor quotation. Quantities '
  + 'and rates vary with soil, structural design, specifications and local market prices. Have a registered architect and '
  + 'a structural engineer prepare the working drawings and verify all quantities before construction or purchase.';

// The logo, rasterised once for PDFs (jsPDF cannot place SVG).
let BRAND_PNG = null;
(() => {
  const img = new Image();
  img.onload = () => {
    const c = document.createElement('canvas'); c.width = c.height = 160;
    c.getContext('2d').drawImage(img, 0, 0, 160, 160);
    try { BRAND_PNG = c.toDataURL('image/png'); } catch { /* keep text only */ }
  };
  img.src = '/static/brand/vayastu-mark.svg';
})();
function pdfHeader(doc, title) {
  const W = doc.internal.pageSize.getWidth();
  doc.setFillColor(...accentRgb());
  doc.rect(0, 0, W, 3, 'F');
  if (BRAND_PNG) {
    doc.addImage(BRAND_PNG, 'PNG', W - 14 - 11, 8, 11, 11);
    doc.setFont('helvetica', 'bold'); doc.setFontSize(8); doc.setTextColor(38, 50, 63);
    doc.text('VAYASTU', W - 14 - 13, 15.5, { align: 'right', charSpace: 0.8 });
  }
  doc.setFont('helvetica', 'bold'); doc.setFontSize(16); doc.setTextColor(31, 35, 40);
  doc.text(title, 14, 16);
  doc.setFont('helvetica', 'normal'); doc.setFontSize(9); doc.setTextColor(107, 111, 118);
  const info = hub?.info();
  const tag = info ? `${info.name}${info.project_code ? ' (' + info.project_code + ')' : ''}  ·  Rev ${info.rev}${info.dirty ? '*' : ''}  ·  ${info.status}`
    : `${projectName()}  ·  local draft`;
  doc.text(t(`Vayastu  ·  ${tag}  ·  ${new Date().toLocaleDateString('en-IN', { day: 'numeric', month: 'long', year: 'numeric' })}`), 14, 22);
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

// Drawing-sheet title block: who, what, which revision, who signs.
function titleBlock(doc, x, y, w, h, sheet = null) {
  const info = hub?.info() || {};
  const dash = (v) => (v ? t(v) : '-');
  const cells = [
    ['Project', info.name || projectName()], ['Client', info.client], ['Site', [info.site_address, info.plot_no].filter(Boolean).join(', ')],
    ['Drawing', sheet?.title || `${FLOOR_NAMES[S.floor]} plan`],
    ['Drawing no.', (info.drawing_no || info.project_code) ? `${info.drawing_no || info.project_code}-${sheet?.code || FLOOR_SHORT[S.floor]}` : ''],
    ['Rev / status', info.rev ? `Rev ${info.rev}${info.dirty ? ' (unsaved)' : ''} - ${info.status}` : 'Local draft'],
    ['Architect', info.architect], ['Structural engineer', info.engineer], ['Prepared by', info.prepared_by],
    ['Checked by', info.checked_by], ['Approved by', info.approved_by],
    ['Scale / date', `${sheet?.scale || 'NTS'}  ·  ${new Date().toLocaleDateString('en-IN')}`],
  ];
  const cols = 6, cw = w / cols, ch = h / 2;
  doc.setDrawColor(120); doc.setLineWidth(0.3);
  cells.forEach(([label, value], i) => {
    const cx = x + (i % cols) * cw, cy = y + Math.floor(i / cols) * ch;
    doc.rect(cx, cy, cw, ch);
    doc.setFont('helvetica', 'normal'); doc.setFontSize(6.5); doc.setTextColor(120);
    doc.text(label.toUpperCase(), cx + 1.8, cy + 3.2);
    doc.setFont('helvetica', 'bold'); doc.setFontSize(8.5); doc.setTextColor(31, 35, 40);
    doc.text(doc.splitTextToSize(dash(value), cw - 3.6)[0] || '-', cx + 1.8, cy + 7.6);
  });
}

// ── Sheets: paper sizes and true-scale plans ────────────────
// Landscape sheet sizes (mm) and render density (px per mm; lower on big sheets to keep memory sane).
const PAPER = { a4: [297, 210, 8], a3: [420, 297, 6], a2: [594, 420, 4.5], a1: [841, 594, 3.5] };
const PDF_TEXT_MM = 0.211;          // canvas text px per paper px, so 11 px text prints at about 2.3 mm
const SHEET = { top: 31, strip: 20 };
// Where the plan image goes on a sheet, and whether the plan fits at 1:scale.
function plotArea(paper) {
  const [W, H] = PAPER[paper];
  return { W, H, w: W * 0.64, h: H - SHEET.top - 16 - SHEET.strip - 3 };
}
function plotFit(paper, scale) {
  const a = plotArea(paper);
  if (!scale) return { ok: true, ...a };
  const mm = (VOXEL_M * 1000) / scale;                         // mm on paper per block
  const pad = 2 * (DIM.mark + 14) * PDF_TEXT_MM;              // dimension chains and section marks
  const need = [S.nx * mm + pad, S.nz * mm + pad];
  return { ok: need[0] <= a.w && need[1] <= a.h, need, ...a };
}

// One drawing sheet per floor, then elevations and the section.
function addPlanPages(doc, { first = false, paper = 'a4', scale = null } = {}) {
  const keep = S.floor;
  S.floors.forEach((_, f) => {
    S.floor = f;
    addPlanPage(doc, { first: first && f === 0, paper, scale });
  });
  S.floor = keep;
  if (S.site) addSitePage(doc, paper);
  addElevationPages(doc, paper);
}
function addSitePage(doc, paper = 'a4') {
  doc.addPage(paper, 'landscape');
  const W = doc.internal.pageSize.getWidth(), H = doc.internal.pageSize.getHeight();
  const top = pdfHeader(doc, 'Site plan');
  const strip = SHEET.strip, pxPerMm = Math.min(7, PAPER[paper][2]);
  const wmm = W - 28, hmm = H - top - 16 - strip - 3;
  const c = document.createElement('canvas');
  c.width = Math.round(wmm * pxPerMm); c.height = Math.round(hmm * pxPerMm);
  drawSitePlan(c.getContext('2d'), c.width, c.height, { print: true, fs: pxPerMm * PDF_TEXT_MM * 1.1 });
  doc.addImage(c.toDataURL('image/png'), 'PNG', 14, top, wmm, hmm);
  doc.setDrawColor(227, 224, 218); doc.rect(14, top, wmm, hmm);
  titleBlock(doc, 14, H - 12 - strip, W - 28, strip, { title: 'Site plan', code: 'ST', scale: 'NTS' });
}

function addElevationPages(doc, paper = 'a4') {
  const pxPerMm = Math.min(7, PAPER[paper][2]);
  const render = (view, wmm, hmm) => {
    const c = document.createElement('canvas');
    c.width = Math.round(wmm * pxPerMm); c.height = Math.round(hmm * pxPerMm);
    drawElevation(c.getContext('2d'), c.width, c.height, view, { print: true, fs: pxPerMm * PDF_TEXT_MM * 1.1 });
    return c.toDataURL('image/png');
  };
  const strip = 20;
  // Sheet 1: four elevations
  doc.addPage(paper, 'landscape');
  let W = doc.internal.pageSize.getWidth(), H = doc.internal.pageSize.getHeight();
  let top = pdfHeader(doc, 'Elevations');
  const gw = (W - 28 - 6) / 2, gh = (H - top - 16 - strip - 3 - 6) / 2;
  ['front', 'back', 'left', 'right'].forEach((side, i) => {
    const x = 14 + (i % 2) * (gw + 6), y = top + Math.floor(i / 2) * (gh + 6);
    doc.addImage(render({ kind: 'elevation', side }, gw, gh), 'PNG', x, y, gw, gh);
    doc.setDrawColor(227, 224, 218); doc.rect(x, y, gw, gh);
  });
  titleBlock(doc, 14, H - 12 - strip, W - 28, strip, { title: 'Elevations', code: 'EL' });
  // Sheet 2: section A–A
  doc.addPage(paper, 'landscape');
  W = doc.internal.pageSize.getWidth(); H = doc.internal.pageSize.getHeight();
  top = pdfHeader(doc, 'Section A-A');
  const sw = W - 28, sh = H - top - 16 - strip - 3;
  doc.addImage(render({ kind: 'section', z: sectionZ() }, sw, sh), 'PNG', 14, top, sw, sh);
  doc.setDrawColor(227, 224, 218); doc.rect(14, top, sw, sh);
  doc.setFont('helvetica', 'normal'); doc.setFontSize(8); doc.setTextColor(110);
  doc.text(t(`Section line A-A is marked on the floor plans (${m(sectionZ())} m from the back). Levels: +-0.00 = top of the ground floor slab.`), 16, top + sh - 3);
  doc.setTextColor(31, 35, 40);
  titleBlock(doc, 14, H - 12 - strip, W - 28, strip, { title: 'Section A-A', code: 'SC' });
}

function addPlanPage(doc, { first = false, paper = 'a4', scale = null } = {}) {
  if (!first) doc.addPage(paper, 'landscape');
  const W = doc.internal.pageSize.getWidth(), H = doc.internal.pageSize.getHeight();
  const top = pdfHeader(doc, `${FLOOR_NAMES[S.floor]} Plan${S.storeys > 1 ? ` (${storeyName(S.storeys)})` : ''}`);

  const strip = SHEET.strip;                           // title block height (mm)
  const area = plotArea(paper);
  const imgWmm = area.w, imgHmm = area.h;
  const fit = plotFit(paper, scale);
  const trueScale = scale && fit.ok;
  const scaleLabel = trueScale ? `1:${scale} @ ${paper.toUpperCase()}` : 'NTS';
  titleBlock(doc, 14, H - 12 - strip, W - 28, strip, { scale: scaleLabel });
  const pxPerMm = PAPER[paper][2];
  const c = document.createElement('canvas');
  c.width = Math.round(imgWmm * pxPerMm); c.height = Math.round(imgHmm * pxPerMm);
  // true scale: one block is exactly (300 mm / scale) on paper, because the image is placed at imgWmm
  drawPlan(c.getContext('2d'), c.width, c.height, {
    print: true, fs: pxPerMm * PDF_TEXT_MM,
    fixedS: trueScale ? ((VOXEL_M * 1000) / scale) * pxPerMm : null,
    scaleLabel: trueScale ? `SCALE 1:${scale}` : '',
  });
  doc.addImage(c.toDataURL('image/png'), 'PNG', 14, top, imgWmm, imgHmm);
  doc.setDrawColor(227, 224, 218);
  doc.rect(14, top, imgWmm, imgHmm);

  const left = 14 + imgWmm + 8;
  const rooms = S.rooms.map((r, i) => {
    const w = r.x1 - r.x0 + 1, h = r.z1 - r.z0 + 1;
    const a = r.shape ? shapeArea(r.shape) : w * h * CELL_AREA;
    return [i + 1, t(r.name), r.shape ? t(shapeLabel(r.shape)) : `${m(w)} x ${m(h)}`, a.toFixed(2), (a * 10.7639).toFixed(0)];
  });
  const total = S.rooms.reduce((a, r) => a + (r.shape ? shapeArea(r.shape) : (r.x1 - r.x0 + 1) * (r.z1 - r.z0 + 1) * CELL_AREA), 0);
  const sched = (S.estimate?.schedule || []).filter((o) => o.per_floor[S.floor] > 0);
  // Keep both tables on this sheet: smaller type when a floor has many rows.
  const rows = rooms.length + sched.length;
  const fsz = rows > 16 ? 6.5 : rows > 11 ? 7.5 : 8.5, pad = rows > 11 ? 1.1 : 1.5;
  const keepOnSheet = { margin: { left, right: 14, bottom: 12 + strip + 10 }, pageBreak: 'avoid', rowPageBreak: 'avoid' };
  doc.setFont('helvetica', 'bold'); doc.setFontSize(11);
  doc.text('Room schedule', left, top + 4);
  doc.autoTable({
    ...keepOnSheet, startY: top + 7,
    head: [['#', 'Room', 'Size (m)', 'm2', 'sq ft']],
    body: rooms.length ? rooms : [['', 'No rooms marked', '', '', '']],
    foot: rooms.length ? [['', 'Total', '', total.toFixed(2), (total * 10.7639).toFixed(0)]] : undefined,
    theme: 'grid', styles: { fontSize: fsz, cellPadding: pad },
    headStyles: { fillColor: [31, 35, 40] }, footStyles: { fillColor: [244, 242, 238], textColor: 20 },
    columnStyles: { 0: { cellWidth: 6 }, 2: { cellWidth: 17 }, 3: { halign: 'right', cellWidth: 12 }, 4: { halign: 'right', cellWidth: 11 } },
  });

  let y = doc.lastAutoTable.finalY + 6;
  if (sched.length) {
    doc.setFont('helvetica', 'bold'); doc.setFontSize(11);
    doc.text('Door & window schedule', left, y);
    doc.autoTable({
      ...keepOnSheet, startY: y + 3,
      head: [['Mark', 'Type', 'W x H (m)', 'Sill', 'Nos']],
      body: sched.map((o) => [o.mark, t(o.spec_label), `${o.width_m} x ${o.height_m}`, o.type === 'door' ? '-' : o.sill_m, o.per_floor[S.floor]]),
      theme: 'grid', styles: { fontSize: fsz, cellPadding: pad }, headStyles: { fillColor: [31, 35, 40] },
      columnStyles: { 0: { cellWidth: 11 }, 2: { cellWidth: 15 }, 3: { halign: 'right', cellWidth: 9 }, 4: { halign: 'right', cellWidth: 9 } },
    });
  }

  // Colour key: below the tables, but never over the title block.
  y = Math.min(doc.lastAutoTable.finalY + 6, H - 12 - strip - 4);
  const key = [['Wall', [43, 43, 43]], ['Window', [127, 196, 232]], ['Door', [243, 227, 207]], ['Floor', [239, 233, 223]]];
  doc.setFont('helvetica', 'normal'); doc.setFontSize(8.5);
  doc.setFillColor(255, 255, 255);
  doc.rect(left - 1, y - 5, W - 14 - left + 1, 7, 'F');
  key.forEach(([label, col], i) => {
    const xx = left + i * 20;
    doc.setFillColor(...col); doc.setDrawColor(120);
    doc.rect(xx, y - 3, 4, 4, 'FD');
    doc.text(label, xx + 6, y);
  });
}

async function exportPlanPdf({ paper = 'a4', scale = null } = {}) {
  const jsPDF = pdfLib(); if (!jsPDF) return;
  clearTimeout(estimateTimer);
  await refreshEstimate();
  const doc = new jsPDF({ unit: 'mm', format: paper, orientation: 'landscape' });
  addPlanPages(doc, { first: true, paper, scale });
  pdfFooters(doc);
  doc.save(`${slug()}-drawings-${scale ? '1-' + scale : 'nts'}-${paper}.pdf`);
}

// ── DXF export: plans for AutoCAD, SketchUp, Revit, LibreCAD ──
// AutoCAD R12 ASCII (the most widely readable DXF), drawn in millimetres at 1:1.
// Floors sit side by side. Layers follow the usual A- names so they map onto office standards.
const DXF_LAYERS = [
  ['A-WALL', 7], ['A-GLAZ', 4], ['A-DOOR', 30], ['A-AREA', 8], ['A-AREA-IDEN', 3],
  ['A-STRS', 6], ['A-ROOF', 9], ['A-FURN', 8], ['A-ANNO-DIMS', 1], ['A-ANNO-TEXT', 7],
  ['C-PROP', 2], ['C-SETB', 1],
];
// Outline of a room / roof shape as points (in blocks), matching shapePath().
function shapeOutline(sh) {
  if (sh.kind === 'rect') { const [x0, z0, x1, z1] = shapeBounds(sh); return [[x0, z0], [x1 + 1, z0], [x1 + 1, z1 + 1], [x0, z1 + 1]]; }
  const rot = ((sh.rot || 0) * Math.PI) / 180, pts = [];
  if (sh.kind === 'ellipse') { for (let i = 0; i < 64; i++) { const a = (2 * Math.PI * i) / 64; pts.push([sh.cx + Math.cos(a) * sh.rx, sh.cz + Math.sin(a) * sh.rz]); } return pts; }
  if (sh.kind === 'semicircle') { for (let i = 0; i <= 32; i++) { const a = rot - Math.PI / 2 + (Math.PI * i) / 32; pts.push([sh.cx + Math.cos(a) * sh.r, sh.cz + Math.sin(a) * sh.r]); } return pts; }
  for (let i = 0; i < sh.sides; i++) { const a = rot + (2 * Math.PI * i) / sh.sides; pts.push([sh.cx + Math.cos(a) * sh.r, sh.cz + Math.sin(a) * sh.r]); }
  return pts;
}

function buildDxf() {
  const MM = VOXEL_M * 1000;                          // mm per block
  const ents = [];
  const ext = [Infinity, Infinity, -Infinity, -Infinity];
  const f1 = (v) => String(Math.round(v * 10) / 10);
  const seen = (x, y) => { ext[0] = Math.min(ext[0], x); ext[1] = Math.min(ext[1], y); ext[2] = Math.max(ext[2], x); ext[3] = Math.max(ext[3], y); };
  const put = (...p) => { for (const v of p) ents.push(v); };
  const LINE = (ly, x1, y1, x2, y2) => { seen(x1, y1); seen(x2, y2); put(0, 'LINE', 8, ly, 10, f1(x1), 20, f1(y1), 30, 0, 11, f1(x2), 21, f1(y2), 31, 0); };
  const ARC = (ly, cx, cy, r, a0, a1) => { seen(cx - r, cy - r); seen(cx + r, cy + r); put(0, 'ARC', 8, ly, 10, f1(cx), 20, f1(cy), 30, 0, 40, f1(r), 50, f1(a0), 51, f1(a1)); };
  const TEXT = (ly, x, y, h, text, rot = 0) => {
    seen(x, y);
    put(0, 'TEXT', 8, ly, 10, f1(x), 20, f1(y), 30, 0, 40, f1(h), 1, t(text).replace(/[^\x20-\x7e]/g, ''), 50, f1(rot), 72, 1, 73, 2, 11, f1(x), 21, f1(y), 31, 0);
  };
  const PLINE = (ly, pts) => {
    put(0, 'POLYLINE', 8, ly, 66, 1, 70, 1, 10, 0, 20, 0, 30, 0);
    for (const [x, y] of pts) { seen(x, y); put(0, 'VERTEX', 8, ly, 10, f1(x), 20, f1(y), 30, 0); }
    put(0, 'SEQEND', 8, ly);
  };

  const keep = S.floor;
  let offX = 0;
  S.floors.forEach((fl, f) => {
    S.floor = f;
    const cells = planCells();
    const PX = (x) => offX + x * MM, PY = (z) => (S.nz - z) * MM;    // DXF y points up
    const L = (ly, x1, z1, x2, z2) => LINE(ly, PX(x1), PY(z1), PX(x2), PY(z2));

    // walls: the outline of the wall cells, merged into long lines (openings leave jambs)
    const isWall = (x, z) => cells.get(x + ',' + z) === 'wall';
    const hE = new Map(), vE = new Map();
    const addE = (m, k, v) => { if (!m.has(k)) m.set(k, []); m.get(k).push(v); };
    for (const [ck, ty] of cells) {
      if (ty !== 'wall') continue;
      const [x, z] = ck.split(',').map(Number);
      if (!isWall(x, z - 1)) addE(hE, z, x);
      if (!isWall(x, z + 1)) addE(hE, z + 1, x);
      if (!isWall(x - 1, z)) addE(vE, x, z);
      if (!isWall(x + 1, z)) addE(vE, x + 1, z);
    }
    const runs = (list) => {
      const v = [...new Set(list)].sort((a, b) => a - b), out = [];
      let a = v[0], b = v[0] + 1;
      for (const u of v.slice(1)) { if (u === b) b++; else { out.push([a, b]); a = u; b = u + 1; } }
      out.push([a, b]);
      return out;
    };
    for (const [z, xs] of hE) for (const [a, b] of runs(xs)) L('A-WALL', a, z, b, z);
    for (const [x, zs] of vE) for (const [a, b] of runs(zs)) L('A-WALL', x, a, x, b);

    // doors (leaf and swing) and windows (frame faces and glass line), with their marks
    for (const op of listOpenings()) {
      const [x0, z0] = op.cells[0], [x1, z1] = op.cells[op.cells.length - 1];
      const horiz = op.dir[0] !== 0, n = op.cells.length, r = n * MM;
      const mark = openingInfo(op)?.mark;
      if (op.type === 'window') {
        if (horiz) { L('A-GLAZ', x0, z0, x1 + 1, z0); L('A-GLAZ', x0, z0 + 1, x1 + 1, z0 + 1); L('A-GLAZ', x0, z0 + 0.5, x1 + 1, z0 + 0.5); }
        else { L('A-GLAZ', x0, z0, x0, z1 + 1); L('A-GLAZ', x0 + 1, z0, x0 + 1, z1 + 1); L('A-GLAZ', x0 + 0.5, z0, x0 + 0.5, z1 + 1); }
      } else if (horiz) {
        const inward = z0 >= S.nz / 2 ? -1 : 1;                       // same swing as the plan
        const hz = inward < 0 ? z0 : z0 + 1;
        LINE('A-DOOR', PX(x0), PY(hz), PX(x0), PY(hz + inward * n));
        if (inward < 0) ARC('A-DOOR', PX(x0), PY(hz), r, 0, 90); else ARC('A-DOOR', PX(x0), PY(hz), r, 270, 360);
      } else {
        const inward = x0 >= S.nx / 2 ? -1 : 1;
        const hx = inward < 0 ? x0 : x0 + 1;
        LINE('A-DOOR', PX(hx), PY(z0), PX(hx + inward * n), PY(z0));
        if (inward > 0) ARC('A-DOOR', PX(hx), PY(z0), r, 270, 360); else ARC('A-DOOR', PX(hx), PY(z0), r, 180, 270);
      }
      if (mark) {
        const cx = (x0 + x1 + 1) / 2, cz = (z0 + z1 + 1) / 2;
        const outer = op.cells.some(([x, z]) => x === 0 || z === 0 || x === S.nx - 1 || z === S.nz - 1);
        const out = !outer ? [0, 0] : horiz ? [0, z0 < S.nz / 2 ? -1.6 : 1.6] : [x0 < S.nx / 2 ? -1.6 : 1.6, 0];
        TEXT(op.type === 'door' ? 'A-DOOR' : 'A-GLAZ', PX(cx + out[0]), PY(cz + out[1]), 180, mark);
      }
    }

    // rooms: outline, name and area
    for (const r of fl.rooms || []) {
      const pts = r.shape ? shapeOutline(r.shape) : [[r.x0, r.z0], [r.x1 + 1, r.z0], [r.x1 + 1, r.z1 + 1], [r.x0, r.z1 + 1]];
      PLINE('A-AREA', pts.map(([x, z]) => [PX(x), PY(z)]));
      const cx = r.shape?.cx ?? (r.x0 + r.x1 + 1) / 2, cz = r.shape?.cz ?? (r.z0 + r.z1 + 1) / 2;
      const area = r.shape ? shapeArea(r.shape) : (r.x1 - r.x0 + 1) * (r.z1 - r.z0 + 1) * CELL_AREA;
      TEXT('A-AREA-IDEN', PX(cx), PY(cz) + 160, 250, String(r.name || 'Room').toUpperCase());
      TEXT('A-AREA-IDEN', PX(cx), PY(cz) - 220, 170, `${area.toFixed(1)} m2`);
    }

    // stairs: the same lines as on the plan, for every stair type
    for (const st of fl.stairs || []) {
      const dr = stairDrawing(st);
      if (dr.type !== 'spiral') PLINE('A-STRS', [[st.x0, st.z0], [st.x1 + 1, st.z0], [st.x1 + 1, st.z1 + 1], [st.x0, st.z1 + 1]].map(([x, z]) => [PX(x), PY(z)]));
      for (const [a1, b1, c1, e1] of dr.lines) L('A-STRS', a1, b1, c1, e1);
      for (const [cx, cz, r] of dr.circles) { seen(PX(cx) - r * MM, PY(cz) - r * MM); put(0, 'CIRCLE', 8, 'A-STRS', 10, f1(PX(cx)), 20, f1(PY(cz)), 30, 0, 40, f1(r * MM)); }
      for (let i = 1; i < dr.walk.length; i++) L('A-STRS', ...dr.walk[i - 1], ...dr.walk[i]);
      TEXT('A-STRS', PX(dr.up[0]), PY(dr.up[1]), 150, 'UP');
    }

    // furniture and fixtures: their plan symbols
    for (const it of fl.furniture || []) {
      const F = furnFrame(it), P2 = (lx, ly) => { const [u, v] = F(lx, ly); return [PX(u), PY(v)]; };
      for (const pr of furnSymbol(it.kind)) {
        if (pr.t === 'rect') PLINE('A-FURN', [[pr.x, pr.y], [pr.x + pr.w, pr.y], [pr.x + pr.w, pr.y + pr.h], [pr.x, pr.y + pr.h]].map(([a1, b1]) => P2(a1, b1)));
        else if (pr.t === 'line') { const [a1, b1] = P2(pr.x1, pr.y1), [c1, e1] = P2(pr.x2, pr.y2); LINE('A-FURN', a1, b1, c1, e1); }
        else {
          const rx = pr.t === 'circle' ? pr.r : pr.rx, ry = pr.t === 'circle' ? pr.r : pr.ry;
          PLINE('A-FURN', Array.from({ length: 24 }, (_, i) => P2(pr.x + Math.cos((i / 24) * Math.PI * 2) * rx, pr.y + Math.sin((i / 24) * Math.PI * 2) * ry)));
        }
      }
    }

    // the plot boundary and setback line, with the ground floor
    if (f === 0 && S.site) {
      const st = S.site, bx = (mx) => (mx - st.ox) / VOXEL_M, bz = (mz) => (mz - st.oz) / VOXEL_M;
      const rect = (x0, z0, x1, z1) => [[x0, z0], [x1, z0], [x1, z1], [x0, z1]].map(([x, z]) => [PX(x), PY(z)]);
      PLINE('C-PROP', rect(bx(0), bz(0), bx(st.w), bz(st.d)));
      PLINE('C-SETB', rect(bx(st.left || 0), bz(st.rear || 0), bx(st.w - (st.right || 0)), bz(st.d - (st.front || 0))));
      TEXT('C-PROP', PX(bx(st.w / 2)), PY(bz(st.d)) - 600, 250, `PLOT ${st.w.toFixed(2)} x ${st.d.toFixed(2)} m - ROAD (FRONT)`);
    }

    // roof forms on this floor: their outline
    for (const rf of fl.roofs || []) PLINE('A-ROOF', shapeOutline(rf.shape).map(([x, z]) => [PX(x), PY(z)]));

    // dimension chains, the same as on the plan (lines, ticks and text in mm)
    const ch = dimChains(cells);
    if (ch) {
      const { b } = ch, T1 = 700, T2 = 1300, tk = 120;
      const chain = (name, breaks, meet, off) => {
        const horiz = name === 'top' || name === 'bottom';
        const at = name === 'top' ? PY(b.z0) + off : name === 'bottom' ? PY(b.z1 + 1) - off
          : name === 'left' ? PX(b.x0) - off : PX(b.x1 + 1) + off;
        const P = (p) => (horiz ? PX(p) : PY(p));
        const a0 = P(breaks[0]), a1 = P(breaks[breaks.length - 1]);
        if (horiz) LINE('A-ANNO-DIMS', a0, at, a1, at); else LINE('A-ANNO-DIMS', at, a0, at, a1);
        breaks.forEach((p, i) => {
          const q = P(p);
          if (horiz) LINE('A-ANNO-DIMS', q - tk, at - tk, q + tk, at + tk); else LINE('A-ANNO-DIMS', at - tk, q - tk, at + tk, q + tk);
          const m0 = meet ? meet[i] : null;
          if (m0 != null) {
            const face = horiz ? PY(m0) : PX(m0), dir = Math.sign(at - face);
            if (horiz) LINE('A-ANNO-DIMS', q, face + dir * 100, q, at + dir * 150);
            else LINE('A-ANNO-DIMS', face + dir * 100, q, at + dir * 150, q);
          }
          if (i === breaks.length - 1) return;
          const mid = (q + P(breaks[i + 1])) / 2, txt = dimText(breaks[i + 1] - p);
          const outward = name === 'top' || name === 'right' ? 1 : -1;
          if (horiz) TEXT('A-ANNO-DIMS', mid, at + outward * 180, 180, txt);
          else TEXT('A-ANNO-DIMS', at + outward * 180, mid, 180, txt, 90);
        });
      };
      for (const name of ['top', 'bottom', 'left', 'right']) if (ch[name].breaks.length > 2) chain(name, ch[name].breaks, ch[name].meet, T1);
      chain('top', [b.x0, b.x1 + 1], null, T2);
      chain('left', [b.z0, b.z1 + 1], null, T2);
    }
    const plotBelow = f === 0 && S.site ? Math.max(0, S.site.d - S.site.oz - S.nz * VOXEL_M) * 1000 : 0;
    TEXT('A-ANNO-TEXT', PX(S.nx / 2), PY(S.nz) - 2200 - plotBelow, 400, `${FLOOR_NAMES[f]} plan`.toUpperCase());
    offX += S.nx * MM + 8000 + (f === 0 && S.site ? Math.max(0, S.site.w - S.site.ox - S.nx * VOXEL_M) * 1000 : 0);
  });
  S.floor = keep;

  const out = [];
  const add = (...p) => { for (const v of p) out.push(v); };
  const [x0, y0, x1, y1] = ext.map((v) => (Number.isFinite(v) ? v : 0));
  add(0, 'SECTION', 2, 'HEADER', 9, '$ACADVER', 1, 'AC1009', 9, '$INSUNITS', 70, 4,
    9, '$EXTMIN', 10, f1(x0), 20, f1(y0), 30, 0, 9, '$EXTMAX', 10, f1(x1), 20, f1(y1), 30, 0, 0, 'ENDSEC');
  add(0, 'SECTION', 2, 'TABLES');
  add(0, 'TABLE', 2, 'LTYPE', 70, 1, 0, 'LTYPE', 2, 'CONTINUOUS', 70, 0, 3, 'Solid line', 72, 65, 73, 0, 40, '0.0', 0, 'ENDTAB');
  add(0, 'TABLE', 2, 'LAYER', 70, DXF_LAYERS.length);
  for (const [name, color] of DXF_LAYERS) add(0, 'LAYER', 2, name, 70, 0, 62, color, 6, 'CONTINUOUS');
  add(0, 'ENDTAB');
  add(0, 'TABLE', 2, 'STYLE', 70, 1, 0, 'STYLE', 2, 'STANDARD', 70, 0, 40, '0.0', 41, '1.0', 50, '0.0', 71, 0, 42, '2.5', 3, 'txt', 4, '', 0, 'ENDTAB');
  add(0, 'ENDSEC');
  add(0, 'SECTION', 2, 'ENTITIES', ...ents, 0, 'ENDSEC', 0, 'EOF');
  return out.map(String).join('\r\n') + '\r\n';
}

function exportDxf() {
  const blob = new Blob([buildDxf()], { type: 'application/dxf' });
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = `${slug()}-plans.dxf`;
  document.body.append(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 2000);
}

// ── Projects page: card preview and figures ────────────────
function projectThumb() {
  const c = renderer.domElement;
  if (S.view !== '3d' || !c.width || !c.height) return null;
  renderer.render(scene, camera);                     // read back in the same task as the draw
  const t = document.createElement('canvas'); t.width = 360; t.height = 225;
  const k = Math.max(t.width / c.width, t.height / c.height);
  t.getContext('2d').drawImage(c, (t.width - c.width * k) / 2, (t.height - c.height * k) / 2, c.width * k, c.height * k);
  return t.toDataURL('image/jpeg', 0.72);
}
function projectStats() {
  let cells = 0;
  for (const fl of S.floors) for (const k of fl.voxels.keys()) if (k.split(',')[1] === '0') cells++;
  return { area: cells * CELL_AREA, floors: S.storeys, total: S.estimate ? `₹${inr0.format(S.estimate.summary.total)}` : '' };
}

// ── 3D model export (GLB / OBJ / STL) ──────────────────────
// Furniture stays out: the base model goes to Blender, SketchUp, Revit or a
// slicer, where interiors are added or the shell is printed.
function modelState() {
  const fmt = document.querySelector('input[name="mdlFmt"]:checked')?.value || 'glb';
  return { format: fmt, print: fmt === 'stl', scale: Number($('mdlScale').value), holes: $('mdlHoles').checked,
    spread: fmt === 'stl' && S.storeys > 1 && $('mdlSpread').checked, roof: $('mdlRoof').checked };
}
function buildExport(o) {
  const L = storeyLevels(), keep = [S.cutLevel, S.showRoof];
  S.cutLevel = totalLevels(); S.showRoof = o.roof;       // every storey, whatever the view hides
  rebuildStairs3d(); rebuildRoofs3d();
  let storeys;
  if (o.spread) {
    // printed floor by floor: each storey keeps its own floor slab and is open on top
    storeys = S.floors.map((fl, f) => ({ name: FLOOR_NAMES[f], base: f * L, cells: [...fl.voxels].flatMap(([k, t]) => {
      const [x, y, z] = parse(k);
      const covered = f < S.storeys - 1 && S.floors[f + 1].voxels.has(key(x, 0, z));
      return y > S.ny && (covered || !o.roof) ? [] : [[x, y + f * L, z, t]];
    }) }));
  } else {
    storeys = storeyCells({ cut: totalLevels(), roof: o.roof }).map((cells, f) => ({ name: S.storeys > 1 ? FLOOR_NAMES[f] : 'House', base: f * L, cells }));
    if (o.print) storeys = [{ name: 'House', base: 0, cells: storeys.flatMap((st) => st.cells) }];
  }
  const model = buildModel(storeys, [stairGroup, roofGroup], {
    ...o, name: projectName(), centre: [S.nx / 2, S.nz / 2], spreadGap: S.nx + 6,
    unit: o.print ? (VOXEL_M * 1000) / o.scale : VOXEL_M,   // print: millimetres on the bed; else metres
  });
  [S.cutLevel, S.showRoof] = keep;
  rebuildStairs3d(); rebuildRoofs3d();
  return model;
}
function updateModelDialog() {
  const o = modelState();
  $('mdlPrint').hidden = !o.print;
  $('mdlSpreadWrap').hidden = S.storeys < 2;
  const { size, tris } = modelStats(buildExport(o));
  const u = o.print ? 'mm' : 'm', f = (v) => (o.print ? Math.round(v) : v.toFixed(1));
  $('mdlInfo').textContent = `${f(size.x)} × ${f(size.z)} × ${f(size.y)} ${u} (L × W × H), ${tris.toLocaleString()} triangles.`
    + (o.print ? (Math.max(size.x, size.z) > 250 ? ' Bigger than most print beds (about 250 mm): pick a smaller scale.' : ' Thin walls at small scales: check your printer can do them.')
      : ' In metres, Y up. Furniture is left out so you can furnish it in your own tool.');
  return o;
}
function openModelDialog() {
  try {
    const saved = JSON.parse(localStorage.getItem('architech.model') || 'null');
    if (saved) {
      const r = document.querySelector(`input[name="mdlFmt"][value="${saved.format}"]`); if (r) r.checked = true;
      $('mdlScale').value = saved.scale; $('mdlHoles').checked = saved.holes; $('mdlRoof').checked = saved.roof;
    }
  } catch { /* defaults */ }
  updateModelDialog();
  $('modelDialog').showModal();
}
async function runModelExport() {
  const o = updateModelDialog();
  try { localStorage.setItem('architech.model', JSON.stringify(o)); } catch { /* not remembered */ }
  $('modelDialog').close();
  await exportModel(o.format, buildExport(o), o.print ? `${slug()}-print-1to${o.scale}` : slug());
  setHud(`3D model exported as ${o.format.toUpperCase()}.`);
}

// The drawings PDF dialog: paper size and scale, with a live check that the plan fits.
function pdfDialogState() {
  return { paper: $('pdfPaper').value, scale: $('pdfScale').value === 'fit' ? null : Number($('pdfScale').value) };
}
function updatePdfDialog() {
  const { paper, scale } = pdfDialogState();
  const fit = plotFit(paper, scale);
  const note = $('pdfFit');
  if (!scale) { note.textContent = 'The plan is enlarged to fill the sheet. Drawings are marked NTS (not to scale).'; note.className = 'note'; $('pdfGo').disabled = false; return; }
  if (fit.ok) {
    note.textContent = `Fits: the plan prints at a true 1:${scale}, so 1 m = ${(1000 / scale).toFixed(scale > 100 ? 1 : 0)} mm on paper. Elevations and the section stay not to scale.`;
    note.className = 'note ok'; $('pdfGo').disabled = false; return;
  }
  const bigger = Object.keys(PAPER).find((p) => plotFit(p, scale).ok);
  const smaller = [50, 100, 200].find((sc) => sc > scale && plotFit(paper, sc).ok);
  note.textContent = `Too big for ${paper.toUpperCase()} at 1:${scale}`
    + (bigger || smaller ? ` — try ${[bigger && bigger.toUpperCase(), smaller && `1:${smaller}`].filter(Boolean).join(' or ')}.` : '.');
  note.className = 'note warn'; $('pdfGo').disabled = true;
}
function openPdfDialog() {
  try {
    const saved = JSON.parse(localStorage.getItem('architech.pdf') || 'null');
    if (saved) { $('pdfPaper').value = saved.paper; $('pdfScale').value = saved.scale; }
  } catch { /* defaults */ }
  updatePdfDialog();
  $('pdfDialog').showModal();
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
      ['Project', t(hub?.info()?.name || projectName()), 'Pricing region', s.state ? t(`${s.state} (x${s.regional_multiplier})`) : 'Base (national)'],
      ...(hub?.info() ? [
        ['Client', t(hub.info().client || '-'), 'Project code', t(hub.info().project_code || '-')],
        ['Site', t([hub.info().site_address, hub.info().plot_no].filter(Boolean).join(', ') || '-'),
          'Revision', t(`Rev ${hub.info().rev}${hub.info().dirty ? ' + unsaved changes' : ''} - ${hub.info().status}`)],
      ] : [['Status', 'Local draft (not shared with a team)', '', '']]),
      ['Footprint', `${m(S.nx)} x ${m(S.nz)} m`, 'Floors', `${storeyName(s.storeys)}, ${m(S.ny)} m walls`],
      ['Built-up area', `${s.built_up_m2} m2 (${inr0.format(s.built_up_sqft)} sq ft)`, 'Rooms', String(S.floors.reduce((a, fl) => a + fl.rooms.length, 0))],
      ['Structure', `RCC frame, ${e.geometry.columns} columns`, 'Inner walls', `${Math.round(S.internalWall * 1000)} mm`],
      ['Cost per sq ft', rs(s.cost_per_sqft), 'Typical range', `Rs. ${inr0.format(s.benchmark_per_sqft.low)} - ${inr0.format(s.benchmark_per_sqft.high)}`],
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

  y = sectionTitle(doc, 'Payment schedule (stage-wise)', doc.lastAutoTable.finalY + 8);
  doc.autoTable({
    ...tbl, startY: y + 2,
    head: [['#', 'Stage', '%', 'Amount (Rs.)', 'Cumulative (Rs.)']],
    body: e.stages.map((st, i) => [i + 1, t(st.stage), `${st.percent}%`, inr.format(st.amount), inr.format(st.cumulative)]),
    columnStyles: { 0: { cellWidth: 8 }, 2: { halign: 'right' }, 3: { halign: 'right' }, 4: { halign: 'right' } },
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

  if (e.finish_schedule?.length) {
    y = sectionTitle(doc, 'Room finish schedule', doc.lastAutoTable.finalY + 8);
    doc.autoTable({
      ...tbl, startY: y + 2, styles: { fontSize: 7.8, cellPadding: 1.5 },
      head: [['Floor', 'Room', 'Type', 'Area m2', 'Flooring', 'Skirting', 'Wall tiles', 'Paint', 'Ceiling', 'Amount (Rs.)']],
      body: e.finish_schedule.map((x) => [FLOOR_SHORT[x.floor], t(x.name), t(x.type_label), x.area_m2, t(x.flooring),
        x.skirting ? 'Yes' : '-', x.dado_m ? `${x.dado_m} m` : '-', t(x.paint), t(x.ceiling), inr.format(x.amount)]),
      columnStyles: { 3: { halign: 'right' }, 9: { halign: 'right' } },
    });
  }

  if (e.schedule.length) {
    y = sectionTitle(doc, 'Door & window schedule', doc.lastAutoTable.finalY + 8);
    doc.autoTable({
      ...tbl, startY: y + 2,
      head: [['Mark', 'Type', 'W (m)', 'H (m)', 'Sill (m)', ...S.floors.map((_, f) => FLOOR_SHORT[f]), 'Total']],
      body: e.schedule.map((x) => [x.mark, t(x.spec_label), x.width_m, x.height_m,
        x.type === 'door' ? '-' : x.sill_m, ...x.per_floor, x.count]),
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
        ...tbl, startY: doc.lastAutoTable.finalY + 3, headStyles: { fillColor: accentRgb() },
        head: [['Substitute', 'With', 'Saving', 'Trade-off']],
        body: o.suggestions.map((x) => [t(x.swap_from), t(x.swap_to), inr.format(x.saving), t(x.note)]),
        columnStyles: { 2: { halign: 'right', cellWidth: 26 }, 3: { cellWidth: 80 } },
      });
    }
  }

  const sc = hub?.schedule(e);
  if (sc) {
    y = sectionTitle(doc, `Construction schedule (${sc.totalDays} days, ${t(sc.pace)} pace)`, doc.lastAutoTable.finalY + 8);
    doc.autoTable({
      ...tbl, startY: y + 2,
      head: [['Stage', 'Start', 'Finish', 'Days', 'Amount (Rs.)']],
      body: sc.stages.map((x) => [t(x.stage), x.from.toLocaleDateString('en-IN'), x.to.toLocaleDateString('en-IN'), x.days, inr.format(x.amount)]),
      columnStyles: { 3: { halign: 'right' }, 4: { halign: 'right' } },
    });
    y = sectionTitle(doc, 'Monthly cash flow', doc.lastAutoTable.finalY + 8);
    doc.autoTable({
      ...tbl, startY: y + 2, tableWidth: 120,
      head: [['Month', 'Cash needed (Rs.)', 'Cumulative (Rs.)']],
      body: sc.cash.map((c) => [c.month, inr.format(c.amount), inr.format(c.cumulative)]),
      columnStyles: { 1: { halign: 'right' }, 2: { halign: 'right' } },
    });
  }

  y = sectionTitle(doc, 'Assumptions', doc.lastAutoTable.finalY + 8);
  doc.autoTable({
    startY: y + 1, theme: 'plain', styles: { fontSize: 8.5, cellPadding: 1 },
    body: e.assumptions.map((a) => ['-', t(a)]), columnStyles: { 0: { cellWidth: 5 } },
  });

  y = sectionTitle(doc, 'Disclaimer', doc.lastAutoTable.finalY + 6);
  doc.setFont('helvetica', 'normal'); doc.setFontSize(8.5); doc.setTextColor(80);
  doc.text(doc.splitTextToSize(DISCLAIMER, doc.internal.pageSize.getWidth() - 28), 14, y + 3);

  const inf = hub?.info() || {};
  y = sectionTitle(doc, 'Sign-off', y + 26);
  doc.autoTable({
    ...tbl, startY: y + 2,
    head: [['', 'Name', 'Signature', 'Date']],
    body: [['Prepared by', t(inf.prepared_by || ''), '', ''], ['Checked by', t(inf.checked_by || ''), '', ''],
      ['Approved by', t(inf.approved_by || ''), '', '']],
    styles: { fontSize: 9, cellPadding: 4 }, columnStyles: { 0: { cellWidth: 32, textColor: 110 } },
  });

  addPlanPages(doc);
  pdfFooters(doc);
  doc.save(`${slug()}-bill-of-quantities.pdf`);
}

// ── Excel-friendly CSV of the whole estimate ────────────────
async function exportCsv() {
  clearTimeout(estimateTimer);
  const e = await refreshEstimate();
  if (!e) { alert('Could not calculate the estimate. Make sure the server is running.'); return; }
  const s = e.summary;
  const rows = [];
  const cell = (v) => {
    const str = String(v ?? '');
    return /[",\n]/.test(str) ? `"${str.replace(/"/g, '""')}"` : str;
  };
  const add = (...r) => rows.push(r.map(cell).join(','));
  add('Vayastu estimate', projectName());
  add('Floors', storeyName(s.storeys), 'Built-up area (sq ft)', s.built_up_sqft, 'Region', s.state || 'Base');
  add('Total (Rs)', s.total, 'Cost per sq ft (Rs)', s.cost_per_sqft);
  add();
  add('BILL OF QUANTITIES');
  add('Section', 'Item', 'Qty', 'Unit', 'Amount (Rs)');
  for (const sec of e.sections) for (const it of sec.items) add(sec.name, it.description, it.qty, it.unit, it.amount);
  add('', `Contractor overhead & profit ${s.contractor_percent}%`, '', '', s.contractor);
  add('', `Contingency ${s.contingency_percent}%`, '', '', s.contingency);
  add('', 'TOTAL', '', '', s.total);
  add();
  add('MATERIALS TO PROCURE');
  add('Material', 'Quantity', 'Unit', 'Rate (Rs)', 'Amount (Rs)');
  for (const m of e.materials) add(m.name, m.quantity, m.unit, m.rate, m.amount);
  add();
  add('ROOM FINISH SCHEDULE');
  add('Floor', 'Room', 'Type', 'Area (m2)', 'Flooring', 'Skirting', 'Wall tiles (m)', 'Paint', 'Ceiling', 'Amount (Rs)');
  for (const x of e.finish_schedule || []) {
    add(FLOOR_NAMES[x.floor], x.name, x.type_label, x.area_m2, x.flooring, x.skirting ? 'Yes' : 'No', x.dado_m, x.paint, x.ceiling, x.amount);
  }
  add();
  add('DOOR & WINDOW SCHEDULE');
  add('Mark', 'Type', 'Width (m)', 'Height (m)', 'Sill (m)', ...S.floors.map((_, f) => FLOOR_NAMES[f]), 'Total');
  e.schedule.forEach((o) => add(o.mark, o.spec_label, o.width_m, o.height_m, o.sill_m, ...o.per_floor, o.count));
  add();
  add('PAYMENT SCHEDULE');
  add('Stage', 'Percent', 'Amount (Rs)', 'Cumulative (Rs)');
  for (const st of e.stages) add(st.stage, st.percent, st.amount, st.cumulative);
  add();
  add('ROOMS (typical floor)');
  add('Room', 'Size (m)', 'Area (m2)', 'Area (sq ft)');
  for (const r of S.rooms) {
    const w = r.x1 - r.x0 + 1, h = r.z1 - r.z0 + 1, a = w * h * CELL_AREA;
    add(r.name, `${m(w)} x ${m(h)}`, a.toFixed(2), (a * 10.7639).toFixed(0));
  }
  add();
  add('Indicative estimate - not a structural design or sanctioned plan.');
  // BOM so Excel reads the ₹ and other symbols correctly.
  const blob = new Blob(['﻿' + rows.join('\r\n')], { type: 'text/csv;charset=utf-8' });
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = `${slug()}-boq.csv`;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
}

// ── Project files (share with a contractor, or keep a backup) ──
function projectData() {
  return {
    app: 'ArchiTech', version: 1, name: projectName(),
    nx: S.nx, nz: S.nz, ny: S.ny,
    floors: S.floors.map(floorOut),
    openingSpecs: S.openingSpecs, openingShapes: S.openingShapes, site: S.site, edge: S.edge,
    state: $('stateSelect').value, budget: $('budget').value, rates: S.rates,
    storeys: S.storeys, internalWall: S.internalWall, openingSize: S.openingSize,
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
function checkProject(d) {
  const perFloor = Array.isArray(d?.floors) && d.floors.length;
  if (!d || !(perFloor || Array.isArray(d.v)) || !(d.nx > 0 && d.nz > 0 && d.ny > 0)) throw new Error('Not a Vayastu project file.');
  return perFloor;
}
function applyProject(d) {
  const perFloor = checkProject(d);
  const ok = new Set(TYPES);
  S.nx = clamp(d.nx | 0, 4, MAX_XZ); S.nz = clamp(d.nz | 0, 4, MAX_XZ); S.ny = clamp(d.ny | 0, 3, MAX_Y);
  const cleanVoxels = (v) => new Map((Array.isArray(v) ? v : []).filter(([k, ty]) => typeof k === 'string' && ok.has(ty) && inBounds(...parse(k))));
  const cleanRooms = (rooms) => (Array.isArray(rooms) ? rooms : []).filter((r) => r && typeof r.name === 'string'
    && ['x0', 'z0', 'x1', 'z1'].every((k) => Number.isInteger(r[k])));
  if (perFloor) {
    const cleanStairs = (st) => (Array.isArray(st) ? st : []).filter((x) => x && ['x0', 'z0', 'x1', 'z1'].every((k) => Number.isInteger(x[k])))
      .map((x) => ({ id: x.id || uid(), x0: x.x0, z0: x.z0, x1: x.x1, z1: x.z1, type: STAIR_TYPES[x.type] ? x.type : 'dogleg', flip: !!x.flip }));
    const cleanFurn = (fu) => (Array.isArray(fu) ? fu : []).filter((it) => it && FURN[it.kind] && Number.isFinite(it.x) && Number.isFinite(it.z))
      .map((it) => ({ id: it.id || uid(), kind: it.kind, x: it.x, z: it.z, rot: [0, 90, 180, 270].includes(it.rot) ? it.rot : 0 }));
    const cleanRoofs = (rs) => (Array.isArray(rs) ? rs : []).filter((rf) => rf && rf.shape && typeof rf.form === 'string' && typeof rf.rise === 'number')
      .map((rf) => ({ id: rf.id || uid(), form: rf.form, shape: rf.shape, rise: rf.rise, cover: rf.cover || 'rcc', axis: rf.axis || 'x', cut: Array.isArray(rf.cut) ? rf.cut : [] }));
    const isCell = (p) => Array.isArray(p) && p.length === 2 && p.every(Number.isInteger);
    const cleanCol = (c) => Array.isArray(c) && c.length <= MAX_Y + 2 && c.every((t) => t === null || ok.has(t));
    const cleanWalls = (ws) => (Array.isArray(ws) ? ws : []).filter((w) => w && isCell(w.a) && isCell(w.b) && Number.isFinite(w.bulge))
      .map((w) => ({ id: w.id || uid(), a: w.a, b: w.b, bulge: w.bulge, fill: [1, -1].includes(w.fill) ? w.fill : 0, run: !!w.run,
        t: [1, 2, 3].includes(w.t) ? w.t : 1, h: Number.isInteger(w.h) && w.h > 0 ? w.h : null,
        base: Object.fromEntries(Object.entries(w.base && typeof w.base === 'object' ? w.base : {}).filter(([k, c]) => /^-?\d+,-?\d+$/.test(k) && cleanCol(c))),
        cells: [] })).map((w) => ({ ...w, cells: wallCells(w) }));
    S.floors = d.floors.slice(0, 4).map((fl) => ({ voxels: cleanVoxels(fl.v), rooms: cleanRooms(fl.rooms), stairs: cleanStairs(fl.stairs), roofs: cleanRoofs(fl.roofs), furniture: cleanFurn(fl.furniture), walls: cleanWalls(fl.walls) }));
  } else {
    // Older files: one typical floor repeated `storeys` times.
    const base = { voxels: cleanVoxels(d.v), rooms: cleanRooms(d.rooms), stairs: [] };
    S.floors = [base];
    for (let i = 1; i < clamp(parseInt(d.storeys, 10) || 1, 1, 4); i++) S.floors.push(copyFloor(base));
  }
  S.floor = 0;
  S.openingSpecs = d.openingSpecs && typeof d.openingSpecs === 'object'
    ? Object.fromEntries(Object.entries(d.openingSpecs).filter(([k, v]) => /^\d\|\d+,\d+$/.test(k) && typeof v === 'string')) : {};
  const validRate = (k, v) => k in DEFAULT_RATES && (
    (typeof v === 'number' && v >= 0)
    || (v && typeof v.rate === 'number' && v.rate >= 0 && (RATE_UNITS[k] || []).some((u) => u.unit === v.unit)));
  S.rates = d.rates && typeof d.rates === 'object'
    ? Object.fromEntries(Object.entries(d.rates).filter(([k, v]) => validRate(k, v))) : {};
  S.openingShapes = d.openingShapes && typeof d.openingShapes === 'object'
    ? Object.fromEntries(Object.entries(d.openingShapes).filter(([k, v]) => /^\d\|\d+,\d+$/.test(k) && v === 'arch')) : {};
  const num = (v) => (typeof v === 'number' && Number.isFinite(v) && v >= 0 ? v : null);
  S.site = d.site && num(d.site.w) && num(d.site.d)
    ? Object.fromEntries(SITE_FIELDS.map(([k]) => [k, num(d.site[k])])) : null;
  S.internalWall = d.internalWall === 0.23 ? 0.23 : 0.115;
  S.edge = ['parapet', 'ms', 'ss', 'glass'].includes(d.edge) ? d.edge : 'parapet';
  S.sectionZ = null;
  S.selectedStair = null;
  if (d.openingSize?.door && d.openingSize?.window) {
    S.openingSize = { door: fitSize('door', d.openingSize.door), window: fitSize('window', d.openingSize.window) };
  }
  S.selectedOpening = null;
  if (d.name) $('projectName').value = d.name;
  $('budget').value = d.budget || '';
  if (d.state !== undefined) $('stateSelect').value = d.state;
  S.cutLevel = totalLevels();
  S.selectedRoom = null;
  S.history = [];
  S.future = [];
  S.selection = null;
  S.selectedFurn = null;
  S.wallSel = null;
  syncControls();
  renderRates();
  renderOpeningPanel();
  renderSitePanel();
  onModelChanged({ refit: true });
}

// ============================================================
// ELEVATIONS & SECTION — orthographic drawings made from the model
// ============================================================
const ELEV_SIDES = { front: 'Front', back: 'Back', left: 'Left', right: 'Right' };

// Every block of every floor in world levels (floor f sits f × (ny+1) up).
function worldCells() {
  const out = [], L = storeyLevels();
  S.floors.forEach((fl, f) => {
    const below = f > 0 ? S.floors[f - 1].voxels : null;
    for (const [k, t] of fl.voxels) {
      const [x, y, z] = parse(k);
      if (f > 0 && y === 0 && below.has(key(x, S.ny + 1, z))) continue;
      // open roof / terrace: a roof slab with no floor of the next storey on it
      const open = t === 'roof' && !(f + 1 < S.storeys && S.floors[f + 1].voxels.has(key(x, 0, z)));
      out.push([x, y + f * L, z, t === 'floor' || t === 'roof' ? 'slab' : t, open]);
    }
  });
  return out;
}

// Section A–A runs across the building (along x) at plan row z.
function sectionZ() {
  if (S.sectionZ != null) return clamp(S.sectionZ, 0, S.nz - 1);
  for (const fl of S.floors) for (const st of fl.stairs || []) return Math.round((st.z0 + st.z1) / 2);
  return Math.floor(S.nz / 2);
}

const EC = { wall: [233, 220, 205], slab: [186, 176, 166], window: [196, 226, 244], door: [214, 178, 138] };
const EC_CUT = { wall: [62, 60, 58], slab: [62, 60, 58], window: [150, 196, 224], door: [176, 136, 96] };
const rgb = (c) => `rgb(${c[0] | 0},${c[1] | 0},${c[2] | 0})`;
const fade = (c, f) => c.map((v) => v + (248 - v) * f);

/**
 * view: { kind: 'elevation', side } or { kind: 'section', z }
 * Draws walls, slabs, openings, parapets, floor levels and dimensions.
 */
function drawElevation(ctx, w, h, view, opts = {}) {
  const fs = opts.fs ?? (opts.print ? w / 900 : 1);
  const L = storeyLevels();
  const sec = view.kind === 'section';
  const zc = sec ? view.z : 0;
  const U = view.side === 'left' || view.side === 'right' ? S.nz : S.nx;
  const proj = {
    front: (x, z) => [x, S.nz - 1 - z], back: (x, z) => [S.nx - 1 - x, z],
    left: (x, z) => [z, x], right: (x, z) => [S.nz - 1 - z, S.nx - 1 - x],
  };
  const grid = new Map();
  let maxV = 0, maxD = 1;
  for (const [x, v, z, t, open] of worldCells()) {
    let u, d;
    if (sec) { if (z > zc) continue; u = x; d = zc - z; } else [u, d] = proj[view.side](x, z);
    const k = u * 4096 + v, cur = grid.get(k);
    if (!cur || d < cur.d) grid.set(k, { d, t, open });
    maxV = Math.max(maxV, v); maxD = Math.max(maxD, d);
  }
  const parapetH = Math.round(0.9 / VOXEL_M);
  const roofTop = Math.max(0, ...S.floors.flatMap((fl, f) => (fl.roofs || []).map((rf) =>
    f * storeyLevels() + S.ny + 1 + (rf.cut?.length ? 0 : 1) + rf.rise / VOXEL_M)));
  const V = Math.max(maxV + 1 + parapetH, Math.ceil(roofTop) + 1);
  const margin = (opts.print ? Math.min(w, h) * 0.08 : 40);
  const labelW = 130 * fs, dimW = 50 * fs;               // level labels right, height dimension left
  const s = Math.max(2, Math.min((w - margin * 2 - labelW - dimW) / U, (h - margin * 2 - 60 * fs) / (V + 1)));
  const ox = margin + dimW + (w - margin * 2 - labelW - dimW - U * s) / 2, baseY = (h + V * s) / 2 - 10 * fs;
  const X = (u) => ox + u * s, Y = (v) => baseY - v * s;    // Y(v) = bottom edge of level v

  ctx.save();
  ctx.fillStyle = opts.print ? '#ffffff' : '#fbfaf7';
  ctx.fillRect(0, 0, w, h);
  // ground
  ctx.fillStyle = '#ece8e1';
  ctx.fillRect(X(-1.5), baseY, (U + 3) * s, Math.min(s * 0.8, 14 * fs));

  // fills
  for (const [k, c] of grid) {
    const u = Math.floor(k / 4096), v = k % 4096;
    const col = sec && c.d === 0 ? EC_CUT[c.t] : fade(EC[c.t], Math.min(0.62, c.d * 0.035));
    ctx.fillStyle = rgb(col);
    ctx.fillRect(X(u), Y(v + 1), s + 0.5, s + 0.5);
  }
  // edges: dark where the outline or depth changes, light where only the material changes
  const strong = new Path2D(), soft = new Path2D();
  const at = (u, v) => grid.get(u * 4096 + v);
  for (const [k, c] of grid) {
    const u = Math.floor(k / 4096), v = k % 4096;
    for (const [du, dv, x1, y1, x2, y2] of [
      [1, 0, X(u + 1), Y(v), X(u + 1), Y(v + 1)], [-1, 0, X(u), Y(v), X(u), Y(v + 1)],
      [0, 1, X(u), Y(v + 1), X(u + 1), Y(v + 1)], [0, -1, X(u), Y(v), X(u + 1), Y(v)]]) {
      const n = at(u + du, v + dv);
      const p = !n || n.d !== c.d ? strong : n.t !== c.t ? soft : null;
      if (!p || (n && (du < 0 || dv < 0) && p === soft)) continue;   // draw shared soft edges once
      p.moveTo(x1, y1); p.lineTo(x2, y2);
    }
  }
  ctx.strokeStyle = '#7d7871'; ctx.lineWidth = 0.6 * fs; ctx.stroke(soft);
  ctx.strokeStyle = '#2e2c2a'; ctx.lineWidth = 1.2 * fs; ctx.stroke(strong);
  if (!sec) drawArches(ctx, view, X, Y, s, fs, at, proj[view.side]);

  // parapet or railing wherever a roof or terrace slab has nothing on it in front
  const edges = [];
  for (const [k, c] of grid) {
    if (c.t !== 'slab' || !c.open) continue;
    const u = Math.floor(k / 4096), v = k % 4096, above = at(u, v + 1);
    if (!above || above.d > c.d) edges.push([u, v, c.d]);
  }
  const isEdge = new Set(edges.map(([u, v]) => u * 4096 + v));
  for (const [u, v, d] of edges) {
    const y0 = Y(v + 1), y1 = Y(v + 1 + parapetH);
    if (S.edge === 'parapet') {
      ctx.fillStyle = rgb(fade(EC.wall, Math.min(0.62, d * 0.035)));
      ctx.fillRect(X(u), y1, s + 0.5, y0 - y1);
      ctx.strokeStyle = '#2e2c2a'; ctx.lineWidth = 1.2 * fs;
      ctx.beginPath(); ctx.moveTo(X(u), y1); ctx.lineTo(X(u + 1), y1);
      if (!isEdge.has((u - 1) * 4096 + v)) { ctx.moveTo(X(u), y1); ctx.lineTo(X(u), y0); }
      if (!isEdge.has((u + 1) * 4096 + v)) { ctx.moveTo(X(u + 1), y1); ctx.lineTo(X(u + 1), y0); }
      ctx.stroke();
    } else {
      if (S.edge === 'glass') { ctx.fillStyle = 'rgba(150,200,230,.3)'; ctx.fillRect(X(u), y1, s, y0 - y1); }
      ctx.strokeStyle = S.edge === 'glass' ? '#5e9dc0' : '#555'; ctx.lineWidth = 1.2 * fs;
      ctx.beginPath(); ctx.moveTo(X(u), y1); ctx.lineTo(X(u + 1), y1);
      if (u % 4 === 0 || !isEdge.has((u - 1) * 4096 + v)) { ctx.moveTo(X(u), y1); ctx.lineTo(X(u), y0); }
      ctx.stroke();
    }
  }

  drawRoofSilhouettes(ctx, view, X, Y, s, fs, at);
  if (sec) drawStairSection(ctx, X, Y, s, fs, zc);

  // ground line
  ctx.strokeStyle = '#1f2328'; ctx.lineWidth = 2.2 * fs;
  ctx.beginPath(); ctx.moveTo(X(-1.5), baseY); ctx.lineTo(X(U + 1.5), baseY); ctx.stroke();

  // floor levels on the right (±0.00 = top of the ground-floor slab)
  ctx.font = `600 ${10.5 * fs}px Inter, sans-serif`;
  ctx.textAlign = 'left'; ctx.textBaseline = 'middle';
  const levels = S.floors.map((_, f) => [f * L + 1, `${f === 0 ? '±0.00' : '+' + (f * L * VOXEL_M).toFixed(2)}  ${FLOOR_SHORT[f]} FFL`]);
  levels.push([maxV + 1, `+${((maxV) * VOXEL_M).toFixed(2)}  TOP OF ROOF`]);
  if (roofTop > maxV + 1.5) levels.push([roofTop, `+${((roofTop - 1) * VOXEL_M).toFixed(2)}  TOP OF DOME / RIDGE`]);
  for (const [v, label] of levels) {
    const y = Y(v), xr = X(U) + 8 * fs;
    ctx.strokeStyle = 'rgba(31,35,40,.35)'; ctx.lineWidth = 0.8 * fs; ctx.setLineDash([4 * fs, 3 * fs]);
    ctx.beginPath(); ctx.moveTo(X(0), y); ctx.lineTo(xr + 4 * fs, y); ctx.stroke(); ctx.setLineDash([]);
    ctx.fillStyle = '#1f2328';
    ctx.beginPath(); ctx.moveTo(xr, y); ctx.lineTo(xr + 6 * fs, y - 5 * fs); ctx.lineTo(xr - 6 * fs, y - 5 * fs); ctx.closePath(); ctx.fill();
    ctx.fillText(label, xr + 10 * fs, y - 1);
  }
  // overall height (left) and width (below)
  ctx.strokeStyle = '#555'; ctx.fillStyle = '#333'; ctx.lineWidth = fs;
  const lx = X(0) - 22 * fs, topV = maxV + 1 + (grid.size ? parapetH : 0);
  line(ctx, lx, Y(0), lx, Y(topV)); tick(ctx, lx, Y(0), fs); tick(ctx, lx, Y(topV), fs);
  ctx.save(); ctx.translate(lx - 4 * fs, (Y(0) + Y(topV)) / 2); ctx.rotate(-Math.PI / 2);
  ctx.textAlign = 'center'; ctx.textBaseline = 'bottom'; ctx.font = `600 ${11 * fs}px Inter, sans-serif`;
  ctx.fillText(`${(topV * VOXEL_M).toFixed(2)} m`, 0, 0); ctx.restore();
  const by = baseY + 26 * fs;
  line(ctx, X(0), by, X(U), by); tick(ctx, X(0), by, fs); tick(ctx, X(U), by, fs);
  ctx.textAlign = 'center'; ctx.textBaseline = 'top'; ctx.font = `600 ${11 * fs}px Inter, sans-serif`;
  ctx.fillText(`${m(U)} m`, (X(0) + X(U)) / 2, by + 3 * fs);
  // title
  ctx.font = `700 ${13 * fs}px Inter, sans-serif`; ctx.fillStyle = '#1f2328';
  ctx.fillText(sec ? 'SECTION A–A' : `${ELEV_SIDES[view.side].toUpperCase()} ELEVATION`, (X(0) + X(U)) / 2, by + 20 * fs);
  ctx.restore();
}

// Stairs cut by the section: a stepped flight profile, or the flight slab cut across.
function drawStairSection(ctx, X, Y, s, fs, zc) {
  const L = storeyLevels();
  ctx.save();
  ctx.fillStyle = 'rgb(62,60,58)'; ctx.strokeStyle = '#2e2c2a'; ctx.lineWidth = 1.2 * fs;
  S.floors.forEach((fl, f) => {
    for (const st of fl.stairs || []) {
      if (zc < st.z0 || zc > st.z1) continue;
      const g = stairGeom(st), base = f * L + 1, rise = L / (2 * g.perFlight), waist = 0.6;
      if (g.alongX) {
        // the flight in this half is shown as steps along x
        const half = g.short / 2, inNear = zc - st.z0 >= half;
        const tread = g.run / g.perFlight;
        const p = new Path2D();
        for (let i = 0; i < g.perFlight; i++) {
          const a0 = inNear ? i * tread : g.run - (i + 1) * tread;
          const h0 = inNear ? (i + 1) * rise : (g.perFlight + i + 1) * rise;
          p.rect(X(st.x0 + a0), Y(base + h0), tread * s, (h0 - (inNear ? 0 : g.perFlight * rise)) * s);
        }
        p.rect(X(st.x0 + g.run), Y(base + g.perFlight * rise), g.landing * s, waist * s);
        ctx.fill(p); ctx.stroke(p);
      } else {
        // flights run along z: the section cuts across both flights
        const a = st.z1 + 1 - (zc + 0.5);               // distance from the start end, in blocks
        const half = g.short / 2;
        const pieces = a >= g.run
          ? [[0, g.short, g.perFlight * rise]]
          : [[0, half, (a / g.run) * g.perFlight * rise], [half, g.short, g.perFlight * rise + (1 - a / g.run) * g.perFlight * rise]];
        for (const [b0, b1, hh] of pieces) {
          ctx.fillRect(X(st.x0 + b0), Y(base + hh), (b1 - b0) * s, waist * s);
          ctx.strokeRect(X(st.x0 + b0), Y(base + hh), (b1 - b0) * s, waist * s);
        }
      }
    }
  });
  ctx.restore();
}

// Section line A–A on the plan, looking towards the back.
function drawSectionMarker(ctx, X, Y, s, fs) {
  const z = sectionZ(), y = Y(z) + s / 2;
  ctx.save();
  ctx.strokeStyle = DRAW_ACCENT; ctx.lineWidth = 1.4 * fs; ctx.setLineDash([10 * fs, 4 * fs, 2 * fs, 4 * fs]);
  // markers sit outside the window marks and the side dimension line
  const left = X(0) - DIM.mark * fs, right = X(S.nx) + DIM.mark * fs;
  ctx.beginPath(); ctx.moveTo(left + 8 * fs, y); ctx.lineTo(right - 8 * fs, y); ctx.stroke(); ctx.setLineDash([]);
  for (const x of [left, right]) {
    ctx.fillStyle = DRAW_ACCENT;
    ctx.beginPath(); ctx.arc(x, y, 8 * fs, 0, Math.PI * 2); ctx.fill();
    ctx.beginPath(); ctx.moveTo(x - 6 * fs, y - 9 * fs); ctx.lineTo(x, y - 17 * fs); ctx.lineTo(x + 6 * fs, y - 9 * fs); ctx.fill();
    ctx.fillStyle = '#fff'; ctx.font = `700 ${10 * fs}px Inter, sans-serif`; ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
    ctx.fillText('A', x, y + 0.5);
  }
  ctx.restore();
}

function renderDrawingControls() {
  document.querySelectorAll('#drawMode button').forEach((b) => b.classList.toggle('active', b.dataset.mode === S.drawMode));
  $('elevSideWrap').hidden = S.drawMode !== 'elevation';
  $('secWrap').hidden = S.drawMode !== 'section';
  $('dimsWrap').hidden = S.drawMode !== 'plan';
  const sel = $('secZ');
  const stairsZ = new Set();
  for (const fl of S.floors) for (const st of fl.stairs || []) stairsZ.add(Math.round((st.z0 + st.z1) / 2));
  sel.innerHTML = `<option value="">Automatic${S.floors.some((f) => (f.stairs || []).length) ? ' (through the stairs)' : ' (middle)'}</option>`
    + Array.from({ length: S.nz - 2 }, (_, i) => i + 1).map((z) => `<option value="${z}">${m(z)} m from the back${stairsZ.has(z) ? ' · stairs' : ''}</option>`).join('');
  sel.value = S.sectionZ == null ? '' : String(S.sectionZ);
  $('elevSide').value = S.elevSide;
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
  renderChecks();
  scheduleEstimate();
  $('undoBtn').disabled = !S.history.length;
  $('redoBtn').disabled = !S.future.length;
  if (!document.activeElement?.closest?.('#siteBox')) renderSitePanel();
  $('gridNote').textContent = `${S.nx} × ${S.nz} blocks, ${S.ny} wall levels${S.storeys > 1 ? ` × ${S.storeys} floors` : ''} · 1 block = ${VOXEL_M} m`;
  if (S.selectedOpening && !findOpening(...S.selectedOpening.cells[0])) { S.selectedOpening = null; renderOpeningPanel(); }
  save();
}

function syncControls() {
  $('dimL').value = m(S.nx);
  $('dimW').value = m(S.nz);
  $('dimH').value = m(S.ny);
  $('storeys').value = String(S.storeys);
  syncFloorPicker();
  $('internalWall').value = String(S.internalWall);
  $('edgeSel').value = S.edge;
  renderDrawingControls();
  const cut = $('cutLevel');
  cut.max = totalLevels();
  S.cutLevel = Math.min(S.cutLevel, totalLevels());
  cut.value = S.cutLevel;
  $('cutVal').textContent = S.cutLevel >= totalLevels() ? '(all)' : `${S.cutLevel} (${m(S.cutLevel + 1)} m)`;
}

function setView(v) {
  S.view = v;
  document.body.dataset.view = v;
  document.querySelectorAll('.tabs [role=tab]').forEach((b) => b.classList.toggle('active', b.dataset.view === v));
  updateToolSections();
  $('view3d').hidden = v !== '3d';
  $('view2d').hidden = v !== '2d';
  $('viewHub').hidden = v !== 'hub';
  $('viewProjects').hidden = v !== 'projects';
  $('fitBtn').hidden = v === 'hub' || v === 'projects';
  ghost.visible = false;
  setHud('');
  if (v === '3d') resize3d();
  else if (v === '2d') renderPlan();
  else if (v === 'projects') { projects.autosave(); projects.render(); }
  else hub?.render();
}
// Left-panel sections follow the view, and some only show for one plan tool.
function updateToolSections() {
  document.body.dataset.drawmode = S.drawMode;
  document.querySelectorAll('section[data-view]').forEach((sec) => {
    sec.hidden = sec.dataset.view !== S.view || (sec.dataset.toolOnly && sec.dataset.toolOnly !== S.tool2d)
      || (sec.dataset.needsRoom && !S.rooms.some((r) => r.id === S.selectedRoom))
      || (sec.classList.contains('plan-only') && S.drawMode !== 'plan');
  });
  if (S.view === '2d' && S.tool2d === 'comment') hub?.renderCommentPanel();
}

function drawPin(ctx, x, y, label, open, selected) {
  ctx.save();
  ctx.beginPath();
  ctx.arc(x, y, 10, 0, Math.PI * 2);
  ctx.fillStyle = open ? DRAW_ACCENT : '#9aa0a6';
  ctx.fill();
  ctx.lineWidth = selected ? 3 : 1.5;
  ctx.strokeStyle = selected ? '#1f2328' : '#ffffff';
  ctx.stroke();
  ctx.fillStyle = '#ffffff';
  ctx.font = '700 11px Inter, sans-serif';
  ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
  ctx.fillText(String(label), x, y + 0.5);
  ctx.restore();
}

const TOOL2D_HINTS = {
  room: 'Drag a rectangle to mark a room, then name it in the list. Click a room to select it.',
  wall: 'Set the length, height and thickness in the Inspector, then drag to draw the wall at any angle (Shift snaps to 45°). Select (V) it later to move, bend or resize it.',
  door: 'Click a wall to add a door, or click a door to change its size.',
  window: 'Click a wall to add a window, or click a window to change its size.',
  erase: 'Click or drag to remove walls, doors and windows.',
  cut: 'Drag a rectangle to remove everything in it on this floor — floor, walls and roof — e.g. for a terrace or setback. Then draw new walls.',
  slab: 'Drag a rectangle to add floor and roof slab on this floor — e.g. a balcony or an extension. Then add walls or a railing.',
  stairs: 'Drag a rectangle for a staircase (pick dog-legged, straight, L-shaped or spiral). Click a staircase to change or remove it.',
  select: 'Click a wall to push, pull or bend it (or change a round room’s radius). Drag on the floor to select an area to move, copy, mirror or rotate.',
  furniture: 'Pick an item, then click to place it. Drag to move, R to rotate, Delete to remove.',
  shape: 'Round, oval, polygonal and bay shapes: set the size, then click to place the centre.',
  roof: 'Domes, cones, spires and pitched roofs on this floor. Click a roof to edit it.',
  comment: 'Click the plan to pin a review comment for your team.',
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
  applyLook();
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
  // plan tools: six slots; Draw, Openings and Build open a row of their tools above
  $('tool2d').addEventListener('click', (e) => {
    const b = e.target.closest('button'); if (!b) return;
    setTool2d(b.dataset.group ? TOOL_LAST[b.dataset.group] : b.dataset.tool);
  });
  document.querySelectorAll('.dock-sub').forEach((row) => row.addEventListener('click', (e) => {
    const b = e.target.closest('[data-tool]'); if (b) setTool2d(b.dataset.tool);
  }));
  // a picked menu item closes its menu
  document.querySelectorAll('details.menu').forEach((d) => d.addEventListener('click', (e) => { if (e.target.closest('.menu-list button')) d.open = false; }));
  document.addEventListener('pointerdown', (e) => document.querySelectorAll('details.menu[open]').forEach((d) => { if (!d.contains(e.target)) d.open = false; }));
  $('tool2dHint').textContent = TOOL2D_HINTS[S.tool2d];
  setTool2d(S.tool2d);
  for (const id of ['opW', 'opH', 'opSill']) $(id).addEventListener('change', onOpeningSizeChange);
  $('opType').addEventListener('change', onOpeningTypeChange);
  $('opRemove').addEventListener('click', () => {
    if (!S.selectedOpening || !editable()) return;
    pushHistory();
    removeOpening(S.selectedOpening);
    S.selectedOpening = null;
    renderOpeningPanel();
    onModelChanged();
  });
  $('presets').addEventListener('click', (e) => { const b = e.target.closest('button'); if (b && editable()) applyPreset(b.dataset.preset); });
  $('saveRevBtn').addEventListener('click', () => hub?.saveRevision());
  $('projectChip').addEventListener('click', () => setView('hub'));
  $('storeys').addEventListener('change', (e) => {
    if (!editable()) { syncControls(); return; }
    if (!setStoreys(parseInt(e.target.value, 10) || 1)) return;
    syncControls();
    onModelChanged({ refit: true });
  });
  $('floorSel').addEventListener('change', (e) => setFloor(+e.target.value));
  $('copyFloorBtn').addEventListener('click', copyFloorBelow);
  $('drawMode').addEventListener('click', (e) => {
    const b = e.target.closest('button'); if (!b) return;
    S.drawMode = b.dataset.mode; renderDrawingControls(); updateToolSections(); renderPlan(); setHud('');
  });
  $('elevSide').addEventListener('change', (e) => { S.elevSide = e.target.value; renderPlan(); });
  $('secZ').addEventListener('change', (e) => { S.sectionZ = e.target.value === '' ? null : +e.target.value; renderPlan(); });
  $('edgeSel').addEventListener('change', (e) => {
    if (!editable()) { syncControls(); return; }
    S.edge = e.target.value; scheduleEstimate(); save();
  });
  $('internalWall').addEventListener('change', (e) => {
    if (!editable()) { syncControls(); return; } S.internalWall = +e.target.value; scheduleEstimate(); save(); });
  $('csvBtn').addEventListener('click', exportCsv);

  document.querySelectorAll('.tabs [role=tab]').forEach((b) => b.addEventListener('click', () => setView(b.dataset.view)));
  $('fitBtn').addEventListener('click', () => { if (S.view === '3d') fitCamera(); else renderPlan(); });
  document.querySelectorAll('[data-cam]').forEach((b) => b.addEventListener('click', () => fitCamera(b.dataset.cam)));
  window.addEventListener('architech:theme', () => {
    DRAW_ACCENT = cssVar('--draw-accent', '#3E5C76');
    renderer.setClearColor(theme3d().bg); rebuild3d(); renderPlan();
  });
  window.addEventListener('architech:layout', () => { resize3d(); renderPlan(); });

  $('showRoof').addEventListener('change', (e) => { S.showRoof = e.target.checked; rebuild3d(); });
  $('showDims').checked = S.showDims;
  $('showDims').addEventListener('change', (e) => {
    S.showDims = e.target.checked;
    try { localStorage.setItem('architech.dims', S.showDims ? 'on' : 'off'); } catch { /* not remembered */ }
    renderPlan();
  });
  $('lookSel').addEventListener('change', (e) => {
    S.look = e.target.value;
    try { localStorage.setItem('architech.look', S.look); } catch { /* not remembered */ }
    applyLook(); rebuild3d();
  });
  $('cutLevel').addEventListener('input', (e) => { S.cutLevel = +e.target.value; syncControls(); rebuild3d(); });

  // house shape picker
  $('footPick').innerHTML = Object.entries(FOOTPRINTS).map(([k, l]) => `<button type="button" role="radio" data-foot="${k}" title="${l}" aria-label="${l}"><svg viewBox="0 0 24 24">${FOOT_ICONS[k]}</svg></button>`).join('');
  $('footPick').addEventListener('click', (e) => { const b = e.target.closest('button'); if (b) setFoot(b.dataset.foot); });
  setFoot('rect');

  $('generateBtn').addEventListener('click', () => {
    if (!editable()) return;
    const L = parseFloat($('dimL').value), W = parseFloat($('dimW').value), H = parseFloat($('dimH').value);
    if (!(L > 0 && W > 0 && H > 0)) { alert('Enter a length, width and height in metres.'); return; }
    if (S.voxels.size && !confirm('Replace the current model and rooms with a new one?')) return;
    generate(L, W, H);
  });

  $('undoBtn').addEventListener('click', undo);
  $('exportBoqBtn').addEventListener('click', exportBoqPdf);
  $('exportPlanBtn').addEventListener('click', openPdfDialog);
  $('dxfBtn').addEventListener('click', exportDxf);
  $('redoBtn').addEventListener('click', redo);
  $('opArch').addEventListener('change', (e) => {
    const sel = S.selectedOpening;
    if (!sel || !editable()) { renderOpeningPanel(); return; }
    pushHistory();
    if (e.target.checked) S.openingShapes[specKey(sel)] = 'arch'; else delete S.openingShapes[specKey(sel)];
    save(); renderPlan();
  });
  $('siteOn').addEventListener('change', (e) => {
    if (!editable()) { renderSitePanel(); return; }
    pushHistory();
    S.site = e.target.checked ? siteDefaults() : null;
    onModelChanged({ skip3dFit: true });
    renderSitePanel();
  });
  $('modelBtn').addEventListener('click', openModelDialog);
  $('modelDialog').addEventListener('change', updateModelDialog);
  $('mdlGo').addEventListener('click', (e) => { e.preventDefault(); runModelExport(); });
  $('pdfPaper').addEventListener('change', updatePdfDialog);
  $('pdfScale').addEventListener('change', updatePdfDialog);
  $('pdfGo').addEventListener('click', (e) => {
    e.preventDefault();
    const st = pdfDialogState();
    try { localStorage.setItem('architech.pdf', JSON.stringify({ paper: st.paper, scale: $('pdfScale').value })); } catch { /* not remembered */ }
    $('pdfDialog').close();
    exportPlanPdf(st);
  });
  $('saveBtn').addEventListener('click', saveProjectFile);
  $('openBtn').addEventListener('click', () => $('openFile').click());
  $('openFile').addEventListener('change', async (e) => {
    const file = e.target.files[0];
    e.target.value = '';
    if (!file) return;
    if (!editable()) return;
    try { applyProject(JSON.parse(await file.text())); }
    catch (err) { alert(`Could not open this file: ${err.message}`); }
  });
  $('ratesReset').addEventListener('click', () => {
    if (!editable()) return; S.rates = {}; renderRates(); scheduleEstimate(); save(); });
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
    if ((e.metaKey || e.ctrlKey) && !typing && (e.key.toLowerCase() === 'y' || (e.key.toLowerCase() === 'z' && e.shiftKey))) { e.preventDefault(); redo(); return; }
    if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'z' && !typing) { e.preventDefault(); undo(); return; }
    if (typing || e.metaKey || e.ctrlKey) return;
    if (e.key === 'Escape') {
      planDrag = null; wallDraw = null; wallDrag = null; S.wallSel = null;
      S.selectedRoom = null; S.selectedOpening = null; S.selectedStair = null; S.selection = null; S.selectedFurn = null;
      renderRooms(); renderOpeningPanel(); renderStairPanel(); renderSelectPanel(); renderFurniturePanel(); renderPlan(); setHud('');
      return;
    }
    const i = Number(e.key);
    if (i >= 1 && i <= 5) setType(TYPES[i - 1]);
    // single-letter tool shortcuts (the toolbar tooltips show them)
    const k = e.key.toLowerCase();
    const keys3d = { a: 'add', r: 'remove', p: 'paint' };
    const keys2d = { m: 'room', w: 'wall', d: 'door', n: 'window', e: 'erase', x: 'cut', b: 'slab', s: 'stairs', o: 'shape', f: 'roof', c: 'comment', v: 'select', u: 'furniture' };
    if (S.view === '2d' && S.tool2d === 'select' && S.wallSel?.kind === 'run' && e.key.startsWith('Arrow')) {
      e.preventDefault();
      const n = e.shiftKey ? 5 : 1, ax = S.wallSel.axis;
      const k = { ArrowLeft: ax === 'z' ? -n : 0, ArrowRight: ax === 'z' ? n : 0, ArrowUp: ax === 'x' ? -n : 0, ArrowDown: ax === 'x' ? n : 0 }[e.key];
      if (k) { S.wallSel = pushRun(S.wallSel, k); renderSelectPanel(); }
      return;
    }
    if (S.view === '2d' && S.tool2d === 'select' && S.selection && e.key.startsWith('Arrow')) {
      e.preventDefault();
      const n = e.shiftKey ? 5 : 1, dir = { ArrowLeft: [-n, 0], ArrowRight: [n, 0], ArrowUp: [0, -n], ArrowDown: [0, n] }[e.key];
      transformSelection('move', { dx: dir[0], dz: dir[1] });
      return;
    }
    if (S.view === '2d' && S.tool2d === 'furniture' && k === 'r') {
      const it = (S.floors[S.floor].furniture || []).find((x) => x.id === S.selectedFurn);
      if (it) rotateFurniture(it); else { S.furnRot = (S.furnRot + 90) % 360; renderPlan(); }
      return;
    }
    if ((e.key === 'Delete' || e.key === 'Backspace') && S.view === '2d') {
      if (S.tool2d === 'furniture' && S.selectedFurn) { removeFurniture(S.selectedFurn); return; }
      if (S.tool2d === 'select' && S.wallSel) { deleteWallSel(); return; }
      if (S.tool2d === 'select' && S.selection) { deleteSelection(); return; }
    }
    if (S.view === '3d' && keys3d[k]) document.querySelector(`#tool3d [data-tool="${keys3d[k]}"]`)?.click();
    if (S.view === '2d' && S.drawMode === 'plan' && keys2d[k]) setTool2d(keys2d[k]);
    if ((e.key === 'Delete' || e.key === 'Backspace') && S.selectedOpening && S.view === '2d'
      && (S.tool2d === 'door' || S.tool2d === 'window')) {
      $('opRemove').click();
      return;
    }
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
  try {
    const d = await (await fetch('/rates')).json();
    DEFAULT_RATES = d.rates; RATE_UNITS = d.units || {}; PRESETS = d.presets || {}; FINISHES = d.finishes || null;
  } catch { DEFAULT_RATES = {}; }
}

// ── Boot ────────────────────────────────────────────────────

// ============================================================
// PROFESSIONAL TOOLS: select / move / copy / mirror, stair types,
// arched openings, site and bye-laws, furniture and fixtures
// ============================================================

// ── Select, move, copy, mirror, rotate ──────────────────────
// A selection is a rectangle of cells on the floor being edited. Transforms move the
// walls, doors and windows in it (levels 1..ny), plus rooms, stairs and furniture that
// lie fully inside. Floor and roof slabs stay where they are (use Cut / Slab for those).
S.selection = null;
const inRect = (r, x, z) => x >= r.x0 && x <= r.x1 && z >= r.z0 && z <= r.z1;
function selectionContents(r) {
  const fl = S.floors[S.floor];
  return {
    rooms: fl.rooms.filter((rm) => rm.x0 >= r.x0 && rm.x1 <= r.x1 && rm.z0 >= r.z0 && rm.z1 <= r.z1),
    stairs: (fl.stairs || []).filter((st) => st.x0 >= r.x0 && st.x1 <= r.x1 && st.z0 >= r.z0 && st.z1 <= r.z1),
    furniture: (fl.furniture || []).filter((it) => it.x >= r.x0 && it.x <= r.x1 + 1 && it.z >= r.z0 && it.z <= r.z1 + 1),
  };
}
// kind: 'move' (dx, dz), 'mirrorX', 'mirrorZ', 'rotate' (90° clockwise); copy keeps the original.
function transformSelection(kind, { dx = 0, dz = 0, copy = false } = {}) {
  const r = S.selection;
  if (!r || !editable()) return;
  const w = r.x1 - r.x0 + 1, h = r.z1 - r.z0 + 1;
  // cell mapping (integer cells) and point mapping (continuous positions, in blocks)
  const cell = {
    move: (x, z) => [x + dx, z + dz],
    mirrorX: (x, z) => [r.x0 + r.x1 - x, z],
    mirrorZ: (x, z) => [x, r.z0 + r.z1 - z],
    rotate: (x, z) => [r.x0 + (h - 1 - (z - r.z0)), r.z0 + (x - r.x0)],
  }[kind];
  const pt = {
    move: (x, z) => [x + dx, z + dz],
    mirrorX: (x, z) => [r.x0 + r.x1 + 1 - x, z],
    mirrorZ: (x, z) => [x, r.z0 + r.z1 + 1 - z],
    rotate: (x, z) => [r.x0 + (h - (z - r.z0)), r.z0 + (x - r.x0)],
  }[kind];
  const target = (() => {
    const a = cell(r.x0, r.z0), b = cell(r.x1, r.z1);
    return normRect({ x0: a[0], z0: a[1], x1: b[0], z1: b[1] });
  })();
  if (target.x0 < 0 || target.z0 < 0 || target.x1 >= S.nx || target.z1 >= S.nz) {
    setHud('That would go past the edge of the site — make the site bigger (Structure) or move less.'); return;
  }
  pushHistory();
  const v = S.voxels, f = S.floor;
  // contents of the source columns
  const src = [];
  for (const [k, t] of v) {
    const [x, y, z] = parse(k);
    if (y >= 1 && y <= S.ny && inRect(r, x, z)) src.push([x, y, z, t]);
  }
  const specs = [], shapes = [];
  for (const [k, sp] of Object.entries(S.openingSpecs)) {
    const [ff, xz] = k.split('|'); const [x, z] = xz.split(',').map(Number);
    if (+ff === f && inRect(r, x, z)) specs.push([x, z, sp]);
  }
  for (const [k, sh] of Object.entries(S.openingShapes)) {
    const [ff, xz] = k.split('|'); const [x, z] = xz.split(',').map(Number);
    if (+ff === f && inRect(r, x, z)) shapes.push([x, z, sh]);
  }
  const { rooms, stairs, furniture } = selectionContents(r);
  dropWallObjects(r);
  if (!copy) {
    for (const [x, y, z] of src) v.delete(key(x, y, z));
    for (const [x, z] of specs) delete S.openingSpecs[`${f}|${x},${z}`];
    for (const [x, z] of shapes) delete S.openingShapes[`${f}|${x},${z}`];
    for (const st of stairs) stairwell(st, f, false);
  }
  for (const [x, y, z, t] of src) { const [nx, nz] = cell(x, z); v.set(key(nx, y, nz), t); }
  for (const [x, z, sp] of specs) { const op = findOpening(...cell(x, z)); if (op) S.openingSpecs[specKey(op)] = sp; }
  for (const [x, z, sh] of shapes) { const op = findOpening(...cell(x, z)); if (op) S.openingShapes[specKey(op)] = sh; }
  const fl = S.floors[f];
  const mapRect = (o) => {
    const a = cell(o.x0, o.z0), b = cell(o.x1, o.z1);
    return normRect({ x0: a[0], z0: a[1], x1: b[0], z1: b[1] });
  };
  const mapShape = (sh) => {
    if (!sh) return sh;
    if (sh.kind === 'rect') { const n = mapRect({ x0: sh.x0, z0: sh.z0, x1: sh.x1, z1: sh.z1 }); return { ...sh, ...n }; }
    const [cx, cz] = pt(sh.cx, sh.cz);
    const out = { ...sh, cx, cz };
    if (kind === 'rotate' && sh.kind === 'ellipse') { out.rx = sh.rz; out.rz = sh.rx; }
    if (sh.rot != null || sh.kind === 'semicircle' || sh.kind === 'polygon') {
      const rot = sh.rot || 0;
      out.rot = kind === 'mirrorX' ? 180 - rot : kind === 'mirrorZ' ? -rot : kind === 'rotate' ? rot + 90 : rot;
    }
    return out;
  };
  for (const rm of rooms) {
    const n = { ...rm, ...mapRect(rm), shape: mapShape(rm.shape) };
    if (!n.shape) delete n.shape;
    if (copy) fl.rooms.push({ ...n, id: uid(), name: `${rm.name} (copy)` }); else Object.assign(rm, n);
  }
  for (const st of stairs) {
    const n = { ...st, ...mapRect(st) };
    if (kind === 'mirrorX' || kind === 'mirrorZ') n.flip = !st.flip;
    if (copy) { const c = { ...n, id: uid() }; fl.stairs.push(c); stairwell(c, f, true); } else { Object.assign(st, n); stairwell(st, f, true); }
  }
  for (const it of furniture) {
    const [x, z] = pt(it.x, it.z);
    const rot = kind === 'rotate' ? (it.rot + 90) % 360
      : kind === 'mirrorX' ? (360 - it.rot) % 360 : kind === 'mirrorZ' ? (540 - it.rot) % 360 : it.rot;
    if (copy) fl.furniture.push({ ...it, id: uid(), x, z, rot }); else Object.assign(it, { x, z, rot });
  }
  S.selection = target;
  S.selectedOpening = null;
  onModelChanged({ skip3dFit: true });
  renderSelectPanel();
}
// Moving or deleting an area turns the wall objects in it into plain walls.
function dropWallObjects(r) {
  const fl = S.floors[S.floor];
  fl.walls = (fl.walls || []).filter((w) => !(w.cells || []).some(([x, z]) => inRect(r, x, z)));
}
function deleteSelection() {
  const r = S.selection;
  if (!r || !editable()) return;
  pushHistory();
  const f = S.floor, fl = S.floors[f];
  for (const k of [...S.voxels.keys()]) { const [x, y, z] = parse(k); if (y >= 1 && y <= S.ny && inRect(r, x, z)) S.voxels.delete(k); }
  for (const k of Object.keys(S.openingSpecs)) { const [ff, xz] = k.split('|'); const [x, z] = xz.split(',').map(Number); if (+ff === f && inRect(r, x, z)) delete S.openingSpecs[k]; }
  const { rooms, stairs, furniture } = selectionContents(r);
  dropWallObjects(r);
  fl.rooms = fl.rooms.filter((x) => !rooms.includes(x));
  for (const st of stairs) stairwell(st, f, false);
  fl.stairs = (fl.stairs || []).filter((x) => !stairs.includes(x));
  fl.furniture = (fl.furniture || []).filter((x) => !furniture.includes(x));
  onModelChanged({ skip3dFit: true });
  renderSelectPanel();
}
function renderSelectPanel() {
  const box = $('selectPanel');
  box.hidden = S.tool2d !== 'select';
  if (box.hidden) return;
  checkWallSel();
  if (S.wallSel) { renderWallPanel(box); return; }
  const r = S.selection;
  if (!r) {
    box.innerHTML = `<p class="note"><b>Click a wall</b> to push, pull or bend it, or to change a round room's radius.</p>
      <p class="note"><b>Drag on the floor</b> (or Shift+drag) to select an area, then move it (arrow keys or drag), copy, mirror or rotate it.
      Walls, doors, windows, rooms, stairs and furniture inside move together; floor and roof slabs stay.</p>`;
    return;
  }
  const c = selectionContents(r);
  const n = [...S.voxels.keys()].filter((k) => { const [x, y, z] = parse(k); return y >= 1 && y <= S.ny && inRect(r, x, z); }).length;
  box.innerHTML = `<h3>Selection ${m(r.x1 - r.x0 + 1)} × ${m(r.z1 - r.z0 + 1)} m</h3>
    <p class="note">${n ? `${Math.round(n / Math.max(1, S.ny))} wall columns` : 'No walls'}${c.rooms.length ? `, ${c.rooms.length} room${c.rooms.length > 1 ? 's' : ''}` : ''}${c.stairs.length ? `, ${c.stairs.length} stair${c.stairs.length > 1 ? 's' : ''}` : ''}${c.furniture.length ? `, ${c.furniture.length} furniture item${c.furniture.length > 1 ? 's' : ''}` : ''}.
      Arrow keys move it 0.3 m (Shift: 1.5 m); drag inside it to move.</p>
    <div class="sel-grid">
      <button class="btn small" data-sel="left" title="Move left">←</button><button class="btn small" data-sel="up" title="Move back">↑</button>
      <button class="btn small" data-sel="down" title="Move forward">↓</button><button class="btn small" data-sel="right" title="Move right">→</button>
    </div>
    <div class="sel-actions">
      <button class="btn small" data-sel="copy">Copy beside it</button>
      <button class="btn small" data-sel="mirrorX">Mirror ↔</button>
      <button class="btn small" data-sel="mirrorZ">Mirror ↕</button>
      <button class="btn small" data-sel="rotate">Rotate 90°</button>
      <button class="btn small" data-sel="delete">Delete contents</button>
    </div>`;
  box.querySelectorAll('[data-sel]').forEach((b) => b.addEventListener('click', () => selectAction(b.dataset.sel)));
}
function selectAction(a) {
  const r = S.selection; if (!r) return;
  const step = { left: [-1, 0], right: [1, 0], up: [0, -1], down: [0, 1] }[a];
  if (step) return transformSelection('move', { dx: step[0], dz: step[1] });
  if (a === 'copy') {
    const w = r.x1 - r.x0 + 1, h = r.z1 - r.z0 + 1;
    // beside it to the right, else below, else left, else above
    for (const [dx, dz] of [[w, 0], [0, h], [-w, 0], [0, -h]]) {
      if (r.x0 + dx >= 0 && r.x1 + dx < S.nx && r.z0 + dz >= 0 && r.z1 + dz < S.nz) return transformSelection('move', { dx, dz, copy: true });
    }
    setHud('No room beside the selection for a copy — make the site bigger first.'); return;
  }
  if (a === 'delete') return deleteSelection();
  transformSelection(a);
}
function drawSelection(ctx, X, Y, s, drag) {
  const r = drag || S.selection;
  if (!r) return;
  ctx.save();
  ctx.strokeStyle = DRAW_ACCENT; ctx.lineWidth = 2; ctx.setLineDash([7, 4]);
  ctx.fillStyle = accentA(0.08);
  const x0 = X(r.x0), y0 = Y(r.z0), x1 = X(r.x1 + 1), y1 = Y(r.z1 + 1);
  ctx.fillRect(x0, y0, x1 - x0, y1 - y0); ctx.strokeRect(x0, y0, x1 - x0, y1 - y0);
  ctx.setLineDash([]); ctx.fillStyle = DRAW_ACCENT;
  for (const [hx, hy] of [[x0, y0], [x1, y0], [x0, y1], [x1, y1]]) ctx.fillRect(hx - 3, hy - 3, 6, 6);
  ctx.restore();
}

// ── Stair types ─────────────────────────────────────────────
const STAIR_TYPES = { dogleg: 'Dog-legged (two flights, half landing)', straight: 'Straight (one flight)', lshape: 'L-shaped (quarter landing)', spiral: 'Spiral (round)' };
S.stairType = 'dogleg';
// Everything needed to draw a stair: lines and circles (in blocks), the walking line and the UP mark.
function stairDrawing(st) {
  const type = st.type || 'dogleg';
  const x0 = st.x0, z0 = st.z0, x1 = st.x1 + 1, z1 = st.z1 + 1, w = x1 - x0, d = z1 - z0;
  const risers = Math.max(4, Math.round(((S.ny + 1) * VOXEL_M) / RISE_M));
  const out = { lines: [], circles: [], walk: [], up: null, risers, type };
  const L = (a, b, c, e) => out.lines.push([a, b, c, e]);
  if (type === 'straight') {
    const alongX = w >= d, n = risers;
    for (let i = 1; i < n; i++) { const p = (i / n) * (alongX ? w : d); if (alongX) L(x0 + p, z0, x0 + p, z1); else L(x0, z1 - p, x1, z1 - p); }
    out.walk = alongX ? [[x0 + 0.5, (z0 + z1) / 2], [x1 - 0.4, (z0 + z1) / 2]] : [[(x0 + x1) / 2, z1 - 0.5], [(x0 + x1) / 2, z0 + 0.4]];
    out.up = alongX ? [x0 + 1.4, (z0 + z1) / 2 - 0.8] : [(x0 + x1) / 2 + 0.9, z1 - 1.4];
    out.tread = (alongX ? w : d) * VOXEL_M / n; out.width = (alongX ? d : w) * VOXEL_M;
    return out;
  }
  if (type === 'lshape') {
    // first flight along the front band (left to right), quarter landing at the front-right
    // corner, second flight up the right band toward the back; mirrored when flipped
    const a = Math.max(3, Math.floor(Math.min(w, d) / 2)), run1 = w - a, run2 = d - a;
    const n1 = Math.max(2, Math.round((risers * run1) / (run1 + run2))), n2 = Math.max(2, risers - n1);
    const fx = (x) => (st.flip ? x0 + x1 - x : x);
    const Lf = (a1, b1, c1, e1) => L(fx(a1), b1, fx(c1), e1);
    Lf(x0, z1 - a, x1 - a, z1 - a);                       // inner edge of flight 1
    Lf(x1 - a, z0, x1 - a, z1 - a);                       // inner edge of flight 2
    Lf(x1 - a, z1 - a, x1, z1 - a); Lf(x1 - a, z1 - a, x1 - a, z1); // landing
    for (let i = 1; i < n1; i++) { const p = x0 + (i / n1) * run1; Lf(p, z1 - a, p, z1); }
    for (let i = 1; i < n2; i++) { const p = z1 - a - (i / n2) * run2; Lf(x1 - a, p, x1, p); }
    out.walk = [[fx(x0 + 0.5), z1 - a / 2], [fx(x1 - a / 2), z1 - a / 2], [fx(x1 - a / 2), z0 + 0.4]];
    out.up = [fx(x0 + 1.3), z1 - a / 2 - 0.9];
    out.tread = Math.min(run1 / n1, run2 / n2) * VOXEL_M; out.width = a * VOXEL_M;
    return out;
  }
  if (type === 'spiral') {
    const R = Math.min(w, d) / 2, cx = (x0 + x1) / 2, cz = (z0 + z1) / 2, core = Math.min(0.6, R * 0.18);
    const sweep = Math.min(Math.PI * 1.85, risers * (Math.PI / 9)), step = sweep / risers;
    out.circles.push([cx, cz, R], [cx, cz, core]);
    for (let i = 0; i <= risers; i++) {
      const ang = -Math.PI / 2 + i * step;
      L(cx + Math.cos(ang) * core, cz + Math.sin(ang) * core, cx + Math.cos(ang) * R, cz + Math.sin(ang) * R);
    }
    for (let i = 0; i <= 16; i++) { const ang = -Math.PI / 2 + (sweep * i) / 16; out.walk.push([cx + Math.cos(ang) * R * 0.62, cz + Math.sin(ang) * R * 0.62]); }
    out.up = [cx + R * 0.35, cz - R * 0.62];
    out.tread = 2 * Math.PI * R * 0.62 * VOXEL_M * (step / (2 * Math.PI)); out.width = (R - core) * VOXEL_M;
    out.spiral = { cx, cz, R, core, step };
    return out;
  }
  // dog-legged (the original): two flights side by side, landing at the far end
  const g = stairGeom(st);
  const at = (u) => (g.alongX ? x0 + u : z1 - u);
  const mid = g.alongX ? (z0 + z1) / 2 : (x0 + x1) / 2;
  if (g.alongX) { L(x0, mid, at(g.run), mid); L(at(g.run), z0, at(g.run), z1); }
  else { L(mid, z1, mid, at(g.run)); L(x0, at(g.run), x1, at(g.run)); }
  for (let i = 1; i < g.perFlight; i++) { const p = at((g.run * i) / g.perFlight); if (g.alongX) L(p, z0, p, z1); else L(x0, p, x1, p); }
  const a1 = g.alongX ? (z0 + mid) / 2 : (x0 + mid) / 2, a2 = g.alongX ? (mid + z1) / 2 : (mid + x1) / 2, endL = at(g.run + g.landing / 2);
  out.walk = g.alongX ? [[at(0.5), a2], [endL, a2], [endL, a1], [at(0.5), a1]] : [[a1, at(0.5)], [a1, endL], [a2, endL], [a2, at(0.5)]];
  out.up = g.alongX ? [at(1.2), a2] : [a1, at(1.2)];
  out.tread = (g.run * VOXEL_M) / g.perFlight; out.width = (g.short / 2) * VOXEL_M;
  return out;
}
function stairWarningsFor(st) {
  const dr = stairDrawing(st), out = [];
  if (dr.width < 0.9) out.push(`narrow: the flight is ${dr.width.toFixed(2)} m wide (0.9 m minimum for houses)`);
  if (dr.tread < 0.25) out.push(`steep: treads are about ${Math.round(dr.tread * 1000)} mm (250 mm minimum) — make it longer`);
  return out;
}
function drawStairsTyped(ctx, st, X, Y, s, fs, print) {
  const dr = stairDrawing(st);
  ctx.save();
  ctx.lineWidth = fs; ctx.strokeStyle = '#3b3b3b'; ctx.fillStyle = '#f3f1ec';
  const x0 = X(st.x0), y0 = Y(st.z0), x1 = X(st.x1 + 1), y1 = Y(st.z1 + 1);
  if (dr.type === 'spiral') {
    const [cx, cz, R] = dr.circles[0];
    ctx.beginPath(); ctx.arc(X(cx), Y(cz), R * s, 0, Math.PI * 2); ctx.fill(); ctx.stroke();
    ctx.beginPath(); ctx.arc(X(cx), Y(cz), dr.circles[1][2] * s, 0, Math.PI * 2); ctx.stroke();
    ctx.setLineDash([4 * fs, 3 * fs]); ctx.strokeStyle = '#9a958c'; ctx.strokeRect(x0, y0, x1 - x0, y1 - y0); ctx.setLineDash([]); ctx.strokeStyle = '#3b3b3b';
  } else { ctx.fillRect(x0, y0, x1 - x0, y1 - y0); ctx.strokeRect(x0, y0, x1 - x0, y1 - y0); }
  ctx.beginPath();
  for (const [a, b, c, e] of dr.lines) { ctx.moveTo(X(a), Y(b)); ctx.lineTo(X(c), Y(e)); }
  ctx.stroke();
  // walking line with an arrow at the top end
  ctx.strokeStyle = DRAW_ACCENT; ctx.lineWidth = 1.5 * fs;
  ctx.beginPath(); dr.walk.forEach(([a, b], i) => ctx[i ? 'lineTo' : 'moveTo'](X(a), Y(b))); ctx.stroke();
  const [ex, ey] = dr.walk[dr.walk.length - 1], [px, py] = dr.walk[dr.walk.length - 2];
  const ang = Math.atan2(Y(ey) - Y(py), X(ex) - X(px)), hl = 6 * fs;
  ctx.beginPath();
  ctx.moveTo(X(ex), Y(ey)); ctx.lineTo(X(ex) - hl * Math.cos(ang - 0.45), Y(ey) - hl * Math.sin(ang - 0.45));
  ctx.moveTo(X(ex), Y(ey)); ctx.lineTo(X(ex) - hl * Math.cos(ang + 0.45), Y(ey) - hl * Math.sin(ang + 0.45));
  ctx.stroke();
  ctx.fillStyle = DRAW_ACCENT; ctx.font = `700 ${10 * fs}px Inter, sans-serif`; ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
  ctx.fillText('UP', X(dr.up[0]), Y(dr.up[1]));
  if (st.id === S.selectedStair && !print) { ctx.strokeStyle = DRAW_ACCENT; ctx.lineWidth = 2.5; ctx.strokeRect(x0 - 2, y0 - 2, x1 - x0 + 4, y1 - y0 + 4); }
  ctx.restore();
}
// 3D steps for every stair type
function stairs3dTyped(st, f, add) {
  const dr = stairDrawing(st), L = storeyLevels(), base = f * L + 1, n = dr.risers, rise = L / n;
  const ox = -S.nx / 2, oz = -S.nz / 2;
  const box = (cx, cz, sx, sz, top, rotY = 0) => {
    const mesh = shadowed(new THREE.Mesh(stepGeo, stairMat));
    mesh.scale.set(sx, top, sz);
    mesh.position.set(ox + cx, base + top / 2, oz + cz);
    mesh.rotation.y = rotY;
    add(mesh);
  };
  const x0 = st.x0, z0 = st.z0, x1 = st.x1 + 1, z1 = st.z1 + 1, w = x1 - x0, d = z1 - z0;
  if (dr.type === 'dogleg') {
    // two flights side by side, half landing at the far end
    const g = stairGeom(st), tread = g.run / g.perFlight, half = g.short / 2, r2 = L / (2 * g.perFlight);
    const flat = (a0, a1, b0, b1, h) => (g.alongX            // a: along the run, b: across
      ? box(x0 + (a0 + a1) / 2, z0 + (b0 + b1) / 2, (a1 - a0) * 0.98, (b1 - b0) * 0.98, h)
      : box(x0 + (b0 + b1) / 2, z1 - (a0 + a1) / 2, (b1 - b0) * 0.98, (a1 - a0) * 0.98, h));
    const near = g.alongX ? [half, g.short] : [0, half], far = g.alongX ? [0, half] : [half, g.short];
    for (let i = 0; i < g.perFlight; i++) flat(i * tread, (i + 1) * tread, ...near, (i + 1) * r2);
    flat(g.run, g.long, 0, g.short, g.perFlight * r2);
    for (let j = 0; j < g.perFlight; j++) flat(g.run - (j + 1) * tread, g.run - j * tread, ...far, (g.perFlight + j + 1) * r2);
  } else if (dr.type === 'straight') {
    const alongX = w >= d, len = alongX ? w : d, t = len / n;
    for (let i = 0; i < n; i++) {
      if (alongX) box(x0 + (i + 0.5) * t, (z0 + z1) / 2, t * 0.98, d * 0.98, (i + 1) * rise);
      else box((x0 + x1) / 2, z1 - (i + 0.5) * t, w * 0.98, t * 0.98, (i + 1) * rise);
    }
  } else if (dr.type === 'lshape') {
    const a = Math.max(3, Math.floor(Math.min(w, d) / 2)), run1 = w - a, run2 = d - a;
    const n1 = Math.max(2, Math.round((n * run1) / (run1 + run2))), n2 = Math.max(2, n - n1);
    const fx = (x) => (st.flip ? x0 + x1 - x : x);
    for (let i = 0; i < n1; i++) box(fx(x0 + (i + 0.5) * (run1 / n1)), z1 - a / 2, (run1 / n1) * 0.98, a * 0.98, (i + 1) * rise);
    box(fx(x1 - a / 2), z1 - a / 2, a * 0.98, a * 0.98, n1 * rise);
    for (let j = 0; j < n2; j++) box(fx(x1 - a / 2), z1 - a - (j + 0.5) * (run2 / n2), a * 0.98, (run2 / n2) * 0.98, (n1 + j + 1) * rise);
  } else if (dr.type === 'spiral') {
    const { cx, cz, R, core, step } = dr.spiral;
    for (let i = 0; i < n; i++) {
      const ang = -Math.PI / 2 + (i + 0.5) * step, rm = (R + core) / 2;
      const mesh = shadowed(new THREE.Mesh(stepGeo, stairMat));
      mesh.scale.set(R - core, rise * 0.9, Math.max(0.2, rm * step * 1.05));
      mesh.position.set(ox + cx + Math.cos(ang) * rm, base + (i + 0.55) * rise, oz + cz + Math.sin(ang) * rm);
      mesh.rotation.y = -ang;
      add(mesh);
    }
    const col = shadowed(new THREE.Mesh(new THREE.CylinderGeometry(core, core, L, 16), stairMat));
    col.position.set(ox + cx, base + L / 2, oz + cz);
    add(col);
  }
}

// ── Arched openings ─────────────────────────────────────────
S.openingShapes = {};               // "floor|x,z" → 'arch'
function drawArches(ctx, view, X, Y, s, fs, at, sideProj) {
  if (view.kind !== 'elevation') return;
  const keep = S.floor, L = storeyLevels();
  for (const [k, shape] of Object.entries(S.openingShapes)) {
    if (shape !== 'arch') continue;
    const [ff, xz] = k.split('|'); const [x, z] = xz.split(',').map(Number);
    if (+ff >= S.storeys) continue;
    S.floor = +ff;
    const op = findOpening(x, z);
    S.floor = keep;
    if (!op) continue;
    const us = op.cells.map(([cx, cz]) => sideProj(cx, cz));
    const d = us[0][1];
    const vTop = +ff * L + 1 + op.size.sill + op.size.h - 1;
    const vis = at(us[0][0], vTop);
    if (!vis || vis.d !== d || vis.t !== op.type) continue;   // not on this face, or hidden
    const u0 = Math.min(...us.map((p) => p[0])), u1 = Math.max(...us.map((p) => p[0])) + 1;
    const xl = X(u0), xr = X(u1), top = Y(vTop + 1), rx = (xr - xl) / 2, ry = Math.min(rx, (op.size.h * s) * 0.5);
    ctx.save();
    ctx.fillStyle = rgb(fade(EC.wall, Math.min(0.62, d * 0.035)));
    ctx.beginPath();
    ctx.moveTo(xl, top + ry); ctx.lineTo(xl, top - 0.5); ctx.lineTo(xr, top - 0.5); ctx.lineTo(xr, top + ry);
    ctx.ellipse(xl + rx, top + ry, rx, ry, 0, 0, Math.PI, true);
    ctx.closePath(); ctx.fill();
    ctx.strokeStyle = '#2e2c2a'; ctx.lineWidth = 1.2 * fs;
    ctx.beginPath(); ctx.ellipse(xl + rx, top + ry, rx, ry, 0, Math.PI, 0); ctx.stroke();
    ctx.restore();
  }
}

// ── Site and bye-laws ───────────────────────────────────────
// The plot is a rectangle; ox / oz place the model's grid inside it (m from the plot's left
// and back boundaries). Limits are optional; only the ones filled in are checked.
S.site = null;
const SITE_FIELDS = [
  ['w', 'Plot width (m)', 'left to right'], ['d', 'Plot depth (m)', 'back to front'],
  ['ox', 'Grid from left boundary (m)', ''], ['oz', 'Grid from back boundary (m)', ''],
  ['front', 'Front setback min (m)', ''], ['rear', 'Rear setback min (m)', ''],
  ['left', 'Left setback min (m)', ''], ['right', 'Right setback min (m)', ''],
  ['far', 'Max FAR / FSI', 'built-up ÷ plot area'], ['coverage', 'Max ground coverage (%)', ''],
  ['height', 'Max height (m)', ''],
];
function siteDefaults() {
  const gw = S.nx * VOXEL_M, gd = S.nz * VOXEL_M;
  return { w: +(gw + 6).toFixed(2), d: +(gd + 6).toFixed(2), ox: 3, oz: 3, front: null, rear: null, left: null, right: null, far: null, coverage: null, height: null };
}
// Measured facts about the building on its plot.
function siteFacts() {
  const st = S.site; if (!st) return null;
  let x0 = Infinity, x1 = -Infinity, z0 = Infinity, z1 = -Infinity, built = 0, ground = 0;
  S.floors.forEach((fl, f) => {
    const cells = planCells(fl.voxels);
    let area = 0;
    for (const [ck, t] of cells) {
      const [x, z] = ck.split(',').map(Number);
      x0 = Math.min(x0, x); x1 = Math.max(x1, x); z0 = Math.min(z0, z); z1 = Math.max(z1, z);
      area++;
      void t;
    }
    built += area * CELL_AREA;
    if (f === 0) ground = area * CELL_AREA;
  });
  if (x0 === Infinity) return null;
  const plot = st.w * st.d;
  const roofRise = Math.max(0, ...S.floors.flatMap((fl) => (fl.roofs || []).map((rf) => rf.rise)));
  return {
    plot, built, ground,
    left: st.ox + x0 * VOXEL_M, rear: st.oz + z0 * VOXEL_M,
    right: st.w - (st.ox + (x1 + 1) * VOXEL_M), front: st.d - (st.oz + (z1 + 1) * VOXEL_M),
    far: built / plot, coverage: (ground / plot) * 100,
    height: S.storeys * storeyLevels() * VOXEL_M + 0.15 + roofRise,
    box: { x0, x1, z0, z1 },
  };
}
function siteChecks(add) {
  const st = S.site, k = siteFacts();
  if (!st || !k) return;
  for (const side of ['front', 'rear', 'left', 'right']) {
    if (k[side] < -0.001) add('warn', `Site: the building goes ${(-k[side]).toFixed(2)} m past the ${side} boundary of the plot.`);
    else if (st[side] != null && k[side] + 1e-6 < st[side]) add('warn', `Site: ${side} setback is ${k[side].toFixed(2)} m — at least ${st[side]} m is required.`);
  }
  if (st.far != null && k.far > st.far + 1e-6) add('warn', `Site: FAR / FSI is ${k.far.toFixed(2)} (${k.built.toFixed(1)} m² built on a ${k.plot.toFixed(1)} m² plot) — the limit is ${st.far}.`);
  if (st.coverage != null && k.coverage > st.coverage + 1e-6) add('warn', `Site: ground coverage is ${k.coverage.toFixed(1)}% — the limit is ${st.coverage}%.`);
  if (st.height != null && k.height > st.height + 1e-6) add('warn', `Site: building height is about ${k.height.toFixed(2)} m — the limit is ${st.height} m.`);
  add('info', `Site: plot ${k.plot.toFixed(1)} m², ground coverage ${k.coverage.toFixed(1)}%, FAR ${k.far.toFixed(2)}, height about ${k.height.toFixed(1)} m.`);
}
function renderSitePanel() {
  const box = $('siteBox'); if (!box) return;
  const st = S.site;
  $('siteOn').checked = !!st;
  box.hidden = !st;
  if (!st) { $('siteSummary').textContent = 'Add the plot to check setbacks, FAR / FSI, ground coverage and height, and to draw a site plan.'; return; }
  box.innerHTML = SITE_FIELDS.map(([k, label, hint]) => `<label title="${esc(hint)}">${esc(label)}<input type="number" step="0.1" min="0" data-site="${k}" value="${st[k] ?? ''}" placeholder="${k === 'w' || k === 'd' || k === 'ox' || k === 'oz' ? '' : 'no limit'}"></label>`).join('');
  box.querySelectorAll('[data-site]').forEach((inp) => inp.addEventListener('change', () => {
    if (!editable()) { renderSitePanel(); return; }
    pushHistory();
    const v = inp.value === '' ? null : Math.max(0, +inp.value);
    S.site = { ...S.site, [inp.dataset.site]: v };
    if (['w', 'd', 'ox', 'oz'].includes(inp.dataset.site) && v == null) S.site[inp.dataset.site] = siteDefaults()[inp.dataset.site];
    onModelChanged({ skip3dFit: true });
    renderSitePanel();
  }));
  const k = siteFacts();
  $('siteSummary').textContent = k ? `Plot ${k.plot.toFixed(1)} m² · coverage ${k.coverage.toFixed(1)}% · FAR ${k.far.toFixed(2)} · setbacks F ${k.front.toFixed(2)} / R ${k.rear.toFixed(2)} / L ${k.left.toFixed(2)} / Rt ${k.right.toFixed(2)} m` : '';
}
// Site plan: plot boundary, setback lines, the building footprint and the measured setbacks.
function drawSitePlan(ctx, w, h, opts = {}) {
  const fs = opts.fs ?? (opts.print ? w / 900 : 1);
  const st = S.site, k = siteFacts();
  ctx.save();
  ctx.fillStyle = opts.print ? '#ffffff' : '#fbfaf7'; ctx.fillRect(0, 0, w, h);
  if (!st || !k) {
    ctx.fillStyle = '#6b6f76'; ctx.font = `600 ${13 * fs}px Inter, sans-serif`; ctx.textAlign = 'center';
    ctx.fillText('Turn on "Site & bye-laws" in the Design panel to draw the site plan.', w / 2, h / 2);
    ctx.restore(); return;
  }
  const margin = 90 * fs, M = Math.min((w - margin * 2) / st.w, (h - margin * 2 - 40 * fs) / st.d);   // px per metre
  const ox = (w - st.w * M) / 2, oy = (h - 40 * fs - st.d * M) / 2;
  const PX = (m0) => ox + m0 * M, PY = (m0) => oy + m0 * M;
  const gx = (x) => PX(st.ox + x * VOXEL_M), gz = (z) => PY(st.oz + z * VOXEL_M);
  // footprint: every floor's cells, darker for the ground floor
  // one path per floor, filled once, so the cells merge into a clean footprint
  S.floors.forEach((fl, f) => {
    const path = new Path2D();
    for (const [ck] of planCells(fl.voxels)) {
      const [x, z] = ck.split(',').map(Number);
      path.rect(gx(x), gz(z), VOXEL_M * M + 0.6, VOXEL_M * M + 0.6);
    }
    ctx.fillStyle = f === 0 ? 'rgba(60,60,60,.55)' : 'rgba(60,60,60,.18)';
    ctx.fill(path);
  });
  // setback line
  const sb = { front: st.front || 0, rear: st.rear || 0, left: st.left || 0, right: st.right || 0 };
  ctx.strokeStyle = DRAW_ACCENT; ctx.lineWidth = 1.2 * fs; ctx.setLineDash([8 * fs, 5 * fs]);
  ctx.strokeRect(PX(sb.left), PY(sb.rear), (st.w - sb.left - sb.right) * M, (st.d - sb.rear - sb.front) * M);
  // plot boundary (dash-dot)
  ctx.strokeStyle = '#1f2328'; ctx.lineWidth = 2 * fs; ctx.setLineDash([14 * fs, 4 * fs, 3 * fs, 4 * fs]);
  ctx.strokeRect(PX(0), PY(0), st.w * M, st.d * M);
  ctx.setLineDash([]);
  // measured setbacks: from the boundary to the building at the middle of each side
  const cxm = (gx(k.box.x0) + gx(k.box.x1 + 1)) / 2, czm = (gz(k.box.z0) + gz(k.box.z1 + 1)) / 2;
  ctx.font = `700 ${11 * fs}px Inter, sans-serif`; ctx.lineWidth = fs;
  const meas = (x1, y1, x2, y2, val, min) => {
    const bad = min != null && val + 1e-6 < min;
    ctx.strokeStyle = ctx.fillStyle = bad ? '#b4462a' : '#333';
    line(ctx, x1, y1, x2, y2); tick(ctx, x1, y1, fs); tick(ctx, x2, y2, fs);
    ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
    const tx = (x1 + x2) / 2, ty = (y1 + y2) / 2, label = `${val.toFixed(2)} m${min != null ? ` (min ${min})` : ''}`;
    const tw = ctx.measureText(label).width + 8 * fs;
    ctx.save(); ctx.fillStyle = opts.print ? '#ffffff' : '#fbfaf7'; ctx.fillRect(tx - tw / 2, ty - 8 * fs, tw, 16 * fs); ctx.restore();
    ctx.fillText(label, tx, ty);
  };
  meas(cxm, PY(0), cxm, gz(k.box.z0), k.rear, st.rear);
  meas(cxm, gz(k.box.z1 + 1), cxm, PY(st.d), k.front, st.front);
  meas(PX(0), czm, gx(k.box.x0), czm, k.left, st.left);
  meas(gx(k.box.x1 + 1), czm, PX(st.w), czm, k.right, st.right);
  // plot dimensions
  ctx.strokeStyle = '#555'; ctx.fillStyle = '#333'; ctx.font = `700 ${12 * fs}px Inter, sans-serif`;
  line(ctx, PX(0), PY(0) - 26 * fs, PX(st.w), PY(0) - 26 * fs); tick(ctx, PX(0), PY(0) - 26 * fs, fs); tick(ctx, PX(st.w), PY(0) - 26 * fs, fs);
  ctx.textAlign = 'center'; ctx.textBaseline = 'bottom'; ctx.fillText(`${st.w.toFixed(2)} m`, (PX(0) + PX(st.w)) / 2, PY(0) - 30 * fs);
  line(ctx, PX(0) - 26 * fs, PY(0), PX(0) - 26 * fs, PY(st.d)); tick(ctx, PX(0) - 26 * fs, PY(0), fs); tick(ctx, PX(0) - 26 * fs, PY(st.d), fs);
  ctx.save(); ctx.translate(PX(0) - 30 * fs, (PY(0) + PY(st.d)) / 2); ctx.rotate(-Math.PI / 2); ctx.fillText(`${st.d.toFixed(2)} m`, 0, 0); ctx.restore();
  // road and labels
  ctx.fillStyle = '#e4e0d8'; ctx.fillRect(PX(-2), PY(st.d) + 34 * fs, (st.w + 4) * M, 22 * fs);
  ctx.fillStyle = '#555'; ctx.font = `700 ${11 * fs}px Inter, sans-serif`; ctx.textBaseline = 'middle';
  ctx.fillText('ROAD (FRONT)', (PX(0) + PX(st.w)) / 2, PY(st.d) + 45 * fs);
  ctx.textAlign = 'left'; ctx.textBaseline = 'top'; ctx.font = `600 ${11 * fs}px Inter, sans-serif`; ctx.fillStyle = '#333';
  const rows = [`Plot area ${k.plot.toFixed(1)} m²`, `Built-up (all floors) ${k.built.toFixed(1)} m²`, `Ground coverage ${k.coverage.toFixed(1)}%${st.coverage != null ? ` (max ${st.coverage}%)` : ''}`,
    `FAR / FSI ${k.far.toFixed(2)}${st.far != null ? ` (max ${st.far})` : ''}`, `Height about ${k.height.toFixed(1)} m${st.height != null ? ` (max ${st.height} m)` : ''}`];
  rows.forEach((r, i) => ctx.fillText(r, 14 * fs, 14 * fs + i * 16 * fs));
  ctx.textAlign = 'right'; ctx.fillStyle = DRAW_ACCENT;
  ctx.fillText('- - - setback line', w - 14 * fs, h - 20 * fs);
  drawNorthAndScale(ctx, w, h, { s: VOXEL_M * M }, fs);
  ctx.restore();
}

// ── Furniture and fixtures ──────────────────────────────────
// Placed per floor at a centre point (blocks, snapped to 5 cm) with a rotation in 90° steps.
// Drawn from simple symbol primitives (metres, origin at the item's back-left corner) so the
// plan, the PDFs and the DXF use the same symbols. Not part of the construction estimate.
const FURN = {
  bed2: { name: 'Double bed', w: 1.8, d: 2.0, h: 0.5, group: 'Bedroom' },
  bed1: { name: 'Single bed', w: 0.9, d: 1.9, h: 0.5, group: 'Bedroom' },
  wardrobe: { name: 'Wardrobe', w: 1.8, d: 0.6, h: 2.1, group: 'Bedroom' },
  desk: { name: 'Study desk', w: 1.2, d: 0.6, h: 0.75, group: 'Bedroom' },
  sofa3: { name: 'Sofa, 3 seats', w: 2.1, d: 0.9, h: 0.85, group: 'Living' },
  armchair: { name: 'Armchair', w: 0.85, d: 0.85, h: 0.85, group: 'Living' },
  coffee: { name: 'Coffee table', w: 1.1, d: 0.55, h: 0.45, group: 'Living' },
  tv: { name: 'TV unit', w: 1.8, d: 0.45, h: 0.6, group: 'Living' },
  dining6: { name: 'Dining table, 6', w: 1.8, d: 0.9, h: 0.75, group: 'Dining & kitchen' },
  counter: { name: 'Kitchen counter', w: 2.4, d: 0.6, h: 0.9, group: 'Dining & kitchen' },
  fridge: { name: 'Fridge', w: 0.7, d: 0.7, h: 1.8, group: 'Dining & kitchen' },
  wc: { name: 'WC', w: 0.4, d: 0.7, h: 0.4, group: 'Bathroom' },
  basin: { name: 'Wash basin', w: 0.55, d: 0.45, h: 0.85, group: 'Bathroom' },
  shower: { name: 'Shower', w: 0.9, d: 0.9, h: 0.05, group: 'Bathroom' },
  bath: { name: 'Bathtub', w: 1.7, d: 0.75, h: 0.55, group: 'Bathroom' },
  car: { name: 'Car', w: 1.8, d: 4.5, h: 1.5, group: 'Outdoor' },
};
S.furnKind = 'bed2';
S.furnRot = 0;
S.selectedFurn = null;
function furnSymbol(kind) {
  const it = FURN[kind], W = it.w, D = it.d, p = [];
  const R = (x, y, w, h) => p.push({ t: 'rect', x, y, w, h });
  const Ln = (x1, y1, x2, y2) => p.push({ t: 'line', x1, y1, x2, y2 });
  const C = (x, y, r) => p.push({ t: 'circle', x, y, r });
  const E = (x, y, rx, ry) => p.push({ t: 'ellipse', x, y, rx, ry });
  R(0, 0, W, D);
  switch (kind) {
    case 'bed2': R(0.12, 0.08, W / 2 - 0.18, 0.3); R(W / 2 + 0.06, 0.08, W / 2 - 0.18, 0.3); Ln(0, 0.6, W, 0.6); Ln(0, 0.6, W * 0.3, 0.75); break;
    case 'bed1': R(0.12, 0.08, W - 0.24, 0.3); Ln(0, 0.6, W, 0.6); break;
    case 'wardrobe': Ln(0, D - 0.06, W, D - 0.06); Ln(W / 2, 0, W / 2, D - 0.06); Ln(0, 0, W, D - 0.06); break;
    case 'desk': C(W / 2, D + 0.3, 0.22); break;
    case 'sofa3': R(0, 0, W, 0.22); R(0, 0.22, 0.2, D - 0.22); R(W - 0.2, 0.22, 0.2, D - 0.22); Ln(0.2 + (W - 0.4) / 3, 0.22, 0.2 + (W - 0.4) / 3, D); Ln(0.2 + 2 * (W - 0.4) / 3, 0.22, 0.2 + 2 * (W - 0.4) / 3, D); break;
    case 'armchair': R(0, 0, W, 0.2); R(0, 0.2, 0.16, D - 0.2); R(W - 0.16, 0.2, 0.16, D - 0.2); break;
    case 'coffee': R(0.06, 0.06, W - 0.12, D - 0.12); break;
    case 'tv': R(0.2, 0.1, W - 0.4, 0.06); break;
    case 'dining6': for (const x of [0.15, 0.7, 1.25]) { R(x, -0.5, 0.4, 0.4); R(x, D + 0.1, 0.4, 0.4); } break;
    case 'counter': R(0.3, 0.08, 0.7, 0.44); R(0.36, 0.13, 0.27, 0.34); R(0.67, 0.13, 0.27, 0.34); for (const [x, y] of [[1.55, 0.18], [1.9, 0.18], [1.55, 0.42], [1.9, 0.42]]) C(x, y, 0.09); break;
    case 'fridge': Ln(0, 0, W, D); Ln(W, 0, 0, D); break;
    case 'wc': R(0.02, 0, W - 0.04, 0.2); E(W / 2, 0.45, W / 2 - 0.02, 0.24); break;
    case 'basin': E(W / 2, D / 2 + 0.03, W / 2 - 0.08, D / 2 - 0.1); C(W / 2, 0.08, 0.025); break;
    case 'shower': Ln(0, 0, W, D); Ln(W, 0, 0, D); C(W / 2, D / 2, 0.05); break;
    case 'bath': R(0.08, 0.08, W - 0.16, D - 0.16); C(W - 0.3, D / 2, 0.04); break;
    case 'car': R(0.12, 1.1, W - 0.24, 0.5); R(0.12, 2.9, W - 0.24, 0.4); Ln(0, 0.9, W, 0.9); Ln(0, 3.6, W, 3.6); break;
    default: break;
  }
  return p;
}
// item → a function mapping its local metres (x right, y forward) to plan blocks
function furnFrame(it) {
  const f = FURN[it.kind], rot = ((it.rot || 0) % 360 + 360) % 360;
  const a = (rot * Math.PI) / 180, c = Math.cos(a), s = Math.sin(a);
  return (lx, ly) => {
    const u = (lx - f.w / 2) / VOXEL_M, v = (ly - f.d / 2) / VOXEL_M;
    return [it.x + u * c - v * s, it.z + u * s + v * c];
  };
}
function furnFootprint(it) {             // half sizes in blocks, after rotation
  const f = FURN[it.kind], q = (it.rot || 0) % 180 !== 0;
  return [(q ? f.d : f.w) / VOXEL_M / 2, (q ? f.w : f.d) / VOXEL_M / 2];
}
const furnAt = (px, pz) => [...(S.floors[S.floor].furniture || [])].reverse().find((it) => {
  const [hw, hd] = furnFootprint(it); return Math.abs(px - it.x) <= hw && Math.abs(pz - it.z) <= hd;
});
function drawFurniture(ctx, X, Y, s, fs, { print = false, ghost = null } = {}) {
  const items = [...(S.floors[S.floor].furniture || []), ...(ghost ? [ghost] : [])];
  for (const it of items) {
    const P = furnFrame(it), sel = !print && it.id === S.selectedFurn, isGhost = it === ghost;
    ctx.save();
    ctx.lineWidth = (sel ? 1.8 : 1) * fs;
    ctx.strokeStyle = isGhost ? accentA(0.8) : sel ? DRAW_ACCENT : '#5f5a52';
    ctx.fillStyle = isGhost ? accentA(0.08) : 'rgba(255,255,255,.75)';
    for (const pr of furnSymbol(it.kind)) {
      ctx.beginPath();
      if (pr.t === 'rect') {
        [[pr.x, pr.y], [pr.x + pr.w, pr.y], [pr.x + pr.w, pr.y + pr.h], [pr.x, pr.y + pr.h]].forEach(([a, b], i) => { const [u, v] = P(a, b); ctx[i ? 'lineTo' : 'moveTo'](X(u), Y(v)); });
        ctx.closePath(); ctx.fill(); ctx.stroke();
      } else if (pr.t === 'line') {
        const [a1, b1] = P(pr.x1, pr.y1), [a2, b2] = P(pr.x2, pr.y2); ctx.moveTo(X(a1), Y(b1)); ctx.lineTo(X(a2), Y(b2)); ctx.stroke();
      } else {
        const rx = pr.t === 'circle' ? pr.r : pr.rx, ry = pr.t === 'circle' ? pr.r : pr.ry;
        for (let i = 0; i <= 24; i++) { const t2 = (i / 24) * Math.PI * 2; const [u, v] = P(pr.x + Math.cos(t2) * rx, pr.y + Math.sin(t2) * ry); ctx[i ? 'lineTo' : 'moveTo'](X(u), Y(v)); }
        ctx.closePath(); ctx.stroke();
      }
    }
    ctx.restore();
  }
}
function renderFurniturePanel() {
  const box = $('furnPanel');
  box.hidden = S.tool2d !== 'furniture';
  if (box.hidden) return;
  const sel = (S.floors[S.floor].furniture || []).find((x) => x.id === S.selectedFurn);
  const groups = {};
  for (const [k, f] of Object.entries(FURN)) (groups[f.group] ||= []).push([k, f]);
  box.innerHTML = (sel ? `<h3>${esc(FURN[sel.kind].name)} · ${FURN[sel.kind].w} × ${FURN[sel.kind].d} m</h3>
      <p class="note">Drag it to move. R rotates, Delete removes.</p>
      <div class="sel-actions"><button class="btn small" id="furnRot">Rotate 90°</button><button class="btn small" id="furnDup">Duplicate</button><button class="btn small" id="furnDel">Remove</button></div>`
    : `<p class="note">Pick an item, then click the plan to place it. R rotates it before placing. Furniture is drawn on plans, in 3D and in the DXF; it is not part of the construction estimate.</p>`)
    + Object.entries(groups).map(([g, items]) => `<p class="furn-group">${esc(g)}</p><div class="furn-grid">${items.map(([k, f]) =>
      `<button class="furn-item${k === S.furnKind && !sel ? ' on' : ''}" data-furn="${k}" title="${f.w} × ${f.d} m">${esc(f.name)}<small>${f.w} × ${f.d}</small></button>`).join('')}</div>`).join('');
  box.querySelectorAll('[data-furn]').forEach((b) => b.addEventListener('click', () => { S.furnKind = b.dataset.furn; S.selectedFurn = null; renderFurniturePanel(); renderPlan(); }));
  if (sel) {
    $('furnRot').addEventListener('click', () => rotateFurniture(sel));
    $('furnDel').addEventListener('click', () => removeFurniture(sel.id));
    $('furnDup').addEventListener('click', () => {
      if (!editable()) return;
      pushHistory();
      const c = { ...sel, id: uid(), x: sel.x + 1, z: sel.z + 1 };
      S.floors[S.floor].furniture.push(c); S.selectedFurn = c.id;
      onModelChanged({ skip3dFit: true }); renderFurniturePanel();
    });
  }
}
const snapFurn = (v) => Math.round(v * VOXEL_M / 0.05) * 0.05 / VOXEL_M;
function placeFurniture(px, pz) {
  if (!editable()) return;
  pushHistory();
  const it = { id: uid(), kind: S.furnKind, x: snapFurn(px), z: snapFurn(pz), rot: S.furnRot };
  (S.floors[S.floor].furniture ||= []).push(it);
  S.selectedFurn = it.id;
  onModelChanged({ skip3dFit: true });
  renderFurniturePanel();
}
function rotateFurniture(it) {
  if (!editable()) return;
  pushHistory(); it.rot = ((it.rot || 0) + 90) % 360;
  onModelChanged({ skip3dFit: true }); renderFurniturePanel();
}
function removeFurniture(id) {
  if (!editable()) return;
  pushHistory();
  const fl = S.floors[S.floor];
  fl.furniture = (fl.furniture || []).filter((x) => x.id !== id);
  S.selectedFurn = null;
  onModelChanged({ skip3dFit: true }); renderFurniturePanel();
}
// 3D: a simple box per item, standing on its floor
const furnGroup = new THREE.Group();
const furnMat = new THREE.MeshLambertMaterial({ color: 0xe6ded2 });
const furnMatDark = new THREE.MeshLambertMaterial({ color: 0x8f8a82 });
function rebuildFurniture3d() {
  for (const c of [...furnGroup.children]) furnGroup.remove(c);
  const L = storeyLevels();
  S.floors.forEach((fl, f) => {
    const base = f * L + 1;
    if (base > S.cutLevel) return;
    for (const it of fl.furniture || []) {
      const d = FURN[it.kind]; if (!d) continue;
      const mesh = shadowed(new THREE.Mesh(stepGeo, it.kind === 'car' ? furnMatDark : furnMat));
      const hgt = d.h / VOXEL_M;
      mesh.scale.set(d.w / VOXEL_M, Math.max(0.05, hgt), d.d / VOXEL_M);
      mesh.rotation.y = -((it.rot || 0) * Math.PI) / 180;
      mesh.position.set(it.x - S.nx / 2, base + hgt / 2, it.z - S.nz / 2);
      furnGroup.add(mesh);
    }
  });
}
scene.add(furnGroup);

// ============================================================
// WALL EDITING
//   • Wall tool: straight walls at any angle (Shift snaps to 45°)
//   • Select a wall: push / pull it, bend it into an arc, or set
//     the radius of a round room
// Drawn and bent walls are kept as wall objects {id, a, b, bulge, fill, base}:
// `base` remembers each column's contents before the wall touched it, so
// a wall can be re-bent, moved or deleted without leaving traces.
// ============================================================
S.wallSel = null;        // {kind:'run', axis, line, a, b} | {kind:'wall', id} | {kind:'ring', id}
S.wallMode = 'push';     // dragging a straight wall: 'push' (in / out) or 'bend' (arc)
let wallDraw = null;     // Wall tool: {a, b} while dragging out a new wall
let wallDrag = null;     // dragging the selected wall: {start, value}
const ck = (x, z) => x + ',' + z;
const wallsOf = (f = S.floor) => (S.floors[f].walls ||= []);

// 4-connected line of cells, so diagonal walls are closed.
function lineCells([x0, z0], [x1, z1]) {
  const out = [[x0, z0]], dx = Math.abs(x1 - x0), dz = Math.abs(z1 - z0), sx = Math.sign(x1 - x0), sz = Math.sign(z1 - z0);
  let x = x0, z = z0, ix = 0, iz = 0;
  while (ix < dx || iz < dz) {
    if ((0.5 + ix) / dx < (0.5 + iz) / dz) { x += sx; ix++; } else { z += sz; iz++; }
    out.push([x, z]);
  }
  return out;
}
// Arc through the centres of cells a and b, bulging `h` blocks along the
// chord's left normal. Returns null for a straight wall.
function arcOf(a, b, h) {
  const A = [a[0] + 0.5, a[1] + 0.5], B = [b[0] + 0.5, b[1] + 0.5];
  const c = Math.hypot(B[0] - A[0], B[1] - A[1]);
  if (Math.abs(h) < 0.25 || c < 1) return null;
  const u = [(B[0] - A[0]) / c, (B[1] - A[1]) / c], n = [-u[1], u[0]];
  const M = [(A[0] + B[0]) / 2, (A[1] + B[1]) / 2], P = [M[0] + n[0] * h, M[1] + n[1] * h];
  const R = (c * c / 4 + h * h) / (2 * Math.abs(h)), sg = Math.sign(h);
  const O = [P[0] - n[0] * sg * R, P[1] - n[1] * sg * R];
  const sweep = 2 * Math.atan2(c / 2, R - Math.abs(h));
  const dir = Math.sign((A[0] - O[0]) * (P[1] - O[1]) - (A[1] - O[1]) * (P[0] - O[0])) || 1;
  const a0 = Math.atan2(A[1] - O[1], A[0] - O[0]);
  return { A, B, M, n, u, O, R, h, sweep, dir, a0, c };
}
function arcCells(a, b, h) {
  const g = arcOf(a, b, h);
  if (!g) return lineCells(a, b);
  const steps = Math.ceil(g.R * g.sweep * 4), out = [], seen = new Set();
  const off = (x, z) => Math.abs(Math.hypot(x + 0.5 - g.O[0], z + 0.5 - g.O[1]) - g.R);
  const push = (x, z) => { if (!seen.has(ck(x, z))) { seen.add(ck(x, z)); out.push([x, z]); } };
  let prev = null;
  for (let i = 0; i <= steps; i++) {
    const t = g.a0 + g.dir * g.sweep * (i / steps);
    const cell = i === 0 ? a : i === steps ? b : [Math.floor(g.O[0] + Math.cos(t) * g.R), Math.floor(g.O[1] + Math.sin(t) * g.R)];
    if (prev && cell[0] !== prev[0] && cell[1] !== prev[1]) {     // diagonal step: close the corner
      const p = [cell[0], prev[1]], q = [prev[0], cell[1]];
      push(...(off(...p) <= off(...q) ? p : q));
    }
    push(...cell);
    prev = cell;
  }
  return out;
}
// Cells between the chord and the arc (the area a bend adds or removes).
function segmentCells(g) {
  if (!g) return [];
  const out = [], sg = Math.sign(g.h), r = Math.ceil(g.R) + 1;
  const [x0, x1] = [Math.floor(Math.min(g.A[0], g.B[0], g.O[0] - r)), Math.ceil(Math.max(g.A[0], g.B[0], g.O[0] + r))];
  const [z0, z1] = [Math.floor(Math.min(g.A[1], g.B[1], g.O[1] - r)), Math.ceil(Math.max(g.A[1], g.B[1], g.O[1] + r))];
  for (let x = x0; x <= x1; x++) for (let z = z0; z <= z1; z++) {
    const qx = x + 0.5, qz = z + 0.5;
    if (Math.hypot(qx - g.O[0], qz - g.O[1]) < g.R && ((qx - g.A[0]) * g.n[0] + (qz - g.A[1]) * g.n[1]) * sg > -0.01) out.push([x, z]);
  }
  return out;
}

// ── copy-on-write columns ──
const colOf = (x, z) => Array.from({ length: S.ny + 2 }, (_, y) => S.voxels.get(key(x, y, z)) || null);
function setCol(x, z, col) { col.forEach((t, y) => (t ? S.voxels.set(key(x, y, z), t) : S.voxels.delete(key(x, y, z)))); }
function touch(w, x, z) { if (!(ck(x, z) in w.base)) w.base[ck(x, z)] = colOf(x, z); }
function restoreBase(w) { for (const [k, col] of Object.entries(w.base)) setCol(...k.split(',').map(Number), col); }
const hasSlab = (x, z) => S.voxels.has(key(x, 0, z));
function slab(x, z) {
  if (!hasSlab(x, z)) S.voxels.set(key(x, 0, z), 'floor');
  if (!S.voxels.has(key(x, S.ny + 1, z))) S.voxels.set(key(x, S.ny + 1, z), 'roof');
}
const clearWalls = (x, z) => { for (let y = 1; y <= S.ny; y++) S.voxels.delete(key(x, y, z)); };
const clearCol = (x, z) => { for (let y = 0; y <= S.ny + 1; y++) S.voxels.delete(key(x, y, z)); };

// Puts a wall object on the plan: back to what was there, then the new
// straight or curved wall. fill = which side of the chord is indoors
// (+1 / -1 along the left normal, 0 = free-standing): bending outwards adds
// floor and roof, bending inwards gives that area back to the outside.
// Sizes for new walls drawn with the Wall tool: height in blocks (null = full
// storey), thickness in blocks, and a fixed length in blocks (null = drag).
S.wallOpts = { h: null, t: 1, len: null };
const wallH = (w) => clamp(w.h || S.ny, 1, S.ny);
// A centre line made `t` blocks thick: each cell grows across the wall's local direction.
function thickCells(line, t = 1) {
  if (t <= 1) return line;
  const out = [], seen = new Set(), lo = -Math.floor((t - 1) / 2);
  line.forEach(([x, z], i) => {
    const p = line[Math.max(0, i - 1)], q = line[Math.min(line.length - 1, i + 1)];
    const across = Math.abs(q[0] - p[0]) >= Math.abs(q[1] - p[1]) ? [0, 1] : [1, 0];
    for (let j = lo; j < lo + t; j++) {
      const c = [x + across[0] * j, z + across[1] * j];
      if (!seen.has(ck(...c))) { seen.add(ck(...c)); out.push(c); }
    }
  });
  return out;
}
const wallCells = (w) => thickCells(arcCells(w.a, w.b, w.bulge), w.t || 1);
// Wall blocks from level 1 up to h; anything already above is left alone.
function stampWall(x, z, h) {
  for (let y = 1; y <= S.ny; y++) if (y <= h) S.voxels.set(key(x, y, z), 'wall');
}
function applyWall(w) {
  restoreBase(w);
  const g = arcOf(w.a, w.b, w.bulge), cells = wallCells(w), on = new Set(cells.map((c) => ck(...c)));
  if (w.fill) for (const [x, z] of lineCells(w.a, w.b)) if (!on.has(ck(x, z))) { touch(w, x, z); clearWalls(x, z); }
  if (g && w.fill) {
    const outward = Math.sign(g.h) !== w.fill;
    for (const [x, z] of segmentCells(g)) {
      if (on.has(ck(x, z)) || x < 0 || z < 0 || x >= S.nx || z >= S.nz) continue;
      touch(w, x, z);
      if (outward) slab(x, z); else clearCol(x, z);
    }
  }
  for (const [x, z] of cells) {
    if (x < 0 || z < 0 || x >= S.nx || z >= S.nz) continue;
    touch(w, x, z);
    if (w.fill) slab(x, z);
    if (!w.fill) stampWall(x, z, wallH(w));
    else if (!isWallish(x, z)) stampColumn(x, z);
  }
  w.cells = cells;
}
function wallInfo(w) {
  const g = arcOf(w.a, w.b, w.bulge), c = Math.round(Math.hypot(w.b[0] - w.a[0], w.b[1] - w.a[1])) + 1;
  return g ? { len: g.R * g.sweep + 1, R: g.R, curved: true } : { len: c, curved: false };
}

// Grows the site just enough for these cells (no margin); returns the shift, or null if too big.
function growFor(cells) {
  let x0 = 0, z0 = 0, x1 = S.nx - 1, z1 = S.nz - 1;
  for (const [x, z] of cells) { x0 = Math.min(x0, x); z0 = Math.min(z0, z); x1 = Math.max(x1, x); z1 = Math.max(z1, z); }
  if (x1 - x0 + 1 > MAX_XZ || z1 - z0 + 1 > MAX_XZ) { setHud(`That goes past the largest site (${m(MAX_XZ)} m).`); return null; }
  shiftModel(-x0, -z0);
  S.nx = x1 - x0 + 1; S.nz = z1 - z0 + 1;
  return [-x0, -z0];
}
const bendArea = (a, b, h) => [...arcCells(a, b, h), ...segmentCells(arcOf(a, b, h))];

// ── Wall tool: drag a straight wall ──
function snapWall(a, b, snap45) {
  if (!snap45) return b;
  const dx = b[0] - a[0], dz = b[1] - a[1], len = Math.hypot(dx, dz), ang = Math.round(Math.atan2(dz, dx) / (Math.PI / 4)) * (Math.PI / 4);
  const diag = Math.abs(Math.cos(ang) * Math.sin(ang)) > 0.4, l = diag ? Math.round(len / Math.SQRT2) * Math.SQRT2 : Math.round(len);
  return [a[0] + Math.round(Math.cos(ang) * l), a[1] + Math.round(Math.sin(ang) * l)];
}
// With a typed length the drag only sets the direction.
function fixLength(a, b) {
  const len = S.wallOpts.len, dx = b[0] - a[0], dz = b[1] - a[1], d = Math.hypot(dx, dz);
  if (!len || !d) return b;
  return [a[0] + Math.round((dx / d) * (len - 1)), a[1] + Math.round((dz / d) * (len - 1))];
}
function wallDrawHud() {
  const { a, b } = wallDraw, dx = b[0] - a[0], dz = b[1] - a[1];
  const ang = Math.round((Math.atan2(-dz, dx) * 180) / Math.PI);
  const o = S.wallOpts;
  setHud(`Wall ${((Math.round(Math.hypot(dx, dz)) + 1) * VOXEL_M).toFixed(2)} m long × ${(o.t * VOXEL_M).toFixed(1)} m thick × ${(clamp(o.h || S.ny, 1, S.ny) * VOXEL_M).toFixed(1)} m high`
    + `${dx || dz ? ` at ${(ang + 360) % 360}°` : ''} · Shift snaps to 45°`);
}
function commitWallDraw() {
  const { a, b } = wallDraw; wallDraw = null;
  pushHistory();
  const o = S.wallOpts;
  const w = { id: uid(), a, b, bulge: 0, fill: 0, base: {}, t: o.t, h: o.h };
  applyWall(w);
  wallsOf().push(w);
  S.wallSel = { kind: 'wall', id: w.id };
  onModelChanged({ skip3dFit: true });
  setHud('Wall added. Use Select (V) to move, bend or delete it.');
}

// ── what a click on a wall picks ──
function wallHit(x, z) {
  if (!isWallish(x, z)) return null;
  const w = wallsOf().find((it) => it.cells?.some(([a, b]) => a === x && b === z));
  if (w) return { kind: 'wall', id: w.id };
  const rm = S.rooms.find((r) => r.shape && !['rect', 'semicircle'].includes(r.shape.kind) && ringCells(r).some(([a, b]) => a === x && b === z));
  if (rm) return { kind: 'ring', id: rm.id };
  const span = (dx, dz) => {
    let lo = 0, hi = 0;
    while (isWallish(x - dx * (lo + 1), z - dz * (lo + 1))) lo++;
    while (isWallish(x + dx * (hi + 1), z + dz * (hi + 1))) hi++;
    return [lo, hi];
  };
  const [lx, hx] = span(1, 0), [lz, hz] = span(0, 1);
  return lx + hx >= lz + hz
    ? { kind: 'run', axis: 'x', line: z, a: x - lx, b: x + hx }
    : { kind: 'run', axis: 'z', line: x, a: z - lz, b: z + hz };
}
const runCells = (r) => Array.from({ length: r.b - r.a + 1 }, (_, i) => (r.axis === 'x' ? [r.a + i, r.line] : [r.line, r.a + i]));
const runNormal = (r) => (r.axis === 'x' ? [0, 1] : [1, 0]);
const ringThick = (rm) => rm.thick || 1;
const ringCells = (rm) => {
  const inner = new Set(shapeCells(rm.shape).map((c) => ck(...c)));
  return shapeCells(shapeOffset(rm.shape, ringThick(rm))).filter((c) => !inner.has(ck(...c)));
};
const selWall = () => (S.wallSel?.kind === 'wall' ? wallsOf().find((w) => w.id === S.wallSel.id) : null);
const selRing = () => (S.wallSel?.kind === 'ring' ? S.rooms.find((r) => r.id === S.wallSel.id) : null);
function wallSelCells(sel = S.wallSel) {
  if (!sel) return [];
  if (sel.kind === 'run') return runCells(sel);
  if (sel.kind === 'wall') return selWall()?.cells || [];
  const rm = selRing(); return rm ? ringCells(rm) : [];
}

// ── push / pull a straight wall run by k blocks along its normal ──
// Walls meeting it are stretched or trimmed to follow; on an outside wall
// the floor and roof grow or shrink with it. Doors and windows move with it.
function pushRun(run, k) {
  if (!k || !editable()) return run;
  const nrm = runNormal(run), sg = Math.sign(k);
  let cells = runCells(run);
  // stop before hitting a parallel wall (more than half the run blocked)
  for (let j = 1; j <= Math.abs(k); j++) {
    const blocked = cells.filter(([x, z]) => isWallish(x + nrm[0] * sg * j, z + nrm[1] * sg * j)).length;
    if (blocked > cells.length / 2 && blocked > 1) { k = sg * (j - 1); break; }
  }
  if (!k) { setHud('Another wall is in the way.'); return run; }
  pushHistory();
  const shift = growFor(cells.map(([x, z]) => [x + nrm[0] * k, z + nrm[1] * k]));
  if (!shift) { S.history.pop(); return run; }
  if (shift[0] || shift[1]) {
    run = run.axis === 'x' ? { ...run, line: run.line + shift[1], a: run.a + shift[0], b: run.b + shift[0] } : { ...run, line: run.line + shift[0], a: run.a + shift[1], b: run.b + shift[1] };
    cells = runCells(run);
  }
  const at = ([x, z], j) => [x + nrm[0] * j, z + nrm[1] * j];
  const ahead = cells.filter((c) => hasSlab(...at(c, sg))).length, behind = cells.filter((c) => hasSlab(...at(c, -sg))).length;
  const mode = behind > cells.length / 2 && ahead <= cells.length / 2 ? 'grow' : ahead > cells.length / 2 && behind <= cells.length / 2 ? 'shrink' : 'inner';
  const cols = cells.map(([x, z]) => colOf(x, z));
  const specs = Object.entries(S.openingSpecs).filter(([kk]) => cells.some(([x, z]) => kk === `${S.floor}|${x},${z}`));
  const shapes = Object.entries(S.openingShapes).filter(([kk]) => cells.some(([x, z]) => kk === `${S.floor}|${x},${z}`));
  for (const [kk] of [...specs, ...shapes]) { delete S.openingSpecs[kk]; delete S.openingShapes[kk]; }
  const bridges = cells.filter((c) => isWallish(...at(c, -sg)));         // walls behind keep up with it
  cells.forEach(([x, z]) => clearWalls(x, z));
  for (const c of cells) for (let j = 1; j < Math.abs(k); j++) clearWalls(...at(c, sg * j));   // walls ahead are trimmed
  if (mode === 'grow') for (const c of cells) for (let j = 1; j <= Math.abs(k); j++) slab(...at(c, sg * j));
  if (mode === 'shrink') for (const c of cells) for (let j = 0; j < Math.abs(k); j++) clearCol(...at(c, sg * j));
  for (const c of bridges) for (let j = 0; j < Math.abs(k); j++) stampColumn(...at(c, sg * j));
  cells.forEach((c, i) => {
    const [x, z] = at(c, k);
    for (let y = 1; y <= S.ny; y++) { const t = cols[i][y]; if (t) S.voxels.set(key(x, y, z), t); else S.voxels.delete(key(x, y, z)); }
    if (cols[i][0]) slab(x, z);                   // a wall on the slab stays on the slab
  });
  for (const [kk, v] of specs) { const [x, z] = kk.split('|')[1].split(',').map(Number); S.openingSpecs[`${S.floor}|${x + nrm[0] * k},${z + nrm[1] * k}`] = v; }
  for (const [kk, v] of shapes) { const [x, z] = kk.split('|')[1].split(',').map(Number); S.openingShapes[`${S.floor}|${x + nrm[0] * k},${z + nrm[1] * k}`] = v; }
  // rooms that touch the wall follow it
  for (const rm of S.rooms) {
    if (rm.shape && rm.shape.kind !== 'rect') continue;
    const [lo, hi, e0, e1] = run.axis === 'x' ? [rm.x0, rm.x1, 'z0', 'z1'] : [rm.z0, rm.z1, 'x0', 'x1'];
    if (hi < run.a || lo > run.b) continue;
    if (rm[e1] === run.line - 1) rm[e1] = Math.max(rm[e0], rm[e1] + k);
    else if (rm[e0] === run.line + 1) rm[e0] = Math.min(rm[e1], rm[e0] + k);
  }
  applyStairwells();
  onModelChanged({ skip3dFit: true });
  return { ...run, line: run.line + k };
}

// ── bend a straight run: it becomes a wall object ──
function bendRun(run, h) {
  if (!editable() || Math.abs(h) < 0.25) return;
  const cells = runCells(run), nrm = runNormal(run), a = cells[0], b = cells[cells.length - 1];
  const inA = cells.filter(([x, z]) => hasSlab(x + nrm[0], z + nrm[1])).length, inB = cells.filter(([x, z]) => hasSlab(x - nrm[0], z - nrm[1])).length;
  // left normal of a→b is (−u.z, u.x): for a run along +x that is +z, along +z it is −x
  const left = run.axis === 'x' ? 1 : -1, half = cells.length / 2;
  const fill = inA > half && inB <= half ? left : inB > half && inA <= half ? -left : 0;
  pushHistory();
  const shift = growFor(bendArea(a, b, h * left));
  if (!shift) { S.history.pop(); return; }
  const mv = ([x, z]) => [x + shift[0], z + shift[1]];
  const w = { id: uid(), a: mv(a), b: mv(b), bulge: h * left, fill, base: {}, run: true };
  applyWall(w);
  wallsOf().push(w);
  S.wallSel = { kind: 'wall', id: w.id };
  onModelChanged({ skip3dFit: true });
}
function setWallBulge(w, h) {
  if (!editable()) return;
  pushHistory();
  if (!growFor(bendArea(w.a, w.b, h))) { S.history.pop(); return; }
  w.bulge = Math.abs(h) < 0.25 ? 0 : h;
  applyWall(w);
  if (!w.bulge && w.run) {                      // straight again: plain wall, push / pull works
    S.floors[S.floor].walls = wallsOf().filter((x) => x !== w);
    const hit = wallHit(...w.a); S.wallSel = hit?.kind === 'run' ? hit : null;
  }
  onModelChanged({ skip3dFit: true });
}
function moveWallObj(w, k) {
  if (!editable() || !k) return;
  const u = [w.b[0] - w.a[0], w.b[1] - w.a[1]], len = Math.hypot(...u) || 1;
  const d = [Math.round((-u[1] / len) * k), Math.round((u[0] / len) * k)];
  pushHistory();
  if (!growFor(bendArea([w.a[0] + d[0], w.a[1] + d[1]], [w.b[0] + d[0], w.b[1] + d[1]], w.bulge))) { S.history.pop(); return; }
  restoreBase(w); w.base = {};
  w.a = [w.a[0] + d[0], w.a[1] + d[1]]; w.b = [w.b[0] + d[0], w.b[1] + d[1]];
  applyWall(w);
  onModelChanged({ skip3dFit: true });
}
function deleteWallSel() {
  const sel = S.wallSel;
  if (!sel || !editable()) return;
  pushHistory();
  if (sel.kind === 'wall') {
    const w = selWall();
    if (w) { restoreBase(w); if (w.run) for (const [x, z] of lineCells(w.a, w.b)) clearWalls(x, z); }
    S.floors[S.floor].walls = wallsOf().filter((x) => x !== w);
  } else for (const [x, z] of wallSelCells(sel)) clearWalls(x, z);
  S.wallSel = null;
  onModelChanged({ skip3dFit: true });
  renderSelectPanel();
}

// ── radius of a round / oval / polygonal room ──
function resizeRing(rm, factor) {
  if (!editable() || !rm || Math.abs(factor - 1) < 0.01) return;
  const scale = (sh) => (sh.kind === 'ellipse' ? { ...sh, rx: Math.max(1, sh.rx * factor), rz: Math.max(1, sh.rz * factor) } : { ...sh, r: Math.max(1, sh.r * factor) });
  let next = scale(rm.shape);
  const t = ringThick(rm);
  pushHistory();
  const shift = fitSite(shapeOffset(next, t + 1));
  if (!shift) { S.history.pop(); return; }
  if (shift[0] || shift[1]) next = { ...next, cx: next.cx + shift[0], cz: next.cz + shift[1] };
  const old = rm.shape, oldRing = new Set(ringCells(rm).map((c) => ck(...c)));
  // doors and windows on the ring keep their direction from the centre
  const ops = listOpenings().filter((op) => op.cells.some((c) => oldRing.has(ck(...c)))).map((op) => {
    const [x, z] = op.cells[Math.floor(op.cells.length / 2)];
    return { type: op.type, size: op.size, spec: S.openingSpecs[specKey(op)], ang: Math.atan2(z + 0.5 - old.cz, x + 0.5 - old.cx) };
  });
  const oldOuter = shapeCells(shapeOffset(old, t)), newOuterSet = new Set(shapeCells(shapeOffset(next, t)).map((c) => ck(...c)));
  const others = S.rooms.filter((r) => r !== rm);
  const ownedBy = (x, z) => others.some((r) => (r.shape && r.shape.kind !== 'rect' ? shapeContains(r.shape, x + 0.5, z + 0.5) : x >= r.x0 - 1 && x <= r.x1 + 1 && z >= r.z0 - 1 && z <= r.z1 + 1));
  const rimOut = shapeCells(shapeOffset(old, t + 1)).filter((c) => !oldOuter.some((o) => o[0] === c[0] && o[1] === c[1]));
  const exterior = rimOut.filter((c) => hasSlab(...c)).length < rimOut.length / 2;
  for (const [x, z] of oldOuter) {
    if (newOuterSet.has(ck(x, z)) || ownedBy(x, z)) continue;
    if (exterior) clearCol(x, z); else clearWalls(x, z);
  }
  const inner = new Set(shapeCells(next).map((c) => ck(...c)));
  for (const [x, z] of shapeCells(shapeOffset(next, t))) {
    slab(x, z);
    if (inner.has(ck(x, z))) clearWalls(x, z); else stampColumn(x, z);
  }
  const far = Math.max(next.rx ?? next.r, next.rz ?? next.r) + t + 2;
  for (const o of ops) {
    for (let r = far; r > 0; r -= 0.25) {
      const x = Math.floor(next.cx + Math.cos(o.ang) * r), z = Math.floor(next.cz + Math.sin(o.ang) * r);
      if (!isWallish(x, z)) continue;
      const op = placeOpening(x, z, o.type, o.size);
      if (op && o.spec) S.openingSpecs[specKey(op)] = o.spec;
      break;
    }
  }
  rm.shape = next;
  [rm.x0, rm.z0, rm.x1, rm.z1] = shapeBounds(next);
  applyStairwells();
  onModelChanged({ skip3dFit: true, refit: !!(shift[0] || shift[1]) });
}
const ringRadius = (rm) => (rm.shape.kind === 'ellipse' ? (rm.shape.rx + rm.shape.rz) / 2 : rm.shape.r);

// ── dragging the selected wall ──
function wallDragValue(p) {
  const sel = S.wallSel, d = [p[0] - wallDrag.start[0], p[1] - wallDrag.start[1]];
  if (sel.kind === 'ring') {
    const rm = selRing(), r0 = Math.hypot(wallDrag.start[0] - rm.shape.cx, wallDrag.start[1] - rm.shape.cz);
    const k = Math.max(0.2, Math.hypot(p[0] - rm.shape.cx, p[1] - rm.shape.cz) / Math.max(0.5, r0));
    return Math.round(ringRadius(rm) * k * 2) / 2 / ringRadius(rm);     // radius in steps of 0.15 m
  }
  if (sel.kind === 'run') {
    const v = sel.axis === 'x' ? d[1] : d[0];
    return S.wallMode === 'bend' ? Math.round(v * 2) / 2 : Math.round(v);
  }
  const w = selWall(), u = [w.b[0] - w.a[0], w.b[1] - w.a[1]], len = Math.hypot(...u) || 1;
  const v = (-u[1] / len) * d[0] + (u[0] / len) * d[1];
  return S.wallMode === 'bend' || w.fill ? Math.round((w.bulge + v) * 2) / 2 : Math.round(v);
}
function wallDragHud(v) {
  const sel = S.wallSel;
  if (sel.kind === 'ring') { const rm = selRing(); setHud(`Radius ${((ringRadius(rm) * v) * VOXEL_M).toFixed(2)} m — release to apply`); return; }
  const bend = S.wallMode === 'bend' || (sel.kind === 'wall' && selWall()?.fill);
  setHud(bend ? `Bend ${(v * VOXEL_M).toFixed(2)} m — release to apply` : `${v > 0 ? 'Pull' : 'Push'} ${(Math.abs(v) * VOXEL_M).toFixed(2)} m — release to apply`);
}
function wallDragUpdate(p) {
  const v = wallDragValue(p), sel = S.wallSel, w = selWall();
  const same = sel.kind === 'ring' ? Math.abs(v - 1) < 0.02 : sel.kind === 'wall' && (S.wallMode === 'bend' || w.fill) ? v === w.bulge : v === 0;
  wallDrag.value = same ? null : v;
  if (same) setHud(''); else wallDragHud(v);
}
function checkWallSel() {
  if (S.wallSel && !wallSelCells().some(([x, z]) => isWallish(x, z))) S.wallSel = null;
}
function finishWallDrag() {
  const v = wallDrag.value, sel = S.wallSel; wallDrag = null; setHud('');
  if (v == null) return;
  if (sel.kind === 'ring') resizeRing(selRing(), v);
  else if (sel.kind === 'run') { if (S.wallMode === 'bend') bendRun(sel, v); else S.wallSel = pushRun(sel, v); }
  else { const w = selWall(); if (S.wallMode === 'bend' || w.fill) setWallBulge(w, v); else moveWallObj(w, v); }
  renderSelectPanel();
}
// The selected wall, and a dashed preview while it is dragged or drawn.
function drawWallEdit(ctx, X, Y, s) {
  const box = (cells, fill, dash) => {
    ctx.save();
    ctx.fillStyle = fill; ctx.strokeStyle = DRAW_ACCENT; ctx.lineWidth = 1.5;
    if (dash) ctx.setLineDash([4, 3]);
    for (const [x, z] of cells) { ctx.fillRect(X(x), Y(z), s, s); if (dash) ctx.strokeRect(X(x) + 0.5, Y(z) + 0.5, s - 1, s - 1); }
    ctx.restore();
  };
  if (wallDraw) box(thickCells(lineCells(wallDraw.a, wallDraw.b), S.wallOpts.t), accentA(0.45), true);
  const sel = S.wallSel;
  if (!sel || S.tool2d !== 'select') return;
  box(wallSelCells(), accentA(0.35), false);
  const v = wallDrag?.value;
  if (v == null) return;
  let preview = [];
  if (sel.kind === 'ring') {
    const rm = selRing(), sh = rm.shape.kind === 'ellipse' ? { ...rm.shape, rx: rm.shape.rx * v, rz: rm.shape.rz * v } : { ...rm.shape, r: rm.shape.r * v };
    preview = ringCells({ shape: sh, thick: ringThick(rm) });
  } else if (sel.kind === 'run') {
    const cells = runCells(sel), n = runNormal(sel);
    preview = S.wallMode === 'bend' ? arcCells(cells[0], cells[cells.length - 1], v * (sel.axis === 'x' ? 1 : -1)) : cells.map(([x, z]) => [x + n[0] * v, z + n[1] * v]);
  } else {
    const w = selWall(), u = [w.b[0] - w.a[0], w.b[1] - w.a[1]], len = Math.hypot(...u) || 1;
    if (S.wallMode === 'bend' || w.fill) preview = wallCells({ ...w, bulge: v });
    else { const d = [Math.round((-u[1] / len) * v), Math.round((u[0] / len) * v)]; preview = wallCells({ ...w, a: [w.a[0] + d[0], w.a[1] + d[1]], b: [w.b[0] + d[0], w.b[1] + d[1]] }); }
  }
  box(preview, accentA(0.18), true);
}
function renderWallToolPanel() {
  const box = $('wallPanel');
  box.hidden = S.tool2d !== 'wall';
  if (box.hidden) return;
  const o = S.wallOpts;
  box.innerHTML = `<h3>New wall</h3>
    <div class="dims">
      <label>Length (m)<input type="number" id="wtLen" min="0.3" max="30" step="0.3" placeholder="drag" value="${o.len ? (o.len * VOXEL_M).toFixed(1) : ''}"></label>
      <label>Height (m)<input type="number" id="wtH" min="0.3" max="${(S.ny * VOXEL_M).toFixed(1)}" step="0.3" value="${(clamp(o.h || S.ny, 1, S.ny) * VOXEL_M).toFixed(1)}"></label>
      <label>Thickness<select id="wtT">${[1, 2, 3].map((t) => `<option value="${t}" ${t === o.t ? 'selected' : ''}>${(t * VOXEL_M).toFixed(1)} m</option>`).join('')}</select></label>
    </div>
    <p class="note">Drag on the plan to draw it${o.len ? ` — it stays ${(o.len * VOXEL_M).toFixed(1)} m long, the drag sets the direction; a click places it to the right` : '; leave Length empty to size it by dragging'}.
    A lower height makes a parapet, half wall or compound wall. Shift snaps to 45°. Select (V) a wall later to change any of these.</p>`;
  $('wtLen').addEventListener('change', (e) => { const v = parseFloat(e.target.value); o.len = v > 0 ? Math.max(1, Math.round(v / VOXEL_M)) : null; renderWallToolPanel(); });
  $('wtH').addEventListener('change', (e) => { const v = Math.round(parseFloat(e.target.value) / VOXEL_M); o.h = v > 0 && v < S.ny ? v : null; renderWallToolPanel(); });
  $('wtT').addEventListener('change', (e) => { o.t = parseInt(e.target.value, 10); renderWallToolPanel(); renderPlan(); });
}
function renderWallPanel(box) {
  const sel = S.wallSel, mode = (k, l) => `<button data-wmode="${k}" class="${S.wallMode === k ? 'active' : ''}">${l}</button>`;
  const num = (id, label, val, step = 0.3) => `<label>${label}<input type="number" id="${id}" step="${step}" value="${val}"></label>`;
  let html = '';
  if (sel.kind === 'run') {
    html = `<h3>Straight wall · ${m(sel.b - sel.a + 1)} m</h3>
      <div class="seg wmode">${mode('push', 'Push / pull')}${mode('bend', 'Bend')}</div>
      <div class="dims two">${num('wMove', 'Move by (m)', 0)}${num('wBend', 'Bend by (m)', 0)}</div>
      <p class="note">Drag the wall to ${S.wallMode === 'bend' ? 'bend it into an arc' : 'push it in or pull it out'}. Walls meeting it follow, and on an outside wall the floor and roof grow or shrink with it. Arrow keys nudge it 0.3 m.</p>`;
  } else if (sel.kind === 'wall') {
    const w = selWall(), info = wallInfo(w);
    html = `<h3>${info.curved ? 'Curved' : 'Straight'} wall · ${(info.len * VOXEL_M).toFixed(2)} m${info.curved ? ` · radius ${(info.R * VOXEL_M).toFixed(2)} m` : ''}</h3>
      ${w.fill ? '' : `<div class="seg wmode">${mode('push', 'Move')}${mode('bend', 'Bend')}</div>`}
      ${w.fill ? '' : `<div class="dims">${num('wLen', 'Length (m)', ((Math.round(Math.hypot(w.b[0] - w.a[0], w.b[1] - w.a[1])) + 1) * VOXEL_M).toFixed(1))}${num('wH', 'Height (m)', (wallH(w) * VOXEL_M).toFixed(1))}
        <label>Thickness<select id="wT">${[1, 2, 3].map((t) => `<option value="${t}" ${t === (w.t || 1) ? 'selected' : ''}>${(t * VOXEL_M).toFixed(1)} m</option>`).join('')}</select></label></div>`}
      <div class="dims two">${num('wBulge', 'Bend (m)', (w.bulge * VOXEL_M).toFixed(2), 0.15)}${w.fill ? '' : num('wMove', 'Move by (m)', 0)}</div>
      <p class="note">Drag the wall to ${w.fill || S.wallMode === 'bend' ? 'change the bend' : 'move it'}. Set the bend to 0 to straighten it.</p>`;
  } else {
    const rm = selRing();
    html = `<h3>Round wall · ${esc(rm.name)}</h3>
      <div class="dims two">${num('wRadius', 'Radius (m)', (ringRadius(rm) * VOXEL_M).toFixed(2), 0.15)}<span></span></div>
      <p class="note">Drag the wall in or out to change the radius. The floor, roof and walls follow.</p>`;
  }
  box.innerHTML = html + '<div class="sel-actions"><button class="btn small" id="wDelete">Delete wall</button><button class="btn small" id="wDone">Done</button></div>';
  box.querySelectorAll('[data-wmode]').forEach((b) => b.addEventListener('click', () => { S.wallMode = b.dataset.wmode; renderSelectPanel(); }));
  const val = (id) => Math.round(parseFloat($(id).value || '0') / VOXEL_M * 2) / 2;
  $('wMove')?.addEventListener('change', () => {
    const k = Math.round(val('wMove'));
    if (sel.kind === 'run') S.wallSel = pushRun(sel, k); else moveWallObj(selWall(), k);
    renderSelectPanel();
  });
  $('wBend')?.addEventListener('change', () => { bendRun(sel, val('wBend')); renderSelectPanel(); });
  $('wBulge')?.addEventListener('change', () => { setWallBulge(selWall(), val('wBulge')); renderSelectPanel(); });
  const resize = (fn) => { const w = selWall(); if (!w || !editable()) return; pushHistory(); fn(w); applyWall(w); onModelChanged({ skip3dFit: true }); renderSelectPanel(); };
  $('wH')?.addEventListener('change', () => resize((w) => { w.h = clamp(Math.round(parseFloat($('wH').value) / VOXEL_M), 1, S.ny); }));
  $('wT')?.addEventListener('change', () => resize((w) => { w.t = parseInt($('wT').value, 10); }));
  $('wLen')?.addEventListener('change', () => resize((w) => {
    const n = Math.max(1, Math.round(parseFloat($('wLen').value) / VOXEL_M)), dx = w.b[0] - w.a[0], dz = w.b[1] - w.a[1], d = Math.hypot(dx, dz) || 1;
    w.b = [w.a[0] + Math.round((dx || (d === 1 && !dz ? 1 : 0)) / d * (n - 1)), w.a[1] + Math.round(dz / d * (n - 1))];
    if (!dx && !dz) w.b = [w.a[0] + n - 1, w.a[1]];
  }));
  $('wRadius')?.addEventListener('change', () => { const rm = selRing(); resizeRing(rm, (parseFloat($('wRadius').value) / VOXEL_M) / ringRadius(rm)); renderSelectPanel(); });
  $('wDelete').addEventListener('click', deleteWallSel);
  $('wDone').addEventListener('click', () => { S.wallSel = null; renderSelectPanel(); renderPlan(); });
}


initUI();
const projects = initProjects({
  storeKey: STORE_KEY, teamKey: 'architech.team.v1',
  data: projectData, stats: projectStats, thumb: projectThumb, validate: checkProject,
  shapes: Object.fromEntries(Object.entries(FOOTPRINTS).map(([k, l]) => [k, [l, FOOT_ICONS[k]]])),
  setName: (n) => { $('projectName').value = n; save(); },
  show3d: () => setView('3d'),
});
const { newShape } = await projects.boot();
hub = initHub({
  getData: projectData,
  apply: (d) => applyProject(d),
  getEstimate: () => S.estimate,
  refreshEstimate: () => { clearTimeout(estimateTimer); return refreshEstimate(); },
  setLocked,
  redrawPlan: () => renderPlan(),
  showHub: () => setView('hub'),
  showPlan: () => { setView('2d'); },
  getFloor: () => S.floor,
  setFloor: (f) => setFloor(f),
});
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
  if (newShape) { setFoot(newShape); $('projectName').value = 'Untitled project'; }
  generate(9, 7.5, 3);
}
await hub.boot({ restored });

