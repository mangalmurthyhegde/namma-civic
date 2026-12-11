// Namma Civic — shared Leaflet map core: tile probing, fallback chain, dark styling, Bengaluru bounds.
(function () {
  const BENGALURU_CENTER = [12.9716, 77.5946];
  const BENGALURU_BOUNDS = { minLat: 12.7, maxLat: 13.4, minLng: 77.3, maxLng: 77.9 };
  const TILE_ATTRIB = '&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> contributors &copy; <a href="https://carto.com/attributions">CARTO</a> | Esri, HERE, Garmin, OpenStreetMap contributors, and the GIS user community';

  function inBengaluru(lat, lng) {
    return Number.isFinite(lat) && Number.isFinite(lng) &&
      lat >= BENGALURU_BOUNDS.minLat && lat <= BENGALURU_BOUNDS.maxLat &&
      lng >= BENGALURU_BOUNDS.minLng && lng <= BENGALURU_BOUNDS.maxLng;
  }

  function tileProviders(apiKey) {
    const list = [];
    if (apiKey) {
      list.push({
        name: 'CARTO (OpenStreetMap data)',
        url: 'https://{s}.basemaps.cartocdn.com/dark_all/{z}/{x}/{y}{r}.png',
        light: false,
        key: apiKey
      });
    }
    list.push(
      {
        name: 'Esri World Street Map',
        url: 'https://server.arcgisonline.com/ArcGIS/rest/services/World_Street_Map/MapServer/tile/{z}/{y}/{x}',
        light: true
      },
      {
        name: 'openstreetmap.de',
        url: 'https://tile.openstreetmap.de/{z}/{x}/{y}.png',
        light: true
      },
      {
        name: 'OpenStreetMap',
        url: 'https://tile.openstreetmap.org/{z}/{x}/{y}.png',
        light: true
      }
    );
    return list;
  }

  function providerTileUrl(p) {
    return p.url + (p.key ? '?key=' + encodeURIComponent(p.key) : '');
  }

  async function probeTileProvider(p) {
    try {
      const url = providerTileUrl(p)
        .replace('{s}', 'a')
        .replace('{z}', '12')
        .replace('{x}', '2930')
        .replace('{y}', '1899')
        .replace('{r}', '');
      const controller = typeof AbortController !== 'undefined' ? new AbortController() : null;
      const timer = setTimeout(() => { if (controller) controller.abort(); }, 3000);
      try {
        const r = await fetch(url, { mode: 'cors', signal: controller ? controller.signal : undefined });
        if (!r.ok) return false;
        const len = Number(r.headers.get('content-length') || 0);
        if (len) return len > 5000;
        const buf = await r.arrayBuffer();
        return buf.byteLength > 5000;
      } finally {
        clearTimeout(timer);
      }
    } catch {
      return false;
    }
  }

  // Probe all providers in parallel and pick the highest-priority working one.
  async function pickTileProvider(providers) {
    const results = await Promise.all(providers.map(p => probeTileProvider(p)));
    const idx = results.findIndex(Boolean);
    return idx >= 0 ? providers[idx] : providers[0];
  }

  function createPinIcon(variant = 'green') {
    if (typeof L === 'undefined') return null;
    const cls = variant === 'user' ? 'map-pin map-pin-user' : 'map-pin';
    return L.divIcon({
      className: '',
      html: `<span class="${cls}" aria-hidden="true"></span>`,
      iconSize: [26, 26],
      iconAnchor: [13, 26]
    });
  }

  function statusFor(p) {
    return window.ncT('tiles.loaded') + p.name + (p.key ? window.ncT('tiles.keyNote') : window.ncT('tiles.noKeyNote'));
  }

  // Attach resilient tile layer with fallback chain + ResizeObserver invalidateSize.
  async function attachTiles(map, mapEl, providers, setStatus, onAllFailed) {
    const provider = await pickTileProvider(providers);
    let providerIdx = providers.indexOf(provider);
    if (providerIdx < 0) providerIdx = 0;
    let tileLoaded = false;
    let tileErrShown = false;

    mapEl.classList.toggle('tiles-light', !!provider.light);
    setStatus(window.ncT('tiles.loading') + ' (' + provider.name + ')…');

    const tileLayer = L.tileLayer(providerTileUrl(provider), {
      attribution: TILE_ATTRIB,
      maxZoom: 19
    }).addTo(map);

    tileLayer.on('tileload', () => {
      tileLoaded = true;
      setStatus(statusFor(providers[providerIdx]));
    });

    tileLayer.on('tileerror', () => {
      if (tileLoaded) return;
      if (providerIdx >= providers.length - 1) {
        if (tileErrShown) return;
        tileErrShown = true;
        setStatus(
          window.ncT('tiles.failed') + providers.map(p => p.name).join(', ') +
          window.ncT('tiles.failedSuffix')
        );
        if (typeof onAllFailed === 'function') onAllFailed();
        return;
      }
      providerIdx++;
      const next = providers[providerIdx];
      mapEl.classList.toggle('tiles-light', !!next.light);
      setStatus(window.ncT('tiles.retry') + next.name + '…');
      tileLayer.setUrl(providerTileUrl(next));
    });

    // Keep Leaflet sized accurately across responsive layout changes and step transitions.
    let ro = null;
    if (typeof ResizeObserver !== 'undefined') {
      ro = new ResizeObserver(() => {
        if (map && mapEl.offsetWidth > 0 && mapEl.offsetHeight > 0) {
          map.invalidateSize({ pan: false });
        }
      });
      ro.observe(mapEl);
    }

    return {
      tileLayer,
      destroy() { if (ro) ro.disconnect(); }
    };
  }

  function haversineMetres(lat1, lng1, lat2, lng2) {
    const R = 6371000;
    const toRad = d => (d * Math.PI) / 180;
    const dLat = toRad(lat2 - lat1);
    const dLng = toRad(lng2 - lng1);
    const a = Math.sin(dLat / 2) ** 2 +
      Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.sin(dLng / 2) ** 2;
    return R * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
  }

  window.NCMapCore = {
    BENGALURU_CENTER,
    BENGALURU_BOUNDS,
    inBengaluru,
    tileProviders,
    attachTiles,
    createPinIcon,
    haversineMetres
  };
})();
