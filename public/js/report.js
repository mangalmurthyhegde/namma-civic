// Namma Civic — report form: GPS diagnostics & accuracy, Leaflet pin, reverse geocode, nearby duplicate check, upload progress.
(function () {
  const gate = document.getElementById('report-gate');
  const form = document.getElementById('report-form');
  if (!gate || !form) return;

  let map = null, tileCtrl = null, marker = null, accuracyCircle = null;
  let lat = null, lng = null, locationConfirmed = false, geoBusy = false;

  function showError(msg) {
    const el = document.getElementById('report-error');
    if (!el) return;
    el.textContent = msg;
    el.hidden = !msg;
    if (msg) window.ncAnnounce(msg);
  }

  function setGeoStatus(msg, tone = 'neutral') {
    const el = document.getElementById('geo-status');
    if (!el) return;
    el.textContent = msg;
    el.className = 'hint geo-status' + (tone === 'warn' ? ' is-warn' : tone === 'error' ? ' is-error' : tone === 'ok' ? ' is-ok' : '');
  }

  function updateStepProgress() {
    const hasIssue = Boolean(document.getElementById('f-category')?.value && document.getElementById('f-title')?.value.trim().length >= 3 && document.getElementById('f-description')?.value.trim().length >= 10);
    const hasLoc = lat !== null && lng !== null;
    const step1 = document.querySelector('[data-step-ind="1"]');
    const step2 = document.querySelector('[data-step-ind="2"]');
    const step3 = document.querySelector('[data-step-ind="3"]');
    if (step1) step1.className = 'step-pill ' + (hasIssue ? 'is-done' : 'is-active');
    if (step2) step2.className = 'step-pill ' + (hasLoc ? 'is-done' : hasIssue ? 'is-active' : '');
    if (step3) step3.className = 'step-pill ' + (hasIssue && hasLoc ? 'is-active' : '');
  }

  async function reverseGeocode(la, ln) {
    try {
      const r = await fetch(`/api/reverse-geocode?lat=${encodeURIComponent(la)}&lng=${encodeURIComponent(ln)}`);
      if (!r.ok) return null;
      const d = await r.json();
      return d.found ? d : null;
    } catch { return null; }
  }

  async function checkNearbyReports(la, ln) {
    const panel = document.getElementById('nearby-panel');
    const list = document.getElementById('nearby-list');
    if (!panel || !list) return;
    const cat = document.getElementById('f-category')?.value || '';
    try {
      const r = await fetch(`/api/reports/nearby?lat=${encodeURIComponent(la)}&lng=${encodeURIComponent(ln)}&category=${encodeURIComponent(cat)}&radius=350`);
      if (!r.ok) { panel.hidden = true; return; }
      const rows = await r.json();
      if (!rows.length) { panel.hidden = true; list.innerHTML = ''; return; }
      list.innerHTML = rows.map(item => `
        <li class="nearby-item">
          <div>
            <strong>${window.escapeHtml(item.summary || item.categoryLabel)}</strong>
            <div class="meta">${window.escapeHtml(item.ref)}, ${window.escapeHtml(item.statusLabel)}, ~${item.distanceMetres} ${window.ncT('report.msg.mAway')}${item.isOwn ? ', ' + window.ncT('report.msg.yourReport') : ''}</div>
          </div>
          <div class="nearby-actions">
            ${item.canSupport ? `<button type="button" class="btn btn-secondary btn-sm nearby-support-btn" data-ref="${window.escapeHtml(item.ref)}" aria-pressed="${item.supportedByMe ? 'true' : 'false'}">${item.supportedByMe ? window.ncT('report.msg.supported') : window.ncT('report.msg.support')} (${item.supportersCount || 0})</button>` : ''}
            ${item.canSupport ? `<a class="btn btn-secondary btn-sm" href="/issue/${encodeURIComponent(item.ref)}">${window.ncT('map.msg.details')}</a>` : `<a class="btn btn-secondary btn-sm" href="/track?ref=${encodeURIComponent(item.ref)}">${window.ncT('track.button')}</a>`}
          </div>
        </li>`).join('');
      panel.hidden = false;
      list.querySelectorAll('.nearby-support-btn').forEach(btn => {
        btn.addEventListener('click', async () => {
          btn.disabled = true;
          try {
            const resp = await fetch(`/api/reports/${encodeURIComponent(btn.dataset.ref)}/support`, { method: 'POST' });
            if (resp.ok) {
              const resData = await resp.json();
              btn.setAttribute('aria-pressed', String(resData.supportedByMe));
              btn.textContent = `${resData.supportedByMe ? window.ncT('report.msg.supported') : window.ncT('report.msg.support')} (${resData.supportersCount})`;
              window.ncAnnounce(`${window.ncT('report.msg.supportUpdated')} (${resData.supportersCount})`);
            }
          } finally { btn.disabled = false; }
        });
      });
    } catch { panel.hidden = true; }
  }

  async function setLocation(la, ln, opts = {}) {
    if (!window.NCMapCore.inBengaluru(la, ln)) {
      showError('(' + la.toFixed(4) + ', ' + ln.toFixed(4) + ') ' + window.ncT('report.msg.outsideBengaluru'));
      setGeoStatus(window.ncT('report.msg.outsideStatus'), 'warn');
      return false;
    }
    showError('');
    lat = la;
    lng = ln;
    locationConfirmed = !!opts.confirmed;
    document.getElementById('f-lat').value = la.toFixed(6);
    document.getElementById('f-lng').value = ln.toFixed(6);

    const greenPin = window.NCMapCore.createPinIcon('green');
    if (marker) {
      marker.setLatLng([la, ln]);
    } else {
      marker = L.marker([la, ln], { draggable: true, icon: greenPin }).addTo(map);
      marker.on('dragend', e => {
        const p = e.target.getLatLng();
        if (accuracyCircle) { map.removeLayer(accuracyCircle); accuracyCircle = null; }
        setLocation(p.lat, p.lng, { source: window.ncT('report.msg.dragged'), zoom: map.getZoom(), doReverse: true });
      });
    }

    if (accuracyCircle) { map.removeLayer(accuracyCircle); accuracyCircle = null; }
    if (opts.accuracy && Number.isFinite(opts.accuracy) && opts.accuracy > 25 && opts.accuracy <= 3000) {
      accuracyCircle = L.circle([la, ln], {
        radius: opts.accuracy,
        color: '#34d399',
        fillColor: '#34d399',
        fillOpacity: 0.12,
        weight: 1
      }).addTo(map);
    }

    map.setView([la, ln], opts.zoom || Math.max(map.getZoom(), 16));

    const addrEl = document.getElementById('selected-address');
    const coordEl = document.getElementById('selected-coords');
    const confirmBtn = document.getElementById('confirm-loc-btn');
    if (addrEl) addrEl.textContent = opts.label || opts.source || window.ncT('report.msg.pinned');
    if (coordEl) {
      const accText = opts.accuracy ? `, ${window.ncT('report.msg.accuracy')} ±${Math.round(opts.accuracy)} m` : '';
      coordEl.textContent = `${la.toFixed(5)}, ${ln.toFixed(5)}${accText} — ${window.ncT('report.msg.dragToTune')}`;
    }
    if (confirmBtn) {
      confirmBtn.hidden = false;
      confirmBtn.textContent = locationConfirmed ? window.ncT('report.locationConfirmed') : window.ncT('report.confirmLocation');
      confirmBtn.classList.toggle('is-confirmed', locationConfirmed);
    }

    updateStepProgress();
    checkNearbyReports(la, ln);

    if (opts.doReverse) {
      const rev = await reverseGeocode(la, ln);
      if (rev && lat === la && lng === ln) {
        if (addrEl) addrEl.textContent = rev.shortAddress || rev.displayName;
        const addrInput = document.getElementById('f-address');
        if (addrInput && (!addrInput.value.trim() || addrInput.dataset.autofilled === '1')) {
          addrInput.value = rev.shortAddress || rev.displayName;
          addrInput.dataset.autofilled = '1';
        }
      }
    }
    return true;
  }

  function runGeolocation() {
    if (geoBusy) return;
    const geoBtn = document.getElementById('geo-btn');
    const retryBtn = document.getElementById('geo-retry-btn');
    if (!window.isSecureContext && !['localhost', '127.0.0.1'].includes(location.hostname)) {
      showError(window.ncT('report.msg.gpsSecure'));
      setGeoStatus(window.ncT('report.msg.gpsUnavailable'), 'error');
      return;
    }
    if (!navigator.geolocation) {
      showError(window.ncT('report.msg.gpsUnsupported'));
      setGeoStatus(window.ncT('report.msg.gpsUnsupportedShort'), 'error');
      return;
    }

    showError('');
    if (retryBtn) retryBtn.hidden = true;
    geoBusy = true;
    geoBtn.disabled = true;
    const btnSpan = geoBtn.querySelector('span');
    const originalText = btnSpan ? btnSpan.textContent : geoBtn.textContent;
    if (btnSpan) btnSpan.textContent = window.ncT('report.msg.detecting');
    setGeoStatus(window.ncT('report.msg.requestingGps'));

    let retriedLowAcc = false;

    const finish = () => {
      geoBusy = false;
      geoBtn.disabled = false;
      if (btnSpan) btnSpan.textContent = originalText;
    };

    const onOk = async pos => {
      finish();
      const { latitude, longitude, accuracy } = pos.coords;
      const ok = await setLocation(latitude, longitude, {
        source: window.ncT('report.msg.detectedSource'),
        accuracy,
        zoom: accuracy > 500 ? 14 : 17,
        doReverse: true
      });
      if (!ok) {
        if (retryBtn) retryBtn.hidden = false;
        return;
      }
      if (accuracy > 500) {
        setGeoStatus(window.ncT('report.msg.lowAccuracy'), 'warn');
      } else {
        setGeoStatus(window.ncT('report.msg.detected'), 'ok');
      }
      window.ncAnnounce(window.ncT('report.msg.announceDetected'));
    };

    const onErr = err => {
      if (err.code === 1) {
        finish();
        if (retryBtn) retryBtn.hidden = false;
        setGeoStatus(window.ncT('report.msg.permissionDenied'), 'error');
        showError(window.ncT('report.msg.permissionDeniedLong'));
        return;
      }
      if (!retriedLowAcc) {
        retriedLowAcc = true;
        if (btnSpan) btnSpan.textContent = window.ncT('report.msg.retryLowAcc');
        setGeoStatus(window.ncT('report.msg.lowAccTimeout'));
        navigator.geolocation.getCurrentPosition(onOk, onErr, { enableHighAccuracy: false, timeout: 15000, maximumAge: 30000 });
        return;
      }
      finish();
      if (retryBtn) retryBtn.hidden = false;
      if (err.code === 2) {
        setGeoStatus(window.ncT('report.msg.unableDetect'), 'error');
        showError(window.ncT('report.msg.unableDetectLong'));
      } else {
        setGeoStatus(window.ncT('report.msg.timeout'), 'error');
        showError(window.ncT('report.msg.timeoutLong'));
      }
    };

    if (navigator.permissions && navigator.permissions.query) {
      navigator.permissions.query({ name: 'geolocation' }).then(st => {
        if (st.state === 'denied') {
          onErr({ code: 1 });
          return;
        }
        navigator.geolocation.getCurrentPosition(onOk, onErr, { enableHighAccuracy: true, timeout: 10000, maximumAge: 0 });
      }).catch(() => {
        navigator.geolocation.getCurrentPosition(onOk, onErr, { enableHighAccuracy: true, timeout: 10000, maximumAge: 0 });
      });
    } else {
      navigator.geolocation.getCurrentPosition(onOk, onErr, { enableHighAccuracy: true, timeout: 10000, maximumAge: 0 });
    }
  }

  async function init() {
    const user = await window.ncMe();
    if (!user) {
      gate.innerHTML = `<div class="plain-block"><p>${window.ncT('report.gateSignin')}</p><p><a class="btn btn-primary" href="/auth">${window.ncT('report.gateSigninBtn')}</a></p></div>`;
      return;
    }
    if (typeof L === 'undefined' || !window.NCMapCore) {
      gate.innerHTML = `<div class="plain-block"><p>${window.ncT('report.gateMapFailed')}</p></div>`;
      return;
    }

    form.hidden = false;
    const cfg = await (await fetch('/api/public/config')).json();
    const sel = document.getElementById('f-category');
    const chipsEl = document.getElementById('category-chips');
    sel.innerHTML = `<option value="">${window.ncT('report.chooseCategory')}</option>` +
      cfg.categories.map(c => `<option value="${c.id}">${window.escapeHtml(c.label)}</option>`).join('');

    if (chipsEl) {
      chipsEl.innerHTML = cfg.categories.map(c =>
        `<button type="button" class="cat-chip" data-cat="${c.id}" aria-pressed="false">${window.escapeHtml(c.label)}</button>`
      ).join('');
      const syncChips = () => {
        chipsEl.querySelectorAll('.cat-chip').forEach(b => {
          const active = b.dataset.cat === sel.value;
          b.classList.toggle('is-active', active);
          b.setAttribute('aria-pressed', String(active));
        });
        updateStepProgress();
        if (lat !== null && lng !== null) checkNearbyReports(lat, lng);
      };
      chipsEl.addEventListener('click', e => {
        const btn = e.target.closest('.cat-chip');
        if (!btn) return;
        sel.value = btn.dataset.cat;
        syncChips();
      });
      sel.addEventListener('change', syncChips);
      const pre = new URLSearchParams(location.search).get('category');
      if (pre) { sel.value = pre; syncChips(); }
    }

    // Character counters
    const titleInput = document.getElementById('f-title');
    const descInput = document.getElementById('f-description');
    const titleCount = document.getElementById('title-count');
    const descCount = document.getElementById('desc-count');
    titleInput?.addEventListener('input', () => {
      if (titleCount) titleCount.textContent = `${titleInput.value.length} / 120`;
      updateStepProgress();
    });
    descInput?.addEventListener('input', () => {
      if (descCount) descCount.textContent = `${descInput.value.length.toLocaleString('en-IN')} / 2,000`;
      updateStepProgress();
    });

    // Map init
    const mapEl = document.getElementById('report-map');
    const providers = window.NCMapCore.tileProviders(cfg.cartoApiKey || null);
    map = L.map('report-map').setView(window.NCMapCore.BENGALURU_CENTER, 12);
    const tileStatusEl = document.getElementById('report-tile-status');
    tileCtrl = await window.NCMapCore.attachTiles(map, mapEl, providers, t => {
      if (tileStatusEl) tileStatusEl.textContent = t;
    });
    setTimeout(() => { if (map) map.invalidateSize(); }, 150);

    map.on('click', e => setLocation(e.latlng.lat, e.latlng.lng, { source: window.ncT('report.msg.pinnedSource'), doReverse: true }));

    document.getElementById('reset-map-btn')?.addEventListener('click', () => {
      map.setView(window.NCMapCore.BENGALURU_CENTER, 12);
    });

    const addressInput = document.getElementById('f-address');
    addressInput?.addEventListener('input', () => { addressInput.dataset.autofilled = '0'; });
    addressInput?.addEventListener('keydown', e => {
      if (e.key === 'Enter') { e.preventDefault(); document.getElementById('geocode-btn')?.click(); }
    });

    document.getElementById('geocode-btn')?.addEventListener('click', async () => {
      const btn = document.getElementById('geocode-btn');
      const q = addressInput.value.trim();
      if (q.length < 3) { showError(window.ncT('report.msg.addressShort')); return; }
      btn.disabled = true; btn.textContent = window.ncT('report.msg.searching');
      try {
        const r = await fetch('/api/geocode?q=' + encodeURIComponent(q));
        const d = await r.json();
        if (!r.ok) { showError(d.error || window.ncT('report.msg.geocodeFailed')); return; }
        if (!d.found) { showError(window.ncT('report.msg.noAddress')); return; }
        showError('');
        await setLocation(d.lat, d.lng, { label: d.displayName, zoom: 16 });
      } catch {
        showError(window.ncT('report.msg.geocodeNetwork'));
      } finally {
        btn.disabled = false; btn.textContent = window.ncT('report.findOnMap');
      }
    });

    document.getElementById('geo-btn')?.addEventListener('click', runGeolocation);
    document.getElementById('geo-retry-btn')?.addEventListener('click', runGeolocation);
    document.getElementById('confirm-loc-btn')?.addEventListener('click', () => {
      if (lat == null || lng == null) return;
      locationConfirmed = true;
      const btn = document.getElementById('confirm-loc-btn');
      if (btn) { btn.textContent = window.ncT('report.locationConfirmed'); btn.classList.add('is-confirmed'); }
      setGeoStatus(window.ncT('report.msg.locationConfirmed'), 'ok');
      window.ncAnnounce(window.ncT('report.msg.announceConfirmed'));
    });

    // Photo preview, validation, remove/replace
    const photoInput = document.getElementById('f-photo');
    const previewWrap = document.getElementById('photo-preview-wrap');
    const previewImg = document.getElementById('photo-preview');
    const fileInfo = document.getElementById('photo-file-info');
    let previewUrl = null;

    function clearPhoto() {
      if (previewUrl) { URL.revokeObjectURL(previewUrl); previewUrl = null; }
      if (photoInput) photoInput.value = '';
      if (previewWrap) previewWrap.hidden = true;
      if (previewImg) previewImg.removeAttribute('src');
      if (fileInfo) fileInfo.textContent = '';
    }

    photoInput?.addEventListener('change', e => {
      const f = e.target.files[0];
      if (!f) { clearPhoto(); return; }
      if (!['image/jpeg', 'image/png', 'image/webp'].includes(f.type)) {
        showError(window.ncT('report.msg.photoType'));
        clearPhoto();
        return;
      }
      if (f.size > 5 * 1024 * 1024) {
        showError(window.ncT('report.msg.photoSize'));
        clearPhoto();
        return;
      }
      showError('');
      if (previewUrl) URL.revokeObjectURL(previewUrl);
      previewUrl = URL.createObjectURL(f);
      previewImg.src = previewUrl;
      fileInfo.textContent = `${f.name}, ${(f.size / 1024).toFixed(0)} KB`;
      previewWrap.hidden = false;
    });
    document.getElementById('photo-remove-btn')?.addEventListener('click', clearPhoto);

    // Submit with XHR upload progress
    form.addEventListener('submit', e => {
      e.preventDefault();
      showError('');
      if (!sel.value) { showError(window.ncT('report.msg.chooseCategory')); sel.focus(); return; }
      if (titleInput.value.trim().length < 3) { showError(window.ncT('report.msg.titleShort')); titleInput.focus(); return; }
      if (descInput.value.trim().length < 10) { showError(window.ncT('report.msg.descShort')); descInput.focus(); return; }
      if (lat == null || lng == null) { showError(window.ncT('report.msg.noLocation')); return; }
      if (!document.getElementById('f-consent-contact').checked) { showError(window.ncT('report.msg.consentRequired')); return; }

      const btn = document.getElementById('submit-btn');
      const progWrap = document.getElementById('upload-progress-wrap');
      const progFill = document.getElementById('upload-progress-fill');
      const progPct = document.getElementById('upload-progress-pct');
      btn.disabled = true; btn.textContent = window.ncT('report.msg.submitting');
      if (progWrap) { progWrap.hidden = false; progFill.style.width = '10%'; progPct.textContent = '10%'; }

      const fd = new FormData(form);
      fd.set('lat', lat);
      fd.set('lng', lng);
      fd.set('consentContact', document.getElementById('f-consent-contact').checked ? 'true' : 'false');
      fd.set('consentMap', document.getElementById('f-consent-map').checked ? 'true' : 'false');

      const xhr = new XMLHttpRequest();
      xhr.open('POST', '/api/reports');
      xhr.upload.addEventListener('progress', ev => {
        if (!ev.lengthComputable || !progFill) return;
        const pct = Math.min(95, Math.max(15, Math.round((ev.loaded / ev.total) * 90)));
        progFill.style.width = pct + '%';
        progPct.textContent = pct + '%';
      });
      xhr.addEventListener('load', () => {
        let d = {};
        try { d = JSON.parse(xhr.responseText); } catch { /* ignore */ }
        if (xhr.status >= 200 && xhr.status < 300 && d.ref) {
          if (progFill) { progFill.style.width = '100%'; progPct.textContent = '100%'; }
          window.ncAnnounce(window.ncT('report.msg.submittedAnnounce') + d.ref);
          const confirmUrl = '/confirm?ref=' + encodeURIComponent(d.ref);
          if (window.ncNavigate) window.ncNavigate(confirmUrl, true);
          else location.href = confirmUrl;
          return;
        }
        if (progWrap) progWrap.hidden = true;
        showError(d.error || window.ncT('report.msg.saveFailed'));
        btn.disabled = false; btn.textContent = window.ncT('report.submitBtn');
      });
      xhr.addEventListener('error', () => {
        if (progWrap) progWrap.hidden = true;
        showError(window.ncT('report.msg.networkFailed'));
        btn.disabled = false; btn.textContent = window.ncT('report.submitBtn');
      });
      xhr.send(fd);
    });

  }

  window.__ncCleanup = () => {
    if (tileCtrl) tileCtrl.destroy();
    if (map) { map.remove(); map = null; }
  };
  init();
})();
