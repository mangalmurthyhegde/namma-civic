// Namma Civic — hero: mobile menu with focus trap.
(function () {
  const burger = document.getElementById('hero-burger');
  const menu = document.getElementById('hero-menu');
  const overlay = document.getElementById('hero-overlay');
  let lastFocus = null;
  function openMenu() {
    lastFocus = document.activeElement;
    menu.hidden = false; overlay.hidden = false;
    burger.setAttribute('aria-expanded', 'true'); document.body.classList.add('menu-open');
    const first = menu.querySelector('a'); if (first) first.focus();
  }
  function closeMenu() {
    if (!menu || menu.hidden) return;
    menu.hidden = true; overlay.hidden = true;
    burger.setAttribute('aria-expanded', 'false'); document.body.classList.remove('menu-open');
    if (lastFocus) lastFocus.focus();
  }
  function onKeydown(e) {
    if (!menu || menu.hidden) return;
    if (e.key === 'Escape') closeMenu();
    if (e.key === 'Tab') {
      const links = [...menu.querySelectorAll('a,button')];
      if (!links.length) return;
      const first = links[0], last = links[links.length - 1];
      if (e.shiftKey && document.activeElement === first) { e.preventDefault(); last.focus(); }
      else if (!e.shiftKey && document.activeElement === last) { e.preventDefault(); first.focus(); }
    }
  }
  function onResize() { if (window.innerWidth > 720 && menu && !menu.hidden) closeMenu(); }

  if (burger && menu) {
    burger.addEventListener('click', () => (menu.hidden ? openMenu() : closeMenu()));
    overlay.addEventListener('click', closeMenu);
    menu.addEventListener('click', e => { if (e.target.closest('a')) closeMenu(); });
    document.addEventListener('keydown', onKeydown);
    window.addEventListener('resize', onResize);
  }

  window.__ncCleanup = () => {
    document.removeEventListener('keydown', onKeydown);
    window.removeEventListener('resize', onResize);
    closeMenu();
  };
})();
