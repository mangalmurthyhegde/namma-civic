// Namma Civic — staff portal (queue, detail, audit, admin). All authorisation server-side.
(function () {
  const gate = document.getElementById('staff-gate');
  const appEl = document.getElementById('staff-app');
  let staffUsers = [];
  function fmt(iso) { return iso ? new Date(iso).toLocaleDateString('en-IN', { day: '2-digit', month: 'short', year: 'numeric' }) + ' ' + new Date(iso).toLocaleTimeString('en-IN', { hour: '2-digit', minute: '2-digit', hour12: true }) : '—'; }
  async function api(path, opts) { const r = await fetch(path, opts); const d = await r.json().catch(() => ({})); if (!r.ok) throw new Error(d.error || window.ncT('staff.msg.requestFailed')); return d; }
  async function loadQueue(pageNum = 1) {
    const q = new URLSearchParams({
      search: document.getElementById('q-search').value,
      category: document.getElementById('q-cat').value,
      status: document.getElementById('q-status').value,
      sort: document.getElementById('q-sort').value, page: pageNum, perPage: 20
    });
    const d = await api('/api/staff/reports?' + q.toString());
    const list = document.getElementById('queue-list');
    if (!d.total) { list.innerHTML = `<div class="empty-state" role="status"><h2>${window.ncT('staff.detail.emptyTitle')}</h2><p>${window.ncT('staff.detail.emptyText')}</p></div>`; document.getElementById('queue-pager').innerHTML = ''; return; }
    list.innerHTML = `<div class="table-wrap"><table class="data"><thead><tr><th>${window.ncT('staff.detail.reference')}</th><th>${window.ncT('staff.detail.title')}</th><th>${window.ncT('staff.detail.category')}</th><th>${window.ncT('staff.detail.status')}</th><th>${window.ncT('staff.detail.reporter')}</th><th>${window.ncT('staff.detail.submitted')}</th><th></th></tr></thead><tbody>
    ${d.reports.map(r => `<tr><td>${window.escapeHtml(r.ref)}</td><td>${window.escapeHtml(r.title)}${r.escalated ? ' ⚑' : ''}${r.flaggedAbuse ? ' ⚠' : ''}</td><td>${window.escapeHtml(r.categoryLabel)}</td><td><span class="badge badge-${r.status}">${window.ncT('status.' + r.status)}</span></td><td>${window.escapeHtml(r.reporterName)}</td><td>${fmt(r.createdAt)}</td><td><button class="btn btn-secondary btn-sm" data-open="${r.id}" type="button">${window.ncT('staff.detail.open')}</button></td></tr>`).join('')}</tbody></table></div>`;
    const pages = Math.ceil(d.total / d.perPage);
    document.getElementById('queue-pager').innerHTML = `<p class="muted">${window.ncT('staff.detail.page')} ${d.page} ${window.ncT('staff.detail.of')} ${pages}, ${d.total} ${window.ncT('staff.detail.reports')}</p>` +
      (pages > 1 ? `<button class="btn btn-secondary btn-sm" id="pg-prev" type="button" ${d.page <= 1 ? 'disabled' : ''}>${window.ncT('staff.detail.previous')}</button> <button class="btn btn-secondary btn-sm" id="pg-next" type="button" ${d.page >= pages ? 'disabled' : ''}>${window.ncT('staff.detail.next')}</button>` : '');
    const prev = document.getElementById('pg-prev'); if (prev) prev.addEventListener('click', () => loadQueue(d.page - 1));
    const next = document.getElementById('pg-next'); if (next) next.addEventListener('click', () => loadQueue(d.page + 1));
    list.querySelectorAll('[data-open]').forEach(b => b.addEventListener('click', () => openDetail(b.dataset.open)));
  }
  async function openDetail(id) {
    const r = await api('/api/staff/reports/' + id);
    const detail = document.getElementById('report-detail');
    detail.innerHTML = `<div class="plain-block"><h2>${window.escapeHtml(r.title)}</h2>
    <p><span class="badge badge-${r.status}">${window.ncT('status.' + r.status)}</span> <span class="meta">${window.escapeHtml(r.ref)}, ${window.escapeHtml(r.categoryLabel)}, ${fmt(r.createdAt)}</span></p>
    <p>${window.escapeHtml(r.description)}</p>
    <p class="meta">${window.ncT('staff.detail.address')} ${window.escapeHtml(r.address || '—')}, ${window.ncT('staff.detail.reporterLabel')} ${window.escapeHtml(r.reporterName)} (${window.escapeHtml(r.reporterEmail)}), ${window.ncT('staff.detail.contactPref')} ${window.escapeHtml(r.contactPreference || 'email')}, ${window.ncT('staff.detail.publicMap')} ${r.consentMap ? (r.mapApproved ? window.ncT('staff.detail.mapApproved') : window.ncT('staff.detail.mapPending')) : window.ncT('staff.detail.mapNotConsented')}${r.duplicateOf ? `, ${window.ncT('staff.detail.duplicateOf')} ${window.escapeHtml(r.duplicateOf)}` : ''}</p>
    ${r.hasPhoto ? `<p class="muted">${window.ncT('staff.detail.photoAttached')}</p>` : ''}
    <h3>${window.ncT('staff.detail.statusTimeline')}</h3><ol class="timeline">${(r.timeline || []).map(t => `<li><strong>${window.ncT('status.' + t.status)}</strong> — ${fmt(t.at)}<br><span class="muted">${window.escapeHtml(t.note || '')}, ${window.ncT('staff.detail.source')} ${window.escapeHtml(t.source || window.ncT('staff.detail.platformTeam'))}</span></li>`).join('')}</ol>
    <h3>${window.ncT('staff.detail.updateStatus')}</h3><form id="status-form"><div class="detail-grid">
    <div class="field"><label for="s-status">${window.ncT('staff.detail.status')}</label><select id="s-status">${['submitted', 'under_review', 'assigned', 'in_progress', 'resolved', 'rejected', 'duplicate', 'more_info', 'closed'].map(v => `<option value="${v}" ${v === r.status ? 'selected' : ''}>${window.ncT('status.' + v)}</option>`).join('')}</select></div>
    <div class="field"><label for="s-reason">${window.ncT('staff.detail.reason')}</label><input id="s-reason" type="text" value="${window.escapeHtml(r.statusReason || '')}"></div>
    <div class="field"><label for="s-note">${window.ncT('staff.detail.updateNote')}</label><input id="s-note" type="text"></div>
    <div class="field"><label for="s-assign">${window.ncT('staff.detail.assignTo')}</label><select id="s-assign"><option value="">${window.ncT('staff.detail.unassigned')}</option>${staffUsers.map(u => `<option value="${u.id}" ${u.id === r.assignedTo ? 'selected' : ''}>${window.escapeHtml(u.name)} (${window.escapeHtml(u.role || '')})</option>`).join('')}</select></div>
    <div class="field"><label for="s-summary">${window.ncT('staff.detail.publicSummary')}</label><input id="s-summary" type="text" value="${window.escapeHtml(r.publicSummary || '')}" maxlength="300"></div></div>
    <p class="form-error" id="s-error" role="alert" hidden></p><button class="btn btn-primary" type="submit">${window.ncT('staff.detail.saveUpdate')}</button></form>
    <h3>${window.ncT('staff.detail.internalNotes')}</h3>
    <ul>${(r.internalNotes || []).map(n => `<li><strong>${window.escapeHtml(n.authorName)}</strong>, ${fmt(n.at)}<br>${window.escapeHtml(n.note)}</li>`).join('') || `<li>${window.ncT('staff.detail.noNotes')}</li>`}</ul>
    <form id="note-form"><div class="field"><label for="n-note">${window.ncT('staff.detail.addNote')}</label><textarea id="n-note" rows="2" required></textarea></div><button class="btn btn-secondary" type="submit">${window.ncT('staff.detail.addNoteBtn')}</button></form>
    <h3>${window.ncT('staff.detail.otherActions')}</h3>
    <div class="filters">
    <button class="btn btn-secondary" id="a-map-approve" type="button">${window.ncT('staff.detail.approveMap')}</button>
    <button class="btn btn-secondary" id="a-map-reject" type="button">${window.ncT('staff.detail.rejectMap')}</button>
    <button class="btn btn-secondary" id="a-escalate" type="button">${window.ncT('staff.detail.escalate')}</button>
    <button class="btn btn-secondary" id="a-abuse" type="button">${r.flaggedAbuse ? window.ncT('staff.detail.clearFlag') : window.ncT('staff.detail.flagAbuse')}</button>
    </div>
    <form id="info-form"><div class="field"><label for="i-q">${window.ncT('staff.detail.requestInfo')}</label><input id="i-q" type="text" required></div><button class="btn btn-secondary" type="submit">${window.ncT('staff.detail.sendRequest')}</button></form>
    <form id="dup-form"><div class="field"><label for="d-ref">${window.ncT('staff.detail.markDup')}</label><input id="d-ref" type="text" placeholder="NC-2026-XXXXXX"></div><button class="btn btn-secondary" type="submit">${window.ncT('staff.detail.markDupBtn')}</button></form>
    <p id="detail-msg" aria-live="polite"></p></div>`;
    const msg = t => { document.getElementById('detail-msg').textContent = t; window.ncAnnounce(t); };
    document.getElementById('status-form').addEventListener('submit', async e => {
      e.preventDefault();
      try {
        await api('/api/staff/reports/' + id, { method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ status: document.getElementById('s-status').value, reason: document.getElementById('s-reason').value, note: document.getElementById('s-note').value, assignedTo: document.getElementById('s-assign').value || null, publicSummary: document.getElementById('s-summary').value }) });
        msg(window.ncT('staff.msg.updateSaved')); loadQueue(); openDetail(id);
      } catch (err) { const el = document.getElementById('s-error'); el.textContent = err.message; el.hidden = false; }
    });
    document.getElementById('note-form').addEventListener('submit', async e => { e.preventDefault(); await api('/api/staff/reports/' + id + '/notes', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ note: document.getElementById('n-note').value }) }); msg(window.ncT('staff.msg.noteAdded')); openDetail(id); });
    document.getElementById('a-map-approve').addEventListener('click', async () => { try { await api('/api/staff/reports/' + id + '/map-visibility', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ approved: true }) }); msg(window.ncT('staff.msg.mapApproved')); openDetail(id); } catch (err) { msg(err.message); } });
    document.getElementById('a-map-reject').addEventListener('click', async () => { await api('/api/staff/reports/' + id + '/map-visibility', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ approved: false }) }); msg(window.ncT('staff.msg.mapRejected')); openDetail(id); });
    document.getElementById('a-escalate').addEventListener('click', async () => { await api('/api/staff/reports/' + id + '/escalate', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({}) }); msg(window.ncT('staff.msg.escalated')); openDetail(id); });
    document.getElementById('a-abuse').addEventListener('click', async () => { await api('/api/staff/reports/' + id + '/abuse', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ flagged: !r.flaggedAbuse }) }); msg(window.ncT('staff.msg.abuseUpdated')); openDetail(id); });
    document.getElementById('info-form').addEventListener('submit', async e => { e.preventDefault(); await api('/api/staff/reports/' + id + '/info-request', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ question: document.getElementById('i-q').value }) }); msg(window.ncT('staff.msg.infoSent')); openDetail(id); });
    document.getElementById('dup-form').addEventListener('submit', async e => { e.preventDefault(); try { await api('/api/staff/reports/' + id + '/duplicate', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ duplicateOf: document.getElementById('d-ref').value }) }); msg(window.ncT('staff.msg.markedDup')); openDetail(id); } catch (err) { msg(err.message); } });
    detail.scrollIntoView({ behavior: 'smooth' });
  }
  async function loadAudit() {
    const rows = await api('/api/staff/audit');
    document.getElementById('audit-list').innerHTML = rows.length ? `<div class="table-wrap"><table class="data"><thead><tr><th>${window.ncT('staff.msg.auditWhen')}</th><th>${window.ncT('staff.msg.auditActor')}</th><th>${window.ncT('staff.msg.auditAction')}</th><th>${window.ncT('staff.msg.auditReport')}</th><th>${window.ncT('staff.msg.auditDetail')}</th></tr></thead><tbody>${rows.map(a => `<tr><td>${fmt(a.at)}</td><td>${window.escapeHtml(a.actorRole)}</td><td>${window.escapeHtml(a.action)}</td><td>${window.escapeHtml(a.reportId || '—')}</td><td>${window.escapeHtml(a.detail || '')}</td></tr>`).join('')}</tbody></table></div>` : `<p class="muted">${window.ncT('staff.msg.noStaffActions')}</p>`;
  }
  async function loadAdmin() {
    try { staffUsers = await api('/api/staff/users'); } catch { staffUsers = []; }
    document.getElementById('staff-users').innerHTML = staffUsers.length ? `<ul>${staffUsers.map(u => `<li>${window.escapeHtml(u.name)} — ${window.escapeHtml(u.email)} — ${window.escapeHtml(u.role || 'citizen')}</li>`).join('')}</ul>` : `<p class="muted">${window.ncT('staff.msg.noStaffUsers')}</p>`;
    try { const dels = await api('/api/staff/deletion-requests'); document.getElementById('deletion-list').innerHTML = dels.length ? `<ul>${dels.map(d => `<li>${window.escapeHtml(d.email)} — ${fmt(d.at)} — ${window.escapeHtml(d.status)}</li>`).join('')}</ul>` : `<p class="muted">${window.ncT('staff.msg.noDeletions')}</p>`; } catch { document.getElementById('deletion-list').innerHTML = `<p class="muted">${window.ncT('staff.msg.deletionsSuperOnly')}</p>`; }
    try { const b = await api('/api/staff/backend'); document.getElementById('backend-status').textContent = window.ncT('staff.msg.backend') + b.backend; } catch { /* ignore */ }
  }
  async function init() {
    const user = await window.ncMe();
    if (!user || !user.role) { gate.innerHTML = `<div class="plain-block"><p>${window.ncT('staff.msg.gateStaff')} ${!user ? window.ncT('staff.msg.signin') : window.ncT('staff.msg.noRole')}</p><p><a class="btn btn-primary" href="/auth">${window.ncT('auth.signIn')}</a></p></div>`; return; }
    gate.hidden = true; appEl.hidden = false;
    const cfg = await (await fetch('/api/public/config')).json();
    document.getElementById('q-cat').innerHTML = `<option value="">${window.ncT('map.allCategories')}</option>` + cfg.categories.map(c => `<option value="${c.id}">${window.escapeHtml(c.label)}</option>`).join('');
    document.getElementById('q-status').innerHTML = `<option value="">${window.ncT('map.allStatuses')}</option>` + ['submitted', 'under_review', 'assigned', 'in_progress', 'resolved', 'rejected', 'duplicate', 'more_info', 'closed'].map(v => `<option value="${v}">${window.ncT('status.' + v)}</option>`).join('');
    document.getElementById('q-apply').addEventListener('click', () => loadQueue(1));
    document.getElementById('q-export').addEventListener('click', () => { window.open('/api/staff/export.csv', '_blank'); });
    document.querySelectorAll('.staff-tabs [role=tab]').forEach(tab => tab.addEventListener('click', () => {
      document.querySelectorAll('.staff-tabs [role=tab]').forEach(t => t.setAttribute('aria-selected', String(t === tab)));
      ['queue', 'analytics', 'audit', 'admin'].forEach(name => { document.getElementById('tab-' + name).hidden = name !== tab.dataset.tab; });
      if (tab.dataset.tab === 'audit') loadAudit();
      if (tab.dataset.tab === 'admin') loadAdmin();
      if (tab.dataset.tab === 'analytics') { document.getElementById('staff-analytics').innerHTML = `<p><a href="/analytics">${window.ncT('staff.msg.openAnalytics')}</a>${window.ncT('staff.msg.analyticsSame')}</p>`; }
    }));
    document.getElementById('invite-form').addEventListener('submit', async e => {
      e.preventDefault();
      const err = document.getElementById('inv-error');
      try {
        const d = await api('/api/staff/invite', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ email: document.getElementById('inv-email').value.trim(), role: document.getElementById('inv-role').value }) });
        err.hidden = true;
        document.getElementById('invite-result').innerHTML = `<div class="plain-block"><p>${window.ncT('staff.msg.inviteCreated')} <strong>${window.escapeHtml(d.invite.email)}</strong> ${window.ncT('staff.msg.inviteAs')} ${window.escapeHtml(d.invite.role)}.</p><p>${window.ncT('staff.msg.inviteCode')} <strong>${window.escapeHtml(d.invite.code)}</strong></p><p class="muted">${window.escapeHtml(d.invite.note)}</p></div>`;
      } catch (ex) { err.textContent = ex.message; err.hidden = false; }
    });
    await loadQueue(1);
  }
  init();
})();
