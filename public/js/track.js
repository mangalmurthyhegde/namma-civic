// Namma Civic — track by reference ID (owner or staff only, server-enforced).
(function () {
  const form = document.getElementById('track-form');
  const result = document.getElementById('track-result');
  const input = document.getElementById('t-ref');
  if (!form || !result || !input) return;

  function showError(msg) {
    const el = document.getElementById('track-error');
    if (!el) return;
    el.textContent = msg;
    el.hidden = !msg;
    if (msg) window.ncAnnounce(msg);
  }
  function fmt(iso) {
    return iso ? new Date(iso).toLocaleDateString('en-IN', { day: '2-digit', month: 'short', year: 'numeric' }) + ' ' + new Date(iso).toLocaleTimeString('en-IN', { hour: '2-digit', minute: '2-digit', hour12: true }) : '—';
  }

  function renderProgress(status) {
    const stages = ['submitted', 'under_review', 'assigned', 'in_progress', 'resolved']
      .map(key => ({ key, label: window.ncT('status.' + key) }));
    const order = stages.map(s => s.key);
    const idx = order.indexOf(status);
    if (idx === -1) return '';
    return `<ol class="status-stepper" aria-label="Report progress">${stages.map((s, i) => {
      const cls = i < idx ? 'is-done' : i === idx ? 'is-current' : '';
      return `<li class="${cls}"><span>${s.label}</span></li>`;
    }).join('')}</ol>`;
  }

  async function lookup(ref) {
    showError('');
    if (!ref) { showError(window.ncT('track.msg.enterRef')); return; }
    const r = await fetch('/api/reports/' + encodeURIComponent(ref));
    const d = await r.json();
    if (!r.ok) { showError(d.error || window.ncT('track.msg.notFound')); result.innerHTML = ''; return; }
    result.innerHTML = `<div class="plain-block">
      <h2>${window.escapeHtml(d.title)}</h2>
      <p><span class="badge badge-${d.status}">${window.ncT('status.' + d.status)}</span> <span class="meta">${window.escapeHtml(d.ref)}, ${window.escapeHtml(d.categoryLabel)}, ${fmt(d.createdAt)}</span></p>
      ${renderProgress(d.status)}
      <p>${window.escapeHtml(d.description)}</p>
      <p class="meta">${window.ncT('track.msg.location')} ${window.escapeHtml(d.address || (d.lat != null ? `${Number(d.lat).toFixed(5)}, ${Number(d.lng).toFixed(5)}` : '—'))}</p>
      ${d.statusReason ? `<p><strong>${window.ncT('track.msg.reason')}</strong> ${window.escapeHtml(d.statusReason)}</p>` : ''}
      ${d.hasPhoto ? `<p class="muted">${window.ncT('track.msg.photoAttached')}</p>` : ''}
      ${d.consentMap && d.mapApproved ? `<p class="meta">${window.ncT('track.msg.publiclyVisible')}, ${d.supportersCount || 0} ${window.ncT('track.msg.supporters')}, <a href="/issue/${encodeURIComponent(d.ref)}">${window.ncT('track.msg.openShareable')}</a></p>` : ''}
      <h3>${window.ncT('track.msg.statusTimeline')}</h3>
      <ol class="timeline">${(d.timeline || []).map(t => `<li><strong>${window.ncT('status.' + t.status)}</strong> — ${fmt(t.at)}<br><span class="muted">${window.escapeHtml(t.note || '')}, ${window.ncT('track.msg.source')} ${window.escapeHtml(t.source || window.ncT('track.msg.platformTeam'))}</span></li>`).join('')}</ol>
      ${d.status === 'more_info' ? `<form id="info-form"><div class="field"><label for="info-note">${window.ncT('track.msg.replyLabel')}</label><textarea id="info-note" rows="3" required></textarea></div><button class="btn btn-primary" type="submit">${window.ncT('track.msg.sendReply')}</button></form>` : ''}
    </div>`;
    const infoForm = document.getElementById('info-form');
    if (infoForm) infoForm.addEventListener('submit', async ev => {
      ev.preventDefault();
      const note = document.getElementById('info-note').value.trim();
      const rr = await fetch('/api/reports/' + encodeURIComponent(ref) + '/info-response', {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ note })
      });
      if (rr.ok) { window.ncAnnounce(window.ncT('track.msg.replySent')); lookup(ref); }
      else showError((await rr.json()).error || window.ncT('staff.msg.replyFailed'));
    });
  }

  form.addEventListener('submit', e => {
    e.preventDefault();
    lookup(input.value.trim().toUpperCase());
  });

  const pre = new URLSearchParams(location.search).get('ref');
  if (pre) {
    input.value = pre.trim().toUpperCase();
    lookup(input.value);
  }
  window.__ncRelocalise = () => { if (input.value.trim()) lookup(input.value.trim()); };
})();
