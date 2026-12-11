// Namma Civic — citizen dashboard (own reports only) with search & status filtering.
(function () {
  const el = document.getElementById('dashboard-content');
  if (!el) return;
  function fmt(iso) { return iso ? new Date(iso).toLocaleDateString('en-IN', { day: '2-digit', month: 'short', year: 'numeric' }) : '—'; }

  async function init() {
    const user = await window.ncMe();
    if (!user) {
      el.innerHTML = `<div class="plain-block"><p>${window.ncT('dashboard.msg.signin')}</p></div>`;
      return;
    }
    const r = await fetch('/api/reports/mine');
    const rows = await r.json();
    if (!rows.length) {
      el.innerHTML = `<div class="empty-state" role="status"><div class="empty-icon" aria-hidden="true"><span class="icon-tile"><svg viewBox="0 0 24 24" width="22" height="22" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M9 5H7a2 2 0 0 0-2 2v12a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V7a2 2 0 0 0-2-2h-2"/><rect x="9" y="3" width="6" height="4" rx="1"/></svg></span></div><h2>${window.ncT('dashboard.msg.emptyTitle')}</h2><p>${window.ncT('dashboard.msg.emptyText')}</p><p><a class="btn btn-primary" href="/report">${window.ncT('dashboard.msg.reportIssue')}</a></p></div>`;
      return;
    }

    const activeCount = rows.filter(x => !['resolved', 'closed', 'rejected', 'duplicate'].includes(x.status)).length;
    const resolvedCount = rows.filter(x => x.status === 'resolved').length;

    el.innerHTML = `
      <div class="dash-summary">
        <div class="stat-mini"><span class="meta">${window.ncT('dashboard.msg.total')}</span><strong>${rows.length}</strong></div>
        <div class="stat-mini"><span class="meta">${window.ncT('dashboard.msg.active')}</span><strong>${activeCount}</strong></div>
        <div class="stat-mini"><span class="meta">${window.ncT('dashboard.msg.resolved')}</span><strong>${resolvedCount}</strong></div>
      </div>
      <div class="filters">
        <label>${window.ncT('dashboard.msg.search')} <input type="search" id="dash-search" placeholder="${window.ncT('dashboard.msg.searchPh')}"></label>
        <label>${window.ncT('dashboard.msg.status')} <select id="dash-status"><option value="">${window.ncT('dashboard.msg.allStatuses')}</option>${[...new Set(rows.map(x => x.status))].map(s => `<option value="${s}">${window.ncT('status.' + s)}</option>`).join('')}</select></label>
      </div>
      <ul class="report-list" id="dash-list"></ul>`;

    const listEl = document.getElementById('dash-list');
    const searchEl = document.getElementById('dash-search');
    const statusEl = document.getElementById('dash-status');

    function render() {
      const q = (searchEl?.value || '').trim().toLowerCase();
      const st = statusEl?.value || '';
      const filtered = rows.filter(x =>
        (!st || x.status === st) &&
        (!q || x.ref.toLowerCase().includes(q) || x.title.toLowerCase().includes(q) || x.categoryLabel.toLowerCase().includes(q))
      );
      if (!filtered.length) {
        listEl.innerHTML = `<li class="empty-state">${window.ncT('dashboard.msg.noMatch')}</li>`;
        return;
      }
      listEl.innerHTML = filtered.map(x => `<li>
        <h3><a href="/track?ref=${encodeURIComponent(x.ref)}">${window.escapeHtml(x.title)}</a></h3>
        <p><span class="badge badge-${x.status}">${window.ncT('status.' + x.status)}</span> <span class="meta">${window.escapeHtml(x.ref)}, ${window.escapeHtml(x.categoryLabel)}, ${fmt(x.createdAt)}${x.supportersCount ? `, ${x.supportersCount} ${window.ncT('dashboard.msg.supporters')}` : ''}</span></p>
        <p class="muted">${window.escapeHtml(x.description.slice(0, 140))}${x.description.length > 140 ? '…' : ''}</p>
        <p class="cta-inline"><a class="btn btn-secondary btn-sm" href="/track?ref=${encodeURIComponent(x.ref)}">${window.ncT('dashboard.msg.viewTimeline')}</a>${x.consentMap && x.mapApproved ? ` <a class="btn btn-secondary btn-sm" href="/issue/${encodeURIComponent(x.ref)}">${window.ncT('dashboard.msg.publicLink')}</a>` : ''}</p>
      </li>`).join('');
    }
    searchEl?.addEventListener('input', render);
    statusEl?.addEventListener('change', render);
    render();
  }
  window.__ncRelocalise = () => { el.innerHTML = `<p>${window.ncT('common.loading')}</p>`; init(); };
  init();
})();
