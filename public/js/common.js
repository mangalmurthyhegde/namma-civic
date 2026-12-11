// Namma Civic — shared client helpers: auth area, persistent ambient video, soft navigation, i18n.
(function () {
  function announce(msg) { const el = document.getElementById('announcer'); if (el) el.textContent = msg; }
  window.ncAnnounce = announce;

  function escapeHtml(s) {
    return String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  }
  window.escapeHtml = escapeHtml;

  async function me() {
    try {
      const r = await fetch('/api/auth/me');
      if (!r.ok) return null;
      return (await r.json()).user;
    } catch { return null; }
  }
  window.ncMe = me;

  async function refreshAuthArea() {
    const user = await me();
    const area = document.getElementById('auth-area');
    if (area) {
      area.innerHTML = user
        ? `<span class="muted">${escapeHtml(user.name.split(' ')[0])}</span> <a class="btn btn-secondary btn-sm" href="/dashboard">${window.ncT('nav.dashboard')}</a> <button class="btn btn-secondary btn-sm" id="signout-btn" type="button">${window.ncT('auth.signOut')}</button>`
        : `<a class="btn btn-secondary btn-sm" href="/auth"><svg viewBox="0 0 24 24" width="14" height="14" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><circle cx="12" cy="8" r="3.6"/><path d="M5 20c1.2-3.2 3.8-4.8 7-4.8s5.8 1.6 7 4.8"/></svg>${window.ncT('auth.signIn')}</a>`;
      const out = document.getElementById('signout-btn');
      if (out) out.addEventListener('click', async () => { await fetch('/api/auth/logout', { method: 'POST' }); location.href = '/'; });
    }
    const heroPill = document.getElementById('hero-auth-pill');
    const heroMobAuth = document.getElementById('hero-mobile-auth');
    if (heroPill) {
      if (user) {
        heroPill.href = '/dashboard';
        heroPill.innerHTML = `<svg viewBox="0 0 24 24" width="14" height="14" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><circle cx="12" cy="8" r="3.6"/><path d="M5 20c1.2-3.2 3.8-4.8 7-4.8s5.8 1.6 7 4.8"/></svg><span>${escapeHtml(user.name.split(' ')[0])}</span>`;
      } else {
        heroPill.href = '/auth';
        heroPill.innerHTML = `<svg viewBox="0 0 24 24" width="14" height="14" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><circle cx="12" cy="8" r="3.6"/><path d="M5 20c1.2-3.2 3.8-4.8 7-4.8s5.8 1.6 7 4.8"/></svg><span>${window.ncT('auth.signIn')}</span>`;
      }
    }
    if (heroMobAuth) {
      heroMobAuth.href = user ? '/dashboard' : '/auth';
      heroMobAuth.textContent = user ? window.ncT('nav.dashboard') + ' (' + user.name.split(' ')[0] + ')' : window.ncT('auth.signIn');
    }
    updateActiveNav();
  }
  window.ncRefreshAuth = refreshAuthArea;

  function updateActiveNav() {
    const path = location.pathname;
    document.querySelectorAll('[data-nav]').forEach(a => {
      const key = a.getAttribute('data-nav');
      const match = (key === 'home' && path === '/') || (key !== 'home' && path.startsWith('/' + key));
      a.classList.toggle('active', match);
      if (match) a.setAttribute('aria-current', 'page');
      else a.removeAttribute('aria-current');
    });
  }

  // ---------- Persistent ambient background video (plays automatically; no toggle) ----------
  function initVideoController() {
    const video = document.getElementById('bg-video');
    if (!video) return;
    const reduced = matchMedia('(prefers-reduced-motion: reduce)').matches;
    const saveData = !!(navigator.connection && navigator.connection.saveData);
    if (reduced || saveData) {
      video.removeAttribute('autoplay');
      video.pause();
      video.style.display = 'none';
      document.getElementById('ambient-bg')?.classList.add('is-static');
    } else {
      video.play().catch(() => { /* autoplay blocked on device — poster remains visible */ });
    }
    video.addEventListener('error', () => {
      video.style.display = 'none';
      document.getElementById('ambient-bg')?.classList.add('is-static');
    });
  }


  // ---------- Mobile menu (inner pages) ----------
  function initMobileMenu() {
    const burger = document.getElementById('burger');
    const menu = document.getElementById('mobile-menu');
    if (!burger || !menu) return;
    burger.addEventListener('click', () => {
      const open = menu.hidden;
      menu.hidden = !open;
      burger.setAttribute('aria-expanded', String(open));
      document.body.classList.toggle('menu-open', open);
      if (open) { const first = menu.querySelector('a'); if (first) first.focus(); }
    });
    menu.addEventListener('click', e => {
      if (e.target.closest('a')) {
        menu.hidden = true;
        burger.setAttribute('aria-expanded', 'false');
        document.body.classList.remove('menu-open');
      }
    });
    document.addEventListener('keydown', e => {
      if (e.key === 'Escape' && !menu.hidden) {
        menu.hidden = true;
        burger.setAttribute('aria-expanded', 'false');
        document.body.classList.remove('menu-open');
        burger.focus();
      }
    });
    window.addEventListener('resize', () => {
      if (window.innerWidth > 720 && !menu.hidden) {
        menu.hidden = true;
        burger.setAttribute('aria-expanded', 'false');
        document.body.classList.remove('menu-open');
      }
    });
  }

  // ---------- Progressive soft navigation (keeps #bg-video playing uninterrupted) ----------
  const loadedStyles = new Set();
  function ensureStylesheet(href) {
    if (loadedStyles.has(href) || document.querySelector(`link[rel="stylesheet"][href="${href}"]`)) {
      loadedStyles.add(href);
      return Promise.resolve();
    }
    return new Promise((res) => {
      const link = document.createElement('link');
      link.rel = 'stylesheet';
      link.href = href;
      link.onload = () => { loadedStyles.add(href); res(); };
      link.onerror = () => res();
      document.head.appendChild(link);
    });
  }

  function runScript(src) {
    return new Promise((res, rej) => {
      const s = document.createElement('script');
      s.src = src + (src.includes('?') ? '&' : '?') + '_v=' + Date.now();
      s.async = false;
      s.onload = () => { s.remove(); res(); };
      s.onerror = () => { s.remove(); rej(new Error('Failed to load ' + src)); };
      document.body.appendChild(s);
    });
  }

  let navBusy = false;
  async function softNavigate(urlStr, push = true) {
    if (navBusy) return;
    navBusy = true;
    const main = document.getElementById('main');
    if (main) main.classList.add('is-navigating');
    try {
      const resp = await fetch(urlStr, { headers: { 'X-NC-Nav': '1' } });
      if (!resp.ok) { location.href = urlStr; return; }
      const html = await resp.text();
      const doc = new DOMParser().parseFromString(html, 'text/html');
      const nextMain = doc.getElementById('main');
      if (!nextMain) { location.href = urlStr; return; }

      if (typeof window.__ncCleanup === 'function') {
        try { window.__ncCleanup(); } catch { /* ignore */ }
        window.__ncCleanup = null;
      }

      const menu = document.getElementById('mobile-menu');
      const burger = document.getElementById('burger');
      if (menu && !menu.hidden) { menu.hidden = true; burger?.setAttribute('aria-expanded', 'false'); }
      document.body.classList.remove('menu-open');

      const isHero = nextMain.dataset.isHero === '1';
      const needLeaflet = nextMain.dataset.leaflet === '1';
      const scripts = (nextMain.dataset.pageScripts || '').split(',').map(s => s.trim()).filter(Boolean);

      document.title = doc.title;
      document.body.className = isHero ? 'hero-page' : 'inner-page';
      const ambient = document.getElementById('ambient-bg');
      if (ambient) ambient.setAttribute('data-mode', isHero ? 'hero' : 'inner');

      const header = document.getElementById('site-header');
      const footer = document.getElementById('site-footer');
      if (header) header.hidden = isHero;
      if (footer) footer.hidden = isHero;

      if (push) history.pushState({ ncSoft: true }, '', urlStr);

      main.innerHTML = nextMain.innerHTML;
      main.dataset.pageScripts = nextMain.dataset.pageScripts || '';
      main.dataset.leaflet = nextMain.dataset.leaflet || '0';
      main.dataset.isHero = nextMain.dataset.isHero || '0';

      if (needLeaflet) {
        await ensureStylesheet('/vendor/leaflet/leaflet.css');
        if (typeof L === 'undefined') await runScript('/vendor/leaflet/leaflet.js');
        if (typeof window.NCMapCore === 'undefined') await runScript('/js/map-core.js');
      }

      for (const src of scripts) {
        await runScript(src);
      }

      await refreshAuthArea();
      if (window.ncApplyI18n) window.ncApplyI18n();

      const parsed = new URL(urlStr, location.origin);
      if (parsed.hash) {
        const target = document.getElementById(parsed.hash.slice(1));
        if (target) target.scrollIntoView({ behavior: 'smooth' });
      } else {
        window.scrollTo({ top: 0, behavior: 'auto' });
      }
      announce('Loaded ' + document.title);
    } catch {
      location.href = urlStr;
    } finally {
      if (main) main.classList.remove('is-navigating');
      navBusy = false;
    }
  }
  window.ncNavigate = softNavigate;

  function initSoftRouter() {
    document.addEventListener('click', e => {
      if (e.defaultPrevented || e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
      const a = e.target.closest('a[href]');
      if (!a) return;
      if (a.hasAttribute('download') || (a.target && a.target !== '_self')) return;
      const href = a.getAttribute('href');
      if (!href || href.startsWith('#') || href.startsWith('mailto:') || href.startsWith('tel:')) return;
      const url = new URL(a.href, location.origin);
      if (url.origin !== location.origin) return;
      if (url.pathname.startsWith('/api/')) return;
      if (url.pathname === location.pathname && url.search === location.search && url.hash) return;
      e.preventDefault();
      softNavigate(url.pathname + url.search + url.hash, true);
    });
    window.addEventListener('popstate', () => {
      softNavigate(location.pathname + location.search + location.hash, false);
    });
  }

  document.addEventListener('click', e => {
    if (e.target.closest('.lang-toggle') && window.ncToggleLang) {
      window.ncToggleLang();
    }
  });

  document.addEventListener('DOMContentLoaded', () => {
    initVideoController();
    initMobileMenu();
    initSoftRouter();
    refreshAuthArea();
    if (window.ncApplyI18n) window.ncApplyI18n();
  });
})();
