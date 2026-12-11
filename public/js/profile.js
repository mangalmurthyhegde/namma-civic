// Namma Civic — profile + deletion request.
(function () {
  const el = document.getElementById('profile-content');
  async function init() {
    const user = await window.ncMe();
    if (!user) { el.innerHTML = `<p>${window.ncT('profile.msg.signin')}</p>`; return; }
    el.innerHTML = `<form id="profile-form"><div class="field"><label for="p-name">${window.ncT('profile.msg.name')}</label><input id="p-name" type="text" value="${window.escapeHtml(user.name)}" required></div>
    <div class="field"><label for="p-phone">${window.ncT('profile.msg.phone')}</label><input id="p-phone" type="tel" value="${window.escapeHtml(user.phone || '')}"></div>
    <p class="muted">Email: ${window.escapeHtml(user.email)}${window.ncT('profile.msg.emailNote')}</p>
    <p class="form-error" id="p-error" role="alert" hidden></p><button class="btn btn-primary" type="submit">${window.ncT('profile.msg.save')}</button></form>`;
    document.getElementById('profile-form').addEventListener('submit', async e => {
      e.preventDefault();
      const r = await fetch('/api/auth/profile', { method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ name: document.getElementById('p-name').value.trim(), phone: document.getElementById('p-phone').value.trim() }) });
      const err = document.getElementById('p-error');
      if (!r.ok) { err.textContent = (await r.json()).error; err.hidden = false; return; }
      err.hidden = true; window.ncAnnounce(window.ncT('profile.msg.saved'));
    });
    document.getElementById('delete-request-btn').addEventListener('click', async () => {
      const r = await fetch('/api/auth/deletion-request', { method: 'POST' });
      document.getElementById('delete-msg').textContent = r.ok ? window.ncT('profile.msg.deleted') : window.ncT('profile.msg.deleteFailed');
    });
  }
  init();
})();
