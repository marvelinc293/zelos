(() => {
  'use strict';

  // Seasonal header decorations are calculated from the visitor's local calendar.
  // No user setting or annual manual activation is required.
  const easterSunday = (year) => {
    const a = year % 19;
    const b = Math.floor(year / 100);
    const c = year % 100;
    const d = Math.floor(b / 4);
    const e = b % 4;
    const f = Math.floor((b + 8) / 25);
    const g = Math.floor((b - f + 1) / 3);
    const h = (19 * a + b - d - g + 15) % 30;
    const i = Math.floor(c / 4);
    const k = c % 4;
    const l = (32 + 2 * e + 2 * i - h - k) % 7;
    const m = Math.floor((a + 11 * h + 22 * l) / 451);
    const month = Math.floor((h + l - 7 * m + 114) / 31);
    const day = ((h + l - 7 * m + 114) % 31) + 1;
    return new Date(year, month - 1, day);
  };

  const dayNumber = (date) => Date.UTC(date.getFullYear(), date.getMonth(), date.getDate()) / 86400000;
  const between = (date, start, end) => {
    const value = dayNumber(date);
    return value >= dayNumber(start) && value <= dayNumber(end);
  };

  const seasonFor = (now) => {
    const year = now.getFullYear();
    const month = now.getMonth();
    const day = now.getDate();

    // New Year gets priority during the crossover between calendar years.
    if ((month === 11 && day >= 29) || (month === 0 && day <= 3)) return 'new-year';
    if (month === 11 && day >= 1 && day <= 28) return 'christmas';
    if (month === 1 && day >= 7 && day <= 15) return 'valentines';

    const easter = easterSunday(year);
    const easterStart = new Date(year, easter.getMonth(), easter.getDate() - 3);
    const easterEnd = new Date(year, easter.getMonth(), easter.getDate() + 1);
    if (between(now, easterStart, easterEnd)) return 'easter';

    return '';
  };

  const install = () => {
    const header = document.querySelector('.navbar');
    const inner = header?.querySelector('.nav-inner');
    if (!header || !inner || header.dataset.seasonalReady === 'true') return;
    header.dataset.seasonalReady = 'true';

    const style = document.createElement('style');
    style.textContent = `
      .navbar.seasonal-header{isolation:isolate;overflow:hidden}
      .navbar.seasonal-header .nav-inner{z-index:2}
      .seasonal-decor{position:absolute;inset:0;z-index:1;overflow:hidden;pointer-events:none}
      .seasonal-corner{position:absolute;top:5px;font-size:clamp(17px,2.2vw,27px);line-height:1;white-space:nowrap;filter:drop-shadow(0 2px 5px #0009);animation:seasonal-sway 3.8s ease-in-out infinite alternate}
      .seasonal-corner.left{left:7px}.seasonal-corner.right{right:7px}
      .seasonal-fall{position:absolute;top:-22px;left:var(--x);font-size:var(--size);opacity:var(--opacity);animation:seasonal-fall var(--duration) linear var(--delay) infinite}
      .seasonal-header.seasonal-christmas{border-bottom-color:rgba(255,255,255,.25);box-shadow:inset 0 -2px 16px rgba(255,255,255,.07)}
      .seasonal-header.seasonal-new-year{border-bottom-color:rgba(250,204,21,.42);box-shadow:inset 0 -2px 16px rgba(250,204,21,.08)}
      .seasonal-header.seasonal-easter{border-bottom-color:rgba(244,114,182,.35)}
      .seasonal-header.seasonal-valentines{border-bottom-color:rgba(244,63,94,.4);box-shadow:inset 0 -2px 16px rgba(244,63,94,.08)}
      @keyframes seasonal-fall{0%{transform:translate3d(0,-20px,0) rotate(0);opacity:0}12%{opacity:var(--opacity)}100%{transform:translate3d(18px,105px,0) rotate(220deg);opacity:0}}
      @keyframes seasonal-sway{from{transform:rotate(-5deg) translateY(0)}to{transform:rotate(5deg) translateY(3px)}}
      @media(prefers-reduced-motion:reduce){.seasonal-fall,.seasonal-corner{animation:none!important}.seasonal-fall{display:none}}
      @media(max-width:600px){.seasonal-corner{top:2px;font-size:17px}.seasonal-corner.left{left:2px}.seasonal-corner.right{right:2px}}
    `;
    document.head.appendChild(style);

    const layer = document.createElement('div');
    layer.className = 'seasonal-decor';
    layer.setAttribute('aria-hidden', 'true');
    header.appendChild(layer);

    const seasonalData = {
      christmas: { left: '🎄 ✨', right: '✨ 🎁', falling: '❄️' },
      'new-year': { left: '✨ 🎆', right: '🎇 ✨', falling: '✦' },
      easter: { left: '🐰 🥚', right: '🥚 🌷', falling: '🌸' },
      valentines: { left: '💗 🌹', right: '🌹 💗', falling: '💕' }
    };

    const render = () => {
      const season = seasonFor(new Date());
      layer.replaceChildren();
      header.classList.remove('seasonal-header', 'seasonal-christmas', 'seasonal-new-year', 'seasonal-easter', 'seasonal-valentines');
      if (!season) return;
      const data = seasonalData[season];
      header.classList.add('seasonal-header', 'seasonal-' + season);
      const left = document.createElement('span');
      left.className = 'seasonal-corner left';
      left.textContent = data.left;
      const right = document.createElement('span');
      right.className = 'seasonal-corner right';
      right.textContent = data.right;
      layer.append(left, right);

      // A light, decorative fall is confined to the header and never blocks controls.
      for (let i = 0; i < 18; i++) {
        const item = document.createElement('span');
        item.className = 'seasonal-fall';
        item.textContent = data.falling;
        item.style.setProperty('--x', (3 + ((i * 37) % 94)) + '%');
        item.style.setProperty('--size', (10 + (i % 4) * 3) + 'px');
        item.style.setProperty('--opacity', (0.42 + (i % 4) * 0.12).toFixed(2));
        item.style.setProperty('--duration', (3.5 + (i % 5) * 1.15) + 's');
        item.style.setProperty('--delay', (-((i * 0.83) % 8)) + 's');
        layer.appendChild(item);
      }
    };

    render();
    // Recheck at local midnight so a page left open changes season automatically.
    const scheduleMidnight = () => {
      const now = new Date();
      const next = new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1, 0, 0, 2);
      window.setTimeout(() => { render(); scheduleMidnight(); }, Math.max(1000, next.getTime() - now.getTime()));
    };
    scheduleMidnight();
  };

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', install, { once: true });
  else install();
})();