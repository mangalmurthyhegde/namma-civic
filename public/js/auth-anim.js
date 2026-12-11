// Namma Civic — /auth only: Dribbble-style cursor 3D animation + login-page helpers.
// Original illustration (inline SVG in the /auth page) tilts in 3D and its
// layers parallax at different depths as the pointer moves; the two lens
// characters' eyes follow the cursor too. No auth behaviour lives here —
// sign-in / sign-up / OTP still run entirely through /js/auth.js.
// Respects prefers-reduced-motion and coarse pointers (touch): no motion then.
(function () {
  const split = document.getElementById('auth-split');
  if (!split) return;

  const reduced = matchMedia('(prefers-reduced-motion: reduce)').matches;
  const finePointer = matchMedia('(pointer: fine)').matches;

  // --- heading follows the active tab (Welcome Back / Create account) ---
  const heading = document.getElementById('auth-heading');
  const sub = document.getElementById('auth-sub');
  const tabIn = document.getElementById('tab-signin');
  const tabUp = document.getElementById('tab-signup');
  function setHeading(up) {
    if (!heading || !window.ncApplyI18n) return;
    heading.setAttribute('data-i18n', up ? 'auth.createTitle' : 'auth.welcomeBack');
    if (sub) sub.setAttribute('data-i18n', up ? 'auth.createSub' : 'auth.welcomeSub');
    window.ncApplyI18n();
  }
  tabIn?.addEventListener('click', () => setHeading(false));
  tabUp?.addEventListener('click', () => setHeading(true));
  // Visible Dribbble-style switch links drive the (visually hidden) tabs.
  document.getElementById('switch-to-signup')?.addEventListener('click', e => {
    e.preventDefault();
    tabUp?.click();
    document.getElementById('su-name')?.focus();
  });
  document.getElementById('switch-to-signin')?.addEventListener('click', e => {
    e.preventDefault();
    tabIn?.click();
    document.getElementById('si-email')?.focus();
  });

  // --- OTP / reset panels carry their own headings; hide the Welcome block while open ---
  const otpPanel = document.getElementById('panel-otp');
  const resetPanel = document.getElementById('panel-reset-password');
  function syncPanelClass() {
    if (!otpPanel || !resetPanel) return;
    split.classList.toggle('otp-open', !otpPanel.hidden);
    split.classList.toggle('reset-open', !resetPanel.hidden);
  }
  if (otpPanel && resetPanel && typeof MutationObserver !== 'undefined') {
    const obs = new MutationObserver(syncPanelClass);
    obs.observe(otpPanel, { attributes: true, attributeFilter: ['hidden'] });
    obs.observe(resetPanel, { attributes: true, attributeFilter: ['hidden'] });
    syncPanelClass();
    window.__ncAuthAnimCleanup = () => obs.disconnect();
  }

  // --- password visibility toggles (type only; values still read by auth.js) ---
  document.querySelectorAll('.auth-pw-toggle').forEach(btn => {
    btn.addEventListener('click', () => {
      const input = document.getElementById(btn.getAttribute('data-target'));
      if (!input) return;
      const show = input.type === 'password';
      input.type = show ? 'text' : 'password';
      btn.setAttribute('aria-label', window.ncT ? window.ncT(show ? 'auth.hidePw' : 'auth.showPw') : (show ? 'Hide password' : 'Show password'));
      btn.setAttribute('aria-pressed', String(show));
      const eyeOpen = btn.querySelector('.eye-open');
      const eyeOff = btn.querySelector('.eye-off');
      if (eyeOpen) eyeOpen.hidden = !show;
      if (eyeOff) eyeOff.hidden = show;
      input.focus();
    });
  });

  // --- cursor 3D parallax ---
  const stage = document.getElementById('auth-art-stage');
  if (!stage || reduced || !finePointer) return;
  const layers = [...stage.querySelectorAll('.auth-art-layer')];
  const pupils = [...stage.querySelectorAll('.lens-pupils')];
  const artWrap = document.getElementById('auth-art-wrap');

  let tx = 0, ty = 0, cx = 0, cy = 0, raf = null, active = false;
  function frame() {
    raf = null;
    cx += (tx - cx) * 0.08;
    cy += (ty - cy) * 0.08;
    // Whole-scene 3D tilt.
    stage.style.transform = `rotateX(${(-cy * 7).toFixed(2)}deg) rotateY(${(cx * 9).toFixed(2)}deg)`;
    // Per-layer parallax: deeper layers move further.
    for (const layer of layers) {
      const d = parseFloat(layer.dataset.depth || '0.5');
      layer.style.transform = `translate3d(${(cx * d * 18).toFixed(1)}px, ${(cy * d * 12).toFixed(1)}px, ${(d * 28).toFixed(0)}px)`;
    }
    // Lens characters' eyes follow the cursor.
    for (const p of pupils) {
      p.style.transform = `translate(${(cx * 7).toFixed(1)}px, ${(cy * 5).toFixed(1)}px)`;
    }
    if (Math.abs(tx - cx) > 0.001 || Math.abs(ty - cy) > 0.001) raf = requestAnimationFrame(frame);
    else active = false;
  }
  function kick() {
    if (!active) { active = true; raf = requestAnimationFrame(frame); }
  }
  function onMove(e) {
    const rect = (artWrap || stage).getBoundingClientRect();
    // Normalised -1..1 across the illustration panel (clamped so the
    // effect also works when the pointer is over the form).
    tx = Math.max(-1, Math.min(1, ((e.clientX - rect.left) / Math.max(1, rect.width)) * 2 - 1));
    ty = Math.max(-1, Math.min(1, ((e.clientY - rect.top) / Math.max(1, rect.height)) * 2 - 1));
    kick();
  }
  document.addEventListener('pointermove', onMove, { passive: true });
  document.addEventListener('pointerleave', () => { tx = 0; ty = 0; kick(); });

  // While typing the password, the lens characters glance down at the field.
  const pw = document.getElementById('si-password');
  pw?.addEventListener('focus', () => { ty = 0.7; kick(); });
  pw?.addEventListener('blur', () => { ty = 0; kick(); });

  window.__ncAuthAnimCleanup = () => {
    if (raf) cancelAnimationFrame(raf);
    document.removeEventListener('pointermove', onMove);
  };
})();
