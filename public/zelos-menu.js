(() => {
  'use strict';

  // Isolated navigation controller: this must not depend on the main ZELOS app
  // initialisation completing successfully.
  const initialiseMenu = () => {
    const toggle = document.getElementById('menuToggle');
    const panel = document.getElementById('menuPanel');
    if (!toggle || !panel || toggle.dataset.menuControllerReady === 'true') return;
    toggle.dataset.menuControllerReady = 'true';

    const setOpen = (open) => {
      panel.hidden = !open;
      toggle.setAttribute('aria-expanded', String(open));
      toggle.setAttribute('aria-controls', 'menuPanel');
    };

    setOpen(false);

    // Delegate at document level so the controller still works if another
    // script replaced or re-rendered the header before this file loaded.
    document.addEventListener('click', (event) => {
      const currentToggle = event.target.closest && event.target.closest('#menuToggle');
      const currentPanel = document.getElementById('menuPanel');
      const currentButton = document.getElementById('menuToggle');
      if (!currentPanel || !currentButton) return;

      if (currentToggle) {
        event.preventDefault();
        setOpen(currentPanel.hidden);
        return;
      }

      if (!currentPanel.hidden && !currentPanel.contains(event.target)) {
        setOpen(false);
      }
    }, true);

    document.addEventListener('keydown', (event) => {
      if (event.key !== 'Escape' || panel.hidden) return;
      setOpen(false);
      toggle.focus();
    });
  };

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', initialiseMenu, { once: true });
  } else {
    initialiseMenu();
  }
})();