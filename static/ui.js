// ============================================================
// ui.js — workspace chrome: theme, collapsible panels, side-panel
// tabs, the total in the top bar, and the command palette.
// It only drives the page; app.js listens for 'architech:theme'
// and 'architech:layout' to redraw the 3D view and the plan.
// ============================================================

const $ = (id) => document.getElementById(id);
const body = document.body;
const root = document.documentElement;
const phone = () => matchMedia('(max-width: 900px)').matches;

function store(key, value) {
  try {
    if (value === undefined) return localStorage.getItem(key);
    localStorage.setItem(key, value);
  } catch { /* private mode: nothing to remember */ }
  return null;
}
const layoutChanged = () => requestAnimationFrame(() => window.dispatchEvent(new Event('architech:layout')));

// ── Light / dark mode ──────────────────────────────
// Colours live in ui.css; this only switches data-theme. With no saved choice it follows the system.
const sysDark = matchMedia('(prefers-color-scheme: dark)');
const themeChanged = () => window.dispatchEvent(new Event('architech:theme'));
const currentMode = () => store('architech.theme') || 'auto';
function applyMode() {
  const m = currentMode();
  root.dataset.theme = m === 'auto' ? (sysDark.matches ? 'dark' : 'light') : m;
}
function setMode(m) {
  if (m === 'auto') { try { localStorage.removeItem('architech.theme'); } catch { /* nothing saved */ } } else store('architech.theme', m);
  applyMode(); themeChanged();
}
const toggleTheme = () => setMode(root.dataset.theme === 'dark' ? 'light' : 'dark');
$('themeBtn').addEventListener('click', toggleTheme);
sysDark.addEventListener('change', () => { if (currentMode() === 'auto') { applyMode(); themeChanged(); } });

// ── Panels ─────────────────────────────────────────────
// Desktop: panels are open unless closed. Phone: panels are drawers, closed unless opened.
function togglePanel(side, open) {
  if (phone()) {
    const cls = `${side}-open`;
    const now = open ?? !body.classList.contains(cls);
    body.classList.toggle(cls, now);
    if (now) body.classList.remove(`${side === 'left' ? 'right' : 'left'}-open`);
    return;
  }
  const cls = `${side}-closed`;
  const closed = open === undefined ? !body.classList.contains(cls) : !open;
  body.classList.toggle(cls, closed);
  store(`architech.${side}`, closed ? 'closed' : 'open');
  // the grid animates its columns; redraw once it has settled
  setTimeout(layoutChanged, 200);
}
for (const side of ['left', 'right']) {
  if (store(`architech.${side}`) === 'closed') body.classList.add(`${side}-closed`);
}
document.querySelectorAll('[data-collapse]').forEach((b) => b.addEventListener('click', () => togglePanel(b.dataset.collapse)));
$('viewport').addEventListener('pointerdown', () => {
  if (phone()) body.classList.remove('left-open', 'right-open');
});

// ── Side-panel tabs ────────────────────────────────────
function showPane(name, reveal = false) {
  document.querySelectorAll('.rtabs [data-pane]').forEach((b) => {
    const on = b.dataset.pane === name;
    b.classList.toggle('active', on);
    b.setAttribute('aria-selected', on);
  });
  document.querySelectorAll('.pane[data-pane]').forEach((p) => {
    const hide = p.dataset.pane !== name;
    if (p.hidden !== hide) p.hidden = hide;   // only real changes: the inspector observer watches this
  });
  if (reveal) togglePanel('right', true);
}
document.querySelectorAll('.rtabs [data-pane]').forEach((b) => b.addEventListener('click', () => showPane(b.dataset.pane)));

// ── Inspector: empty state, and jump to it when something to inspect appears ──
const inspector = document.querySelector('.pane[data-pane="inspect"]');
let hadContent = false;
function inspectorContent() {
  return [...inspector.querySelectorAll('section.insp')].some((sec) => {
    if (sec.hidden) return false;
    const panels = sec.querySelectorAll('.opening-panel');
    return !panels.length || [...panels].some((p) => !p.hidden);
  });
}
function syncInspector() {
  const has = inspectorContent();
  if ($('inspEmpty').hidden !== has) $('inspEmpty').hidden = has;
  if (has && !hadContent && !phone()) showPane('inspect');
  hadContent = has;
}
new MutationObserver(syncInspector).observe(inspector, { subtree: true, attributes: true, attributeFilter: ['hidden'] });

// ── Total in the top bar, warning count on the Checks tab ──
function syncTotal() {
  const t = $('grandTotal').textContent.trim();
  const v = t || '—';
  if ($('topTotal').textContent !== v) $('topTotal').textContent = v;
}
new MutationObserver(syncTotal).observe($('grandTotal'), { childList: true, characterData: true, subtree: true });
$('topTotal').addEventListener('click', () => showPane('estimate', true));

function syncChecks() {
  const m = /(\d+)\s+to fix/.exec($('checksCount').textContent);
  if ($('checksDot').hidden !== !m) $('checksDot').hidden = !m;
  if (m && $('checksDot').textContent !== m[1]) $('checksDot').textContent = m[1];
}
new MutationObserver(syncChecks).observe($('checksCount'), { childList: true, characterData: true, subtree: true });

// ── Menus close on an outside click or Escape ──────────
document.addEventListener('click', (e) => {
  document.querySelectorAll('details.menu[open]').forEach((d) => {
    if (!d.contains(e.target) || e.target.closest('.menu-list button, .menu-list a')) d.open = false;
  });
});

// ── Command palette ────────────────────────────────────
const click = (sel) => () => document.querySelector(sel)?.click();
const view = (v) => click(`.topbar .tabs [data-view="${v}"]`);
const planTool = (t) => () => {
  view('2d')();
  click('#drawMode [data-mode="plan"]')();
  click(`#tool2d [data-tool="${t}"]`)();
};
const tool3d = (t) => () => { view('3d')(); click(`#tool3d [data-tool="${t}"]`)(); };
const drawing = (mode, side) => () => {
  view('2d')();
  click(`#drawMode [data-mode="${mode}"]`)();
  if (side) {
    const s = $('elevSide');
    s.value = side;
    s.dispatchEvent(new Event('change', { bubbles: true }));
  }
};
const cam = (c) => () => { view('3d')(); click(`[data-cam="${c}"]`)(); };

function commands() {
  const list = [
    ['3D model', 'View', view('3d')],
    ['Floor plan', 'View', drawing('plan')],
    ['Projects (open, start, duplicate, delete)', 'View', view('projects')],
    ['Team workspace (revisions, schedule, comments)', 'View', view('hub')],
    ['Front elevation', 'Drawing', drawing('elevation', 'front')],
    ['Back elevation', 'Drawing', drawing('elevation', 'back')],
    ['Left side elevation', 'Drawing', drawing('elevation', 'left')],
    ['Right side elevation', 'Drawing', drawing('elevation', 'right')],
    ['Section A–A', 'Drawing', drawing('section')],
    ['Camera: 3D', '3D view', cam('iso')],
    ['Camera: top', '3D view', cam('top')],
    ['Camera: front', '3D view', cam('front')],
    ['Camera: side', '3D view', cam('side')],
    ['Fit model in view', '3D view', click('#fitBtn')],
    ['Add blocks', 'Tool  A', tool3d('add')],
    ['Remove blocks', 'Tool  R', tool3d('remove')],
    ['Paint blocks', 'Tool  P', tool3d('paint')],
    ['Mark a room', 'Plan tool  M', planTool('room')],
    ['Draw walls', 'Plan tool  W', planTool('wall')],
    ['Place a door', 'Plan tool  D', planTool('door')],
    ['Place a window', 'Plan tool  N', planTool('window')],
    ['Erase walls', 'Plan tool  E', planTool('erase')],
    ['Cut an area (terrace, courtyard)', 'Plan tool  X', planTool('cut')],
    ['Add slab (balcony, extension)', 'Plan tool  B', planTool('slab')],
    ['Stairs', 'Plan tool  S', planTool('stairs')],
    ['Shapes: circle, oval, polygon, bay', 'Plan tool  O', planTool('shape')],
    ['Roof: dome, cone, spire, gable, hip, vault', 'Plan tool  F', planTool('roof')],
    ['Review comment', 'Plan tool  C', planTool('comment')],
    ['Select, move, copy, mirror', 'Plan tool  V', planTool('select')],
    ['Furniture and fixtures', 'Plan tool  U', planTool('furniture')],
    ['Site plan (plot, setbacks, FAR)', 'Drawing', drawing('site')],
    ['Redo', 'Edit  ⇧⌘Z', click('#redoBtn')],
    ['Show the estimate', 'Panel', () => showPane('estimate', true)],
    ['Show design checks', 'Panel', () => showPane('checks', true)],
    ['Show the inspector', 'Panel', () => showPane('inspect', true)],
    ['Show / hide design panel', 'Panel  [', () => togglePanel('left')],
    ['Show / hide side panel', 'Panel  ]', () => togglePanel('right')],
    ['Basic finishes', 'Rates', click('#presets [data-preset="basic"]')],
    ['Standard finishes', 'Rates', click('#presets [data-preset="standard"]')],
    ['Premium finishes', 'Rates', click('#presets [data-preset="premium"]')],
    ['Edit rates and units', 'Rates', () => { showPane('estimate', true); $('ratesBox').open = true; $('ratesBox').scrollIntoView({ block: 'start' }); }],
    ['Generate model from dimensions', 'Design', click('#generateBtn')],
    ['Undo', 'Edit  ⌘Z', click('#undoBtn')],
    ['Export BoQ PDF', 'Export', click('#exportBoqBtn')],
    ['Export drawings PDF (to scale)', 'Export', click('#exportPlanBtn')],
    ['Export drawings for CAD (DXF)', 'Export', click('#dxfBtn')],
    ['Export 3D model (GLB, OBJ) or STL for 3D printing', 'Export', click('#modelBtn')],
    ['Export BoQ for Excel (CSV)', 'Export', click('#csvBtn')],
    ['Download project file', 'File', click('#saveBtn')],
    ['Open project file…', 'File', click('#openBtn')],
    ['Save revision to the team workspace', 'Team', click('#saveRevBtn')],
    [`Switch to ${root.dataset.theme === 'dark' ? 'light' : 'dark'} mode`, 'Appearance', toggleTheme],
    ['Match the system light / dark setting', 'Appearance', () => setMode('auto')],
  ];
  const floorSel = $('floorSel');
  if (floorSel && !$('floorPick').hidden) {
    [...floorSel.options].forEach((o) => list.push([`Go to ${o.textContent}`, 'Floor', () => {
      floorSel.value = o.value;
      floorSel.dispatchEvent(new Event('change', { bubbles: true }));
    }]));
  }
  return list;
}

const dlg = $('cmdk');
const input = $('cmdkInput');
const ul = $('cmdkList');
let shown = [];
let sel = 0;

function score(label, q) {
  const l = label.toLowerCase();
  if (!q) return 1;
  if (l.startsWith(q)) return 3;
  if (l.includes(q)) return 2;
  // every word of the query appears somewhere
  return q.split(/\s+/).every((w) => l.includes(w)) ? 1 : 0;
}
function renderCmdk() {
  const q = input.value.trim().toLowerCase();
  shown = commands().map((c) => [score(`${c[0]} ${c[1]}`, q), c]).filter(([s]) => s > 0)
    .sort((a, b) => b[0] - a[0]).map(([, c]) => c).slice(0, 40);
  sel = Math.min(sel, Math.max(0, shown.length - 1));
  ul.replaceChildren(...(shown.length ? shown.map(([label, group], i) => {
    const li = document.createElement('li');
    li.role = 'option';
    li.className = i === sel ? 'sel' : '';
    li.setAttribute('aria-selected', i === sel);
    const name = document.createElement('span');
    name.textContent = label;
    const tag = document.createElement('small');
    tag.textContent = group;
    li.append(name, tag);
    li.addEventListener('mousemove', () => { if (sel !== i) { sel = i; renderCmdk(); } });
    li.addEventListener('click', () => run(i));
    return li;
  }) : [Object.assign(document.createElement('li'), { className: 'empty', textContent: 'No matching command' })]));
  ul.querySelector('.sel')?.scrollIntoView({ block: 'nearest' });
}
function openCmdk() {
  if (dlg.open) return;
  input.value = '';
  sel = 0;
  renderCmdk();
  dlg.showModal();
  input.focus();
}
function run(i) {
  const c = shown[i];
  dlg.close();
  if (c) setTimeout(c[2], 0);
}
input.addEventListener('input', () => { sel = 0; renderCmdk(); });
input.addEventListener('keydown', (e) => {
  if (e.key === 'ArrowDown') { sel = Math.min(sel + 1, shown.length - 1); renderCmdk(); e.preventDefault(); }
  else if (e.key === 'ArrowUp') { sel = Math.max(sel - 1, 0); renderCmdk(); e.preventDefault(); }
  else if (e.key === 'Enter') { run(sel); e.preventDefault(); }
});
dlg.addEventListener('click', (e) => { if (e.target === dlg) dlg.close(); });
$('cmdBtn').addEventListener('click', openCmdk);
if (!/Mac|iPhone|iPad/.test(navigator.platform)) $('cmdBtn').querySelector('kbd').textContent = 'Ctrl K';

// ── Keys ───────────────────────────────────────────────
document.addEventListener('keydown', (e) => {
  if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') {
    e.preventDefault();
    if (dlg.open) dlg.close(); else openCmdk();
    return;
  }
  const typing = e.target.closest?.('input, select, textarea, [contenteditable]');
  if (typing || e.metaKey || e.ctrlKey || e.altKey || dlg.open) return;
  if (e.key === '[') togglePanel('left');
  else if (e.key === ']') togglePanel('right');
  else if (e.key === 'Escape') body.classList.remove('left-open', 'right-open');
});

// leaving phone width: drop the drawer state so desktop panels behave normally
matchMedia('(max-width: 900px)').addEventListener('change', () => {
  body.classList.remove('left-open', 'right-open');
  layoutChanged();
});
