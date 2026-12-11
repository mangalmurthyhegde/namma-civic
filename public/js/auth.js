// Namma Civic — auth page: sign-in / sign-up tabs, two-step OTP, forgot/reset.
// Step 1: email + password (validated by Supabase Auth, server-side).
// Step 2: 6-digit code emailed via Gmail (verified server-side only).
// No session exists until step 2 succeeds; the OTP panel state lives in
// sessionStorage so a page refresh mid-flow restores it.
(function () {
  const OTP_TTL_MS = 10 * 60 * 1000; // must match the server OTP_TTL_MS
  const RESEND_COOLDOWN_MS = 60 * 1000;
  const STORE_KEY = 'nc_otp';

  const tabIn = document.getElementById('tab-signin'), tabUp = document.getElementById('tab-signup');
  const panelIn = document.getElementById('panel-signin'), panelUp = document.getElementById('panel-signup');
  const authCard = document.getElementById('auth-card');
  const otpPanel = document.getElementById('panel-otp');
  const resetPanel = document.getElementById('panel-reset-password');
  if (!tabIn || !tabUp || !otpPanel) return;

  // --- tabs ---------------------------------------------------------------
  function show(which) {
    const up = which === 'up';
    tabIn.setAttribute('aria-selected', String(!up));
    tabUp.setAttribute('aria-selected', String(up));
    panelIn.hidden = up;
    panelUp.hidden = !up;
  }
  tabIn.addEventListener('click', () => show('in'));
  tabUp.addEventListener('click', () => show('up'));

  // --- helpers ------------------------------------------------------------
  function showError(id, msg) {
    const el = document.getElementById(id);
    if (!el) return;
    el.textContent = msg;
    el.hidden = !msg;
    if (msg) window.ncAnnounce(msg);
  }
  function go(url) {
    if (window.ncNavigate) window.ncNavigate(url, true);
    else location.href = url;
  }
  function maskEmail(email) {
    const [local, domain] = String(email || '').split('@');
    if (!domain) return email;
    const head = local.length > 1 ? local[0] + '***' : '*';
    return head + '@' + domain;
  }
  function fmtTime(ms) {
    const s = Math.max(0, Math.ceil(ms / 1000));
    return Math.floor(s / 60) + ':' + String(s % 60).padStart(2, '0');
  }
  function setBusy(btn, busy, busyText) {
    if (!btn) return;
    if (busy) { btn.disabled = true; btn.dataset.label = btn.textContent; btn.textContent = busyText; }
    else { btn.disabled = false; if (btn.dataset.label) btn.textContent = btn.dataset.label; }
  }

  // --- OTP panel state ----------------------------------------------------
  // state: { challengeId, email, mode: 'login'|'register'|'reset', expiresAt, lastSentAt }
  let otpState = null;
  let tickTimer = null;
  let resendTimer = null;

  function saveState() {
    try {
      if (otpState) sessionStorage.setItem(STORE_KEY, JSON.stringify(otpState));
      else sessionStorage.removeItem(STORE_KEY);
    } catch { /* storage unavailable */ }
  }
  function loadState() {
    try {
      const raw = sessionStorage.getItem(STORE_KEY);
      if (!raw) return null;
      const s = JSON.parse(raw);
      if (!s || !s.email || !s.mode) return null;
      return s;
    } catch { return null; }
  }
  function renderOtpDynamic() {
    if (!otpState) return;
    const sentTo = document.getElementById('otp-sent-to');
    if (sentTo) sentTo.textContent = window.ncT('auth.otp.sentTo').replace('{email}', maskEmail(otpState.email));
    const submit = document.getElementById('otp-submit');
    if (submit) {
      submit.textContent = otpState.mode === 'reset' ? window.ncT('auth.otp.verifyResetBtn') : window.ncT('auth.otp.verifyBtn');
      submit.disabled = !otpState.challengeId;
    }
    renderExpiry();
    renderResend();
  }
  function renderExpiry() {
    const el = document.getElementById('otp-expiry');
    if (!el || !otpState) return;
    const remaining = otpState.expiresAt - Date.now();
    el.textContent = remaining > 0
      ? window.ncT('auth.otp.expiresIn').replace('{time}', fmtTime(remaining))
      : window.ncT('auth.otp.expired');
  }
  function renderResend() {
    const link = document.getElementById('otp-resend');
    if (!link || !otpState) return;
    const wait = Math.ceil(((otpState.lastSentAt || 0) + RESEND_COOLDOWN_MS - Date.now()) / 1000);
    // The countdown is a visual cue only. The link stays clickable and the
    // server is the authority on the cooldown (it answers 429 while cooling
    // down), so a click during the cooldown shows the server's message.
    link.textContent = wait > 0
      ? window.ncT('auth.otp.resendIn').replace('{seconds}', String(wait))
      : window.ncT('auth.otp.resend');
  }
  function startTimers() {
    stopTimers();
    tickTimer = setInterval(() => {
      renderExpiry();
      renderResend();
      if (otpState && otpState.expiresAt - Date.now() <= 0) {
        // Code expired: stop the countdown; the user can request a new code.
        clearInterval(tickTimer); tickTimer = null;
      }
    }, 1000);
  }
  function stopTimers() {
    if (tickTimer) { clearInterval(tickTimer); tickTimer = null; }
    if (resendTimer) { clearInterval(resendTimer); resendTimer = null; }
  }

  function openOtpPanel(state, deliveryFailed, errorMsg) {
    otpState = state;
    saveState();
    if (authCard) authCard.hidden = true;
    if (resetPanel) resetPanel.hidden = true;
    otpPanel.hidden = false;
    const codeInput = document.getElementById('otp-code');
    if (codeInput) { codeInput.value = ''; codeInput.focus(); }
    showError('otp-error', errorMsg || (deliveryFailed ? window.ncT('auth.otp.deliveryFailed') : ''));
    renderOtpDynamic();
    startTimers();
  }
  function closeOtpPanel() {
    otpState = null;
    saveState();
    stopTimers();
    otpPanel.hidden = true;
    if (resetPanel) resetPanel.hidden = true;
    if (authCard) authCard.hidden = false;
    showError('otp-error', '');
  }
  // Re-render dynamic OTP strings when the language toggles mid-flow.
  window.__ncRelocalise = function () { if (otpState && !otpPanel.hidden) renderOtpDynamic(); };

  // --- step 1: password ---------------------------------------------------
  async function passwordStep(url, body, errId, mode) {
    const r = await fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
    const data = await r.json().catch(() => ({}));
    if (data && data.step === 'otp_required') {
      openOtpPanel({
        challengeId: data.challengeId || null,
        email: body.email,
        mode,
        expiresAt: Date.now() + OTP_TTL_MS,
        lastSentAt: Date.now(),
      }, data.otpDeliveryFailed || !data.challengeId, data.error || null);
      return;
    }
    showError(errId, (data && data.error) || window.ncT(mode === 'register' ? 'auth.msg.accountFailed' : 'auth.msg.signinFailed'));
  }

  document.getElementById('signin-form')?.addEventListener('submit', async e => {
    e.preventDefault();
    const btn = e.target.querySelector('button[type="submit"]');
    setBusy(btn, true, window.ncT('auth.otp.sending'));
    try {
      await passwordStep('/api/auth/login', {
        email: document.getElementById('si-email').value.trim(),
        password: document.getElementById('si-password').value,
      }, 'si-error', 'login');
    } finally { setBusy(btn, false); }
  });

  document.getElementById('signup-form')?.addEventListener('submit', async e => {
    e.preventDefault();
    const btn = e.target.querySelector('button[type="submit"]');
    setBusy(btn, true, window.ncT('auth.otp.sending'));
    try {
      await passwordStep('/api/auth/register', {
        name: document.getElementById('su-name').value.trim(),
        email: document.getElementById('su-email').value.trim(),
        phone: document.getElementById('su-phone').value.trim(),
        password: document.getElementById('su-password').value,
        consent: document.getElementById('su-consent').checked,
      }, 'su-error', 'register');
    } finally { setBusy(btn, false); }
  });

  // --- step 2: OTP ----------------------------------------------------------
  document.getElementById('otp-code')?.addEventListener('input', e => {
    e.target.value = e.target.value.replace(/\D/g, '').slice(0, 6);
  });

  document.getElementById('otp-form')?.addEventListener('submit', async e => {
    e.preventDefault();
    if (!otpState || !otpState.challengeId) {
      showError('otp-error', window.ncT('auth.otp.deliveryFailed'));
      return;
    }
    const code = document.getElementById('otp-code').value.trim();
    if (!/^\d{6}$/.test(code)) { showError('otp-error', window.ncT('auth.otp.incorrect')); return; }
    const btn = document.getElementById('otp-submit');
    setBusy(btn, true, window.ncT('auth.otp.verifying'));
    try {
      const url = otpState.mode === 'reset' ? '/api/auth/reset/verify' : '/api/auth/otp/verify';
      const r = await fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ challengeId: otpState.challengeId, code }) });
      const data = await r.json().catch(() => ({}));
      if (r.ok && data.step === 'reset_password') {
        // Reset OTP accepted: move to the new-password form.
        otpState = null; saveState(); stopTimers();
        otpPanel.hidden = true;
        resetPanel.hidden = false;
        document.getElementById('rp-password')?.focus();
        return;
      }
      if (r.ok && data.user) {
        otpState = null; saveState(); stopTimers();
        go(data.user.role ? '/staff' : '/dashboard');
        return;
      }
      if (r.status === 410) showError('otp-error', window.ncT('auth.otp.expired'));
      else if (r.status === 429) showError('otp-error', window.ncT('auth.otp.tooMany'));
      else if (r.status === 401) showError('otp-error', window.ncT('auth.otp.sessionExpired'));
      else if (r.status === 502 || r.status === 503) showError('otp-error', window.ncT('auth.otp.deliveryFailed'));
      else if (data.attemptsLeft != null) showError('otp-error', window.ncT('auth.otp.incorrect') + ' ' + window.ncT('auth.otp.attemptsLeft').replace('{n}', String(data.attemptsLeft)));
      else showError('otp-error', (data && data.error) || window.ncT('auth.otp.incorrect'));
    } finally { setBusy(btn, false); renderOtpDynamic(); }
  });

  document.getElementById('otp-resend')?.addEventListener('click', async e => {
    e.preventDefault();
    if (!otpState) return;
    const r = await fetch('/api/auth/otp/request', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({}) });
    const data = await r.json().catch(() => ({}));
    if (r.ok && data.challengeId) {
      otpState.challengeId = data.challengeId;
      otpState.expiresAt = Date.now() + OTP_TTL_MS;
      otpState.lastSentAt = Date.now();
      saveState();
      showError('otp-error', window.ncT('auth.otp.resent'));
      const codeInput = document.getElementById('otp-code');
      if (codeInput) { codeInput.value = ''; codeInput.focus(); }
      renderOtpDynamic();
      startTimers();
    } else if (r.status === 429) {
      showError('otp-error', (data && data.error) || window.ncT('auth.otp.tooMany'));
    } else if (r.status === 401) {
      showError('otp-error', window.ncT('auth.otp.sessionExpired'));
    } else {
      showError('otp-error', window.ncT('auth.otp.deliveryFailed'));
    }
  });

  document.getElementById('otp-back')?.addEventListener('click', e => {
    e.preventDefault();
    closeOtpPanel();
    show('in');
  });

  // --- forgot / reset -------------------------------------------------------
  document.getElementById('forgot-link')?.addEventListener('click', async e => {
    e.preventDefault();
    const email = document.getElementById('si-email').value.trim();
    const r = await fetch('/api/auth/forgot', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ email }) });
    const data = await r.json().catch(() => ({}));
    document.getElementById('forgot-msg').textContent = r.ok ? window.ncT('auth.msg.resetSent') : ((data && data.error) || window.ncT('auth.msg.resetFailed'));
    if (!r.ok) return;
    // The response is identical whether or not an account exists (no
    // enumeration). Open the OTP panel in reset mode either way.
    openOtpPanel({
      challengeId: data.challengeId || null,
      email,
      mode: 'reset',
      expiresAt: Date.now() + OTP_TTL_MS,
      lastSentAt: Date.now(),
    }, false);
  });

  document.getElementById('reset-form')?.addEventListener('submit', async e => {
    e.preventDefault();
    const password = document.getElementById('rp-password').value;
    const confirm = document.getElementById('rp-confirm').value;
    if (password !== confirm) { showError('rp-error', window.ncT('auth.reset.mismatch')); return; }
    const btn = e.target.querySelector('button[type="submit"]');
    setBusy(btn, true, window.ncT('auth.otp.sending'));
    try {
      const r = await fetch('/api/auth/reset', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ password }) });
      const data = await r.json().catch(() => ({}));
      if (!r.ok) { showError('rp-error', (data && data.error) || window.ncT('auth.msg.resetFailed')); return; }
      e.target.hidden = true;
      const done = document.getElementById('rp-done');
      if (done) { done.textContent = window.ncT('auth.reset.done'); done.hidden = false; }
      setTimeout(() => { closeOtpPanel(); show('in'); }, 2500);
    } finally { setBusy(btn, false); }
  });

  // --- restore an in-progress OTP step after a refresh ----------------------
  const saved = loadState();
  if (saved) {
    if (saved.expiresAt > Date.now()) openOtpPanel(saved, !saved.challengeId);
    else { try { sessionStorage.removeItem(STORE_KEY); } catch { /* ignore */ } }
  }
})();
