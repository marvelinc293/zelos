(() => {
  'use strict';

  const getElements = () => ({
    toggle: document.getElementById('menuToggle'),
    panel: document.getElementById('menuPanel')
  });

  const setOpen = (open) => {
    const { toggle, panel } = getElements();
    if (!toggle || !panel) return;
    panel.hidden = !open;
    toggle.setAttribute('aria-expanded', String(open));
    toggle.setAttribute('aria-controls', 'menuPanel');
  };

  // Safe fallback navigation. The main application supplies its richer
  // navigation function; this path keeps the menu usable if that script
  // aborts before it has registered its menu-item handlers.
  const fallbackNavigate = (target) => {
    const homeIds = ['tournamentCategories', 'eventsGrid', 'eventDetailsPanel'];
    const sections = [...document.querySelectorAll('.menu-section')];
    const homeParts = [...document.querySelectorAll('.home-page-part')];
    const tools = document.getElementById('tournamentTools');

    sections.forEach(section => section.classList.remove('is-open', 'page-hidden'));
    homeParts.forEach(section => section.classList.remove('page-hidden'));
    tools?.classList.remove('is-open', 'page-hidden');

    if (target === 'home') {
      sections.forEach(section => section.classList.add('page-hidden'));
      tools?.classList.add('page-hidden');
    } else if (target === 'eventsGrid') {
      homeParts.forEach(section => {
        if (!homeIds.includes(section.id)) section.classList.add('page-hidden');
      });
      tools?.classList.add('is-open');
    } else {
      homeParts.forEach(section => section.classList.add('page-hidden'));
      tools?.classList.add('page-hidden');
      const section = document.getElementById(target);
      if (section) {
        section.classList.add('is-open');
        section.classList.remove('page-hidden');
      }
    }

    document.querySelectorAll('[data-target]').forEach(button => {
      button.classList.toggle('active', button.dataset.target === target);
    });
    setOpen(false);
    window.scrollTo({ top: 0, behavior: 'smooth' });
  };

  const initialiseMenu = () => {
    const { toggle, panel } = getElements();
    if (!toggle || !panel || toggle.dataset.menuControllerReady === 'true') return;
    toggle.dataset.menuControllerReady = 'true';
    setOpen(false);

    document.addEventListener('click', (event) => {
      const target = event.target instanceof Element ? event.target : event.target?.parentElement;
      if (!target) return;

      const current = getElements();
      if (!current.toggle || !current.panel) return;

      if (target.closest('#menuToggle')) {
        event.preventDefault();
        setOpen(current.panel.hidden);
        return;
      }

      const menuItem = target.closest('#menuPanel [data-target]');
      if (menuItem) {
        const navigate = window.zelosNavigateMenuPage;
        if (typeof navigate === 'function') {
          // The main app's handler is retained for authentication checks and
          // data refreshes. Only use fallback when it never initialised.
          if (!menuItem.dataset.menuFallbackBound) {
            menuItem.dataset.menuFallbackBound = 'true';
            // No action here: the app's existing delegated page handler runs
            // in the bubble phase after this capture listener.
          }
        } else {
          event.preventDefault();
          fallbackNavigate(menuItem.dataset.target);
        }
        return;
      }

      if (!current.panel.hidden && !current.panel.contains(target)) setOpen(false);
    }, true);

    document.addEventListener('keydown', (event) => {
      const { toggle: currentToggle, panel: currentPanel } = getElements();
      if (event.key !== 'Escape' || !currentPanel || currentPanel.hidden) return;
      setOpen(false);
      currentToggle?.focus();
    });
  };

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', initialiseMenu, { once: true });
  } else {
    initialiseMenu();
  }
})();