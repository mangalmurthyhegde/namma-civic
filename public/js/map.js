// Namma Civic — public map: consented + staff-approved records only, filters, density overlay, community support.
(function () {
  const listEl = document.getElementById('map-list');
  const filtersEl = document.getElementById('map-filters');
  const mapEl = document.getElementById('public-map');
  const statusEl = document.getElementById('map-tile-status');
  if (!listEl || !mapEl) return;

  const leafletOK = typeof L !== 'undefined' && !!window.NCMapCore;
  let map = null, tileCtrl = null, cfgCache = null, markerLayer = null, heatLayer = null;
  let nearCoords = null, showDensity = false;

  function setStatus(t) { if (statusEl) statusEl.textContent = t; }
  function fmt(iso) { return iso ? new Date(iso).toLocaleDateString('en-IN', { day: '2-digit', month: 'short', year: 'numeric' }) : '—'; }
  async function getConfig() {
    if (!cfgCache) cfgCache = await (await fetch('/api/public/config')).json();
    return cfgCache;
  }

  async function toggleSupport(ref, btn) {
    btn.disabled = true;
    try {
      const r = await fetch('/api/reports/' + encodeURIComponent(ref) + '/support', { method: 'POST' });
      if (r.status === 401) {
        if (window.ncNavigate) window.ncNavigate('/auth', true);
        else location.href = '/auth';
        return;
      }
      if (!r.ok) return;
      const d = await r.json();
      btn.setAttribute('aria-pressed', String(d.supportedByMe));
      btn.textContent = `${d.supportedByMe ? window.ncT('map.msg.supported') : window.ncT('map.msg.support')} (${d.supportersCount})`;
      window.ncAnnounce(`${window.ncT('map.msg.supportUpdated')} (${d.supportersCount})`);
    } finally { btn.disabled = false; }
  }

  function renderHeat(rows) {
    if (!map || !heatLayer) return;
    heatLayer.clearLayers();
    if (!showDensity || !rows.length) return;
    rows.forEach(x => {
      L.circle([x.lat, x.lng], {
        radius: 350,
        color: '#34d399',
        weight: 0,
        fillColor: '#34d399',
        fillOpacity: 0.16
      }).addTo(heatLayer);
    });
  }

  async function load() {
    const cfg = await getConfig();
    const providers = window.NCMapCore ? window.NCMapCore.tileProviders(cfg.cartoApiKey || null) : [];
    const cat = document.getElementById('map-cat')?.value || '';
    const st = document.getElementById('map-status')?.value || '';
    const search = document.getElementById('map-search')?.value.trim() || '';
    const days = document.getElementById('map-date')?.value || '';

    const q = new URLSearchParams();
    if (cat) q.set('category', cat);
    if (st) q.set('status', st);
    if (search) q.set('search', search);
    if (days) q.set('days', days);
    if (nearCoords) { q.set('lat', nearCoords.lat); q.set('lng', nearCoords.lng); q.set('radius', '5000'); }

    const r = await fetch('/api/public/map?' + q.toString());
    const rows = await r.json();

    if (!map) {
      if (!leafletOK) {
        mapEl.innerHTML = `<p class="alert alert-error" style="margin:12px">${window.ncT('tiles.libraryFailed')}</p>`;
        setStatus(window.ncT('tiles.libraryStatus'));
      } else {
        map = L.map('public-map').setView(window.NCMapCore.BENGALURU_CENTER, 12);
        heatLayer = L.layerGroup().addTo(map);
        markerLayer = L.layerGroup().addTo(map);
        tileCtrl = await window.NCMapCore.attachTiles(map, mapEl, providers, setStatus, () => {
          listEl.insertAdjacentHTML('afterbegin', `<p class="alert alert-error">${window.ncT('tiles.failedAlert')}</p>`);
        });
        setTimeout(() => { if (map) map.invalidateSize(); }, 150);
      }
    }

    if (filtersEl) {
      const catSel = document.getElementById('map-cat');
      if (catSel && catSel.options.length <= 1) {
        catSel.innerHTML = `<option value="">${window.ncT('map.allCategories')}</option>` + cfg.categories.map(c => `<option value="${c.id}">${window.escapeHtml(c.label)}</option>`).join('');
      }
      const stSel = document.getElementById('map-status');
      if (stSel && stSel.options.length <= 1) {
        stSel.innerHTML = `<option value="">${window.ncT('map.allStatuses')}</option>` + ['submitted', 'under_review', 'assigned', 'in_progress', 'resolved'].map(k => `<option value="${k}">${window.ncT('status.' + k)}</option>`).join('');
      }
      filtersEl.hidden = false;
    }

    if (markerLayer) markerLayer.clearLayers();
    renderHeat(rows);

    if (!rows.length) {
      const filtered = Boolean(cat || st || search || days || nearCoords);
      listEl.innerHTML = `<div class="empty-state" role="status"><div class="empty-icon" aria-hidden="true"><span class="icon-tile"><svg viewBox="0 0 24 24" width="22" height="22" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M9 4L3 6v14l6-2 6 2 6-2V4l-6 2-6-2z"/><path d="M9 4v14M15 6v14"/></svg></span></div><h2>${filtered ? window.ncT('map.msg.noMatchTitle') : window.ncT('map.msg.emptyTitle')}</h2><p>${filtered ? window.ncT('map.msg.noMatchText') : window.ncT('map.msg.emptyText')} <a href="/report">${window.ncT('map.msg.reportIssue')}</a></p></div>`;
      return;
    }

    if (map && markerLayer) {
      const greenPin = window.NCMapCore.createPinIcon('green');
      rows.forEach(x => {
        L.marker([x.lat, x.lng], { icon: greenPin })
          .addTo(markerLayer)
          .bindPopup(`<strong>${window.escapeHtml(x.categoryLabel)}</strong><br>${window.escapeHtml(window.ncT('status.' + x.status))}<br><span>${window.escapeHtml(x.ref)}, ${fmt(x.createdAt)}</span><br><em>${window.ncT('map.msg.locationGeneralised')} ${x.approxMetres} m.</em>${x.summary ? '<br>' + window.escapeHtml(x.summary) : ''}<br><a href="/issue/${encodeURIComponent(x.ref)}">${window.ncT('map.msg.viewDetails')}</a>, ${x.supportersCount || 0} ${window.ncT('map.msg.supporters')}`);
      });
    }

    listEl.innerHTML = `<h2>${window.ncT('map.listTitle')} (${rows.length})</h2><ul class="report-list">${rows.map(x => `
      <li class="public-report-row">
        <div class="public-report-main">
          <strong><a href="/issue/${encodeURIComponent(x.ref)}">${window.escapeHtml(x.categoryLabel)}</a></strong> — <span class="badge badge-${x.status}">${window.escapeHtml(window.ncT('status.' + x.status))}</span>
          <div class="meta">${window.escapeHtml(x.ref)}, ${fmt(x.createdAt)}, ${window.ncT('map.msg.locationGeneralised')} (~${x.approxMetres} m)${x.distanceMetres != null ? `, ~${x.distanceMetres} m` : ''}</div>
          ${x.summary ? `<p>${window.escapeHtml(x.summary)}</p>` : ''}
        </div>
        <div class="public-report-actions">
          <button type="button" class="btn btn-secondary btn-sm map-support-btn" data-ref="${window.escapeHtml(x.ref)}" aria-pressed="${x.supportedByMe ? 'true' : 'false'}">${x.supportedByMe ? window.ncT('map.msg.supported') : window.ncT('map.msg.support')} (${x.supportersCount || 0})</button>
          <a class="btn btn-secondary btn-sm" href="/issue/${encodeURIComponent(x.ref)}">${window.ncT('map.msg.details')}</a>
        </div>
      </li>`).join('')}</ul>`;

    listEl.querySelectorAll('.map-support-btn').forEach(btn => {
      btn.addEventListener('click', () => toggleSupport(btn.dataset.ref, btn));
    });
  }

  document.getElementById('map-cat')?.addEventListener('change', load);
  document.getElementById('map-status')?.addEventListener('change', load);
  document.getElementById('map-date')?.addEventListener('change', load);
  let searchTimer = null;
  document.getElementById('map-search')?.addEventListener('input', () => {
    clearTimeout(searchTimer);
    searchTimer = setTimeout(load, 250);
  });

  const nearBtn = document.getElementById('map-near-btn');
  nearBtn?.addEventListener('click', () => {
    if (nearCoords) {
      nearCoords = null;
      nearBtn.textContent = window.ncT('map.nearMe');
      nearBtn.setAttribute('aria-pressed', 'false');
      if (map) map.setView(window.NCMapCore.BENGALURU_CENTER, 12);
      load();
      return;
    }
    if (!navigator.geolocation) { setStatus(window.ncT('map.msg.unavailable')); return; }
    nearBtn.disabled = true; nearBtn.textContent = window.ncT('map.msg.locating');
    navigator.geolocation.getCurrentPosition(pos => {
      nearBtn.disabled = false;
      const { latitude, longitude } = pos.coords;
      if (!window.NCMapCore.inBengaluru(latitude, longitude)) {
        setStatus(window.ncT('map.msg.outside'));
        nearBtn.textContent = window.ncT('map.nearMe');
        return;
      }
      nearCoords = { lat: latitude, lng: longitude };
      nearBtn.textContent = window.ncT('map.nearMe') + ' ✓';
      nearBtn.setAttribute('aria-pressed', 'true');
      if (map) map.setView([latitude, longitude], 14);
      load();
    }, () => {
      nearBtn.disabled = false;
      nearBtn.textContent = window.ncT('map.nearMe');
      setStatus(window.ncT('map.msg.couldNotDetect'));
    }, { enableHighAccuracy: false, timeout: 10000 });
  });

  const heatBtn = document.getElementById('map-heat-toggle');
  heatBtn?.addEventListener('click', () => {
    showDensity = !showDensity;
    heatBtn.setAttribute('aria-pressed', String(showDensity));
    heatBtn.textContent = showDensity ? window.ncT('map.hideDensity') : window.ncT('map.showDensity');
    load();
  });

  window.__ncCleanup = () => {
    clearTimeout(searchTimer);
    if (tileCtrl) tileCtrl.destroy();
    if (map) { map.remove(); map = null; }
  };
  window.__ncRelocalise = () => {
    const catSel = document.getElementById('map-cat');
    const stSel = document.getElementById('map-status');
    if (catSel) catSel.innerHTML = '';
    if (stSel) stSel.innerHTML = '';
    load();
  };
  load();
})();
