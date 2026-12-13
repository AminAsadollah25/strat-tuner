'use strict';

/* ---------- data ---------- */
const NAMES = ['C', 'D♭', 'D', 'E♭', 'E', 'F', 'G♭', 'G', 'A♭', 'A', 'B♭', 'B'];
/* MIDI notes, string 6 (thickest) to string 1 */
const TUNINGS = [
  { id: 'std', name: 'استاندارد', notes: [40, 45, 50, 55, 59, 64] },
  { id: 'eb', name: 'نیم‌پرده پایین', notes: [39, 44, 49, 54, 58, 63] },
  { id: 'd', name: 'یک پرده پایین', notes: [38, 43, 48, 53, 57, 62] },
  { id: 'dropd', name: 'Drop D', notes: [38, 45, 50, 55, 59, 64] },
  { id: 'dropc', name: 'Drop C', notes: [36, 43, 48, 53, 57, 62] },
  { id: 'openg', name: 'Open G', notes: [38, 43, 50, 55, 59, 62] },
  { id: 'dadgad', name: 'DADGAD', notes: [38, 45, 50, 55, 57, 62] },
];
const IN_TUNE = 3;      // cents: one threshold everywhere
const NEAR = 15;        // cents: amber beyond IN_TUNE, red beyond this
const HOLD = 400;       // ms without readings before the display dims
const FORGET = 8000;    // ms before a held reading is cleared
const LOCK_IN = 800;    // ms a string must stay in tune to count as tuned

const $ = s => document.querySelector(s);
const fa = n => String(n).replace(/\d/g, d => '۰۱۲۳۴۵۶۷۸۹'[d]);
const store = {
  get(k, d) { try { const v = localStorage.getItem('tuner.' + k); return v == null ? d : JSON.parse(v); } catch { return d; } },
  set(k, v) { try { localStorage.setItem('tuner.' + k, JSON.stringify(v)); } catch { /* private mode */ } },
};

const state = {
  tuning: TUNINGS.find(t => t.id === store.get('tuning', 'std')) || TUNINGS[0],
  a4: store.get('a4', 440),
  deviceId: store.get('device', null),
  tick: store.get('tick', true),
  locked: null,
  guided: false,
  on: false,
  done: [false, false, false, false, false, false],
};
const freq = m => state.a4 * Math.pow(2, (m - 69) / 12);
const cents = (f, ref) => 1200 * Math.log2(f / ref);
const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));
const fmtCents = c => { const r = Math.round(c); return (r > 0 ? '+' : r < 0 ? '−' : '') + Math.abs(r); };
const noteHTML = m => `${NAMES[m % 12]}<small>${Math.floor(m / 12) - 1}</small>`;

/* ---------- what is on screen ---------- */
const view = { mode: null, string: null, cents: 0, at: -1e9 };
let readings = [];
let hist = [], polyHist = [], lastPitchAt = -1e9, lastStrumAt = -1e9;
let level = 0, muteUntil = 0;
let holdStart = null, holdString = null, doneAt = -1e9, doneString = null, cheerUntil = -1e9;

/* ---------- audio ---------- */
let ctx = null, stream = null, source = null, tap = null, sink = null, scope = null, worker = null, wakeLock = null;

function setSession(type) {
  /* iOS 17+: plays through the silent switch and keeps tones at full volume */
  try { if (navigator.audioSession) navigator.audioSession.type = type; } catch { /* unsupported */ }
}

function audioCtx() {
  if (!ctx) {
    const AC = window.AudioContext || window.webkitAudioContext;
    ctx = new AC({ latencyHint: 'interactive' });
  }
  if (ctx.state !== 'running') ctx.resume().catch(() => {});
  return ctx;
}

const targets = () => state.tuning.notes.map(freq);

async function ensureGraph(c) {
  if (tap) return;
  worker = new Worker('worker.js');
  worker.onmessage = e => e.data.forEach(handle);
  worker.postMessage({ type: 'init', sampleRate: c.sampleRate, targets: targets() });
  sink = c.createGain();
  sink.gain.value = 0;
  sink.connect(c.destination);
  scope = c.createAnalyser();
  scope.fftSize = 2048;
  scope.connect(sink);
  if (c.audioWorklet && window.AudioWorkletNode) {
    try {
      await c.audioWorklet.addModule('capture-worklet.js');
      tap = new AudioWorkletNode(c, 'capture', { numberOfInputs: 1, numberOfOutputs: 1, channelCount: 1, channelCountMode: 'explicit' });
      tap.port.onmessage = e => worker.postMessage({ type: 'audio', samples: e.data }, [e.data.buffer]);
    } catch { tap = null; }
  }
  if (!tap) { /* older browsers */
    tap = c.createScriptProcessor(2048, 1, 1);
    tap.onaudioprocess = e => { const d = e.inputBuffer.getChannelData(0).slice(); worker.postMessage({ type: 'audio', samples: d }, [d.buffer]); };
  }
  tap.connect(sink);
}

function releaseStream() {
  if (source) { source.disconnect(); source = null; }
  if (stream) { stream.getTracks().forEach(t => { t.onended = null; t.stop(); }); stream = null; }
}

async function startMic() {
  setSession('play-and-record');
  const c = audioCtx();
  try {
    if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) throw Object.assign(new Error('unsupported'), { name: 'Unsupported' });
    const audio = { echoCancellation: false, noiseSuppression: false, autoGainControl: false };
    if (state.deviceId) audio.deviceId = { ideal: state.deviceId };
    const next = await navigator.mediaDevices.getUserMedia({ audio });
    releaseStream();
    stream = next;
    await ensureGraph(c);
    source = c.createMediaStreamSource(stream);
    source.connect(tap);
    source.connect(scope);
    stream.getAudioTracks()[0].onended = () => { if (state.on) { toast('میکروفون قطع شد'); stopMic(); } };
    state.on = true;
    hideToast();
    keepAwake();
    listDevices();
  } catch (e) {
    setSession('auto');
    state.on = false;
    toast(e.name === 'NotAllowedError' || e.name === 'SecurityError'
      ? 'دسترسی به میکروفون بسته‌ست. از تنظیمات مرورگر اجازه بده.'
      : e.name === 'NotFoundError' ? 'میکروفونی پیدا نشد.'
      : 'میکروفون باز نشد. با Safari یا Chrome امتحان کن.');
  }
  syncMic();
}

function stopMic() {
  releaseStream();
  state.on = false;
  view.mode = null;
  setSession('auto');
  if (wakeLock) { wakeLock.release().catch(() => {}); wakeLock = null; }
  syncMic();
}

async function keepAwake() {
  try {
    if ('wakeLock' in navigator && state.on && document.visibilityState === 'visible' && !wakeLock) {
      wakeLock = await navigator.wakeLock.request('screen');
      wakeLock.addEventListener('release', () => { wakeLock = null; });
    }
  } catch { /* not allowed: fine */ }
}

async function listDevices() {
  try {
    const devs = (await navigator.mediaDevices.enumerateDevices()).filter(d => d.kind === 'audioinput');
    const sel = $('#device'), cur = stream && stream.getAudioTracks()[0].getSettings().deviceId;
    sel.textContent = '';
    devs.forEach((d, i) => sel.add(new Option(d.label || `ورودی ${fa(i + 1)}`, d.deviceId, false, d.deviceId === cur)));
    $('#deviceRow').hidden = devs.length < 2;
  } catch { /* ignore */ }
}

/* a soft plucked reference tone */
function pluckTone(f, t) {
  const c = audioCtx(), out = c.createGain();
  out.gain.value = 0.9;
  out.connect(c.destination);
  [1, 0.5, 0.28, 0.16, 0.08].forEach((amp, k) => {
    const o = c.createOscillator(), g = c.createGain(), dur = 2.4 - k * 0.3;
    o.frequency.value = f * (k + 1);
    g.gain.setValueAtTime(0, t);
    g.gain.linearRampToValueAtTime(amp * 0.2, t + 0.008);
    g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
    o.connect(g).connect(out);
    o.start(t);
    o.stop(t + dur + 0.05);
  });
}

/* the short "tuned" confirmation */
function chime() {
  if (navigator.vibrate) navigator.vibrate(18);
  if (!state.tick || !ctx) return;
  const t = ctx.currentTime + 0.01;
  [[1568, 0.09], [2349, 0.05]].forEach(([f, a], k) => {
    const o = ctx.createOscillator(), g = ctx.createGain();
    o.frequency.value = f;
    g.gain.setValueAtTime(0, t + k * 0.07);
    g.gain.linearRampToValueAtTime(a, t + k * 0.07 + 0.005);
    g.gain.exponentialRampToValueAtTime(0.0001, t + k * 0.07 + 0.25);
    o.connect(g).connect(ctx.destination);
    o.start(t + k * 0.07);
    o.stop(t + k * 0.07 + 0.3);
  });
  muteUntil = performance.now() + 420;
}

function playReference() {
  if (!state.on) setSession('playback');
  const c = audioCtx(), t = c.currentTime + 0.04, notes = state.tuning.notes;
  const now = performance.now();
  const i = state.locked !== null ? state.locked : (view.mode === 'pitch' && now - view.at < FORGET ? view.string : null);
  const seq = i !== null ? [i] : notes.map((_, k) => k);
  seq.forEach((k, n) => {
    pluckTone(freq(notes[k]), t + n * 0.5);
    setTimeout(() => ping(k), 40 + n * 500);
  });
  muteUntil = now + 2700 + (seq.length - 1) * 500;
  hist = []; polyHist = []; holdStart = null;
}

/* ---------- analysis events ---------- */
function handle(e) {
  if (e.type === 'level') { level = e.rms; return; }
  const now = performance.now();
  if (!state.on || now < muteUntil) return;
  if (e.type === 'pitch') onPitch(e.f, now);
  else if (e.type === 'strum') onStrum(e.res, now);
}

function onPitch(f, now) {
  if (now - lastPitchAt > 350 || (hist.length && Math.abs(cents(f, hist[hist.length - 1])) > 60)) hist = [];
  lastPitchAt = now;
  hist.push(f);
  if (hist.length > 5) hist.shift();
  if (hist.length < 2) return;
  const fm = [...hist].sort((a, b) => a - b)[hist.length >> 1];
  const notes = state.tuning.notes;
  let i = state.locked;
  if (i === null) {
    i = 0;
    notes.forEach((m, k) => { if (Math.abs(cents(fm, freq(m))) < Math.abs(cents(fm, freq(notes[i])))) i = k; });
  }
  let c = cents(fm, freq(notes[i]));
  if (state.locked !== null) { /* a locked string may be read on its octave */
    const o = Math.round(c / 1200);
    if (o && Math.abs(c - o * 1200) < 100) c -= o * 1200;
    /* far from the chosen string: another string is ringing, not this one */
    if (Math.abs(c) > 250) return;
  }
  Object.assign(view, { mode: 'pitch', string: i, cents: c, at: now });
  readings[i] = { c, approx: false, at: now };
  if (Math.abs(c) <= IN_TUNE) {
    if (holdString !== i || holdStart === null) { holdString = i; holdStart = now; }
  } else {
    holdStart = null;
    if (state.done[i] && Math.abs(c) > IN_TUNE + 4) state.done[i] = false;
  }
}

function onStrum(res, now) {
  if (now - lastStrumAt > 1500) polyHist = [];
  lastStrumAt = now;
  hist = []; holdStart = null;
  polyHist.push(res);
  if (polyHist.length > 5) polyHist.shift();
  state.tuning.notes.forEach((m, i) => {
    const got = polyHist.map(r => r[i]).filter(Boolean).sort((p, q) => p.f - q.f);
    if (got.length) {
      const g = got[got.length >> 1], c = cents(g.f, freq(m));
      readings[i] = { c, approx: g.approx, at: now };
      if (state.done[i] && Math.abs(c) > IN_TUNE + 6) state.done[i] = false;
    }
  });
  Object.assign(view, { mode: 'strum', string: null, at: now });
}

/* a string stayed in tune long enough */
function complete(i, now) {
  state.done[i] = true;
  doneAt = now; doneString = i;
  chime();
  if (!state.guided) return;
  const next = nextUndone(i);
  if (next < 0) {
    state.guided = false;
    cheerUntil = now + 4000;
    lock(null);
    syncGuide();
  } else setTimeout(() => { if (state.guided) lock(next); }, 900);
}
function nextUndone(from) {
  for (let k = 1; k <= 6; k++) { const j = (from + k) % 6; if (!state.done[j]) return j; }
  return -1;
}

/* ---------- headstock ---------- */
const KX = i => 62 + i * 51;          /* key / post x */
const POST_Y = 62, KEY_Y = 14;
function buildHeadstock() {
  const svg = $('#headstock'), notes = state.tuning.notes;
  let s = `<defs>
    <linearGradient id="wood" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#46301f"/><stop offset=".55" stop-color="#2e1f14"/><stop offset="1" stop-color="#1e140d"/></linearGradient>
    <radialGradient id="metal" cx=".35" cy=".35" r=".8"><stop offset="0" stop-color="#f3eee6"/><stop offset=".6" stop-color="#a59b90"/><stop offset="1" stop-color="#5e5650"/></radialGradient>
  </defs>
  <path class="hs-body" d="M8 52 Q30 47 60 46 L262 42 C300 40 338 34 350 54 C360 72 350 98 322 104 C262 116 160 120 8 118 Z"/>
  <rect class="hs-nut" x="8" y="52" width="6" height="66" rx="1.5"/>`;
  notes.forEach((m, i) => {
    s += `<line class="hs-string" data-s="${i}" x1="14" y1="${64 + i * 10}" x2="${KX(i)}" y2="${POST_Y}"/>`;
  });
  notes.forEach((m, i) => {
    const x = KX(i);
    s += `<rect x="${x - 3}" y="${KEY_Y + 14}" width="6" height="${POST_Y - KEY_Y - 18}" rx="2" fill="#6e655d"/>
    <circle class="hs-post" cx="${x}" cy="${POST_Y}" r="6"/>
    <g class="key" data-i="${i}" tabindex="0" role="button" aria-label="سیم ${fa(6 - i)}، ${NAMES[m % 12]}">
      <circle class="key-hit" cx="${x}" cy="${KEY_Y}" r="25"/>
      <circle class="key-btn" cx="${x}" cy="${KEY_Y}" r="18"/>
      <text class="key-note" x="${x}" y="${KEY_Y + 1}">${NAMES[m % 12]}<tspan dy="4">${Math.floor(m / 12) - 1}</tspan></text>
      <text class="key-val" x="${x}" y="${KEY_Y - 24}"></text>
      <g class="key-check"><circle cx="${x + 14}" cy="${KEY_Y - 13}" r="7"/><path d="M${x + 10.5} ${KEY_Y - 13}l2.4 2.4 4.4-4.6"/></g>
    </g>`;
  });
  svg.innerHTML = s;
  svg.querySelectorAll('.key').forEach(k => {
    const i = +k.dataset.i;
    const act = () => {
      if (state.guided) lock(i);
      else lock(state.locked === i ? null : i);
    };
    k.addEventListener('click', act);
    k.addEventListener('keydown', e => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); act(); } });
  });
  keyEls = [...svg.querySelectorAll('.key')];
  stringEls = [...svg.querySelectorAll('.hs-string')];
}
let keyEls = [], stringEls = [];

function resetTuning() {
  buildHeadstock();
  readings = [];
  hist = []; polyHist = []; holdStart = null;
  state.done = state.tuning.notes.map(() => false);
  view.mode = null;
  cache.clear();
  $('#tuningName').textContent = state.tuning.name + (state.a4 !== 440 ? ` · ${fa(state.a4)}` : '');
  if (worker) worker.postMessage({ type: 'targets', targets: targets() });
  if (state.guided) lock(nextUndone(-1));
  syncGuide();
}

function lock(i) {
  if (i !== null && view.mode && view.string !== i) view.mode = null; /* show the new target at once */
  state.locked = i;
  hist = []; holdStart = null;
}

function setGuided(on) {
  state.guided = on;
  if (on) {
    if (state.done.every(Boolean)) state.done = state.done.map(() => false);
    lock(nextUndone(-1));
  } else lock(null);
  syncGuide();
}
function syncGuide() {
  const b = $('#guide');
  b.setAttribute('aria-pressed', String(state.guided));
  $('#guideText').textContent = state.guided ? `${fa(state.done.filter(Boolean).length)}/${fa(6)}` : 'راهنما';
}

function ping(i) {
  const el = keyEls[i];
  if (!el) return;
  el.classList.remove('ping');
  void el.getBBox();
  el.classList.add('ping');
  setTimeout(() => el.classList.remove('ping'), 600);
}

/* ---------- live string (waveform) ---------- */
const wave = $('#wave'), wctx = wave.getContext('2d');
let wbuf = null;
function sizeWave() {
  const r = wave.getBoundingClientRect(), d = Math.min(2, devicePixelRatio || 1);
  wave.width = Math.max(1, Math.round(r.width * d));
  wave.height = Math.max(1, Math.round(r.height * d));
}
addEventListener('resize', sizeWave);
function drawWave(color, live) {
  const w = wave.width, h = wave.height, mid = h / 2, d = Math.min(2, devicePixelRatio || 1);
  wctx.clearRect(0, 0, w, h);
  wctx.lineWidth = 2 * d;
  wctx.strokeStyle = color;
  wctx.shadowColor = color;
  wctx.shadowBlur = live ? 10 * d : 0;
  wctx.beginPath();
  if (state.on && scope) {
    if (!wbuf) wbuf = new Float32Array(scope.fftSize);
    scope.getFloatTimeDomainData(wbuf);
    let start = 0;
    for (let i = 1; i < wbuf.length / 2; i++) if (wbuf[i - 1] < 0 && wbuf[i] >= 0) { start = i; break; }
    const n = 900;
    let peak = 0;
    for (let i = 0; i < n; i++) peak = Math.max(peak, Math.abs(wbuf[start + i] || 0));
    const g = (h * 0.42) / Math.max(peak, 0.06);
    for (let x = 0; x <= w; x += 2) {
      const k = Math.floor((x / w) * (n - 1)), taper = Math.sin(Math.PI * x / w);
      const y = mid - (wbuf[start + k] || 0) * g * taper;
      x ? wctx.lineTo(x, y) : wctx.moveTo(x, y);
    }
  } else { wctx.moveTo(0, mid); wctx.lineTo(w, mid); }
  wctx.stroke();
}

/* ---------- render ---------- */
const cache = new Map();
const put = (key, el, fn, v) => { if (cache.get(key) !== v) { cache.set(key, v); fn(el, v); } };
const text = (el, v) => { el.textContent = v; };
const html = (el, v) => { el.innerHTML = v; };
const attr = name => (el, v) => el.setAttribute(name, v);
const app = $('#app');
const el = { note: $('#note'), cents: $('#cents'), hint: $('#hintText'), icon: $('#hintIcon use'), hold: $('#hold'), stripes: $('#stripes'), mic: $('#mic') };
let stripePos = 0, lastFrame = 0, holdShown = 0;

function frame(now) {
  requestAnimationFrame(frame);
  const dt = Math.min(0.05, (now - (lastFrame || now)) / 1000);
  lastFrame = now;
  const age = now - view.at;
  const mode = !state.on ? 'idle' : view.mode && age < FORGET ? view.mode : 'wait';
  const live = age < HOLD;
  const notes = state.tuning.notes;
  const target = state.locked;
  let note = '', centsTxt = '', hint = '', icon = '#i-check', tune = '', far = false, justDone = false;
  let holdP = 0;

  if (mode === 'pitch') {
    const i = view.string, c = view.cents;
    note = noteHTML(notes[i]);
    centsTxt = fmtCents(c) + '¢';
    tune = Math.abs(c) <= IN_TUNE ? 'ok' : c < 0 ? 'flat' : 'sharp';
    far = Math.abs(c) > NEAR;
    if (tune === 'ok' && live && holdStart !== null && holdString === i) {
      holdP = clamp((now - holdStart) / LOCK_IN, 0, 1);
      if (holdP >= 1 && !state.done[i]) complete(i, now);
    }
    justDone = doneString === i && now - doneAt < 1400;
    if (state.done[i] && tune === 'ok') holdP = 1;
    hint = tune === 'ok' ? (state.done[i] ? 'کوک شد' : 'نگه دار') : tune === 'flat' ? 'سفت کن' : 'شل کن';
    icon = tune === 'ok' ? '#i-check' : tune === 'flat' ? '#i-up' : '#i-down';
    if (tune === 'ok' && !state.done[i]) icon = '';
  } else if (mode === 'strum') {
    const good = readings.filter(r => r && Math.abs(r.c) <= IN_TUNE).length;
    note = `${good}<small>/${notes.length}</small>`;
    hint = good === notes.length ? 'همه کوکن' : 'سیم‌های قرمز رو تنها بزن';
    tune = good === notes.length ? 'ok' : '';
  } else {
    if (target !== null) note = noteHTML(notes[target]);
    if (now < cheerUntil) { hint = 'همه‌ی سیم‌ها کوکن'; tune = 'ok'; note = '✓'; }
    else if (mode === 'idle') { hint = 'میکروفون رو روشن کن'; if (target === null) note = '<span class="go">شروع</span>'; }
    else if (target !== null) hint = `سیم ${fa(6 - target)} رو بزن`;
    else hint = 'یه سیم بزن یا استرام کن';
  }
  if (!live && mode === 'pitch') holdP = state.done[view.string] && tune === 'ok' ? 1 : 0;
  holdShown += (holdP - holdShown) * (holdP > holdShown ? 0.35 : 0.15);

  /* strobe: drifts right when sharp, left when flat, stands still in tune */
  const v = mode === 'pitch' && live && Math.abs(view.cents) > 0.4 ? clamp(view.cents, -50, 50) * 7 : 0;
  stripePos = ((stripePos + v * dt) % 20 + 20) % 20;
  el.stripes.style.transform = `translateX(${(stripePos - 20).toFixed(2)}px)`;

  put('mode', app, attr('data-mode'), mode);
  put('live', app, attr('data-live'), String(live));
  put('tune', app, attr('data-tune'), tune);
  put('far', app, attr('data-far'), String(far));
  put('done', app, attr('data-done'), String(justDone));
  put('note', el.note, html, note);
  put('cents', el.cents, text, centsTxt);
  put('hint', el.hint, text, hint);
  put('icon', el.icon, attr('href'), icon || '#i-check');
  put('iconShow', el.icon.parentNode, (e, v2) => { e.style.visibility = v2 ? 'visible' : 'hidden'; }, !!icon);
  put('hold', el.hold, attr('stroke-dasharray'), `${(holdShown * 100).toFixed(1)} 100`);
  put('holdVis', el.hold, (e, v2) => { e.style.opacity = v2; }, holdShown > 0.01 ? '1' : '0');
  put('guide', $('#guideText'), text, state.guided ? `${fa(state.done.filter(Boolean).length)}/${fa(6)}` : 'راهنما');

  const lvl = state.on ? clamp((20 * Math.log10(level + 1e-9) + 60) / 50, 0, 1) : 0;
  el.mic.style.setProperty('--lvl', lvl.toFixed(2));
  if (window.Backdrop) {
    Backdrop.level(lvl);
    Backdrop.set(mode === 'idle' || mode === 'wait' ? (now < cheerUntil ? 'ok' : 'idle') : tune === 'ok' ? 'ok' : far ? 'far' : 'warm');
  }
  drawWave(!state.on ? '#4a403a' : tune === 'ok' ? '#5fd99f' : far ? '#f2704f' : '#f2a63b', mode === 'pitch' && live);

  keyEls.forEach((k, i) => {
    let r = readings[i];
    if (r && now - r.at > FORGET * 4) { readings[i] = null; r = null; }
    const sel = target === i || (target === null && mode === 'pitch' && live && view.string === i);
    const a = r ? Math.abs(r.c) : 0;
    const cls = ['key',
      r ? (a <= IN_TUNE ? 'good' : a <= NEAR ? 'near' : 'far') : '',
      r && r.approx ? 'approx' : '',
      r && now - r.at > 1500 ? 'old' : '',
      state.done[i] ? 'done' : '',
      sel ? 'sel' : '',
      k.classList.contains('ping') ? 'ping' : '',
    ].filter(Boolean).join(' ');
    put('k' + i, k, attr('class'), cls);
    put('v' + i, k.querySelector('.key-val'), text, r ? (r.approx ? '≈' : '') + fmtCents(r.c) : '');
    put('s' + i, stringEls[i], attr('class'), 'hs-string' + (sel ? ' sel' : '') + (r && a <= IN_TUNE ? ' good' : ''));
  });
}

function syncMic() {
  el.mic.setAttribute('aria-pressed', String(state.on));
  el.mic.setAttribute('aria-label', state.on ? 'خاموش کردن میکروفون' : 'روشن کردن میکروفون');
}

/* ---------- toast ---------- */
let toastTimer;
function toast(msg) {
  const t = $('#toast');
  t.textContent = msg;
  t.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(hideToast, 6000);
}
function hideToast() { $('#toast').hidden = true; }

/* ---------- settings sheet ---------- */
function buildSheet() {
  const box = $('#tunings');
  box.textContent = '';
  TUNINGS.forEach(t => {
    const b = document.createElement('button');
    b.type = 'button';
    b.className = 'tuning';
    b.setAttribute('role', 'radio');
    b.setAttribute('aria-checked', String(t === state.tuning));
    b.innerHTML = `<span>${t.name}</span><span class="notes">${t.notes.map(m => NAMES[m % 12]).join(' ')}</span>`;
    b.onclick = () => {
      state.tuning = t;
      store.set('tuning', t.id);
      resetTuning();
      box.querySelectorAll('.tuning').forEach(x => x.setAttribute('aria-checked', String(x === b)));
    };
    box.append(b);
  });
  $('#a4').textContent = state.a4;
  $('#tick').checked = state.tick;
}
function setA4(v) {
  state.a4 = clamp(Math.round(v), 415, 466);
  store.set('a4', state.a4);
  $('#a4').textContent = state.a4;
  resetTuning();
}
function openSheet() {
  buildSheet();
  const d = $('#sheet');
  if (typeof d.showModal === 'function') d.showModal(); else d.setAttribute('open', '');
}
$('#a4down').onclick = () => setA4(state.a4 - 1);
$('#a4up').onclick = () => setA4(state.a4 + 1);
$('#tick').onchange = e => { state.tick = e.target.checked; store.set('tick', state.tick); };
$('#device').onchange = e => { state.deviceId = e.target.value; store.set('device', state.deviceId); if (state.on) startMic(); };
$('#sheet').addEventListener('click', e => { if (e.target === e.currentTarget) e.currentTarget.close(); });

/* ---------- controls ---------- */
$('#mic').onclick = () => (state.on ? stopMic() : startMic());
$('.dial').addEventListener('click', () => { if (!state.on) startMic(); });
$('#tone').onclick = playReference;
$('#settings').onclick = openSheet;
$('#tuningChip').onclick = openSheet;
$('#guide').onclick = () => setGuided(!state.guided);

document.addEventListener('keydown', e => {
  if ($('#sheet').open || e.metaKey || e.ctrlKey || e.altKey) return;
  if (e.target.closest && e.target.closest('.key') && (e.key === 'Enter' || e.key === ' ')) return;
  if (e.code === 'Space') { e.preventDefault(); $('#mic').click(); }
  else if (/^Digit[1-6]$/.test(e.code)) { const i = 6 - +e.code.slice(5); lock(state.locked === i && !state.guided ? null : i); }
  else if (e.code === 'Digit0' || e.code === 'KeyA') { if (state.guided) setGuided(false); else lock(null); }
  else if (e.code === 'KeyG') setGuided(!state.guided);
  else if (e.code === 'KeyT') playReference();
});

document.addEventListener('visibilitychange', () => {
  if (document.visibilityState !== 'visible') return;
  if (ctx && ctx.state !== 'running') ctx.resume().catch(() => {});
  if (state.on) {
    const tr = stream && stream.getAudioTracks()[0];
    if (!tr || tr.readyState === 'ended') startMic(); else keepAwake();
  }
});
/* iOS can suspend audio after an interruption: any tap brings it back */
document.addEventListener('pointerdown', () => { if (ctx && state.on && ctx.state !== 'running') ctx.resume().catch(() => {}); }, { passive: true });

if ('serviceWorker' in navigator && (location.protocol === 'https:' || location.hostname === 'localhost')) {
  navigator.serviceWorker.register('sw.js', { updateViaCache: 'none' }).catch(() => {});
}

resetTuning();
sizeWave();
syncMic();
requestAnimationFrame(frame);
