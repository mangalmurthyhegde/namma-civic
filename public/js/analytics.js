// Namma Civic — analytics from real records only.
(function () {
  const el = document.getElementById('analytics-content');
  async function load() {
    const from = document.getElementById('an-from').value, to = document.getElementById('an-to').value;
    const q = new URLSearchParams(); if (from) q.set('from', from); if (to) q.set('to', to);
    const d = await (await fetch('/api/analytics?' + q.toString())).json();
    if (!d.recordCount) {
      el.innerHTML = `<div class="empty-state" role="status"><div class="empty-icon" aria-hidden="true">📊</div><h2>${window.ncT('analytics.msg.emptyTitle')}</h2><p>${window.ncT('analytics.msg.emptyText')}</p></div>`;
      return;
    }
    const bar = (label, n, max) => `<div class="field"><span>${window.escapeHtml(label)}</span> <strong>${n}</strong><div style="background:rgba(255,255,255,.12);height:10px;border-radius:5px"><div style="background:#fff;height:10px;border-radius:5px;width:${max ? Math.round((n / max) * 100) : 0}%"></div></div></div>`;
    const maxCat = Math.max(0, ...Object.values(d.byCategory));
    const maxMon = Math.max(0, ...Object.values(d.trendByMonth));
    el.innerHTML = `<p class="muted">${window.ncT('analytics.msg.records')} <strong>${d.recordCount}</strong>${d.from ? `, ${window.ncT('analytics.msg.from')} ${window.escapeHtml(d.from)}` : ''}${d.to ? `, ${window.ncT('analytics.msg.to')} ${window.escapeHtml(d.to)}` : ''}</p>
    <h2>${window.ncT('analytics.msg.byCategory')}</h2>${Object.entries(d.byCategory).map(([k, v]) => bar(k, v, maxCat)).join('') || `<p>${window.ncT('analytics.msg.noData')}</p>`}
    <h2>${window.ncT('analytics.msg.byStatus')}</h2>${Object.entries(d.byStatus).map(([k, v]) => bar(window.ncT('status.' + k) || k, v, Math.max(0, ...Object.values(d.byStatus)))).join('')}
    <h2>${window.ncT('analytics.msg.trend')}</h2>${Object.entries(d.trendByMonth).sort().map(([k, v]) => bar(k, v, maxMon)).join('')}
    <h2>${window.ncT('analytics.msg.resolution')}</h2><p>${d.resolution.count ? window.ncT('analytics.msg.avgLine').replace('{d}', d.resolution.averageDays).replace('{n}', d.resolution.count) : window.ncT('analytics.msg.noResolved')}</p>
    ${d.resolution.note ? `<p class="muted">${window.escapeHtml(d.resolution.note)}</p>` : ''}
    <p class="muted">${window.escapeHtml(d.limitations)}</p>`;
  }
  document.getElementById('an-apply').addEventListener('click', load);
  window.__ncRelocalise = () => load();
  load();
})();
