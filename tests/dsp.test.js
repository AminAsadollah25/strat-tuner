/* Accuracy tests for dsp.js on synthetic guitar signals. Run: node tests/dsp.test.js */
require('../dsp.js');
const { Analyser, cents } = globalThis.TunerDSP;
const { pluck, mix, noise, freq, reseed } = require('./synth.js');
const STD = [40, 45, 50, 55, 59, 64];
const SR = 48000;
let failures = 0;
const check = (ok, msg) => { if (!ok) { failures++; console.log('  FAIL ' + msg); } };

/* run a signal through the analyser in 128-sample blocks, like the audio thread */
function run(y, targets = STD.map(m => freq(m))) {
  const a = new Analyser(SR); a.setTargets(targets);
  const ev = [];
  for (let i = 0; i + 128 <= y.length; i += 128) for (const e of a.push(y.subarray(i, i + 128))) ev.push(e);
  return ev;
}
/* legacy five-frame estimator for baseline comparison; tracking.test.js tests actual UI decisions */
function displayed(ev, ref) {
  const out = []; let hist = [];
  for (const e of ev) if (e.type === 'pitch') {
    if (hist.length && Math.abs(cents(e.f, hist[hist.length - 1])) > 60) hist = [];
    hist.push(e.f); if (hist.length > 5) hist.shift();
    if (hist.length < 2) continue;
    out.push(cents([...hist].sort((p, q) => p - q)[hist.length >> 1], ref));
  }
  return out;
}
const silence = s => new Float32Array(Math.round(s * SR));
const cat = (...parts) => { const n = parts.reduce((a, p) => a + p.length, 0), y = new Float32Array(n); let o = 0; for (const p of parts) { y.set(p, o); o += p.length; } return y; };

console.log('Single strings (in tune and detuned), noise floors 0.001 / 0.003 / 0.006');
for (const nl of [0.001, 0.003, 0.006]) {
  let worst = 0, frames = 0, strums = 0;
  for (const m of STD) for (const det of [-30, -6, 0, 6, 30]) {
    reseed(m * 100 + det + 7);
    const f = freq(m) * Math.pow(2, det / 1200);
    const y = noise(cat(silence(0.4), pluck(f, SR, 4)), nl);
    const ev = run(y), d = displayed(ev, f);
    check(d.length > 0, 'no reading for MIDI '+m+' at offset '+det);
    frames += d.length;
    strums += ev.filter(e => e.type === 'strum').length;
    for (const v of d) worst = Math.max(worst, Math.abs(v));
  }
  console.log(`  noise ${nl}: frames shown ${frames}, worst error ${worst.toFixed(1)} cents, false strum events ${strums}`);
  check(worst < 4, `worst error ${worst.toFixed(1)} c at noise ${nl}`);
  check(strums === 0, `${strums} false strums at noise ${nl}`);
}

console.log('Strums (cents per string, low E first)');
const cases = [[0, 0, 0, 0, 0, 0], [-20, 0, 0, 0, 0, 0], [0, -18, 0, 9, -25, 0], [10, -10, 8, -6, 12, -9], [0, 0, 0, 0, 0, 15]];
for (const d of cases) {
  reseed(42);
  const s = new Float32Array(SR * 3);
  STD.forEach((m, i) => mix(s, pluck(freq(m) * Math.pow(2, d[i] / 1200), SR, 3, { amp: 0.18, t0: i * 0.015, B: i < 3 ? 0.00012 : 0.00004 })));
  const ev = run(noise(cat(silence(0.4), s), 0.002));
  const st = ev.filter(e => e.type === 'strum');
  const med = STD.map((m, i) => {
    const v = st.map(e => e.res[i]).filter(Boolean).map(r => cents(r.f, freq(m))).sort((a, b) => a - b);
    return v.length ? v[v.length >> 1] : NaN;
  });
  const err = med.map((v, i) => Math.abs(v - d[i]));
  console.log(`  true ${d.map(v => String(v).padStart(4)).join('')} | read ${med.map(v => String(Math.round(v)).padStart(4)).join('')} | strum events ${st.length}, pitch events ${ev.filter(e => e.type === 'pitch').length}`);
  check(st.length > 5, 'strum not detected');
  check(err.slice(0, 4).every(e => e < 3), 'low four strings off by >3 c');
  check(err.every(e => e < 8), 'a string off by >8 c');
}

console.log('Phone mic: weak fundamental, 50 Hz mains hum');
{
  let worst = 0, octave = 0;
  for (const fund of [1, 0.15, 0.05]) for (const m of STD) {
    reseed(m + 900);
    const f = freq(m), y = noise(cat(silence(0.4), pluck(f, SR, 4, { B: 0.0001, fund })), 0.003);
    for (let i = 0; i < y.length; i++) y[i] += 0.004 * Math.sin(2 * Math.PI * 50 * i / SR);
    const values = displayed(run(y), f * Math.sqrt(1.0001));
    check(values.length > 0, 'no reading for weak fundamental '+m);
    for (const v of values) {
      if (Math.abs(v) > 600) octave++; else worst = Math.max(worst, Math.abs(v));
    }
  }
  console.log(`  worst error ${worst.toFixed(1)} cents, octave errors shown ${octave}`);
  check(worst < 3, `weak fundamental / hum: worst ${worst.toFixed(1)} c`);
  check(octave === 0, `${octave} octave errors shown`);
}

console.log('Load: 10 s of strum through the analyser');
{
  const s = new Float32Array(SR * 10);
  STD.forEach((m, i) => mix(s, pluck(freq(m), SR, 10, { amp: 0.18 })));
  const t0 = process.hrtime.bigint(); run(s); const ms = Number(process.hrtime.bigint() - t0) / 1e6;
  console.log(`  ${ms.toFixed(0)} ms of CPU for 10 s of audio (${(ms / 100).toFixed(1)}% of real time)`);
}
console.log(failures ? `\n${failures} check(s) failed` : '\nall checks passed');
process.exit(failures ? 1 : 0);
