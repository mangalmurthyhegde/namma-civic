// Namma Civic — confirmation page helper.
(function () {
  const btn = document.getElementById('copy-ref');
  const refEl = document.getElementById('ref-id');
  const msgEl = document.getElementById('copy-msg');
  if (!btn || !refEl) return;
  btn.addEventListener('click', async () => {
    try {
      await navigator.clipboard.writeText(refEl.textContent.trim());
      if (msgEl) msgEl.textContent = window.ncT('confirm.msg.copied');
      window.ncAnnounce(window.ncT('confirm.msg.copied'));
    } catch {
      if (msgEl) msgEl.textContent = window.ncT('confirm.msg.copyFailed');
    }
  });
})();
