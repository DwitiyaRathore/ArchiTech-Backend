// ============================================================
// Projects: every design kept in this browser (IndexedDB), and the
// Projects page to open, start, duplicate, rename, download and delete them.
//
// The open design still autosaves to localStorage (fast, synchronous);
// this module copies it into its project record a moment later. Opening
// or starting a project reloads the page, so every panel starts clean.
// ============================================================
const DB_NAME = 'vayastu', STORE = 'projects';
const CURRENT = 'vayastu.currentProject', PENDING = 'vayastu.newShape';
const esc = (s) => String(s ?? '').replace(/[&<>"]/g, (ch) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[ch]));
const newId = () => `p${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;

let dbp = null;
function db() {
  dbp ||= new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, 1);
    req.onupgradeneeded = () => req.result.createObjectStore(STORE, { keyPath: 'id' });
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
  return dbp;
}
async function tx(mode, fn) {
  const d = await db();
  return new Promise((resolve, reject) => {
    const t = d.transaction(STORE, mode), req = fn(t.objectStore(STORE));
    t.oncomplete = () => resolve(req?.result);
    t.onerror = () => reject(t.error);
  });
}
const getAll = () => tx('readonly', (s) => s.getAll());
const getOne = (id) => tx('readonly', (s) => s.get(id));
const putOne = (rec) => tx('readwrite', (s) => s.put(rec));
const delOne = (id) => tx('readwrite', (s) => s.delete(id));

const ago = (t) => {
  const s = (Date.now() - t) / 1000;
  if (s < 60) return 'just now';
  if (s < 3600) return `${Math.round(s / 60)} min ago`;
  if (s < 86400) return `${Math.round(s / 3600)} h ago`;
  return new Date(t).toLocaleDateString(undefined, { day: 'numeric', month: 'short', year: 'numeric' });
};

/**
 * app: {
 *   storeKey, teamKey      localStorage keys of the open design and its team link
 *   data()                 project data of the open design
 *   stats()                {area, floors, total} for the card
 *   thumb()                JPEG data URL of the 3D view, or null
 *   shapes                 {key: [label, svgInner]} house shapes for "Start a new house"
 *   validate(d)            throws if d is not a project file
 *   setName(n), show3d()   rename the open design; go back to its 3D view
 * }
 */
export function initProjects(app) {
  const root = document.getElementById('viewProjects');
  let current = null, timer = null, query = '', sort = 'recent';
  const P = { list: [] };

  function storage(k, v) {
    try { if (v === undefined) return localStorage.getItem(k); if (v === null) localStorage.removeItem(k); else localStorage.setItem(k, v); } catch { return null; }
    return null;
  }

  async function saveNow() {
    clearTimeout(timer);
    if (!current) return;
    try {
      const old = (await getOne(current)) || { id: current, created: Date.now() };
      const data = app.data();
      await putOne({ ...old, name: data.name, updated: Date.now(), data, stats: app.stats(), thumb: app.thumb() || old.thumb || null, team: storage(app.teamKey) });
    } catch { /* storage full or blocked: the localStorage autosave still has it */ }
  }
  // Load a project into the page: the autosave keys are what the app boots from.
  function switchTo(rec) {
    storage(CURRENT, rec ? rec.id : null);
    storage(app.storeKey, rec ? JSON.stringify(rec.data) : null);
    storage(app.teamKey, rec?.team || null);
    location.reload();
  }

  async function open(id) {
    if (id === current) { app.show3d(); return; }
    await saveNow();
    const rec = await getOne(id);
    if (rec) switchTo(rec);
  }
  async function create(shape = 'rect') {
    await saveNow();
    const id = newId();
    storage(PENDING, shape);
    storage(CURRENT, id);
    storage(app.storeKey, null);
    storage(app.teamKey, null);
    location.reload();
  }
  async function duplicate(id) {
    await saveNow();
    const rec = await getOne(id);
    if (!rec) return;
    const name = `${rec.name || 'Untitled project'} (copy)`;
    await putOne({ ...rec, id: newId(), name, data: { ...rec.data, name }, created: Date.now(), updated: Date.now(), team: null });
    render();
  }
  async function rename(id) {
    const rec = await getOne(id);
    if (!rec) return;
    const name = prompt('Project name', rec.name || '')?.trim();
    if (!name) return;
    if (id === current) { app.setName(name); await saveNow(); } else await putOne({ ...rec, name, data: { ...rec.data, name } });
    render();
  }
  async function remove(id) {
    const rec = await getOne(id);
    if (!rec || !confirm(`Delete “${rec.name || 'Untitled project'}”? This can't be undone. Download it first if you want a copy.`)) return;
    await delOne(id);
    if (id === current) {
      const rest = (await getAll()).sort((a, b) => b.updated - a.updated);
      current = null;
      if (rest.length) switchTo(rest[0]); else create();
      return;
    }
    render();
  }
  async function download(id) {
    if (id === current) await saveNow();
    const rec = await getOne(id);
    if (!rec) return;
    const a = document.createElement('a');
    a.href = URL.createObjectURL(new Blob([JSON.stringify(rec.data)], { type: 'application/json' }));
    a.download = `${(rec.name || 'project').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'project'}.vayastu.json`;
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 2000);
  }
  async function importFile(file) {
    try {
      const data = JSON.parse(await file.text());
      app.validate(data);
      await saveNow();
      const rec = { id: newId(), name: data.name || file.name.replace(/\..*$/, ''), data, created: Date.now(), updated: Date.now(), stats: null, thumb: null };
      await putOne(rec);
      switchTo(rec);
    } catch (e) { alert(`Could not open that file: ${e.message}`); }
  }

  async function render() {
    if (!root || root.hidden) return;
    try { P.list = await getAll(); } catch { P.list = []; }
    const cur = P.list.find((p) => p.id === current);
    if (cur) Object.assign(cur, { stats: app.stats(), name: app.data().name });
    const q = query.toLowerCase();
    const list = P.list.filter((p) => !q || (p.name || '').toLowerCase().includes(q))
      .sort(sort === 'name' ? (a, b) => (a.name || '').localeCompare(b.name || '') : (a, b) => (b.id === current) - (a.id === current) || b.updated - a.updated);
    const shapes = Object.entries(app.shapes).map(([k, [label, svg]]) => `<button class="pj-shape" data-new="${k}" title="New ${label.toLowerCase()} house"><svg viewBox="0 0 24 24">${svg}</svg><span>${esc(label)}</span></button>`).join('');
    const card = (p) => {
      const st = p.stats || {};
      const meta = [st.area ? `${st.area.toFixed(0)} m²` : '', st.floors ? (st.floors > 1 ? `G+${st.floors - 1}` : 'Ground') : '', st.total ? st.total : ''].filter(Boolean).join(' · ');
      return `<article class="pj-card${p.id === current ? ' open' : ''}" data-id="${esc(p.id)}">
        <button class="pj-thumb" data-act="open" aria-label="Open ${esc(p.name)}">${p.thumb ? `<img src="${p.thumb}" alt="">` : '<span class="pj-none">No preview yet</span>'}
          ${p.id === current ? '<span class="pj-badge">Open now</span>' : ''}</button>
        <div class="pj-body">
          <b class="pj-name">${esc(p.name || 'Untitled project')}</b>
          <span class="pj-meta">${esc(meta || '—')}</span>
          <span class="pj-meta">Edited ${ago(p.updated || Date.now())}</span>
        </div>
        <div class="pj-acts">
          <button class="icon-btn small" data-act="rename" title="Rename"><svg viewBox="0 0 24 24"><path d="M4 20h4L19 9l-4-4L4 16z"/></svg></button>
          <button class="icon-btn small" data-act="duplicate" title="Duplicate"><svg viewBox="0 0 24 24"><rect x="8" y="8" width="12" height="12" rx="2"/><path d="M16 8V5a1 1 0 0 0-1-1H5a1 1 0 0 0-1 1v10a1 1 0 0 0 1 1h3"/></svg></button>
          <button class="icon-btn small" data-act="download" title="Download project file"><svg viewBox="0 0 24 24"><path d="M12 4v11M7 10l5 5 5-5M5 20h14"/></svg></button>
          <button class="icon-btn small" data-act="remove" title="Delete"><svg viewBox="0 0 24 24"><path d="M4 7h16M9 7V4h6v3M6 7l1 13h10l1-13"/></svg></button>
        </div>
      </article>`;
    };
    root.innerHTML = `<div class="pj">
      <header class="pj-head">
        <div><h1>Projects</h1><p class="note">${P.list.length} design${P.list.length === 1 ? '' : 's'} saved in this browser. Download a file to back one up or share it.</p></div>
        <div class="pj-tools">
          <input type="search" id="pjSearch" placeholder="Search projects" value="${esc(query)}" aria-label="Search projects">
          <select id="pjSort" aria-label="Sort"><option value="recent">Recent</option><option value="name">Name</option></select>
          <button class="btn" id="pjImport">Open file…</button>
          <input type="file" id="pjFile" accept=".json,application/json" hidden>
        </div>
      </header>
      <section class="pj-new"><h2>Start a new house</h2><div class="pj-shapes">${shapes}</div></section>
      <section class="pj-grid">${list.map(card).join('') || '<p class="note">No projects match.</p>'}</section>
    </div>`;
    root.querySelector('#pjSort').value = sort;
  }

  root?.addEventListener('click', (e) => {
    const nb = e.target.closest('[data-new]');
    if (nb) { create(nb.dataset.new); return; }
    if (e.target.closest('#pjImport')) { root.querySelector('#pjFile').click(); return; }
    const b = e.target.closest('[data-act]'), id = e.target.closest('[data-id]')?.dataset.id;
    if (!b || !id) return;
    ({ open, rename, duplicate, download, remove })[b.dataset.act]?.(id);
  });
  root?.addEventListener('input', (e) => {
    if (e.target.id !== 'pjSearch') return;
    query = e.target.value;
    clearTimeout(render.t); render.t = setTimeout(async () => { await render(); const s = root.querySelector('#pjSearch'); s.focus(); s.setSelectionRange(query.length, query.length); }, 200);
  });
  root?.addEventListener('change', (e) => {
    if (e.target.id === 'pjSort') { sort = e.target.value; render(); }
    if (e.target.id === 'pjFile' && e.target.files[0]) importFile(e.target.files[0]);
  });
  addEventListener('pagehide', () => { saveNow(); });

  return {
    // Which project is open, and the house shape to start a brand-new one with.
    async boot() {
      current = storage(CURRENT);
      const pending = storage(PENDING); storage(PENDING, null);
      // first run (or an older version): the existing autosave becomes the first
      // project; its record is written by the first autosave
      if (!current) { current = newId(); storage(CURRENT, current); }
      return { newShape: pending };
    },
    autosave() { clearTimeout(timer); timer = setTimeout(saveNow, 1200); },
    saveNow,
    render,
  };
}
