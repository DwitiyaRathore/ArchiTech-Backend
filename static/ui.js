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

// ── Colour theme and light / dark mode ─────────────────
// The colours of each theme live in ui.css; this only switches data-palette / data-theme.
const THEMES = [
  { id: 'studio', name: 'Studio', note: 'Warm grey, white cards, slate accent', dots: ['#EEEEEC', '#FFFFFF', '#3E5C76', '#161616'] },
  { id: 'noir', name: 'Gothic noir', note: 'Taupe, light grey, deep taupe, black', dots: ['#988686', '#D1D0D0', '#5C4E4E', '#000000'] },
  { id: 'sky', name: 'Sky & rose', note: 'Sky page, white cards, blush and rose', dots: ['#BDDDFC', '#FFFFFF', '#F0B8B8', '#C75F71'] },
  { id: 'steel', name: 'Steel & sky', note: 'Steel-grey page, sky cards, blush and rose', dots: ['#C9D0D6', '#BDDDFC', '#F0B8B8', '#C75F71'] },
  { id: 'indigo', name: 'Indigo', note: 'Cool grey, white cards, indigo accent', dots: ['#ECEEF2', '#FFFFFF', '#5157D6', '#8A6CF0'] },
];
const MODES = [['light', 'Light'], ['dark', 'Dark'], ['auto', 'Auto']];
const sysDark = matchMedia('(prefers-color-scheme: dark)');
const themeChanged = () => window.dispatchEvent(new Event('architech:theme'));
const currentMode = () => store('architech.theme') || 'auto';
function applyMode() {
  const m = currentMode();
  root.dataset.theme = m === 'auto' ? (sysDark.matches ? 'dark' : 'light') : m;
}
function setMode(m) {
  if (m === 'auto') { try { localStorage.removeItem('architech.theme'); } catch { /* nothing saved */ } } else store('architech.theme', m);
  applyMode(); renderThemeList(); themeChanged();
}
function setPalette(id) {
  root.dataset.palette = id;
  store('architech.palette', id);
  renderThemeList(); themeChanged();
}
const toggleTheme = () => setMode(root.dataset.theme === 'dark' ? 'light' : 'dark');
$('themeBtn').addEventListener('click', toggleTheme);
sysDark.addEventListener('change', () => { if (currentMode() === 'auto') { applyMode(); themeChanged(); } });

function renderThemeList() {
  const list = $('themeList');
  if (!list) return;
  const cur = root.dataset.palette || 'studio';
  const head = document.createElement('p');
  head.className = 'theme-head'; head.textContent = 'Colour theme';
  const items = THEMES.map((t) => {
    const b = document.createElement('button');
    b.dataset.keep = '1'; b.role = 'menuitemradio';
    b.setAttribute('aria-checked', t.id === cur);
    b.className = 'theme-item' + (t.id === cur ? ' on' : '');
    const dots = document.createElement('span'); dots.className = 'theme-dots';
    t.dots.forEach((c) => { const i = document.createElement('i'); i.style.background = c; dots.append(i); });
    const txt = document.createElement('span'); txt.className = 'theme-txt';
    const n = document.createElement('b'); n.textContent = t.name;
    const d = document.createElement('small'); d.textContent = t.note;
    txt.append(n, d);
    b.append(dots, txt);
    b.addEventListener('click', () => setPalette(t.id));
    return b;
  });
  const seg = document.createElement('div');
  seg.className = 'seg theme-mode'; seg.setAttribute('role', 'group'); seg.setAttribute('aria-label', 'Light or dark');
  MODES.forEach(([m, label]) => {
    const b = document.createElement('button');
    b.dataset.keep = '1'; b.textContent = label;
    b.className = currentMode() === m ? 'active' : '';
    b.setAttribute('aria-pressed', currentMode() === m);
    b.addEventListener('click', () => setMode(m));
    seg.append(b);
  });
  list.replaceChildren(head, ...items, seg);
}
renderThemeList();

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
  if (!e.target.isConnected) return;   // the theme menu redraws itself on a pick; keep it open
  document.querySelectorAll('details.menu[open]').forEach((d) => {
    if (!d.contains(e.target) || e.target.closest('.menu-list button:not([data-keep]), .menu-list a')) d.open = false;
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
    ['Project workspace (team, revisions, schedule)', 'View', view('hub')],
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
    ['Export drawings PDF', 'Export', click('#exportPlanBtn')],
    ['Export BoQ for Excel (CSV)', 'Export', click('#csvBtn')],
    ['Download project file', 'File', click('#saveBtn')],
    ['Open project file…', 'File', click('#openBtn')],
    ['Save revision to the team workspace', 'Team', click('#saveRevBtn')],
    [`Switch to ${root.dataset.theme === 'dark' ? 'light' : 'dark'} mode`, 'Appearance', toggleTheme],
    ['Match the system light / dark setting', 'Appearance', () => setMode('auto')],
    ...THEMES.map((t) => [`Theme: ${t.name}`, 'Appearance', () => setPalette(t.id)]),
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
