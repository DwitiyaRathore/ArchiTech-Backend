// ============================================================
// hub.js — the team side of ArchiTech
//   • shared projects on the server with revision history
//   • "working as" identity (no login yet — names are self-chosen)
//   • approval workflow that locks approved designs
//   • team members, comments pinned on the plan, activity log
//   • revision compare, construction schedule and cash flow
// app.js passes in the hooks it needs; this file owns #viewHub.
// ============================================================

const TEAM_KEY = 'architech.team.v1';
const esc = (s) => String(s ?? '').replace(/[&<>"]/g, (ch) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[ch]));
const inr0 = new Intl.NumberFormat('en-IN', { maximumFractionDigits: 0 });
const qty = new Intl.NumberFormat('en-IN', { maximumFractionDigits: 2 });
const when = (t) => new Date(t * 1000).toLocaleString('en-IN', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });
const day = (d) => d.toLocaleDateString('en-IN', { day: 'numeric', month: 'short', year: 'numeric' });
const INFO_LABELS = {
  project_code: 'Project code', client: 'Client', site_address: 'Site address', plot_no: 'Plot / survey no.',
  architect: 'Architect', engineer: 'Structural engineer', drawing_no: 'Drawing no.',
  prepared_by: 'Prepared by', checked_by: 'Checked by', approved_by: 'Approved by',
};
const PACE = { fast: { label: 'Fast (bigger crew)', k: 0.8 }, normal: { label: 'Normal', k: 1 }, relaxed: { label: 'Relaxed', k: 1.3 } };

async function api(path, { method = 'GET', body } = {}) {
  const res = await fetch(path, {
    method, headers: body ? { 'Content-Type': 'application/json' } : undefined,
    body: body ? JSON.stringify(body) : undefined,
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    const err = new Error(data.error || `Request failed (${res.status})`);
    err.status = res.status; err.data = data;
    throw err;
  }
  return data;
}

export function initHub(app) {
  const H = {
    meta: null, projects: [], project: null, baseRev: 0, dirty: false,
    me: '', comments: [], revisions: [], activity: [], compare: null,
    pendingPin: null, selectedComment: null, commentFilter: 'open',
    start: new Date().toISOString().slice(0, 10), pace: 'normal', showList: false, error: '',
  };
  const el = document.getElementById('viewHub');

  // ── persistence of who/where you are (per browser) ──
  function remember() {
    try {
      localStorage.setItem(TEAM_KEY, JSON.stringify({
        pid: H.project?.id || null, baseRev: H.baseRev, me: H.me, start: H.start, pace: H.pace, dirty: H.dirty,
      }));
    } catch { /* fine */ }
  }
  function recall() {
    try { return JSON.parse(localStorage.getItem(TEAM_KEY) || 'null') || {}; } catch { return {}; }
  }

  const locked = () => !!H.project?.locked;
  const memberNames = () => (H.project?.members || []).map((m) => m.name);

  function syncChrome() {
    const chip = document.getElementById('projectChip');
    const saveRev = document.getElementById('saveRevBtn');
    if (!H.project) {
      chip.innerHTML = '<span class="dot local"></span>Local draft — not shared';
      saveRev.textContent = 'Share with team';
    } else {
      const st = H.project.status;
      chip.innerHTML = `<span class="dot ${locked() ? 'locked' : 'draft'}"></span><b>${esc(H.project.name)}</b>
        · Rev ${H.baseRev} · ${esc(st)}${H.dirty ? ' · <i>unsaved changes</i>' : ''}${H.me ? ` · ${esc(H.me)}` : ''}`;
      saveRev.textContent = 'Save revision';
    }
    saveRev.disabled = !!H.project && locked();
    saveRev.hidden = !H.project;                     // sharing starts from the Team tab
    app.setLocked(locked(), H.project ? `Rev ${H.baseRev} is ${H.project.status} and locked. Move it back to Draft in the Team tab to edit.` : '');
  }

  async function loadMeta() {
    if (!H.meta) H.meta = await api('/api/meta');
  }

  async function refreshProjects() {
    H.projects = (await api('/api/projects')).projects;
  }

  async function refreshDetails() {
    if (!H.project) return;
    const id = H.project.id;
    const [c, r, a] = await Promise.all([
      api(`/api/projects/${id}/comments`), api(`/api/projects/${id}/revisions`), api(`/api/projects/${id}/activity`),
    ]);
    H.comments = c.comments; H.revisions = r.revisions; H.activity = a.activity;
  }

  async function reloadProjectRecord() {
    const p = await api(`/api/projects/${H.project.id}`);
    const { revision, ...rest } = p;
    H.project = rest;
    return revision;
  }

  // Opens a server project into the editor (latest revision unless given).
  async function openProject(id, { keepLocal = false } = {}) {
    const p = await api(`/api/projects/${id}`);
    const { revision, ...rest } = p;
    H.project = rest;
    H.baseRev = revision.rev;
    if (!keepLocal) {
      app.apply(revision.data);
      H.dirty = false;
    }
    if (!memberNames().includes(H.me)) H.me = memberNames()[0] || '';
    H.showList = false; H.compare = null; H.selectedComment = null; H.pendingPin = null;
    await refreshDetails();
    remember(); syncChrome(); render(); app.redrawPlan();
  }

  function needMe() {
    if (H.me) return true;
    alert('Choose who you are working as (top of the Team tab) first.');
    app.showHub();
    return false;
  }

  async function run(fn) {
    H.error = '';
    try { await fn(); } catch (e) { H.error = e.message; }
    render(); syncChrome(); app.redrawPlan();
  }

  // ── saving ──
  async function saveRevision() {
    if (!H.project) { H.showList = true; app.showHub(); render(); document.getElementById('newName')?.focus(); return; }
    if (locked()) return;
    if (!needMe()) return;
    const note = await ask('Save revision', `What changed in Rev ${H.project.latest_rev + 1}?`, 'e.g. Moved kitchen door, added first floor');
    if (!note) return;
    await app.refreshEstimate();
    try {
      await postRevision(note, H.baseRev);
    } catch (e) {
      if (e.status === 409 && e.data?.latest_rev) {
        const choice = await choose('Someone else saved first',
          `${e.message}\n\nYour changes are still here. Save them on top as a new revision (it will replace their changes in the latest revision — compare afterwards), or discard yours and load their Rev ${e.data.latest_rev}?`,
          [['mine', `Save mine as Rev ${e.data.latest_rev + 1}`], ['theirs', `Load Rev ${e.data.latest_rev}`], ['cancel', 'Cancel']]);
        if (choice === 'mine') await run(() => postRevision(`${note} (saved over Rev ${e.data.latest_rev})`, e.data.latest_rev));
        else if (choice === 'theirs') await run(() => openProject(H.project.id));
        return;
      }
      alert(e.message);
    }
  }
  async function postRevision(note, base) {
    const r = await api(`/api/projects/${H.project.id}/revisions`, {
      method: 'POST', body: { author: H.me, note, base_rev: base, data: app.getData() },
    });
    H.baseRev = r.rev;
    H.dirty = false;
    await reloadProjectRecord();
    await refreshDetails();
    remember(); syncChrome(); render();
  }

  async function createProject(form) {
    const name = form.newName.value.trim(), me = form.newMe.value.trim();
    if (!name || !me) { H.error = 'Enter a project name and your name.'; render(); return; }
    await app.refreshEstimate();
    const info = { project_code: form.newCode.value.trim(), client: form.newClient.value.trim() };
    const p = await api('/api/projects', {
      method: 'POST',
      body: { name, author: me, data: app.getData(), info, members: [{ name: me, role: form.newRole.value }] },
    });
    H.me = me;
    await openProject(p.id, { keepLocal: true });
    H.dirty = false;
    remember(); syncChrome(); render();
  }

  // ── small dialogs ──
  function ask(title, label, placeholder) {
    const dlg = document.getElementById('hubDialog');
    dlg.innerHTML = `<form method="dialog"><h3>${esc(title)}</h3><label>${esc(label)}
      <textarea name="v" rows="3" placeholder="${esc(placeholder)}" required maxlength="500"></textarea></label>
      <div class="row"><button value="cancel" class="btn" formnovalidate>Cancel</button><button value="ok" class="btn primary">Save</button></div></form>`;
    dlg.showModal();
    dlg.querySelector('textarea').focus();
    return new Promise((resolve) => {
      dlg.onclose = () => resolve(dlg.returnValue === 'ok' ? dlg.querySelector('textarea').value.trim() : '');
    });
  }
  function choose(title, text, options) {
    const dlg = document.getElementById('hubDialog');
    dlg.innerHTML = `<form method="dialog"><h3>${esc(title)}</h3><p class="pre">${esc(text)}</p>
      <div class="row">${options.map(([v, l], i) => `<button value="${v}" class="btn${i === 0 ? ' primary' : ''}">${esc(l)}</button>`).join('')}</div></form>`;
    dlg.showModal();
    return new Promise((resolve) => { dlg.onclose = () => resolve(dlg.returnValue); });
  }

  // ── schedule & cash flow ──
  function schedule(est) {
    if (!est) return null;
    const s = est.summary, N = s.storeys || 1, per = s.per_floor_sqft || s.built_up_sqft / N, all = s.built_up_sqft;
    const k = PACE[H.pace].k;
    const d = (v) => Math.max(3, Math.round(v * k));
    const dur = [
      d(15 + per * 0.01),                    // foundation & plinth
      d(N * (12 + per * 0.012)),             // columns, beams, walls
      d(N * 10 + 14),                        // slabs incl. curing
      d(10 + all * 0.025),                   // plaster & flooring
      d(10 + all * 0.015),                   // doors, windows, services
      d(7 + all * 0.012),                    // painting
    ];
    const st = [];
    st[0] = 0;
    st[1] = dur[0];
    st[2] = st[1] + Math.round(dur[1] / N);                  // first slab once ground-floor walls are up
    const slabEnd = Math.max(st[2] + dur[2], st[1] + dur[1] + 14);
    dur[2] = slabEnd - st[2];
    st[3] = slabEnd;
    st[4] = st[3] + Math.round(dur[3] / 2);                  // services start mid-plaster
    st[5] = Math.max(st[3] + dur[3], st[4] + Math.round(dur[4] * 0.6));
    const start = new Date(H.start + 'T00:00:00');
    const at = (n) => new Date(start.getTime() + n * 86400000);
    const stages = est.stages.map((x, i) => ({ ...x, startDay: st[i], days: dur[i], from: at(st[i]), to: at(st[i] + dur[i]) }));
    const totalDays = Math.max(...stages.map((x) => x.startDay + x.days));
    // Spread each stage's cost evenly over its days, then add up by month.
    const months = new Map();
    for (const x of stages) {
      const perDay = x.amount / x.days;
      for (let i = 0; i < x.days; i++) {
        const dt = at(x.startDay + i);
        const key = `${dt.getFullYear()}-${String(dt.getMonth() + 1).padStart(2, '0')}`;
        months.set(key, (months.get(key) || 0) + perDay);
      }
    }
    let cum = 0;
    const cash = [...months.entries()].sort().map(([key, amount]) => {
      cum += amount;
      const [y, m] = key.split('-').map(Number);
      return { month: new Date(y, m - 1, 1).toLocaleDateString('en-IN', { month: 'short', year: 'numeric' }), amount, cumulative: cum };
    });
    return { stages, totalDays, finish: at(totalDays), cash, pace: PACE[H.pace].label, start };
  }

  // ── rendering ──
  function render() {
    if (!el) return;
    const est = app.getEstimate();
    if (!H.meta) { el.innerHTML = '<div class="hub"><p class="muted">Loading team workspace…</p></div>'; return; }
    const err = H.error ? `<div class="hub-error">${esc(H.error)}</div>` : '';
    const warn = `<div class="hub-warn">Team workspace without login: anyone who can reach this server can open and change these projects. Keep it on your office network until sign-in is added.</div>`;
    const list = (!H.project || H.showList) ? renderList() : '';
    el.innerHTML = `<div class="hub">${err}${warn}${list}${H.project && !H.showList ? renderProject(est) : ''}
      ${renderSchedule(est)}</div>`;
  }

  function renderList() {
    const rows = H.projects.map((p) => `<tr>
        <td><b>${esc(p.name)}</b><div class="muted small">${esc(p.info.project_code || '')}${p.info.client ? ' · ' + esc(p.info.client) : ''}</div></td>
        <td><span class="badge ${p.locked ? 'locked' : ''}">${esc(p.status)}</span></td>
        <td class="num">Rev ${p.latest_rev}</td>
        <td class="num">${p.summary?.total ? '₹' + inr0.format(p.summary.total) : '—'}</td>
        <td class="num">${p.open_comments || 0}</td>
        <td class="muted small">${when(p.updated_at)}</td>
        <td><button class="btn small" data-action="open" data-id="${esc(p.id)}">Open</button></td></tr>`).join('');
    return `<section class="card wide">
      <div class="card-head"><h2>Team projects</h2>${H.project ? '<button class="btn small" data-action="hideList">Back to current project</button>' : ''}</div>
      ${H.projects.length ? `<table class="grid"><thead><tr><th>Project</th><th>Status</th><th class="num">Latest</th><th class="num">Estimate</th><th class="num">Open comments</th><th>Updated</th><th></th></tr></thead><tbody>${rows}</tbody></table>`
        : '<p class="muted">No team projects yet.</p>'}
      <form class="create" data-form="create">
        <h3>Share the current design as a new team project</h3>
        <div class="fields">
          <label>Project name<input id="newName" name="newName" maxlength="120" placeholder="e.g. Rao Residence"></label>
          <label>Project code<input name="newCode" maxlength="60" placeholder="e.g. RR-2026-04"></label>
          <label>Client<input name="newClient" maxlength="120"></label>
          <label>Your name<input name="newMe" maxlength="120" value="${esc(H.me)}"></label>
          <label>Your role<select name="newRole">${H.meta.roles.map((r) => `<option>${esc(r)}</option>`).join('')}</select></label>
        </div>
        <button class="btn primary">Create team project</button>
      </form></section>`;
  }

  function renderProject(est) {
    const p = H.project;
    const moves = H.meta.moves[p.status] || [];
    const moveLabel = { 'In review': 'Send for review', Approved: 'Approve', 'Issued for construction': 'Issue for construction', Draft: 'Back to draft' };
    const me = `<label class="inline">Working as
        <select data-change="me">${memberNames().map((n) => `<option ${n === H.me ? 'selected' : ''}>${esc(n)}</option>`).join('')}</select></label>`;
    const head = `<section class="card wide">
      <div class="card-head">
        <div><h2>${esc(p.name)}</h2>
          <div class="muted small">${esc(p.info.project_code || 'No project code')} · Rev ${H.baseRev} of ${p.latest_rev} · created ${when(p.created_at)}</div></div>
        <div class="row">${me}<button class="btn small" data-action="showList">All projects</button></div>
      </div>
      <div class="workflow">${H.meta.statuses.map((s) => `<span class="step ${s === p.status ? 'on' : ''}">${esc(s)}</span>`).join('<span class="arrow">→</span>')}</div>
      <div class="row">${moves.map((m) => `<button class="btn ${m === 'Draft' ? '' : 'primary'} small" data-action="status" data-status="${esc(m)}">${esc(moveLabel[m] || m)}</button>`).join('')}
        ${p.locked ? '<span class="muted small">Locked — editing is disabled until it goes back to Draft.</span>' : ''}
        ${H.dirty ? '<span class="muted small">You have unsaved changes — use “Save revision”.</span>' : ''}</div>
    </section>`;

    const info = `<section class="card">
      <h2>Project details <span class="muted small">(title block)</span></h2>
      <form class="fields" data-form="info">
        <label>Project name<input name="name" value="${esc(p.name)}" maxlength="120"></label>
        ${H.meta.info_fields.map((f) => `<label>${INFO_LABELS[f] || f}<input name="${f}" value="${esc(p.info[f] || '')}" maxlength="300"></label>`).join('')}
        <button class="btn small">Save details</button>
      </form></section>`;

    const team = `<section class="card">
      <h2>Team</h2>
      <ul class="people">${p.members.map((m) => `<li><b>${esc(m.name)}</b><span class="muted">${esc(m.role)}</span>
        <button class="del" title="Remove" data-action="removeMember" data-id="${m.id}">×</button></li>`).join('')}</ul>
      <form class="fields two" data-form="member">
        <label>Name<input name="name" maxlength="120"></label>
        <label>Role<select name="role">${H.meta.roles.map((r) => `<option>${esc(r)}</option>`).join('')}</select></label>
        <button class="btn small">Add to team</button>
      </form></section>`;

    const revOptions = H.revisions.map((r) => `<option value="${r.rev}">Rev ${r.rev} — ${esc(r.note).slice(0, 40)}</option>`).join('');
    const revs = `<section class="card wide">
      <div class="card-head"><h2>Revisions</h2>
        <form class="row" data-form="compare">Compare
          <select name="a">${revOptions}</select> with <select name="b">${revOptions}</select>
          <button class="btn small">Compare</button></form></div>
      <table class="grid"><thead><tr><th>Rev</th><th>Note</th><th>By</th><th>When</th><th class="num">Estimate</th><th class="num">₹/sq ft</th><th></th></tr></thead><tbody>
      ${H.revisions.map((r) => `<tr class="${r.rev === H.baseRev ? 'current' : ''}"><td>Rev ${r.rev}</td><td>${esc(r.note)}</td><td>${esc(r.author)}</td>
        <td class="muted small">${when(r.created_at)}</td><td class="num">${r.summary.total ? '₹' + inr0.format(r.summary.total) : '—'}</td>
        <td class="num">${r.summary.cost_per_sqft ? inr0.format(r.summary.cost_per_sqft) : '—'}</td>
        <td>${r.rev === H.baseRev ? '<span class="muted small">in editor</span>' : `<button class="btn small" data-action="restore" data-rev="${r.rev}" ${p.locked ? 'disabled' : ''}>Load into editor</button>`}</td></tr>`).join('')}
      </tbody></table>
      ${renderCompare()}</section>`;

    const open = H.comments.filter((c) => c.status === 'Open');
    const shown = H.comments.filter((c) => H.commentFilter === 'all' || (H.commentFilter === 'open' && c.status === 'Open')
      || (H.commentFilter === 'mine' && c.status === 'Open' && c.assignee === H.me));
    const comments = `<section class="card">
      <div class="card-head"><h2>Review comments <span class="muted small">${open.length} open</span></h2>
        <select data-change="filter">${[['open', 'Open'], ['mine', 'Assigned to me'], ['all', 'All']].map(([v, l]) => `<option value="${v}" ${v === H.commentFilter ? 'selected' : ''}>${l}</option>`).join('')}</select></div>
      ${shown.length ? `<ol class="comments">${shown.map(commentItem).join('')}</ol>` : '<p class="muted small">Nothing here. Add comments on the 2D plan with the Comment tool.</p>'}
    </section>`;

    const activity = `<section class="card">
      <h2>Activity</h2>
      <ul class="activity">${H.activity.slice(0, 30).map((a) => `<li><span class="muted small">${when(a.at)}</span>
        <b>${esc(a.actor)}</b> ${esc(a.action)}${a.detail ? ` — <span class="muted">${esc(a.detail)}</span>` : ''}</li>`).join('')}</ul>
    </section>`;

    return head + info + team + revs + comments + activity;
  }

  function commentItem(c) {
    const n = H.comments.indexOf(c) + 1;
    return `<li class="${c.status === 'Resolved' ? 'done' : ''} ${H.selectedComment === c.id ? 'sel' : ''}" data-comment="${c.id}">
      <div><span class="pin-no">${n}</span><b>${esc(c.author)}</b>${c.assignee ? ` → ${esc(c.assignee)}` : ''}
        <span class="muted small">· Rev ${c.rev}${c.floor ? ` · floor ${c.floor}` : ''} · ${when(c.created_at)}</span></div>
      <p>${esc(c.text)}</p>
      <div class="row">${c.status === 'Open'
        ? `<button class="btn small" data-action="resolve" data-id="${c.id}">Resolve</button>`
        : `<span class="muted small">Resolved by ${esc(c.resolved_by)}</span><button class="btn small" data-action="reopen" data-id="${c.id}">Reopen</button>`}
        ${c.x != null ? `<button class="btn small ghost" data-action="showPin" data-id="${c.id}">Show on plan</button>` : ''}</div></li>`;
  }

  function renderCompare() {
    const c = H.compare;
    if (!c) return '';
    const sign = (v) => (v > 0 ? '+' : v < 0 ? '−' : '') + inr0.format(Math.abs(v));
    const money = (v) => (v > 0 ? '+' : v < 0 ? '−' : '') + '₹' + inr0.format(Math.abs(v));
    const ch = c.changes;
    const bits = [
      ch.blocks.added || ch.blocks.removed || ch.blocks.changed ? `Blocks: ${ch.blocks.added} added, ${ch.blocks.removed} removed, ${ch.blocks.changed} changed type` : '',
      ch.rooms.added.length ? `Rooms added: ${ch.rooms.added.map(esc).join(', ')}` : '',
      ch.rooms.removed.length ? `Rooms removed: ${ch.rooms.removed.map(esc).join(', ')}` : '',
      ch.rooms.renamed.length ? `Renamed: ${ch.rooms.renamed.map(esc).join(', ')}` : '',
      ...ch.settings.map(esc),
    ].filter(Boolean);
    return `<div class="compare">
      <h3>Rev ${c.a} → Rev ${c.b}: <span class="${c.totals.diff > 0 ? 'up' : 'down'}">${c.totals.diff === 0 ? 'no cost change' : money(c.totals.diff)}</span>
        <span class="muted small">(₹${inr0.format(c.totals.a)} → ₹${inr0.format(c.totals.b)})</span></h3>
      ${bits.length ? `<ul>${bits.map((b) => `<li>${b}</li>`).join('')}</ul>` : '<p class="muted small">No design changes.</p>'}
      <div class="two-col">
        <table class="grid"><thead><tr><th>Cost head</th><th class="num">Rev ${c.a}</th><th class="num">Rev ${c.b}</th><th class="num">Change</th></tr></thead><tbody>
        ${c.sections.map((x) => `<tr><td>${esc(x.name)}</td><td class="num">${inr0.format(x.a)}</td><td class="num">${inr0.format(x.b)}</td>
          <td class="num ${x.diff > 0 ? 'up' : x.diff < 0 ? 'down' : ''}">${x.diff ? sign(x.diff) : '—'}</td></tr>`).join('')}</tbody></table>
        <table class="grid"><thead><tr><th>Material</th><th class="num">Rev ${c.a}</th><th class="num">Rev ${c.b}</th><th class="num">Change</th></tr></thead><tbody>
        ${c.materials.map((x) => `<tr><td>${esc(x.name)} <span class="muted small">${esc(x.unit)}</span></td><td class="num">${qty.format(x.a)}</td>
          <td class="num">${qty.format(x.b)}</td><td class="num ${x.diff > 0 ? 'up' : x.diff < 0 ? 'down' : ''}">${x.diff ? (x.diff > 0 ? '+' : '') + qty.format(x.diff) : '—'}</td></tr>`).join('')}</tbody></table>
      </div></div>`;
  }

  function renderSchedule(est) {
    const sc = schedule(est);
    if (!sc) return '';
    const months = Math.ceil(sc.totalDays / 30.4);
    const grid = Array.from({ length: months }, (_, i) => `<span style="left:${(i * 30.4 / sc.totalDays) * 100}%"></span>`).join('');
    return `<section class="card wide">
      <div class="card-head"><h2>Construction schedule &amp; cash flow</h2>
        <form class="row" data-form="schedule">
          <label class="inline">Start<input type="date" name="start" value="${esc(H.start)}"></label>
          <label class="inline">Pace<select name="pace">${Object.entries(PACE).map(([k, v]) => `<option value="${k}" ${k === H.pace ? 'selected' : ''}>${v.label}</option>`).join('')}</select></label>
        </form></div>
      <p class="muted small">About <b>${Math.round(sc.totalDays / 30.4 * 10) / 10} months</b> (${sc.totalDays} days) — finishing around <b>${day(sc.finish)}</b>.
        Typical durations for an RCC house; monsoon breaks, approvals and material delays are not included.</p>
      <div class="gantt"><div class="gridlines">${grid}</div>
        ${sc.stages.map((x) => `<div class="g-row"><div class="g-label">${esc(x.stage)}<span class="muted small">${day(x.from)} – ${day(x.to)} · ${x.days} d</span></div>
          <div class="g-track"><div class="g-bar" style="left:${x.startDay / sc.totalDays * 100}%;width:${x.days / sc.totalDays * 100}%">₹${inr0.format(x.amount)}</div></div></div>`).join('')}
      </div>
      <table class="grid cash"><thead><tr><th>Month</th><th class="num">Cash needed</th><th class="num">Cumulative</th></tr></thead><tbody>
        ${sc.cash.map((c) => `<tr><td>${esc(c.month)}</td><td class="num">₹${inr0.format(c.amount)}</td><td class="num">₹${inr0.format(c.cumulative)}</td></tr>`).join('')}
      </tbody></table></section>`;
  }

  // ── events (delegated) ──
  el?.addEventListener('click', (e) => {
    const b = e.target.closest('[data-action]');
    if (!b) {
      const li = e.target.closest('[data-comment]');
      if (li) { H.selectedComment = +li.dataset.comment; render(); app.redrawPlan(); }
      return;
    }
    const id = b.dataset.id;
    const actions = {
      open: () => run(async () => {
        if (H.dirty && H.project && !confirm('You have unsaved changes in the current project. Open another project anyway?')) return;
        await openProject(id);
      }),
      showList: () => run(async () => { H.showList = true; await refreshProjects(); }),
      hideList: () => { H.showList = false; render(); },
      status: () => {
        if (!needMe()) return;
        const to = b.dataset.status;
        if (H.dirty && to !== 'Draft') { alert('Save your changes as a revision before changing the status.'); return; }
        const openCount = H.comments.filter((c) => c.status === 'Open').length;
        if ((to === 'Approved' || to === 'Issued for construction') && openCount
          && !confirm(`${openCount} review comment${openCount > 1 ? 's are' : ' is'} still open. ${to === 'Approved' ? 'Approve' : 'Issue'} anyway?`)) return;
        run(async () => {
          const note = to === 'Draft' ? 'Reopened for changes' : '';
          H.project = { ...(await api(`/api/projects/${H.project.id}/status`, { method: 'POST', body: { author: H.me, status: to, note } })) };
          delete H.project.revision;
          await refreshDetails();
        });
      },
      removeMember: () => needMe() && confirm('Remove this person from the team?') && run(async () => {
        H.project.members = (await api(`/api/projects/${H.project.id}/members/${id}?author=${encodeURIComponent(H.me)}`, { method: 'DELETE' })).members;
        await refreshDetails();
      }),
      restore: () => {
        const rev = +b.dataset.rev;
        if (H.dirty && !confirm('Discard your unsaved changes and load this revision?')) return;
        run(async () => {
          const p = await api(`/api/projects/${H.project.id}?rev=${rev}`);
          app.apply(p.revision.data);
          H.dirty = true;               // saving creates a new revision on top
          alert(`Rev ${rev} is loaded into the editor. Use “Save revision” to make it the latest (Rev ${H.project.latest_rev + 1}).`);
          remember();
        });
      },
      resolve: () => needMe() && run(async () => {
        H.comments = (await api(`/api/projects/${H.project.id}/comments/${id}`, { method: 'PATCH', body: { author: H.me, status: 'Resolved' } })).comments;
        await refreshDetails();
      }),
      reopen: () => needMe() && run(async () => {
        H.comments = (await api(`/api/projects/${H.project.id}/comments/${id}`, { method: 'PATCH', body: { author: H.me, status: 'Open' } })).comments;
        await refreshDetails();
      }),
      showPin: () => {
        H.selectedComment = +id;
        const c = H.comments.find((x) => x.id === +id);
        app.showPlan();
        if (c) app.setFloor(c.floor || 0);
        app.redrawPlan();
      },
    };
    actions[b.dataset.action]?.();
  });

  el?.addEventListener('submit', (e) => {
    const f = e.target.closest('[data-form]');
    if (!f) return;
    e.preventDefault();
    const kind = f.dataset.form;
    if (kind === 'create') run(() => createProject(f));
    if (kind === 'info' && needMe()) run(async () => {
      const info = Object.fromEntries(H.meta.info_fields.map((k) => [k, f.elements[k].value]));
      const p = await api(`/api/projects/${H.project.id}`, { method: 'PATCH', body: { author: H.me, name: f.elements.name.value, info } });
      delete p.revision; H.project = p;
      await refreshDetails();
    });
    if (kind === 'member' && needMe()) run(async () => {
      H.project.members = (await api(`/api/projects/${H.project.id}/members`, {
        method: 'POST', body: { author: H.me, name: f.elements.name.value, role: f.elements.role.value },
      })).members;
      await refreshDetails();
    });
    if (kind === 'compare') run(async () => {
      H.compare = await api(`/api/projects/${H.project.id}/compare?a=${f.elements.a.value}&b=${f.elements.b.value}`);
    });
  });

  el?.addEventListener('change', (e) => {
    const t = e.target;
    if (t.dataset.change === 'me') { H.me = t.value; remember(); syncChrome(); render(); }
    if (t.dataset.change === 'filter') { H.commentFilter = t.value; render(); }
    if (t.closest('[data-form="schedule"]')) {
      if (t.name === 'start' && t.value) H.start = t.value;
      if (t.name === 'pace') H.pace = t.value;
      remember(); render();
    }
  });

  // Sensible default for the compare pickers: previous vs latest.
  const observer = new MutationObserver(() => {
    const f = el.querySelector('[data-form="compare"]');
    if (f && !f.dataset.init && H.revisions.length > 1) {
      f.dataset.init = '1';
      f.elements.a.value = String(H.compare?.a ?? H.revisions[1].rev);
      f.elements.b.value = String(H.compare?.b ?? H.revisions[0].rev);
    }
  });
  if (el) observer.observe(el, { childList: true });

  // ── public hooks used by app.js ──
  const hub = {
    async boot({ restored = true } = {}) {
      const saved = recall();
      H.me = saved.me || ''; H.start = saved.start || H.start; H.pace = PACE[saved.pace] ? saved.pace : 'normal';
      try {
        await loadMeta();
        await refreshProjects();
        if (saved.pid && H.projects.some((p) => p.id === saved.pid)) {
          // Keep the local autosave (it may hold unsaved edits) but reconnect to the project.
          if (!restored) {
            // The browser copy could not be read: load the project from the server instead.
            await openProject(saved.pid);
          } else {
            await openProject(saved.pid, { keepLocal: true });
            H.baseRev = saved.baseRev || H.project.latest_rev;
            H.dirty = !!saved.dirty;
            if (H.baseRev < H.project.latest_rev && !H.dirty) await openProject(saved.pid);
            remember();
          }
        }
      } catch (e) { H.error = `Team workspace unavailable: ${e.message}`; }
      syncChrome(); render();
    },
    render,
    saveRevision,
    openList: () => run(async () => { H.showList = true; await refreshProjects(); }),
    markDirty() { if (H.project && !H.dirty) { H.dirty = true; remember(); syncChrome(); } },
    hasProject: () => !!H.project,
    isLocked: locked,
    // comments on the plan
    pins: () => H.comments.map((c, i) => ({ ...c, n: i + 1, selected: c.id === H.selectedComment })).filter((c) => c.x != null),
    pendingPin: () => H.pendingPin,
    async planClick(x, z) {
      if (!H.project) { alert('Comments are shared with your team, so they need a team project. Create one in the Team tab first.'); return; }
      if (!needMe()) return;
      const hit = H.comments.find((c) => c.x != null && (c.floor || 0) === app.getFloor() && Math.abs(c.x - x) <= 1 && Math.abs(c.z - z) <= 1);
      if (hit) { H.selectedComment = hit.id; app.redrawPlan(); renderCommentForm(); return; }
      H.pendingPin = [x, z]; H.selectedComment = null;
      app.redrawPlan(); renderCommentForm();
    },
    renderCommentPanel: renderCommentForm,
    info() {
      const p = H.project;
      return p ? { ...p.info, name: p.name, rev: H.baseRev, status: p.status, dirty: H.dirty } : null;
    },
    schedule: (est) => schedule(est),
  };

  // Left-panel comment box shown with the Comment tool.
  function renderCommentForm() {
    const box = document.getElementById('commentPanel');
    if (!box) return;
    if (!H.project) { box.innerHTML = '<p class="note">Comments need a team project. Create one in the Team tab.</p>'; return; }
    const sel = H.comments.find((c) => c.id === H.selectedComment);
    const open = H.comments.filter((c) => c.status === 'Open');
    let html = '';
    if (H.pendingPin) {
      html += `<form id="commentForm" class="comment-form"><label>New comment at ${(H.pendingPin[0] * 0.3).toFixed(1)} m, ${(H.pendingPin[1] * 0.3).toFixed(1)} m
        <textarea name="text" rows="3" maxlength="2000" required placeholder="e.g. Check beam depth over this opening"></textarea></label>
        <label>Assign to<select name="assignee"><option value="">Nobody</option>${memberNames().map((n) => `<option>${esc(n)}</option>`).join('')}</select></label>
        <div class="row"><button class="btn small primary">Post</button><button type="button" class="btn small" id="commentCancel">Cancel</button></div></form>`;
    } else if (sel) {
      html += `<ol class="comments">${commentItem(sel)}</ol>`;
    } else {
      html += '<p class="note">Click on the plan to pin a comment. Click a pin to read it.</p>';
    }
    html += `<p class="note">${open.length} open comment${open.length === 1 ? '' : 's'} · full list in the Team tab.</p>`;
    box.innerHTML = html;
    box.querySelector('#commentCancel')?.addEventListener('click', () => { H.pendingPin = null; renderCommentForm(); app.redrawPlan(); });
    box.querySelector('#commentForm')?.addEventListener('submit', (e) => {
      e.preventDefault();
      const f = e.target;
      run(async () => {
        const c = await api(`/api/projects/${H.project.id}/comments`, {
          method: 'POST', body: { author: H.me, text: f.elements.text.value, assignee: f.elements.assignee.value,
            rev: H.baseRev, x: H.pendingPin[0], z: H.pendingPin[1], floor: app.getFloor() },
        });
        H.pendingPin = null; H.selectedComment = c.id;
        await refreshDetails();
        renderCommentForm();
      });
    });
    box.querySelector('#commentForm textarea')?.focus();
    box.querySelectorAll('[data-action]').forEach((b) => b.addEventListener('click', () => {
      const status = b.dataset.action === 'resolve' ? 'Resolved' : b.dataset.action === 'reopen' ? 'Open' : null;
      if (!status || !needMe()) return;
      run(async () => {
        H.comments = (await api(`/api/projects/${H.project.id}/comments/${b.dataset.id}`, { method: 'PATCH', body: { author: H.me, status } })).comments;
        await refreshDetails();
        renderCommentForm();
      });
    }));
  }

  return hub;
}
