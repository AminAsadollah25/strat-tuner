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
const APP_VERSION = 10;  /* keep in step with VERSION in sw.js */
const IN_TUNE = Tuning.IN_TUNE;      // cents: one threshold everywhere
const NEAR = 15;        // cents: amber beyond IN_TUNE, red beyond this
const HOLD = 240;       // ms without readings before the display dims
const FORGET = 2500;    // ms before a held reading is cleared
const tracker = new Tuning.Tracker();
let request = 0, session = 0, advanceTimer, starting = false;

const $ = s => document.querySelector(s);
const fa = n => String(n).replace(/\d/g, d => '۰۱۲۳۴۵۶۷۸۹'[d]);
const store = {
  get(k, d) { try { const v = localStorage.getItem('tuner.' + k); return v == null ? d : JSON.parse(v); } catch { return d; } },
  set(k, v) { try { localStorage.setItem('tuner.' + k, JSON.stringify(v)); } catch { /* private mode */ } },
};

const customs = store.get('instruments', []);
if (Array.isArray(customs)) {
  for (const t of customs) {
    if (t && typeof t.id === 'string' && t.id.startsWith('custom-') &&
        typeof t.name === 'string' && t.name.trim() && t.name.length <= 28 &&
        Array.isArray(t.notes) && t.notes.length >= 1 && t.notes.length <= 12 &&
        t.notes.every(m => Number.isInteger(m) && m >= 28 && m <= 83)) TUNINGS.push(t);
  }
}
const state = {
  tuning: TUNINGS.find(t => t.id === store.get('tuning', 'std')) || TUNINGS[0],
  a4: Math.max(415, Math.min(466, Math.round(Number(store.get('a4', 440)) || 440))),
  deviceId: store.get('device', null),
  tick: store.get('tick', true),
  head: store.get('head', 'six') === 'twin' ? 'twin' : 'six',   /* headstock: six in line or three a side */
  tool: 'tune', group:'all',
  locked: null,
  guided: false,
  on: false,
  done: [false, false, false, false, false, false],
};
const freq = m => state.a4 * Math.pow(2, (m - 69) / 12);
const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));
const fmtCents = c => { const r = Math.round(c); return (r > 0 ? '+' : r < 0 ? '−' : '') + Math.abs(r); };
const noteHTML = m => `${NAMES[m % 12]}<small>${Math.floor(m / 12) - 1}</small>`;

/* ---------- what is on screen ---------- */
const view = { mode: null, string: null, cents: 0, at: -1e9 };
let readings = [];
let polyHist = [], lastStrumAt = -1e9;
let level = 0, muteUntil = 0;
let doneAt = -1e9, doneString = null, cheerUntil = -1e9;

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
  worker = new Worker('worker.js?v=' + APP_VERSION);
  worker.onmessage = ({ data }) => {
    if (data.session !== session || !state.on) return;
    for(const e of data.events){
      handle(e);
      if(measuring && !document.hidden && performance.now()>=muteUntil) logMeasurement(e);
    }
  };
  worker.onerror = () => { stopMic(); toast('تحلیل صدا متوقف شد. صفحه رو دوباره باز کن.'); };
  sink = c.createGain();
  sink.gain.value = 0;
  sink.connect(c.destination);
  scope = c.createAnalyser();
  scope.fftSize = 2048;
  scope.connect(sink);
  if (c.audioWorklet && window.AudioWorkletNode) {
    try {
      await c.audioWorklet.addModule('capture-worklet.js?v=' + APP_VERSION);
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

function resetAnalysis() {
  clearTimeout(advanceTimer);
  if (state.guided && state.done[state.locked]) {
    const next=nextUndone(state.locked);
    state.locked=next<0 ? null : next;
  }
  session++;
  clearVoices(); lastAttack=-Infinity;
  tracker.reset();
  polyHist = []; readings = []; lastStrumAt = -1e9;
  view.mode = null; view.at = -1e9;
  doneAt = cheerUntil = -1e9;
  if (worker && stream) worker.postMessage({ type: 'init', session, sampleRate: ctx.sampleRate, targets: targets(), mode:state.tool, a4:state.a4 });
}

async function startMic() {
  if (starting) return;
  const token = ++request;
  starting = true;
  try {
    setSession('play-and-record');
    const c = audioCtx();
    if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) throw Object.assign(new Error('unsupported'), { name: 'Unsupported' });
    const audio = { echoCancellation: false, noiseSuppression: false, autoGainControl: false };
    if (state.deviceId) audio.deviceId = { ideal: state.deviceId };
    const next = await navigator.mediaDevices.getUserMedia({ audio });
    if (request !== token) { next.getTracks().forEach(t => t.stop()); return; }
    releaseStream();
    stream = next;
    await ensureGraph(c);
    if (request !== token) return;
    resetAnalysis();
    source = c.createMediaStreamSource(stream);
    source.connect(tap);
    source.connect(scope);
    stream.getAudioTracks()[0].onended = () => { if (state.on) { toast('میکروفون قطع شد'); stopMic(); } };
    state.on = true;
    hideToast();
    keepAwake();
    listDevices();
  } catch (e) {
    if (request !== token) return;
    stopMic();
    toast(e.name === 'NotAllowedError' || e.name === 'SecurityError'
      ? 'دسترسی به میکروفون بسته‌ست. از تنظیمات مرورگر اجازه بده.'
      : e.name === 'NotFoundError' ? 'میکروفونی پیدا نشد.'
      : 'میکروفون باز نشد. با Safari یا Chrome امتحان کن.');
  } finally {
    if (request === token) starting = false;
    syncMic();
  }
}

function stopMic() {
  request++; starting = false;
  releaseStream();
  state.on = false;
  resetAnalysis();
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
let referenceUntil = 0, referenceNodes = [], referenceTimers = [];
function stopReference() {
  referenceTimers.forEach(clearTimeout);
  referenceNodes.forEach(o => { try { o.stop(); } catch {} });
  referenceTimers = []; referenceNodes = [];
  referenceUntil = 0;
  muteUntil = performance.now() + 120;
  $('#tone').setAttribute('aria-pressed','false');
}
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
    referenceNodes.push(o);
    o.stop(t + dur + 0.05);
  });
}

/* the short "tuned" confirmation */
function chime() {
  if (navigator.vibrate && state.tick) navigator.vibrate(18);
  if (!state.tick || !ctx) return;
  const t = ctx.currentTime + 0.01;
  [[2093, 0.035], [2637, 0.018]].forEach(([f, a], k) => {
    const o = ctx.createOscillator(), g = ctx.createGain();
    o.frequency.value = f;
    g.gain.setValueAtTime(0, t + k * 0.04);
    g.gain.linearRampToValueAtTime(a, t + k * 0.04 + 0.005);
    g.gain.exponentialRampToValueAtTime(0.0001, t + k * 0.04 + 0.09);
    o.connect(g).connect(ctx.destination);
    o.start(t + k * 0.04);
    o.stop(t + k * 0.04 + 0.3);
  });
  muteUntil = performance.now() + 140;
}

function playReference() {
  if (performance.now() < referenceUntil) { stopReference(); return; }
  stopReference();
  $('#tone').setAttribute('aria-pressed','true');
  if (!state.on) setSession('playback');
  const c = audioCtx(), t = c.currentTime + 0.04, notes = state.tuning.notes;
  const now = performance.now();
  if(state.tool!=='tune'){
    const chord=state.tool==='practice'?practiceNotes:[69];
    chord.forEach(m=>pluckTone(freq(m),t));
    referenceUntil=muteUntil=now+2600;
    referenceTimers.push(setTimeout(stopReference,2600));
    resetAnalysis();
    return;
  }
  const i = state.locked !== null ? state.locked : (view.mode === 'pitch' && now - view.at < FORGET ? view.string : null);
  const seq = i !== null ? [i] : activeIndices();
  seq.forEach((k, n) => {
    pluckTone(freq(notes[k]), t + n * 0.5);
    referenceTimers.push(setTimeout(() => ping(k), 40 + n * 500));
  });
  referenceUntil = muteUntil = now + 2600 + (seq.length - 1) * 500;
  referenceTimers.push(setTimeout(stopReference, referenceUntil-now));
  resetAnalysis();
}

/* ---------- analysis events ---------- */
function handle(e) {
  const now = performance.now();
  if (e.type === 'level') {
    level = e.rms;
    if (e.attack || e.rms < e.gate) {
      tracker.reset();
      polyHist = [];
      view.progress = 0;
      if (e.attack && now >= muteUntil) { view.mode = null; lastAttack=now; }
    }
    return;
  }
  if (!state.on || now < muteUntil || document.hidden) return;
  if (e.type === 'notes') listenFrame(e,now);
  else if (e.type === 'candidate') {
    // A masked fundamental can identify a string without measuring cents.
    // Never replace a live meter, a manual selection or an ambiguous unison.
    if (!included(e.i) || (state.locked!==null && state.locked!==e.i) ||
        (view.mode && now-view.at<HOLD)) return;
    readings[e.i]=null;
    Object.assign(view, {mode:'preview', string:e.i, suggested:true, at:now, progress:0});
  }
  else if (e.type === 'pitch') onPitch(e, now);
  else if (e.type === 'strum' && state.locked === null) onStrum(e.res, now);
}

function onPitch(e, now) {
  const match = tracker.pitch(e, targets(), state.locked);
  if (!match || (!match.ambiguous && !included(match.i))) {
    if (tracker.index === null || !included(tracker.index)) {
      view.progress = 0;
      if (!e.mixed && e.ap<.05 && Number.isFinite(e.f)) {
        Object.assign(view,{mode:'outside',string:null,f:e.f,at:now});
      } else view.mode=null;
    }
    return;
  }
  if (match.ambiguous) {
    Object.assign(view, {mode:'ambiguous', string:null, at:now});
    return;
  }
  const {i,precise,progress,mixed} = match;
  // Do not flash unverified names from a residual tail or a noisy frame.
  if (!precise && (mixed || e.ap>=.05)) { view.progress=0; return; }
  const c=(Math.abs(match.shown)<=IN_TUNE) === (Math.abs(match.c)<=IN_TUNE) ? match.shown : match.c;
  if(precise && !mixed)lastHeard=nearest(e.f);
  polyHist = [];
  if (!precise && view.mode === 'pitch' && view.string === i && now-view.at < 85) return;
  Object.assign(view, {mode:precise ? 'pitch' : 'preview', suggested:false, string:i, cents:c, at:now, progress, mixed});
  if (!precise) { readings[i] = null; return; }
  readings[i] = { c, approx:mixed, at:now };
  if (!mixed && Math.abs(c) > IN_TUNE+4) state.done[i] = false;
  if (progress >= 1 && !state.done[i]) complete(i, now);
}

function onStrum(res, now) {
  if (now-lastStrumAt > 320) polyHist = [];
  lastStrumAt = now;
  tracker.reset();
  readings = Tuning.strum(res, polyHist, targets(), now);
  readings=readings.map((r,i)=>included(i)?r:null);
  polyHist.unshift(res);
  if (polyHist.length > 3) polyHist.pop();
  readings.forEach((r,i) => {
    if (r && !r.approx && Math.abs(r.c) > IN_TUNE+6) state.done[i] = false;
  });
  Object.assign(view, {mode:'strum', string:null, at:now, progress:0});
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
  } else advanceTimer = setTimeout(() => {
    if (state.guided && state.locked === i && state.done[i]) lock(next);
  }, 300);
}
function nextUndone(from) {
  for (let k = 1; k <= state.done.length; k++) { const j = (from + k) % state.done.length; if (included(j) && !state.done[j]) return j; }
  return -1;
}

/* ---------- headstock ---------- */
function buildHeadstock() {
  const svg = $('#headstock');
  /* the 3D model when WebGL works, the flat drawing otherwise */
  const customHead = state.tuning.notes.length !== 6;
  if (h3d && (customHead || h3d.type !== state.head)) { h3d.dispose(); h3d = null; }
  if (!customHead && !h3d && window.Head3D && !no3d) {
    try {
      h3d = Head3D.create(svg, state.head, () => { Head3D.error = 'WebGL context lost'; no3d = true; if (h3d) h3d.dispose(); h3d = null; buildHeadstock(); cache.clear(); });
    } catch (e) { Head3D.error = String(e && e.message || e).slice(0, 160); console.warn('3D headstock off:', e); h3d = null; no3d = true; }
  }
  const r = customHead ? buildStringBank(svg, state.tuning.notes) : Headstock.build(svg, state.tuning.notes, NAMES, fa, state.head, { chipsOnly: !!h3d });
  if (h3d) h3d.bind(r.keys, r.strings);
  document.documentElement.dataset.head = state.head;
  keyEls = r.keys;
  stringEls = r.strings;
  keyEls.forEach(k => {
    const i = +k.dataset.i;
    k.setAttribute('aria-disabled',String(!included(i)));
    k.setAttribute('tabindex',included(i)?'0':'-1');
    const act = () => {
      if(!included(i))return;
      if (state.guided) lock(i);
      else lock(state.locked === i ? null : i);
    };
    k.addEventListener('click', act);
    k.addEventListener('keydown', e => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); act(); } });
  });
}
let h3d = null, no3d = false;
let keyEls = [], stringEls = [];

function resetTuning() {
  if(!activeIndices().length)state.group='all';
  updateExercise();
  if (referenceUntil) stopReference();
  buildHeadstock();
  resetAnalysis();
  state.locked = null;
  state.done = state.tuning.notes.map(() => false);
  view.mode = null;
  cache.clear();
  $('#tuningName').textContent = state.tuning.name + (state.group==='all'?'':state.group==='low'?' · بم':' · زیر') + (state.a4 !== 440 ? ` · ${fa(state.a4)}` : '');
  if (state.guided) lock(nextUndone(-1));
  syncGuide();
}

function lock(i) {
  if (i!==null && !included(i))return;
  if (i !== null && view.mode && view.string !== i) view.mode = null; /* show the new target at once */
  state.locked = i;
  clearTimeout(advanceTimer);
  tracker.reset(); polyHist = []; view.progress = 0;
}

function setGuided(on) {
  state.guided = on;
  if (on) {
    if (activeIndices().every(i=>state.done[i])) state.done = state.done.map(() => false);
    lock(nextUndone(-1));
  } else lock(null);
  syncGuide();
}
function syncGuide() {
  const b = $('#guide');
  b.setAttribute('aria-pressed', String(state.guided));
  $('#guideText').textContent = state.guided ? `${fa(activeIndices().filter(i=>state.done[i]).length)}/${fa(activeIndices().length)}` : 'راهنما';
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
  if(ensemble.length && now-lastVoices>FORGET)clearVoices();
  const age = now - view.at;
  const mode = !state.on ? 'idle' : view.mode && age < FORGET ? view.mode : 'wait';
  const live = age < HOLD;
  const notes = state.tuning.notes;
  const target = state.locked;
  let note = '', centsTxt = '', hint = '', icon = '#i-check', tune = '', far = false, justDone = false;
  let holdP = 0;

  let heard='';
  if (mode==='listen') {
    const d=studioDisplay(live);
    if(d){({note,heard,centsTxt,hint}=d);tune=d.tune||'';}
    icon='';
  } else if(mode==='outside'){
    note=noteHTML(nearest(view.f));
    centsTxt=view.f.toFixed(2)+' Hz';
    hint=target===null?'نت خارج از کوک انتخابی':'هدف · '+nameOf(notes[target]);
    icon='';
  } else if (mode === 'preview') {
    note = noteHTML(notes[view.string]);
    hint = view.suggested ? 'سیم احتمالی · دوباره بزن' : live ? 'دارم گوش می‌دم…' : 'سیم رو دوباره بزن';
    icon = '';
  } else if (mode === 'ambiguous') {
    hint = 'سیم مورد نظر رو انتخاب کن';
  } else if (mode === 'pitch') {
    const i = view.string, c = view.cents;
    const actual=freq(notes[i])*2**(c/1200);
    const detected=nearest(actual);
    heard=nameOf(detected)+' · '+actual.toFixed(1)+' Hz';
    note = noteHTML(notes[i]);
    centsTxt = (view.mixed ? '≈ ' : '') + fmtCents(c) + '¢';
    tune = Math.abs(c) <= IN_TUNE ? 'ok' : c < 0 ? 'flat' : 'sharp';
    far = Math.abs(c) > NEAR;
    if (tune === 'ok' && live) holdP = view.progress || 0;
    justDone = doneString === i && now - doneAt < 1400;
    if (state.done[i] && tune === 'ok') holdP = 1;
    hint = tune === 'ok' ? (state.done[i] ? 'کوک شد' : 'نگه دار') : tune === 'flat' ? 'سفت کن' : 'شل کن';
    icon = tune === 'ok' ? '#i-check' : tune === 'flat' ? '#i-up' : '#i-down';
    if (tune === 'ok' && !state.done[i]) icon = '';
    if (detected!==notes[i] && target===null) { hint='برای تأیید، سیم هدف رو انتخاب کن'; icon=''; tune=''; far=false; }
    if (view.mixed) { hint = 'این سیم رو تنها بزن'; icon = ''; tune = ''; holdP = 0; }
    if (!live) { hint = state.done[i] && tune === 'ok' ? 'کوک شد' : 'سیم رو دوباره بزن'; icon = ''; }
  } else if (mode === 'strum') {
    const total=activeIndices().length;
    const good = readings.filter(r => r && !r.approx && Math.abs(r.c) <= IN_TUNE).length;
    note = `${good}<small>/${total}</small>`;
    const unknown = total - readings.filter(r => r && !r.approx).length;
    if (unknown) centsTxt = fa(unknown)+' سیم نامطمئن';
    hint = good === total ? 'همه کوکن' : unknown ? 'سیم‌های نامطمئن رو تکی بزن' : 'سیم‌های رنگی رو تکی بزن';
    tune = good === total ? 'ok' : '';
    if (unknown===total) {
      note='…'; centsTxt='در حال بررسی';
      hint=live?'بذار سیم‌ها صدا بدن':'سیم‌ها رو تکی بزن';
    }
  } else {
    if (target !== null) note = noteHTML(notes[target]);
    if (now < cheerUntil) { hint = 'همه‌ی سیم‌ها کوکن'; tune = 'ok'; note = '✓'; }
    else if (mode === 'idle') { hint = 'میکروفون رو روشن کن'; if (target === null) note = '<span class="go">شروع</span>'; }
    else if (state.tool!=='tune') hint=state.tool==='free'?'یک نت یا آکورد بزن':'نت‌های هدف رو هم‌زمان بزن';
    else if (target !== null) hint = `سیم ${fa(notes.length - target)} رو بزن`;
    else hint = notes.length < 3 ? 'یه سیم بزن' : 'یه سیم بزن یا استرام کن';
  }
  put('heard',$('#heard'),text,heard);
  put('attack',app,attr('data-attack'),String(state.on && now-lastAttack<110));
  if (now < referenceUntil) { hint = 'پخش مرجع · برای پایان دوباره بزن'; note = '♫'; centsTxt = ''; tune = ''; }
  if (!live && mode === 'pitch') holdP = state.done[view.string] && tune === 'ok' ? 1 : 0;
  holdShown += (holdP - holdShown) * (holdP > holdShown ? 0.35 : 0.15);

  /* strobe: drifts right when sharp, left when flat, stands still in tune */
  // One stripe per cycle of beating against the selected reference tone.
  const v = mode === 'pitch' && live && !view.mixed && tune ?
    clamp(freq(notes[view.string]) * (2 ** (view.cents/1200)-1), -9, 9) * 20 : 0;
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
  put('guide', $('#guideText'), text, state.guided ? `${fa(activeIndices().filter(i=>state.done[i]).length)}/${fa(activeIndices().length)}` : 'راهنما');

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
    const sel = target === i || (target === null && (mode === 'pitch' || mode === 'preview') && live && view.string === i);
    const a = r ? Math.abs(r.c) : 0;
    const cls = ['key', !included(i)?'excluded':'',
      r && !r.approx ? (a <= IN_TUNE ? 'good' : a <= NEAR ? 'near' : 'far') : '',
      r && r.approx ? 'approx' : '',
      r && now - r.at > 1500 ? 'old' : '',
      state.done[i] && mode !== 'strum' ? 'done' : '',
      sel ? 'sel' : '',
      k.classList.contains('ping') ? 'ping' : '',
    ].filter(Boolean).join(' ');
    put('k' + i, k, attr('class'), cls);
    put('v' + i, k.querySelector('.key-val'), text, r ? (r.approx ? '≈' : '') + fmtCents(r.c) : '');
    put('s' + i, stringEls[i], attr('class'), 'hs-string' + (sel ? ' sel' : '') + (r && !r.approx && a <= IN_TUNE ? ' good' : ''));
  });
  if (h3d && state.tool==='tune') h3d.frame({
    string: mode === 'pitch' && live ? view.string : null,
    turn: mode === 'pitch' && live && !view.mixed && tune && tune !== 'ok' ? (tune === 'flat' ? 1 : -1) : 0,
    far, level: lvl, ringing: state.on && live, strum: mode === 'strum',
  }, now);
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
    const name = document.createElement('span'), row = document.createElement('span');
    name.textContent = t.name;
    row.className = 'notes';
    row.textContent = t.notes.map(m => NAMES[m % 12]).join(' ');
    b.append(name,row);
    b.onclick = () => {
      state.group='all';
      state.tuning = t;
      store.set('tuning', t.id);
      resetTuning();
      buildSheet();
    };
    box.append(b);
  });
  syncInstrument();
  $('#a4').textContent = state.a4;
  $('#tick').checked = state.tick;
  $('#headType').querySelectorAll('button').forEach(b => b.setAttribute('aria-checked', String(b.dataset.type === state.head)));
  /* which build and which headstock view is running: helps when an update seems missing */
  const track = stream && stream.getAudioTracks()[0];
  const info = $('#inputInfo');
  info.hidden = !track;
  if (track) {
    const settings = track.getSettings();
    const processing = [settings.echoCancellation, settings.autoGainControl, settings.noiseSuppression];
    info.textContent = fa(ctx.sampleRate)+' هرتز · '+(processing.some(Boolean) ? 'پردازش میکروفون فعاله' :
      processing.every(v => v === false) ? 'حذف نویز، اکو و تنظیم خودکار خاموش' : 'وضعیت پردازش نامشخص');
  }
  if (state.done.length !== 6) {
    $('#about').textContent = 'نسخه‌ی '+fa(APP_VERSION)+' · '+fa(state.done.length)+' سیم';
    return;
  }
  const why = window.Head3D ? Head3D.error : 'head3d.js not loaded';
  $('#about').textContent = `نسخه‌ی ${fa(APP_VERSION)} · ${h3d ? 'نمای سه‌بعدی' : 'نمای ساده'}` + (h3d ? '' : ` (${why || 'WebGL'})`);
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
$('#headType').querySelectorAll('button').forEach(b => {
  b.onclick = () => {
    state.head = b.dataset.type;
    store.set('head', state.head);
    buildHeadstock();
    buildSheet();
    cache.clear();
  };
});
$('#tick').onchange = e => { state.tick = e.target.checked; store.set('tick', state.tick); };
$('#device').onchange = e => { state.deviceId = e.target.value; store.set('device', state.deviceId); if (state.on) startMic(); };
$('#sheet').addEventListener('click', e => { if (e.target === e.currentTarget) e.currentTarget.close(); });

/* ---------- controls ---------- */
$('#mic').onclick = () => (state.on ? stopMic() : startMic());
$('.dial').addEventListener('click', () => { if (!state.on) startMic(); });
$('#tone').onclick = playReference;
$('#settings').onclick = openSheet;
$('#tuningChip').onclick = openSheet;
$('#guide').onclick = () => {
  setGuided(!state.guided);
  if (state.guided && !store.get('guideIntro', false)) {
    store.set('guideIntro', true);
    toast('هر بار سیم مشخص‌شده رو بزن. بعد از کامل شدن حلقه، نوبت سیم بعدیه.');
  } else hideToast();
};

document.addEventListener('keydown', e => {
  if (document.querySelector('dialog[open]') || e.metaKey || e.ctrlKey || e.altKey) return;
  if (e.target.closest && e.target.closest('.key') && (e.key === 'Enter' || e.key === ' ')) return;
  if (e.target.closest?.('select,input') || (e.code==='Space' && e.target.closest?.('button')))return;
  if (e.code === 'Space') { e.preventDefault(); $('#mic').click(); }
  else if (state.tool!=='tune') { if(e.code==='KeyT')playReference(); }
  else if (/^Digit[1-9]$/.test(e.code) && +e.code.slice(5) <= state.done.length) { const i = state.done.length - +e.code.slice(5); lock(state.locked === i && !state.guided ? null : i); }
  else if (e.code === 'Digit0' || e.code === 'KeyA') { if (state.guided) setGuided(false); else lock(null); }
  else if (e.code === 'KeyG') setGuided(!state.guided);
  else if (e.code === 'KeyT') playReference();
});

document.addEventListener('visibilitychange', () => {
  if (document.visibilityState !== 'visible') { tracker.reset(); return; }
  if (state.on) resetAnalysis();
  if (ctx && ctx.state !== 'running') ctx.resume().catch(() => {});
  if (state.on) {
    const tr = stream && stream.getAudioTracks()[0];
    if (!tr || tr.readyState === 'ended') startMic(); else keepAwake();
  }
});
/* iOS can suspend audio after an interruption: any tap brings it back */
document.addEventListener('pointerdown', () => { if (ctx && state.on && ctx.state !== 'running') ctx.resume().catch(() => {}); }, { passive: true });

if ('serviceWorker' in navigator && (location.protocol === 'https:' || (location.protocol === 'http:' && window.isSecureContext))) {
  navigator.serviceWorker.register('sw.js', { updateViaCache: 'none' }).catch(() => {});
}

initTestLog();
initStudio();
app.dataset.tool=state.tool;
initBuilder();
resetTuning();
sizeWave();
syncMic();
requestAnimationFrame(frame);
