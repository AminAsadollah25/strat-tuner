'use strict';
/* A headstock (six in line, or three a side) drawn in SVG with generated textures: lacquered
   maple with grain and gloss, a rosewood fretboard, chrome tuners, wound
   and plain strings wrapped around their posts, a bone nut and a string
   tree. Generic shape: not any maker's trademarked outline. */
window.Headstock = (function () {
  const KX = i => 64 + i * 51;   /* tuner x, string 6 to string 1 */
  const POST_Y = 62;
  const BTN_Y = 4;
  const NUT_X = 10;
  const nutY = i => 70 + i * 8.4;
  const GAUGE = [2.5, 2.1, 1.75, 1.3, 1.0, 0.8];   /* string thickness */
  const WOUND = [true, true, true, false, false, false];
  const BODY = 'M10 50 C40 46 70 46 100 45 L250 41 C298 37 334 29 351 46 C367 63 358 99 325 107 C272 119 176 118 124 116 C76 114 42 121 10 121 Z';

  /* seeded random so the wood looks the same on every visit */
  const rng = seed => () => { seed = (seed * 16807) % 2147483647; return seed / 2147483647; };

  function wood(w, h, o) {
    const c = document.createElement('canvas');
    c.width = w; c.height = h;
    const g = c.getContext('2d'), r = rng(o.seed);
    const base = g.createLinearGradient(0, 0, 0, h);
    o.base.forEach((col, k) => base.addColorStop(k / (o.base.length - 1), col));
    g.fillStyle = base;
    g.fillRect(0, 0, w, h);
    /* figure: soft light and dark bands across the grain */
    for (let x = 0; x < w; x += 4) {
      const a = o.figure * Math.sin(x * 0.05 + Math.sin(x * 0.011) * 2.2);
      g.fillStyle = a > 0 ? `rgba(255,236,200,${a})` : `rgba(60,28,8,${-a})`;
      g.fillRect(x, 0, 4, h);
    }
    /* grain lines along the length */
    for (let k = 0; k < o.lines; k++) {
      const y0 = r() * h, amp = 0.5 + r() * 3.5, f = 0.002 + r() * 0.006, ph = r() * 6.3, drift = (r() - 0.5) * 10;
      g.strokeStyle = `rgba(${o.grain},${0.04 + r() * o.grainAlpha})`;
      g.lineWidth = 0.5 + r() * 1.8;
      g.beginPath();
      for (let x = 0; x <= w; x += 8) {
        const y = y0 + amp * Math.sin(x * f + ph) + drift * x / w;
        x ? g.lineTo(x, y) : g.moveTo(x, y);
      }
      g.stroke();
    }
    /* pores */
    for (let k = 0; k < o.pores; k++) {
      g.fillStyle = `rgba(${o.grain},${0.08 + r() * 0.18})`;
      g.fillRect(r() * w, r() * h, 1.5 + r() * 3, 0.6 + r() * 0.6);
    }
    /* lacquer: gloss on top, falloff below */
    const gl = g.createLinearGradient(0, 0, 0, h);
    gl.addColorStop(0, 'rgba(255,255,255,.22)');
    gl.addColorStop(0.16, 'rgba(255,255,255,.06)');
    gl.addColorStop(0.45, 'rgba(255,255,255,0)');
    gl.addColorStop(0.85, 'rgba(0,0,0,.14)');
    gl.addColorStop(1, 'rgba(0,0,0,.32)');
    g.fillStyle = gl;
    g.fillRect(0, 0, w, h);
    return c;
  }

  let canvases = null, textures = null;
  function woodCanvases() {
    if (!canvases) canvases = {
      maple: wood(1200, 330, { seed: 7, base: ['#e6ad5e', '#cf9143', '#b26f2c'], figure: 0.045, lines: 240, grain: '92,48,14', grainAlpha: 0.14, pores: 900 }),
      rose: wood(260, 200, { seed: 19, base: ['#4a2c1b', '#3a2215', '#2a170e'], figure: 0.02, lines: 120, grain: '15,7,3', grainAlpha: 0.35, pores: 500 }),
    };
    return canvases;
  }
  function getTextures() {
    if (!textures) { const c = woodCanvases(); textures = { maple: c.maple.toDataURL('image/jpeg', 0.86), rose: c.rose.toDataURL('image/jpeg', 0.86) }; }
    return textures;
  }

  /* Two layouts share everything but geometry. Each string i gets a post,
     a button and a side (-1: button above the headstock, +1: below). */
  const LAYOUTS = {
    /* six in line, Strat/Tele style */
    six: {
      body: BODY,
      viewBox: '-36 -62 396 190',
      wood: [8, 28, 362, 96],
      post: i => ({ x: KX(i), y: POST_Y, side: -1, btn: BTN_Y, housing: 33 }),
      tree: true,
      logo: [268, 92, 'row'],
      decal: '<g opacity=".8" transform="translate(286 92)"><path d="M0 9c-3-3-7-8-7-12 0-3.4 3-5.6 7-5.6s7 2.2 7 5.6c0 4-4 9-7 12z" fill="#d8b25a"/><text x="-12" y="4" font-size="11" font-weight="700" fill="#d8b25a" text-anchor="end" font-family="Vazirmatn, system-ui, sans-serif">تیونر</text></g>',
    },
    /* three a side, as on most set-neck electrics and acoustics: the E
       strings take the posts nearest the nut, D and G the farthest */
    twin: {
      body: 'M10 52 C22 46 32 38 50 35 L186 30 C210 28 228 40 230 62 C232 76 224 84 224 91 C224 98 232 106 230 120 C228 142 210 154 186 152 L50 147 C32 144 22 136 10 130 Z',
      viewBox: '-36 -46 274 274',
      wood: [8, 26, 228, 132],
      chip: 52,
      post: i => i < 3
        ? { x: 70 + i * 50, y: 58, side: -1, btn: 10, housing: 24 }
        : { x: 70 + (5 - i) * 50, y: 124, side: 1, btn: 172, housing: 142 },
      tree: false,
      logo: [204, 90, 'col'],
      decal: '<g opacity=".8" transform="translate(204 91)"><path d="M0 -3c-2.4-2.4-5.6-6.4-5.6-9.6 0-2.7 2.4-4.5 5.6-4.5s5.6 1.8 5.6 4.5c0 3.2-3.2 7.2-5.6 9.6z" fill="#d8b25a"/><text x="0" y="12" font-size="10" font-weight="700" fill="#d8b25a" text-anchor="middle" font-family="Vazirmatn, system-ui, sans-serif">تیونر</text></g>',
    },
  };

  /* chipsOnly: the 3D view draws the instrument; the SVG keeps only the
     labels and tap targets over it (and empty string groups for state) */
  function build(svg, notes, names, fa, type = 'six', opts = {}) {
    const L = LAYOUTS[type] || LAYOUTS.six, P = notes.map((m, i) => L.post(i));
    if (opts.chipsOnly) return finish(svg, L, `<defs><filter id="halo" x="-100%" y="-100%" width="300%" height="300%"><feGaussianBlur stdDeviation="4"/></filter></defs>`
      + notes.map((m, i) => `<g class="hs-string" data-s="${i}"></g>`).join('') + keysSVG(L, P, notes, names, fa, false));
    const t = getTextures();
    const [wx, wy, ww, wh] = L.wood;
    let s = `<defs>
      <linearGradient id="chrome" x1="0" x2="1"><stop offset="0" stop-color="#585858"/><stop offset=".32" stop-color="#f6f6f6"/><stop offset=".52" stop-color="#9c9c9c"/><stop offset=".74" stop-color="#e9e9e9"/><stop offset="1" stop-color="#666"/></linearGradient>
      <linearGradient id="chromeV" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#fafafa"/><stop offset=".45" stop-color="#a5a5a5"/><stop offset=".7" stop-color="#e2e2e2"/><stop offset="1" stop-color="#5a5a5a"/></linearGradient>
      <radialGradient id="washer" cx=".38" cy=".34" r=".75"><stop offset="0" stop-color="#ffffff"/><stop offset=".45" stop-color="#c4c4c4"/><stop offset="1" stop-color="#555"/></radialGradient>
      <radialGradient id="btn" cx=".36" cy=".3" r=".85"><stop offset="0" stop-color="#ffffff"/><stop offset=".35" stop-color="#dcdcdc"/><stop offset=".75" stop-color="#8a8a8a"/><stop offset="1" stop-color="#4c4c4c"/></radialGradient>
      <linearGradient id="bone" x1="0" x2="1"><stop offset="0" stop-color="#c9bc9e"/><stop offset=".5" stop-color="#f5eedc"/><stop offset="1" stop-color="#bfb092"/></linearGradient>
      <linearGradient id="fade" x1="0" x2="1"><stop offset="0" stop-color="#fff" stop-opacity="0"/><stop offset=".6" stop-color="#fff"/></linearGradient>
      <mask id="neckFade"><rect x="-36" y="40" width="48" height="90" fill="url(#fade)"/></mask>
      <clipPath id="hsClip"><path d="${L.body}"/></clipPath>
      <filter id="soft" x="-20%" y="-40%" width="140%" height="180%"><feGaussianBlur stdDeviation="5"/></filter>
      <filter id="halo" x="-100%" y="-100%" width="300%" height="300%"><feGaussianBlur stdDeviation="4"/></filter>
    </defs>`;

    /* shadow on the "table" */
    s += `<path d="${L.body}" transform="translate(4 9)" fill="#000" opacity=".55" filter="url(#soft)"/>`;

    /* tuner housings and shafts sit behind the edge of the headstock */
    P.forEach(p => {
      const sy = p.side < 0 ? p.btn + 9 : p.housing + 14, sh = p.side < 0 ? p.housing - p.btn - 5 : p.btn - p.housing - 21;
      const hl = p.side < 0 ? p.housing : p.housing + 14;
      s += `<rect x="${p.x - 2.2}" y="${sy}" width="4.4" height="${sh}" fill="url(#chrome)"/>
        <rect x="${p.x - 8}" y="${p.housing}" width="16" height="17" rx="2.5" fill="url(#chrome)" stroke="rgba(0,0,0,.45)" stroke-width=".6"/>
        <rect x="${p.x - 8}" y="${hl}" width="16" height="3" rx="1.5" fill="rgba(255,255,255,.5)"/>`;
    });

    /* fretboard and first fret, fading into the screen edge */
    s += `<g mask="url(#neckFade)">
        <image href="${t.rose}" x="-36" y="61" width="50" height="58" preserveAspectRatio="none"/>
        <rect x="-36" y="61" width="50" height="58" fill="none" stroke="rgba(0,0,0,.5)" stroke-width=".8"/>
        <rect x="-16" y="60.5" width="2.6" height="59" fill="url(#chrome)"/>
      </g>`;

    /* the headstock itself */
    s += `<image href="${t.maple}" x="${wx}" y="${wy}" width="${ww}" height="${wh}" preserveAspectRatio="none" clip-path="url(#hsClip)"/>
      <path d="${L.body}" fill="none" stroke="rgba(30,14,4,.7)" stroke-width="1.4"/>
      <path d="${L.body}" fill="none" stroke="rgba(255,236,200,.35)" stroke-width=".7" transform="translate(0 .9)" clip-path="url(#hsClip)"/>`;

    /* decal: the app's own mark */
    s += L.decal;

    /* washers and posts */
    P.forEach(p => {
      s += `<circle cx="${p.x + .8}" cy="${p.y + 1.6}" r="8.6" fill="rgba(0,0,0,.35)"/>
        <circle cx="${p.x}" cy="${p.y}" r="8.2" fill="url(#washer)" stroke="rgba(0,0,0,.5)" stroke-width=".5"/>
        <circle cx="${p.x}" cy="${p.y}" r="4.6" fill="url(#chromeV)" stroke="rgba(0,0,0,.55)" stroke-width=".5"/>
        <line x1="${p.x - 3.6}" y1="${p.y}" x2="${p.x + 3.6}" y2="${p.y}" stroke="#2a2a2a" stroke-width="1.1"/>`;
    });

    /* strings: from off-screen over the fret and nut, wound onto the inner
       side of each post */
    const touch = p => [p.x - 3, p.y - p.side * 3];
    P.forEach((p, i) => {
      const yn = nutY(i), w = GAUGE[i], [cx, cy] = touch(p);
      const d = `M-36 ${yn} L${NUT_X + 3} ${yn} L${cx} ${cy}`;
      const flip = p.side > 0 ? ` transform="translate(0 ${2 * p.y}) scale(1 -1)"` : '';
      const coil = `M${p.x - 5.2} ${p.y + 1.5} A5.4 5.4 0 1 1 ${p.x + 2} ${p.y + 5}`;
      s += `<g class="hs-string" data-s="${i}">
          <path d="${d}" fill="none" stroke="rgba(0,0,0,.45)" stroke-width="${w + .8}" transform="translate(.6 1.4)"/>
          <path class="hs-metal" d="${d}" fill="none" stroke="${WOUND[i] ? '#c7b291' : '#d9d6d0'}" stroke-width="${w}"/>
          ${WOUND[i] ? `<path d="${d}" fill="none" stroke="rgba(60,40,20,.55)" stroke-width="${w}" stroke-dasharray=".45 .75"/>` : ''}
          <path d="${d}" fill="none" stroke="rgba(255,255,255,.65)" stroke-width="${Math.max(.25, w * .28)}" transform="translate(0 ${-w * .22})"/>
          <path class="hs-glow" d="${d}" fill="none" stroke-width="${w + .6}"/>
          <g${flip}>
            <path d="${coil}" fill="none" stroke="${WOUND[i] ? '#b9a27f' : '#cfcac2'}" stroke-width="${Math.max(1, w * .9)}"/>
            <path d="${coil}" fill="none" stroke="rgba(0,0,0,.35)" stroke-width=".5" transform="translate(0 1.2)"/>
          </g>
        </g>`;
    });

    /* bone nut with slots */
    s += `<rect x="${NUT_X - 2}" y="58" width="7" height="68" rx="1.6" fill="url(#bone)" stroke="rgba(0,0,0,.4)" stroke-width=".6"/>`;
    notes.forEach((m, i) => { s += `<rect x="${NUT_X - 2}" y="${nutY(i) - .6}" width="7" height="1.2" fill="rgba(60,40,20,.5)"/>`; });

    /* string tree over the two thinnest strings (six in line only) */
    if (L.tree) {
      const tx = 210, yAt = i => { const [cx, cy] = touch(P[i]); return nutY(i) + (cy - nutY(i)) * (tx - NUT_X) / (cx - NUT_X); };
      const y1 = yAt(4) - 3, y2 = yAt(5) + 3;
      s += `<rect x="${tx - 5}" y="${y1}" width="10" height="${y2 - y1}" rx="4" fill="url(#chrome)" stroke="rgba(0,0,0,.5)" stroke-width=".6"/>
        <circle cx="${tx}" cy="${(y1 + y2) / 2}" r="2" fill="url(#washer)" stroke="rgba(0,0,0,.5)" stroke-width=".4"/>`;
    }

    return finish(svg, L, s + keysSVG(L, P, notes, names, fa, true));
  }

  /* tuner buttons with labels: the tappable keys. The label sits on the
     far side of the button, away from the headstock. */
  function keysSVG(L, P, notes, names, fa, drawButtons) {
    let s = '';
    notes.forEach((m, i) => {
      const { x, y, btn, side } = P[i], name = names[m % 12], oct = Math.floor(m / 12) - 1;
      const gap = L.chip || 60, cy = side < 0 ? btn - gap : btn + gap - 36;
      const hy = side < 0 ? cy - 6 : y - 10, hh = side < 0 ? y + 10 - hy : cy + 42 - hy;
      s += `<g class="key" data-i="${i}" tabindex="0" role="button" aria-label="سیم ${fa(6 - i)}، ${name}">
          <rect class="key-hit" x="${x - 25}" y="${hy}" width="50" height="${hh}"/>
          <circle class="key-halo" cx="${x}" cy="${btn}" r="15" filter="url(#halo)"/>
          ${drawButtons ? `<ellipse cx="${x + .8}" cy="${btn + 1.8}" rx="9.6" ry="12.4" fill="rgba(0,0,0,.45)"/>
          <ellipse class="key-btn" cx="${x}" cy="${btn}" rx="9.2" ry="12" fill="url(#btn)"/>
          <ellipse cx="${x - 2.6}" cy="${btn - 4.6}" rx="2.6" ry="4" fill="rgba(255,255,255,.75)"/>` : ''}
          <rect class="key-chip" x="${x - 22}" y="${cy}" width="44" height="36" rx="10"/>
          <text class="key-note" x="${x}" y="${cy + 14}">${name}<tspan dy="4">${oct}</tspan></text>
          <text class="key-val" x="${x}" y="${cy + 28.5}"></text>
          <g class="key-check"><circle cx="${x + 19}" cy="${cy + 3}" r="7"/><path d="M${x + 15.6} ${cy + 3}l2.3 2.3 4.3-4.5"/></g>
        </g>`;
    });
    return s;
  }

  function finish(svg, L, s) {
    svg.setAttribute('viewBox', L.viewBox);
    svg.dataset.type = L === LAYOUTS.twin ? 'twin' : 'six';
    svg.innerHTML = s;
    return {
      keys: [...svg.querySelectorAll('.key')],
      strings: [...svg.querySelectorAll('.hs-string')],
    };
  }

  return { build, geom: { LAYOUTS, KX, NUT_X, nutY, GAUGE, WOUND, woodCanvases } };
})();
