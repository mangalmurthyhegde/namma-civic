// Namma Civic — shareable public issue detail page (/issue/:ref).
(function () {
  const el = document.getElementById('public-issue-content');
  if (!el) return;
  const ref = el.dataset.ref;
  function fmt(iso) {
    return iso ? new Date(iso).toLocaleDateString('en-IN', { day: '2-digit', month: 'short', year: 'numeric' }) + ' ' + new Date(iso).toLocaleTimeString('en-IN', { hour: '2-digit', minute: '2-digit', hour12: true }) : '—';
  }

  async function load() {
    const r = await fetch('/api/public/reports/' + encodeURIComponent(ref));
    if (!r.ok) {
      el.innerHTML = `<div class="plain-block"><h1>${window.ncT('issue.msg.notFoundTitle')}</h1><p>${window.ncT('issue.msg.notFoundText')}</p><p><a class="btn btn-primary" href="/map">${window.ncT('issue.msg.browseMap')}</a></p></div>`;
      return;
    }
    const d = await r.json();
    el.innerHTML = `<div class="plain-block">
      <p class="meta">${window.escapeHtml(d.ref)}, ${fmt(d.createdAt)}</p>
      <h1>${window.escapeHtml(d.categoryLabel)}</h1>
      <p><span class="badge badge-${d.status}">${window.ncT('status.' + d.status)}</span> <span class="meta">${window.ncT('issue.msg.generalised')} ${d.approxMetres} ${window.ncT('issue.msg.mAround')} ${d.lat.toFixed(4)}, ${d.lng.toFixed(4)})</span></p>
      ${d.summary ? `<p>${window.escapeHtml(d.summary)}</p>` : ''}
      <div class="cta-inline">
        <button type="button" class="btn btn-primary btn-sm" id="issue-support-btn" aria-pressed="${d.supportedByMe ? 'true' : 'false'}">${d.supportedByMe ? window.ncT('issue.msg.supported') : window.ncT('issue.msg.support')} (${d.supportersCount || 0})</button>
        <button type="button" class="btn btn-secondary btn-sm" id="issue-share-btn">${window.ncT('issue.msg.copyLink')}</button>
      </div>
      <p id="issue-msg" class="hint" aria-live="polite"></p>
      <h2>${window.ncT('issue.msg.statusTimeline')}</h2>
      <ol class="timeline">${(d.timeline || []).map(t => `<li><strong>${window.ncT('status.' + t.status)}</strong> — ${fmt(t.at)}<br><span class="muted">${window.escapeHtml(t.note || '')}, ${window.ncT('issue.msg.source')} ${window.escapeHtml(t.source || window.ncT('issue.msg.platformTeam'))}</span></li>`).join('')}</ol>
    </div>`;

    document.getElementById('issue-share-btn')?.addEventListener('click', async () => {
      try {
        await navigator.clipboard.writeText(location.href);
        document.getElementById('issue-msg').textContent = window.ncT('issue.msg.linkCopied');
      } catch {
        document.getElementById('issue-msg').textContent = window.ncT('issue.msg.linkCopyFailed');
      }
    });

    const supBtn = document.getElementById('issue-support-btn');
    supBtn?.addEventListener('click', async () => {
      supBtn.disabled = true;
      try {
        const resp = await fetch('/api/reports/' + encodeURIComponent(ref) + '/support', { method: 'POST' });
        if (resp.status === 401) {
          if (window.ncNavigate) window.ncNavigate('/auth', true);
          else location.href = '/auth';
          return;
        }
        if (resp.ok) {
          const resData = await resp.json();
          supBtn.setAttribute('aria-pressed', String(resData.supportedByMe));
          supBtn.textContent = `${resData.supportedByMe ? window.ncT('issue.msg.supported') : window.ncT('issue.msg.support')} (${resData.supportersCount})`;
          document.getElementById('issue-msg').textContent = resData.supportedByMe ? window.ncT('issue.msg.thanks') : window.ncT('issue.msg.supportRemoved');
        }
      } finally { supBtn.disabled = false; }
    });
  }
  window.__ncRelocalise = () => load();
  load();
})();
