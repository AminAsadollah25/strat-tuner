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
const IN_TUNE = 3;      // cents: one threshold for gauge, strings and messages
const NEAR = 15;        // cents: amber beyond this turns red
const HOLD = 400;       // ms without new readings before the display dims
const FORGET = 8000;    // ms before a held reading is cleared

const $ = s => document.querySelector(s);
const store = {
  get(k, d) { try { const v = localStorage.getItem('tuner.' + k); return v == null ? d : JSON.parse(v); } catch { return d; } },
  set(k, v) { try { localStorage.setItem('tuner.' + k, JSON.stringify(v)); } catch { /* private mode */ } },
};

const state = {
  tuning: TUNINGS.find(t => t.id === store.get('tuning', 'std')) || TUNINGS[0],
  a4: store.get('a4', 440),
  deviceId: store.get('device', null),
  locked: null,
  on: false,
};
const freq = m => state.a4 * Math.pow(2, (m - 69) / 12);
const cents = (f, ref) => 1200 * Math.log2(f / ref);
const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));
const fmtCents = c => { const r = Math.round(c); return (r > 0 ? '+' : r < 0 ? '−' : '') + Math.abs(r); };
const noteHTML = m => `${NAMES[m % 12]}<small>${Math.floor(m / 12) - 1}</small>`;

/* ---------- what is on screen ---------- */
const view = { mode: null, string: null, cents: 0, at: -1e9 };
let readings = [];               // per string: {c, approx, at}
let hist = [], polyHist = [], lastPitchAt = -1e9, lastStrumAt = -1e9;
let level = 0, muteUntil = 0;

/* ---------- audio ---------- */
let ctx = null, stream = null, source = null, tap = null, sink = null, worker = null, wakeLock = null;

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
    devs.forEach((d, i) => sel.add(new Option(d.label || `ورودی ${i + 1}`, d.deviceId, false, d.deviceId === cur)));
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
    o.type = 'sine';
    o.frequency.value = f * (k + 1);
    g.gain.setValueAtTime(0, t);
    g.gain.linearRampToValueAtTime(amp * 0.2, t + 0.008);
    g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
    o.connect(g).connect(out);
    o.start(t);
    o.stop(t + dur + 0.05);
  });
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
  hist = []; polyHist = [];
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
  }
  Object.assign(view, { mode: 'pitch', string: i, cents: c, at: now });
  readings[i] = { c, approx: false, at: now };
}

function onStrum(res, now) {
  if (now - lastStrumAt > 1500) polyHist = [];
  lastStrumAt = now;
  hist = [];
  polyHist.push(res);
  if (polyHist.length > 5) polyHist.shift();
  state.tuning.notes.forEach((m, i) => {
    const got = polyHist.map(r => r[i]).filter(Boolean).sort((p, q) => p.f - q.f);
    if (got.length) { const g = got[got.length >> 1]; readings[i] = { c: cents(g.f, freq(m)), approx: g.approx, at: now }; }
  });
  Object.assign(view, { mode: 'strum', string: null, at: now });
}

/* ---------- gauge geometry ---------- */
const CX = 160, CY = 178, R = 140, DEG = 1.4; /* degrees per cent, ±50 c = ±70° */
const pt = (r, c) => { const a = c * DEG * Math.PI / 180; return [CX + r * Math.sin(a), CY - r * Math.cos(a)]; };
const arc = (c0, c1, r = R) => {
  const [x0, y0] = pt(r, c0), [x1, y1] = pt(r, c1);
  return `M${x0.toFixed(2)} ${y0.toFixed(2)}A${r} ${r} 0 0 ${c1 > c0 ? 1 : 0} ${x1.toFixed(2)} ${y1.toFixed(2)}`;
};
(function drawGauge() {
  let s = '';
  for (let c = -50; c <= 50; c += 5) {
    const major = c % 25 === 0, [x0, y0] = pt(R + 14, c), [x1, y1] = pt(R + (major ? 28 : 22), c);
    s += `<line class="tick${major ? ' major' : ''}" x1="${x0.toFixed(1)}" y1="${y0.toFixed(1)}" x2="${x1.toFixed(1)}" y2="${y1.toFixed(1)}"/>`;
  }
  $('#ticks').innerHTML = s;
  $('#track').setAttribute('d', arc(-50, 50));
  $('#zone').setAttribute('d', arc(-IN_TUNE, IN_TUNE));
})();

/* ---------- strings ---------- */
function buildStrings() {
  const box = $('#strings');
  box.textContent = '';
  state.tuning.notes.forEach((m, i) => {
    const b = document.createElement('button');
    b.className = 'str';
    b.dataset.i = i;
    b.setAttribute('aria-label', `سیم ${6 - i}، ${NAMES[m % 12]}`);
    b.innerHTML = `<span class="lane"><span class="dot" hidden></span></span><span class="label">${NAMES[m % 12]}<sub>${Math.floor(m / 12) - 1}</sub></span><span class="val"></span>`;
    b.onclick = () => lock(state.locked === i ? null : i);
    box.append(b);
  });
  readings = [];
  hist = []; polyHist = [];
  view.mode = null;
  cache.clear();
  $('#tuningName').textContent = state.tuning.name;
  $('#tuningNotes').textContent = state.tuning.notes.map(m => NAMES[m % 12]).join(' ') + (state.a4 !== 440 ? ` · ${state.a4}` : '');
  if (worker) worker.postMessage({ type: 'targets', targets: targets() });
}

function lock(i) {
  state.locked = i;
  hist = [];
  $('#auto').setAttribute('aria-pressed', String(i === null));
}

function ping(i) {
  const el = document.querySelector(`.str[data-i="${i}"]`);
  if (!el) return;
  el.classList.remove('ping');
  void el.offsetWidth;
  el.classList.add('ping');
}

/* ---------- render ---------- */
const cache = new Map();
const put = (key, el, fn, v) => { if (cache.get(key) !== v) { cache.set(key, v); fn(el, v); } };
const text = (el, v) => { el.textContent = v; };
const html = (el, v) => { el.innerHTML = v; };
const attr = name => (el, v) => el.setAttribute(name, v);
const app = $('#app'), el = { note: $('#note'), cents: $('#cents'), hint: $('#hintText'), hintIcon: $('#hintIcon use'), trail: $('#trail'), bead: $('#bead'), mic: $('#mic') };
let shown = 0;

function frame(now) {
  requestAnimationFrame(frame);
  const age = now - view.at;
  const mode = !state.on ? 'idle' : view.mode && age < FORGET ? view.mode : 'wait';
  const live = age < HOLD;
  const notes = state.tuning.notes;
  let note = '', centsTxt = '', hint = '', icon = '#i-check', tune = '';

  if (mode === 'idle') hint = 'میکروفون رو روشن کن';
  else if (mode === 'wait') hint = 'یه سیم بزن';
  else if (mode === 'pitch') {
    const c = view.cents;
    note = noteHTML(notes[view.string]);
    centsTxt = fmtCents(c) + '¢';
    tune = Math.abs(c) <= IN_TUNE ? 'ok' : c < 0 ? 'flat' : 'sharp';
    hint = tune === 'ok' ? 'کوکه' : tune === 'flat' ? 'سفت کن' : 'شل کن';
    icon = tune === 'ok' ? '#i-check' : tune === 'flat' ? '#i-up' : '#i-down';
  } else if (mode === 'strum') {
    const seen = readings.filter(Boolean), good = seen.filter(r => Math.abs(r.c) <= IN_TUNE).length;
    note = `${good}<small>/${notes.length}</small>`;
    hint = good === notes.length ? 'همه کوکن' : 'سیم‌های قرمز رو تنها بزن';
    tune = good === notes.length ? 'ok' : '';
  }

  /* bead eases toward the reading */
  const target = mode === 'pitch' ? clamp(view.cents, -50, 50) : 0;
  shown += (target - shown) * 0.2;
  if (Math.abs(target - shown) < 0.05) shown = target;
  const [bx, by] = pt(R, shown);
  put('bead', el.bead, attr('transform'), `translate(${bx.toFixed(2)} ${by.toFixed(2)})`);
  put('trail', el.trail, attr('d'), Math.abs(shown) < 0.3 ? '' : arc(0, shown));

  put('mode', app, attr('data-mode'), mode);
  put('live', app, attr('data-live'), String(live));
  put('tune', app, attr('data-tune'), tune);
  put('far', app, attr('data-far'), String(mode === 'pitch' && Math.abs(view.cents) > NEAR));
  put('note', el.note, html, note);
  put('cents', el.cents, text, centsTxt);
  put('hint', el.hint, text, hint);
  put('icon', el.hintIcon, attr('href'), icon);
  el.mic.style.setProperty('--lvl', state.on ? clamp((20 * Math.log10(level + 1e-9) + 60) / 50, 0, 1).toFixed(2) : 0);

  document.querySelectorAll('.str').forEach(s => {
    const i = +s.dataset.i, r = readings[i];
    if (r && now - r.at > FORGET * 4) readings[i] = null;
    const has = !!readings[i];
    put('dot' + i, s.querySelector('.dot'), (e, v) => { e.hidden = !v; }, has);
    put('cls' + i, s, attr('class'), ['str',
      has && Math.abs(r.c) <= IN_TUNE ? 'good' : '',
      has && r.approx ? 'approx' : '',
      has && now - r.at > 1500 ? 'old' : '',
      state.locked === i ? 'locked' : '',
      mode === 'pitch' && live && view.string === i ? 'active' : '',
    ].filter(Boolean).join(' '));
    if (has) {
      put('top' + i, s.querySelector('.dot'), (e, v) => { e.style.top = v; }, (50 - clamp(r.c, -50, 50) * 0.88).toFixed(1) + '%');
      put('val' + i, s.querySelector('.val'), text, (r.approx ? '≈' : '') + fmtCents(r.c));
    } else put('val' + i, s.querySelector('.val'), text, '');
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
      lock(null);
      buildStrings();
      box.querySelectorAll('.tuning').forEach(x => x.setAttribute('aria-checked', String(x === b)));
    };
    box.append(b);
  });
  $('#a4').textContent = state.a4;
}
function setA4(v) {
  state.a4 = clamp(Math.round(v), 415, 466);
  store.set('a4', state.a4);
  $('#a4').textContent = state.a4;
  buildStrings();
}
function openSheet() {
  buildSheet();
  const d = $('#sheet');
  if (typeof d.showModal === 'function') d.showModal(); else d.setAttribute('open', '');
}
$('#a4down').onclick = () => setA4(state.a4 - 1);
$('#a4up').onclick = () => setA4(state.a4 + 1);
$('#device').onchange = e => { state.deviceId = e.target.value; store.set('device', state.deviceId); if (state.on) startMic(); };
$('#sheet').addEventListener('click', e => { if (e.target === e.currentTarget) e.currentTarget.close(); }); /* tap outside */

/* ---------- controls ---------- */
$('#mic').onclick = () => (state.on ? stopMic() : startMic());
$('#tone').onclick = playReference;
$('#settings').onclick = openSheet;
$('#tuningChip').onclick = openSheet;
$('#auto').onclick = () => lock(null);

document.addEventListener('keydown', e => {
  if ($('#sheet').open || e.metaKey || e.ctrlKey || e.altKey) return;
  if (e.code === 'Space') { e.preventDefault(); $('#mic').click(); }
  else if (/^Digit[1-6]$/.test(e.code)) { const i = 6 - +e.code.slice(5); lock(state.locked === i ? null : i); }
  else if (e.code === 'Digit0' || e.code === 'KeyA') lock(null);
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

buildStrings();
lock(null);
syncMic();
requestAnimationFrame(frame);
