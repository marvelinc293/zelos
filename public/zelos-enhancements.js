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
    body.registration-required{overflow:hidden!important;background:#080c14!important}
    body.registration-required>header,body.registration-required>footer{display:none!important}
    body.registration-required main.container{width:100%;max-width:none;margin:0;padding:0}
    body.registration-required main.container>*:not(#profileSetupPanel){display:none!important}
    body.registration-required #profileSetupPanel{display:block!important;position:fixed;inset:0;z-index:99990;margin:0;padding:clamp(20px,5vw,56px);overflow:auto;border:0;border-radius:0;background:radial-gradient(ellipse at top,#1a2440 0%,#080c14 62%);box-shadow:none}
    body.registration-required #profileSetupPanel:before{content:'ZELOS  /  ACCOUNT REGISTRATION';display:block;margin:0 auto 22px;max-width:760px;color:#bda6ff;font-size:12px;font-weight:800;letter-spacing:.16em}
    body.registration-required #profileSetupPanel h3,body.registration-required #profileSetupPanel>p,body.registration-required #profileSetupPanel form{max-width:760px;margin-left:auto;margin-right:auto}
    body.registration-required #profileSetupPanel h3{font-size:clamp(25px,4vw,36px);margin-bottom:8px}
    body.registration-required #profileSetupPanel>p{margin-bottom:24px;color:#aeb8ca;line-height:1.6}
    body.registration-required #profileSetupPanel form{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:14px}
    body.registration-required #profileSetupPanel form>*{min-width:0}
    body.registration-required #profileSetupPanel form>label[style],body.registration-required #profileSetupPanel #favoriteGamesSelect,body.registration-required #profileSetupPanel button{grid-column:1/-1}
    body.registration-required #profileSetupPanel input,body.registration-required #profileSetupPanel select{width:100%;min-height:48px}
    body.registration-required #profileSetupPanel #favoriteGamesSelect{min-height:160px}
    body.registration-required #profileSetupPanel button{min-height:50px;margin-top:8px}
    body.registration-required .zelos-ai-launcher,body.registration-required .zelos-ai-window{display:none!important}
    @media(max-width:620px){body.registration-required #profileSetupPanel{padding:22px 16px 40px}body.registration-required #profileSetupPanel form{grid-template-columns:1fr}}

    .profile-favorite-picker{grid-column:1/-1;width:100%;min-width:0}
    .profile-favorite-toggle{display:block;width:100%;min-height:48px;text-align:left;white-space:normal;overflow-wrap:anywhere}
    .profile-favorite-options{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:8px;width:100%;max-height:260px;margin-top:8px;padding:10px;overflow:auto;box-sizing:border-box;border:1px solid #3b4560;border-radius:12px;background:#101827}
    .profile-favorite-option{display:flex;align-items:center;gap:8px;min-width:0;padding:9px;border:1px solid #303b52;border-radius:9px;background:#172235;overflow-wrap:anywhere}
    .profile-favorite-option input{flex:0 0 18px;width:18px;height:18px;min-height:0}
    @media(max-width:420px){.profile-favorite-options{grid-template-columns:minmax(0,1fr);max-height:220px}}
    .game-picker{position:relative;width:100%;min-width:0}
    .game-picker-toggle{display:block;width:100%;min-height:48px;text-align:left;white-space:normal;overflow-wrap:anywhere}
    .game-picker-menu{position:relative;z-index:20;width:100%;max-width:100%;max-height:min(46vh,360px);margin-top:8px;padding:10px;overflow:auto;overscroll-behavior:contain;box-sizing:border-box;border:1px solid #3b4560;border-radius:12px;background:#101827;box-shadow:0 12px 30px #0008}
    .register-game-tools{display:grid;grid-template-columns:minmax(0,1fr);gap:8px;position:sticky;top:-10px;z-index:2;padding:2px 0 10px;background:#101827}
    .register-game-options{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:8px;width:100%;min-width:0}
    .register-game-option{display:grid;grid-template-columns:22px 34px minmax(0,1fr);grid-template-rows:auto auto;align-items:center;gap:5px;padding:8px;min-width:0;max-width:100%;border:1px solid #303b52;border-radius:10px;background:#172235;box-sizing:border-box;cursor:pointer}
    .register-game-option input{grid-row:1/3;width:18px;height:18px;min-height:0}
    .register-game-option img{grid-row:1/3;width:30px;height:30px;object-fit:contain}
    .register-game-option span,.register-game-option small{min-width:0;overflow-wrap:anywhere}
    .register-game-option small{color:#9eabc1;font-size:10px}
    .register-game-option[hidden]{display:none!important}
    @media(max-width:420px){.register-game-options{grid-template-columns:minmax(0,1fr)}.game-picker-menu{max-height:42vh;padding:8px}.register-game-option{grid-template-columns:22px 32px minmax(0,1fr)}}
    .zelos-ai-launcher{position:fixed;right:20px;bottom:20px;left:auto;z-index:99980;width:58px;height:54px;display:grid;place-items:center;border:1px solid #8b78bd;border-radius:17px;background:linear-gradient(145deg,#25213d,#17152a);color:#e8ddff;box-shadow:0 8px 28px #0008;cursor:pointer;transition:transform .18s ease,background .18s ease}.zelos-ai-launcher:hover{transform:translateY(-2px);background:linear-gradient(145deg,#352b56,#211a3c)}.zelos-ai-launcher svg{width:29px;height:29px;fill:none;stroke:currentColor;stroke-width:1.8;stroke-linecap:round;stroke-linejoin:round}
    .zelos-ai-window{position:fixed;right:20px;left:auto;bottom:88px;z-index:99980;width:min(360px,calc(100vw - 32px));height:min(510px,calc(100dvh - 125px));display:flex;flex-direction:column;overflow:hidden;border:1px solid #41415c;border-radius:18px;background:#0c1220;color:#f5f5fa;box-shadow:0 18px 55px #000b}
    .zelos-ai-window[hidden]{display:none!important}@media(max-width:420px){.zelos-ai-launcher{right:14px;bottom:16px}.zelos-ai-window{right:12px;bottom:80px;width:calc(100vw - 24px);height:min(480px,calc(100dvh - 105px))}}.zelos-ai-head{display:flex;align-items:center;justify-content:space-between;padding:14px 16px;background:#171c31;border-bottom:1px solid #343750}
    .zelos-ai-head strong,.zelos-ai-head small{display:block}.zelos-ai-head small{margin-top:3px;color:#aeb4c7;font-size:11px}.zelos-ai-close{border:0;background:transparent;color:#fff;font-size:25px;cursor:pointer}
    .zelos-ai-messages{flex:1;overflow:auto;padding:14px;display:flex;flex-direction:column;gap:10px}.zelos-ai-bubble{max-width:90%;padding:10px 12px;border-radius:13px;font-size:13px;line-height:1.5;white-space:pre-wrap;overflow-wrap:anywhere}
    .zelos-ai-bot{align-self:flex-start;background:#1b263b;color:#e6eaf4}.zelos-ai-user{align-self:flex-end;background:#5535a6;color:white}
    .zelos-ai-prompts{display:flex;gap:7px;overflow:auto;padding:0 12px 10px}.zelos-ai-prompts button{flex:0 0 auto;border:1px solid #4d426c;border-radius:18px;background:#19162a;color:#d7c8ff;padding:7px 10px;font-size:11px}
    .zelos-ai-form{display:flex;gap:8px;padding:12px;border-top:1px solid #343750}.zelos-ai-form input{flex:1;min-width:0;border:1px solid #414b60;border-radius:10px;background:#121a2a;color:white;padding:11px}.zelos-ai-form button{border:0;border-radius:10px;background:#8b5cf6;color:white;padding:0 14px;font-weight:700}.zelos-ai-form button:disabled{opacity:.55}
    .store-grid{display:grid;grid-template-columns:repeat(auto-fit,minmax(180px,1fr));gap:14px;margin-top:18px}
    .store-item{background:#111722;border:1px solid rgba(167,139,250,.18);border-radius:15px;padding:15px;display:flex;flex-direction:column;gap:10px;min-width:0}
    .store-grid,.store-coming-grid{display:grid;grid-template-columns:repeat(auto-fit,minmax(min(100%,210px),1fr));gap:14px;width:100%;min-width:0}
    .store-item{min-width:0;width:100%;overflow:hidden}
    .store-preview{height:132px;min-width:0;width:100%;border-radius:10px;background:#090d16;display:flex;align-items:center;justify-content:center;border:1px solid rgba(255,255,255,.06);font-size:clamp(38px,8vw,48px);font-weight:950;letter-spacing:normal;line-height:1.15;white-space:nowrap;writing-mode:horizontal-tb!important;text-orientation:mixed;word-break:normal;overflow-wrap:normal}
    .store-item h4,.store-coming-card h4,.store-category-heading h3{font-size:15px;line-height:1.35;letter-spacing:normal;white-space:normal;word-break:normal;overflow-wrap:break-word;writing-mode:horizontal-tb!important;text-orientation:mixed}
    .store-item p{font-size:12px;color:var(--text-secondary);line-height:1.5}
    .store-item .btn-gold{width:100%;min-height:42px;height:auto;background:#7c3aed;color:#fff}
    .store-item .btn-gold:disabled{opacity:.55;cursor:not-allowed}
    .store-category{margin-top:24px;padding-top:18px;border-top:1px solid rgba(167,139,250,.18);min-width:0}
    .store-category-heading{display:flex;align-items:flex-end;justify-content:space-between;gap:12px;margin-bottom:12px;min-width:0}
    .store-category-heading h3{margin:5px 0;font-size:19px}
    .store-category-heading p{margin:0;color:#aeb8ca;font-size:12px;line-height:1.55;max-width:650px}
    .store-category-limit{flex:0 0 auto;padding:7px 10px;border:1px solid #5b4b82;border-radius:999px;background:#17152a;color:#dfd2ff;font-size:11px;font-weight:800}
    .store-zp{display:inline-flex;align-items:center;gap:5px;color:#ffd34e}.store-zp img{width:19px;height:19px;object-fit:contain}
    .store-coming-card{min-width:0;padding:14px;border:1px solid #51446e;border-radius:14px;background:linear-gradient(145deg,#17162a,#101522);overflow:hidden}
    .store-coming-card h4{margin:11px 0 5px;font-size:15px}
    .store-coming-card p{min-height:42px;color:#aeb8ca;font-size:12px;line-height:1.55}
    .store-coming-card>strong{display:block;margin-top:10px;color:#f0d9a0;font-size:11px;line-height:1.4}.store-price-tag{display:inline-flex;align-items:center;gap:6px;width:max-content;margin-top:10px;padding:8px 12px;border:1px solid #b99a51;border-radius:999px;background:linear-gradient(135deg,#3a2d13,#171421);color:#ffe19a;font-size:13px;font-weight:900;letter-spacing:.02em;box-shadow:0 3px 14px #d6a63a22}.store-price-tag img{width:18px;height:18px;object-fit:contain}
    .store-frame-demo,.store-animation-demo{height:132px;display:grid;place-items:center;border-radius:12px;background:radial-gradient(circle,#31304d,#090d16 72%);color:#e6dcff;font-weight:900;overflow:hidden}.store-pet-demo{position:relative;height:190px;display:grid;place-items:center;overflow:visible;background:radial-gradient(ellipse at 50% 80%,#312b4933,transparent 65%);border:0;border-radius:0}.store-pet-demo:after{content:'';position:absolute;z-index:0;left:18%;right:18%;bottom:7px;height:18px;border-radius:50%;background:#0008;filter:blur(11px);animation:petShadow 2s ease-in-out infinite alternate}.store-pet-demo svg{position:relative;z-index:1;width:176px;height:176px;overflow:visible;filter:drop-shadow(0 12px 12px #0009)}
    .store-frame-demo span{display:grid;place-items:center;width:82px;height:82px;border:4px double #b58cff;border-radius:24px;box-shadow:0 0 0 5px #8b5cf633,0 0 26px #9b7cff99,inset 0 0 18px #9b7cff44;font-size:10px;letter-spacing:.08em;color:#f4eaff}
    .store-frame-demo-gold span{border-color:#f4cf70;box-shadow:0 0 0 5px #e8bd5833,0 0 26px #e8bd5899,inset 0 0 18px #e8bd5844;color:#fff0c2}
    .store-frame-demo-silver span{border-color:#e6edf7;box-shadow:0 0 0 5px #dbeafe33,0 0 26px #dbeafe99,inset 0 0 18px #dbeafe44;color:#fff}
    .store-frame-demo-obsidian span{border-color:#64748b;box-shadow:0 0 0 5px #64748b33,0 0 26px #94a3b899,inset 0 0 18px #94a3b844;color:#e2e8f0}
    .store-pet-demo{position:relative;display:grid;place-items:center}
    
    .pet-dragon .pet-fire{transform-origin:83px 54px;animation:zelosFire 650ms ease-in-out infinite alternate}
    .pet-dragon .pet-body{transform-origin:58px 60px;animation:zelosDragon 1.6s ease-in-out infinite}
    .pet-eagle .pet-wings{transform-origin:58px 52px;animation:zelosWings 720ms cubic-bezier(.45,0,.55,1) infinite alternate}
    .pet-snake .pet-body{transform-origin:58px 58px;animation:zelosSlither 1.25s ease-in-out infinite alternate}
    .pet-lion .pet-mane{transform-origin:58px 59px;animation:zelosRoar 1.8s ease-in-out infinite}
    .pet-lion .pet-mouth{transform-origin:62px 66px;animation:zelosMouth 1.8s ease-in-out infinite}
    @keyframes petShadow{from{transform:scale(.8);opacity:.45}to{transform:scale(1.12);opacity:.8}}\n    @keyframes zelosFire{from{opacity:.55;transform:scaleX(.65) scaleY(.8)}to{opacity:1;transform:scaleX(1.25) scaleY(1.1)}}
    @keyframes zelosDragon{0%,100%{transform:translateY(2px) rotate(-2deg)}50%{transform:translateY(-3px) rotate(2deg)}}
    @keyframes zelosWings{from{transform:rotate(-22deg) scaleY(.72)}to{transform:rotate(24deg) scaleY(1.12)}}
    @keyframes zelosSlither{from{transform:translateX(-5px) skewY(-5deg)}to{transform:translateX(5px) skewY(5deg)}}
    @keyframes zelosRoar{0%,65%,100%{transform:scale(1)}75%,88%{transform:scale(1.08)}}
    @keyframes zelosMouth{0%,65%,100%{transform:scaleY(.15)}75%,88%{transform:scaleY(1)}}
    @media(prefers-reduced-motion:reduce){.store-pet-demo *{animation:none!important}}
    @media(max-width:480px){.store-category-heading{align-items:flex-start;flex-direction:column}.store-category-limit{align-self:flex-start}.store-grid,.store-coming-grid{grid-template-columns:minmax(0,1fr)}}
    @media(max-width:480px){.store-category-heading{align-items:flex-start;flex-direction:column}.store-category-limit{align-self:flex-start}}
    .google-signin-slot{display:flex;justify-content:flex-start;align-items:center;direction:ltr;width:100%;min-height:44px;margin:8px 0 16px}
    .google-signin-slot iframe{max-width:100%}
    .google-signin-slot .google-unavailable{width:100%;padding:12px;border:1px solid #303747;border-radius:9px;text-align:center;color:#a8afbd;font-size:13px;background:#090d14}
    #siteLanguage{min-width:190px}
    .forgot-password-link{display:block;margin:10px 0 4px;padding:0;border:0;background:transparent;color:#b9a2ff;text-decoration:underline;font:inherit;font-size:13px;cursor:pointer}
    .forgot-password-panel{margin:14px 0;padding:16px;border:1px solid rgba(167,139,250,.28);border-radius:12px;background:#0d1420}
    .forgot-password-panel h3{margin:0 0 8px;font-size:16px;color:#f3f5f9}
    .forgot-password-panel p{margin:0 0 12px;color:#a8afbd;font-size:13px;line-height:1.5}
    .forgot-password-panel .auth-field{margin:10px 0}
    .forgot-password-panel [hidden]{display:none!important}
    .forgot-password-status{min-height:18px;margin-top:10px!important;color:#d9d1ff!important}
  `;
  document.head.appendChild(style);

  async function loadStore() {
    const target = document.getElementById('storeItems');
    if (!target || !token()) return;
    target.textContent = 'Loading store items…';
    try {
      const [store, points] = await Promise.all([api('/api/store/items'), api('/api/points/history')]);
      const balance = Number(points.balance || 0);
      document.getElementById('storeZpBalance').innerHTML = '<span class="store-zp"><img src="/zp-coin.svg" alt=""> ' + balance.toLocaleString() + ' ZP</span>';
      target.innerHTML = '<section class="store-category"><div class="store-category-heading"><div><span class="eyebrow">PERSONALISE YOUR IDENTITY</span><h3>Name colours</h3><p>Choose a colour that appears on your ZELOS profile and name.</p></div><span class="store-category-limit">5–30 ZP</span></div><div class="store-grid">' + store.items.map(item => `
        <article class="store-item">
          <div class="store-preview" style="color:${item.color};text-shadow:0 0 5px ${item.color}bb,0 0 14px ${item.color}aa,0 0 28px ${item.color}88,0 0 44px ${item.color}55">Aa</div>
          <div><h4>${item.name}</h4><p>${item.tier} name colour</p></div>
          <strong class="store-zp"><img src="/zp-coin.svg" alt=""> ${item.price.toLocaleString()} ZP</strong>
          <button class="btn-gold" type="button" data-store-key="${item.key}" data-owned="${item.owned}" ${item.equipped ? 'disabled' : ''}>${item.equipped ? 'Equipped' : item.owned ? 'Equip' : 'Buy colour'}</button>
        </article>`).join('') + '</div></section>' +
        '<section class="store-category"><div class="store-category-heading"><div><span class="eyebrow">PROFILE STYLE</span><h3>Premium profile frames</h3><p>Premium frames sit around your profile photo without replacing it. Four finishes, with the highest tier priced at 40 ZP.</p></div><span class="store-category-limit">20–40 ZP</span></div><div class="store-coming-grid"><article class="store-coming-card"><div class="store-frame-demo store-frame-demo-obsidian"><span>ZELOS</span></div><h4>Obsidian Black</h4><p>Dark polished frame with a cool metallic edge.</p><strong class="store-price-tag"><img src="/zp-coin.svg" alt="">20 ZP</strong></article><article class="store-coming-card"><div class="store-frame-demo"><span>ZELOS</span></div><h4>Royal Amethyst</h4><p>Deep royal-purple double rim with a soft violet glow.</p><strong class="store-price-tag"><img src="/zp-coin.svg" alt="">25 ZP</strong></article><article class="store-coming-card"><div class="store-frame-demo store-frame-demo-gold"><span>ZELOS</span></div><h4>Imperial Gold</h4><p>Warm metallic-gold trim with a champion-style shine.</p><strong class="store-price-tag"><img src="/zp-coin.svg" alt="">30 ZP</strong></article><article class="store-coming-card"><div class="store-frame-demo store-frame-demo-silver"><span>ZELOS</span></div><h4>Platinum White</h4><p>Silver-white double rim with a cool premium glow.</p><strong class="store-price-tag"><img src="/zp-coin.svg" alt="">40 ZP</strong></article></div></section>' +
        '<section class="store-category"><div class="store-category-heading"><div><span class="eyebrow">PROFILE COMPANIONS</span><h3>Animated animals</h3><p>Original vector-style animal animations, not emojis. Each has its own movement and effect.</p></div><span class="store-category-limit">25–40 ZP</span></div><div class="store-coming-grid">' +
        '<article class="store-coming-card"><div class="store-pet-demo pet-dragon"><svg viewBox="0 0 116 116" role="img" aria-label="Animated dragon breathing fire"><g class="pet-body"><path d="M22 75 Q25 45 49 42 L67 28 L82 37 L72 49 Q92 47 94 62 L83 69 L72 64 L63 83 L43 88 Z" fill="#6d28d9" stroke="#c4b5fd" stroke-width="3"/><path d="M48 45 L39 21 L63 35 L72 19 L77 43" fill="#8b5cf6" stroke="#ddd6fe" stroke-width="2"/><path d="M84 54 L101 50 L91 63" fill="#8b5cf6"/><circle cx="79" cy="51" r="3" fill="#fff"/><path d="M40 83 L35 98 M62 81 L67 97" stroke="#c4b5fd" stroke-width="5" stroke-linecap="round"/></g><g class="pet-fire"><path d="M94 57 Q108 47 111 56 Q107 61 114 65 Q102 72 94 62Z" fill="#fb923c"/><path d="M97 59 Q105 55 106 60 L101 64Z" fill="#fde047"/></g></svg></div><h4>Inferno Dragon</h4><p>A fierce dragon rises and breathes a burst of glowing fire from its mouth.</p><strong class="store-price-tag"><img src="/zp-coin.svg" alt="">40 ZP</strong></article>' +
        '<article class="store-coming-card"><div class="store-pet-demo pet-eagle"><svg viewBox="0 0 116 116" role="img" aria-label="Animated eagle flying"><g class="pet-wings"><path d="M57 54 Q28 12 5 28 Q20 49 43 64 L57 67Z M59 54 Q88 12 111 28 Q96 49 73 64 L59 67Z" fill="#b77932" stroke="#f5d0a0" stroke-width="3"/><path d="M58 44 L47 66 L58 88 L69 66Z" fill="#e9c28c" stroke="#fff0d6" stroke-width="2"/><path d="M49 47 L58 35 L67 47 L58 56Z" fill="#f8fafc"/><path d="M58 54 L70 59 L58 64Z" fill="#f59e0b"/><circle cx="54" cy="47" r="2" fill="#111827"/></g></svg></div><h4>Sky Hunter Eagle</h4><p>The eagle beats its wings in a steady flight motion.</p><strong class="store-price-tag"><img src="/zp-coin.svg" alt="">30 ZP</strong></article>' +
        '<article class="store-coming-card"><div class="store-pet-demo pet-snake"><svg viewBox="0 0 116 116" role="img" aria-label="Animated snake slithering"><g class="pet-body"><path d="M13 82 C22 23 44 25 48 57 S72 91 78 57 S95 27 104 42" fill="none" stroke="#22c55e" stroke-width="17" stroke-linecap="round"/><path d="M13 82 C22 23 44 25 48 57 S72 91 78 57 S95 27 104 42" fill="none" stroke="#bbf7d0" stroke-width="3" stroke-linecap="round" stroke-dasharray="4 12"/><circle cx="103" cy="38" r="10" fill="#16a34a"/><circle cx="106" cy="35" r="2" fill="#fff"/><path d="M112 43 L116 47 M112 43 L116 40" stroke="#fb7185" stroke-width="2"/></g></svg></div><h4>Emerald Snake</h4><p>A sleek emerald snake ripples and slithers across the preview.</p><strong class="store-price-tag"><img src="/zp-coin.svg" alt="">25 ZP</strong></article>' +
        '<article class="store-coming-card"><div class="store-pet-demo pet-lion"><svg viewBox="0 0 116 116" role="img" aria-label="Animated lion roaring"><g class="pet-mane"><circle cx="58" cy="59" r="42" fill="#b45309" stroke="#fbbf24" stroke-width="4"/><circle cx="58" cy="59" r="31" fill="#fbbf24"/></g><path d="M34 52 Q35 30 58 30 Q81 30 82 52 L78 77 Q58 91 38 77Z" fill="#f5d0a0" stroke="#92400e" stroke-width="2"/><circle cx="47" cy="54" r="3" fill="#422006"/><circle cx="69" cy="54" r="3" fill="#422006"/><path d="M53 64 L63 64 L58 69Z" fill="#422006"/><ellipse class="pet-mouth" cx="58" cy="73" rx="9" ry="8" fill="#7f1d1d"/></svg></div><h4>Royal Lion</h4><p>The lion gives a powerful roar with a moving mane and opening mouth.</p><strong class="store-price-tag"><img src="/zp-coin.svg" alt="">30 ZP</strong></article>' +
        '</div></section>';
      target.querySelectorAll('[data-store-key]').forEach(button => button.addEventListener('click', async () => {
        button.disabled = true;
        const wasOwned = button.dataset.owned === 'true';
        try {
          const result = await api(wasOwned ? '/api/store/equip' : '/api/store/purchase', {
            method: 'POST', headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ item_key: button.dataset.storeKey })
          });
          if (result.balance !== undefined) document.getElementById('storeZpBalance').innerHTML = '<span class="store-zp"><img src="/zp-coin.svg" alt=""> ' + Number(result.balance).toLocaleString() + ' ZP</span>';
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

  function setupForgotPassword() {
    const loginForm = document.getElementById('loginForm');
    if (!loginForm || document.getElementById('forgotPasswordPanel')) return;
    const link = document.createElement('button');
    link.type = 'button';
    link.className = 'forgot-password-link';
    link.textContent = 'Forgot password?';
    loginForm.insertAdjacentElement('afterend', link);

    const panel = document.createElement('section');
    panel.id = 'forgotPasswordPanel';
    panel.className = 'forgot-password-panel';
    panel.hidden = true;
    panel.innerHTML = `
      <h3>Reset your password</h3>
      <p>Enter your ZELOS username. We will send a six-digit code to the verified email address on your account.</p>
      <form id="forgotPasswordRequestForm">
        <label class="auth-field"><span>ZELOS username</span><input class="field-input" name="username" type="text" minlength="3" maxlength="32" pattern="[A-Za-z0-9_]+" autocomplete="username" required placeholder="Your username"></label>
        <button class="auth-submit" type="submit">Send reset code</button>
      </form>
      <form id="forgotPasswordCompleteForm" hidden>
        <label class="auth-field"><span>Six-digit email code</span><input class="field-input otp-input" name="code" type="text" inputmode="numeric" autocomplete="one-time-code" pattern="[0-9]{6}" minlength="6" maxlength="6" required placeholder="000000"></label>
        <label class="auth-field"><span>New password</span><input class="field-input" name="new_password" type="password" autocomplete="new-password" minlength="8" maxlength="128" required placeholder="At least 8 characters"></label>
        <button class="auth-submit" type="submit">Update password</button>
      </form>
      <p class="forgot-password-status" id="forgotPasswordStatus" role="status" aria-live="polite"></p>
      <button class="forgot-password-link" id="forgotPasswordClose" type="button">Back to sign in</button>
    `;
    link.insertAdjacentElement('afterend', panel);
    let resetUsername = '';
    link.addEventListener('click', () => {
      panel.hidden = false;
      document.getElementById('forgotPasswordRequestForm').hidden = false;
      document.getElementById('forgotPasswordCompleteForm').hidden = true;
      document.getElementById('forgotPasswordStatus').textContent = '';
      const current = String(loginForm.elements.identifier.value || '').trim();
      if (/^[A-Za-z0-9_]{3,32}$/.test(current)) panel.querySelector('[name="username"]').value = current;
      panel.querySelector('[name="username"]').focus();
    });
    document.getElementById('forgotPasswordClose').addEventListener('click', () => { panel.hidden = true; });
    document.getElementById('forgotPasswordRequestForm').addEventListener('submit', async event => {
      event.preventDefault();
      const form = event.currentTarget;
      const button = form.querySelector('button[type="submit"]');
      resetUsername = String(new FormData(form).get('username') || '').trim();
      button.disabled = true;
      document.getElementById('forgotPasswordStatus').textContent = 'Requesting a reset code…';
      try {
        const result = await api('/api/auth/forgot-password', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ username: resetUsername }) });
        document.getElementById('forgotPasswordStatus').textContent = result.message || 'If the account has a verified email, a reset code will be sent.';
        form.hidden = true;
        document.getElementById('forgotPasswordCompleteForm').hidden = false;
        document.querySelector('#forgotPasswordCompleteForm [name="code"]').focus();
      } catch (error) {
        document.getElementById('forgotPasswordStatus').textContent = error.message;
      } finally { button.disabled = false; }
    });
    document.getElementById('forgotPasswordCompleteForm').addEventListener('submit', async event => {
      event.preventDefault();
      const form = event.currentTarget;
      const button = form.querySelector('button[type="submit"]');
      const data = Object.fromEntries(new FormData(form));
      button.disabled = true;
      document.getElementById('forgotPasswordStatus').textContent = 'Updating your password…';
      try {
        const result = await api('/api/auth/reset-password', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ username: resetUsername, code: data.code, new_password: data.new_password }) });
        document.getElementById('forgotPasswordStatus').textContent = result.message || 'Password updated. Sign in with your new password.';
        loginForm.elements.identifier.value = resetUsername;
        loginForm.elements.password.value = '';
        form.reset();
        form.hidden = true;
      } catch (error) {
        document.getElementById('forgotPasswordStatus').textContent = error.message;
      } finally { button.disabled = false; }
    });
  }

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
            body: JSON.stringify({ credential: response.credential })
          });
          localStorage.setItem('zelos_token', result.token);
          window.dispatchEvent(new CustomEvent('zelos:google-authenticated', { detail: result }));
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
          span.style.color = window.zelosUsernameColor || '#F3F5F9'; span.style.textShadow = '0 0 5px ' + window.zelosUsernameColor + 'bb, 0 0 13px ' + window.zelosUsernameColor + '99, 0 0 25px ' + window.zelosUsernameColor + '66';
          span.textContent = node.nodeValue;
          node.parentNode?.replaceChild(span, node);
        });
      };
      document.querySelectorAll('[data-zelos-colour]').forEach(span => { span.style.color = color; span.style.textShadow = '0 0 5px ' + color + 'bb, 0 0 13px ' + color + '99, 0 0 25px ' + color + '66'; });
      paintNames();
      if (!window.zelosNameColourObserver) {
        window.zelosNameColourObserver = new MutationObserver(paintNames);
        window.zelosNameColourObserver.observe(document.body, { childList: true, subtree: true });
      }
      const chip = document.getElementById('authBtn');
      if (chip) {
        chip.dataset.usernameColor = color;
        chip.style.color = color; chip.style.borderColor = color; chip.style.textShadow = '0 0 7px ' + color + 'bb, 0 0 16px ' + color + '88';
        if (!chip.dataset.colourObserver) {
          const observer = new MutationObserver(() => {
            const current = chip.dataset.usernameColor || '#F3F5F9';
            chip.style.color = current; chip.style.borderColor = current; chip.style.textShadow = '0 0 7px ' + current + 'bb, 0 0 16px ' + current + '88';
          });
          observer.observe(chip, { childList: true, subtree: true });
          chip.dataset.colourObserver = 'active';
        }
      }
      document.querySelectorAll('[data-username]').forEach(node => { node.style.color = color; node.style.textShadow = '0 0 5px ' + color + 'bb, 0 0 13px ' + color + '99, 0 0 25px ' + color + '66'; });
    } catch {}
  }

  window.zelosRefreshNameColour = applyUsernameColour;


  // Floating ZELOS AI helper: UI is local and the Gemini request is lazy (only on send).
  function setupZelosAI() {
    if (document.getElementById('zelosAiLauncher')) return;
    const launcher = document.createElement('button');
    launcher.id = 'zelosAiLauncher'; launcher.className = 'zelos-ai-launcher';
    launcher.type = 'button'; launcher.setAttribute('aria-label','Open ZELOS AI chat'); launcher.setAttribute('aria-expanded','false'); launcher.innerHTML = '<svg viewBox="0 0 24 24" aria-hidden="true" focusable="false"><path d="M20 11.5a7.5 7.5 0 0 1-7.5 7.5H5l1.7-3.4A7.5 7.5 0 1 1 20 11.5Z"/><path d="M8.5 11.5h7M8.5 14.5h4"/></svg>';
    const panel = document.createElement('section');
    panel.className = 'zelos-ai-window'; panel.hidden = true; panel.setAttribute('aria-label','ZELOS AI assistant');
    panel.innerHTML = '<header class="zelos-ai-head"><div><strong>ZELOS AI</strong><small>Help with ZELOS</small></div><button type="button" class="zelos-ai-close" aria-label="Close chat">×</button></header><div class="zelos-ai-messages" aria-live="polite"><div class="zelos-ai-bubble zelos-ai-bot">Hello! I can help you understand ZELOS, tournaments, registration, ZP and rewards.</div></div><div class="zelos-ai-prompts"><button type="button">How do I join a tournament?</button><button type="button">How do ZP work?</button></div><form class="zelos-ai-form"><input maxlength="1200" aria-label="Ask ZELOS AI" placeholder="Ask a question…" required><button type="submit">Send</button></form>';
    document.body.append(launcher,panel);
    const messages=panel.querySelector('.zelos-ai-messages'), form=panel.querySelector('form'), input=form.querySelector('input');
    const close=()=>{panel.hidden=true;launcher.setAttribute('aria-expanded','false');};
    const add=(value,kind)=>{const node=document.createElement('div');node.className='zelos-ai-bubble '+(kind==='user'?'zelos-ai-user':'zelos-ai-bot');node.textContent=value;messages.appendChild(node);messages.scrollTop=messages.scrollHeight;return node;};
    launcher.addEventListener('click',()=>{panel.hidden=!panel.hidden;launcher.setAttribute('aria-expanded',String(!panel.hidden));if(!panel.hidden)input.focus();});
    panel.querySelector('.zelos-ai-close').addEventListener('click',close);
    panel.querySelectorAll('.zelos-ai-prompts button').forEach(b=>b.addEventListener('click',()=>{input.value=b.textContent;form.requestSubmit();}));
    form.addEventListener('submit',async ev=>{
      ev.preventDefault();const message=input.value.trim();if(!message)return;
      add(message,'user');input.value='';const waiting=add('Thinking…','bot');const send=form.querySelector('button[type="submit"]');send.disabled=true;
      try{
        const response=await fetch('/api/assistant/chat',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({message})});
        const data=await response.json().catch(()=>({}));
        if(!response.ok)throw new Error(data.error||'The assistant is temporarily unavailable.');
        waiting.textContent=data.reply||'I could not prepare an answer. Please try again.';
      }catch(err){waiting.textContent=err.message||'Connection issue. Please try again.';}
      finally{send.disabled=false;messages.scrollTop=messages.scrollHeight;input.focus();}
    });
  }

  // Wait for the main page's inline app script to finish wiring its controls.
  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', () => { setupGoogleSignIn(); setupForgotPassword(); applyUsernameColour(); setupZelosAI(); });
  } else {
    setupGoogleSignIn(); setupForgotPassword(); applyUsernameColour(); setupZelosAI();
  }
})();