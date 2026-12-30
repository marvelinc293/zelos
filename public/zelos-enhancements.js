(() => {
  const token = () => localStorage.getItem('zelos_token') || '';
  const api = async (path, options = {}) => {
    const response = await fetch(path, {
      ...options,
      headers: { ...(options.headers || {}), ...(token() ? { Authorization: 'Bearer ' + token() } : {}) }
    });
    const data = await response.json().catch(() => ({}));
    if (!response.ok) throw new Error(data.error || 'Request failed.');
    return data;
  };

  const style = document.createElement('style');
  style.textContent = `
    .store-grid{display:grid;grid-template-columns:repeat(auto-fit,minmax(180px,1fr));gap:14px;margin-top:18px}
    .store-item{background:#111722;border:1px solid rgba(167,139,250,.18);border-radius:15px;padding:15px;display:flex;flex-direction:column;gap:10px;min-width:0}
    .store-preview{height:132px;border-radius:10px;background:#090d16;display:grid;place-items:center;border:1px solid rgba(255,255,255,.06);font-size:48px;font-weight:950;letter-spacing:-2px}
    .store-item h4{font-size:15px}.store-item p{font-size:12px;color:var(--text-secondary)}
    .store-item .btn-gold{width:100%;min-height:42px;height:auto;background:#7c3aed;color:#fff}
    .store-item .btn-gold:disabled{opacity:.55;cursor:not-allowed}
    .google-signin-slot{display:flex;justify-content:flex-start;align-items:center;direction:ltr;width:100%;min-height:44px;margin:8px 0 16px}
    .google-signin-slot iframe{max-width:100%}
    .google-signin-slot .google-unavailable{width:100%;padding:12px;border:1px solid #303747;border-radius:9px;text-align:center;color:#a8afbd;font-size:13px;background:#090d14}
    #siteLanguage{min-width:190px}
  `;
  document.head.appendChild(style);

  async function loadStore() {
    const target = document.getElementById('storeItems');
    if (!target || !token()) return;
    target.textContent = 'Loading store items…';
    try {
      const [store, points] = await Promise.all([api('/api/store/items'), api('/api/points/history')]);
      const balance = Number(points.balance || 0);
      document.getElementById('storeZpBalance').textContent = balance.toLocaleString() + ' ZP';
      target.innerHTML = store.items.map(item => `
        <article class="store-item">
          <div class="store-preview" style="color:${item.color};text-shadow:0 0 24px ${item.color}55">Aa</div>
          <div><h4>${item.name}</h4><p>${item.tier} username colour</p></div>
          <strong>${item.price.toLocaleString()} ZP</strong>
          <button class="btn-gold" type="button" data-store-key="${item.key}" data-owned="${item.owned}" ${item.equipped ? 'disabled' : ''}>${item.equipped ? 'Equipped' : item.owned ? 'Equip' : 'Buy colour'}</button>
        </article>`).join('');
      target.querySelectorAll('[data-store-key]').forEach(button => button.addEventListener('click', async () => {
        button.disabled = true;
        const wasOwned = button.dataset.owned === 'true';
        try {
          const result = await api(wasOwned ? '/api/store/equip' : '/api/store/purchase', {
            method: 'POST', headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ item_key: button.dataset.storeKey })
          });
          if (result.balance !== undefined) document.getElementById('storeZpBalance').textContent = Number(result.balance).toLocaleString() + ' ZP';
          const notice = document.getElementById('storeNotice');
          notice.textContent = wasOwned ? 'Username colour equipped.' : 'Purchase successful. Your username colour is now active.';
          await loadStore();
          await applyUsernameColour();
          const history = await api('/api/points/history');
          const zp = document.getElementById('zpText');
          if (zp) zp.textContent = Number(history.balance || 0).toLocaleString() + ' ZP';
        } catch (error) {
          document.getElementById('storeNotice').textContent = error.message;
          button.disabled = false;
        }
      }));
    } catch (error) { target.textContent = error.message; }
  }

  document.querySelector('[data-target="storePanel"]')?.addEventListener('click', loadStore);
  document.getElementById('zpBtn')?.addEventListener('click', () => {
    if (document.getElementById('storePanel')?.classList.contains('is-open')) loadStore();
  });

  // Google Identity Services sends a signed ID token; the server verifies its signature and audience.
  async function setupGoogleSignIn() {
    const slots = ['googleLoginButton', 'googleRegisterButton'].map(id => document.getElementById(id)).filter(Boolean);
    if (!slots.length) return;
    try {
      const config = await fetch('/api/auth/google/config').then(r => r.json());
      if (!config.enabled || !config.client_id) {
        slots.forEach(slot => slot.innerHTML = '<div class="google-unavailable">Google sign-in setup is pending.</div>');
        return;
      }
      window.zelosGoogleCallback = async response => {
        try {
          const result = await api('/api/auth/google', {
            method: 'POST', headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ credential: response.credential, csrf: config.csrf })
          });
          localStorage.setItem('zelos_token', result.token);
          window.location.assign('/');
        } catch (error) {
          const toast = document.getElementById('toast');
          if (toast) { toast.textContent = error.message; toast.style.display = 'block'; }
        }
      };
      const script = document.createElement('script');
      script.src = 'https://accounts.google.com/gsi/client';
      script.async = true;
      script.defer = true;
      script.onload = () => {
        window.google.accounts.id.initialize({ client_id: config.client_id, callback: window.zelosGoogleCallback, auto_select: false });
        slots.forEach(slot => { slot.setAttribute('dir','ltr'); slot.style.direction='ltr'; slot.style.justifyContent='flex-start'; window.google.accounts.id.renderButton(slot, { theme: 'filled_black', size: 'large', shape: 'rectangular', text: 'continue_with', logo_alignment: 'left', locale: 'en', width: Math.min(420, slot.clientWidth || 420) }); });
      };
      document.head.appendChild(script);
    } catch {
      slots.forEach(slot => slot.innerHTML = '<div class="google-unavailable">Google sign-in is temporarily unavailable.</div>');
    }
  }

  // Google Translate's page translator covers static and dynamically rendered site text.
  function setLanguage(language) {
    localStorage.setItem('zelos_language', language);
    const combo = document.querySelector('.goog-te-combo');
    if (combo) {
      combo.value = language;
      combo.dispatchEvent(new Event('change'));
      return;
    }
    if (!window.zelosTranslateLoading) {
      window.zelosTranslateLoading = true;
      window.googleTranslateElementInit = () => {
        new google.translate.TranslateElement({ pageLanguage: 'en', includedLanguages: 'en,ar,bn,zh-CN,zh-TW,nl,fr,de,ha,hi,ig,id,it,ja,ko,pl,pt,ru,sw,es,th,tr,ur,vi,yo', autoDisplay: false }, 'google_translate_element');
        const select = document.querySelector('.goog-te-combo');
        if (select) { select.value = language; select.dispatchEvent(new Event('change')); }
      };
      const script = document.createElement('script');
      script.src = 'https://translate.google.com/translate_a/element.js?cb=googleTranslateElementInit';
      script.async = true;
      document.head.appendChild(script);
    }
  }
  const languageSelects = ['siteLanguage', 'authLanguage'].map(id => document.getElementById(id)).filter(Boolean);
  const savedLanguage = localStorage.getItem('zelos_language') || 'en';
  languageSelects.forEach(select => {
    select.value = savedLanguage;
    select.addEventListener('change', () => {
      const language = select.value || 'en';
      languageSelects.forEach(other => { other.value = language; });
      setLanguage(language);
    });
  });
  if (savedLanguage !== 'en') setLanguage(savedLanguage);

  // Keep the selected username colour visible in the signed-in identity chip.
  async function applyUsernameColour() {
    if (!token()) return;
    try {
      const result = await api('/api/profiles/me/dashboard');
      const color = result.profile?.username_color;
      if (!color) return;
      const username = String(result.profile?.username || '');
      const displayName = String(result.profile?.display_name || '');
      window.zelosUsernameColor = color;
      const names = new Set([username, '@' + username, displayName].filter(Boolean));
      const paintNames = () => {
        const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
        const nodes = [];
        while (walker.nextNode()) {
          const node = walker.currentNode;
          if (node.parentElement?.closest('[data-zelos-colour]')) continue;
          if (names.has(node.nodeValue.trim())) nodes.push(node);
        }
        nodes.forEach(node => {
          const span = document.createElement('span');
          span.dataset.zelosColour = 'true';
          span.style.color = window.zelosUsernameColor || '#F3F5F9';
          span.textContent = node.nodeValue;
          node.parentNode?.replaceChild(span, node);
        });
      };
      document.querySelectorAll('[data-zelos-colour]').forEach(span => { span.style.color = color; });
      paintNames();
      if (!window.zelosNameColourObserver) {
        window.zelosNameColourObserver = new MutationObserver(paintNames);
        window.zelosNameColourObserver.observe(document.body, { childList: true, subtree: true });
      }
      const chip = document.getElementById('authBtn');
      if (chip) {
        chip.dataset.usernameColor = color;
        chip.style.color = color; chip.style.borderColor = color;
        if (!chip.dataset.colourObserver) {
          const observer = new MutationObserver(() => {
            const current = chip.dataset.usernameColor || '#F3F5F9';
            chip.style.color = current; chip.style.borderColor = current;
          });
          observer.observe(chip, { childList: true, subtree: true });
          chip.dataset.colourObserver = 'active';
        }
      }
      document.querySelectorAll('[data-username]').forEach(node => { node.style.color = color; });
    } catch {}
  }

  window.zelosRefreshNameColour = applyUsernameColour;

  // Wait for the main page's inline app script to finish wiring its controls.
  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', () => { setupGoogleSignIn(); applyUsernameColour(); });
  } else {
    setupGoogleSignIn(); applyUsernameColour();
  }
})();