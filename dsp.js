/* Tuner DSP: pitch detection (YIN), six-string strum analysis (FFT) and a
   streaming analyser that turns raw microphone samples into events.
   Plain script: loaded by the worker with importScripts and by Node tests. */
(function (root) {
  'use strict';

  const FMIN = 50;          // Hz, lowest pitch searched (below Drop C)
  const FMAX = 1100;        // Hz
  const YIN_THRESHOLD = 0.15;
  const AP_MAX = 0.05;      // max aperiodicity accepted as a clean single note
  const MIN_LEVEL = 0.0009;  // absolute RMS floor of the gate
  const ATTACK = 0.074;      // s skipped after a pluck: the attack runs sharp
  const STRUM_MIN = 0.4;    // s of signal needed after the onset to read a strum

  const cents = (f, ref) => 1200 * Math.log2(f / ref);

  /* YIN (de Cheveigné & Kawahara, 2002). Returns the pitch and its
     aperiodicity (0 = perfectly periodic), or null. */
  function yin(x, sr, fmin = FMIN, fmax = FMAX, thr = YIN_THRESHOLD) {
    const tauMax = Math.min(Math.floor(sr / fmin) + 2, x.length >> 1);
    const tauMin = Math.max(2, Math.floor(sr / fmax));
    const W = Math.min(x.length >> 1, 2048, x.length - tauMax);
    const d = new Float32Array(tauMax + 1);
    d[0] = 1;
    let sum = 0;
    for (let t = 1; t <= tauMax; t++) {
      let v = 0;
      for (let i = 0; i < W; i++) { const e = x[i] - x[i + t]; v += e * e; }
      sum += v;
      d[t] = sum ? v * t / sum : 1;
    }
    let tau = -1;
    for (let t = tauMin; t < tauMax; t++) {
      if (d[t] < thr) {
        while (t + 1 < tauMax && d[t + 1] < d[t]) t++;
        tau = t;
        break;
      }
    }
    if (tau < 1) return null;
    const a = d[tau - 1], b = d[tau], c = d[tau + 1], den = a - 2 * b + c;
    return { f: sr / (tau + (den ? (a - c) / (2 * den) : 0)), ap: b };
  }

  /* Complex DFT of w·x at one frequency (cycles per sample), by recurrence. */
  function tone(x, o, w, fr) {
    const c = Math.cos(2 * Math.PI * fr), sn = Math.sin(2 * Math.PI * fr);
    let cr = 1, ci = 0, re = 0, im = 0;
    for (let i = 0; i < w.length; i++) {
      const v = x[o + i] * w[i];
      re += v * cr; im -= v * ci;
      const t = cr * c - ci * sn; ci = cr * sn + ci * c; cr = t;
    }
    return { re, im, m: Math.hypot(re, im) };
  }

  /* Phase-vocoder refinement: the same partial read in two windows D samples
     apart advances in phase by 2π·f·D/sr, which pins f far tighter than the
     period search. It reads the fundamental partial itself (what a tuner
     should match), or the second when the fundamental is too weak to trust.
     x holds M + D samples; returns null if the estimate disagrees with f0. */
  function refine(x, sr, f0, w, D) {
    const M = w.length;
    let h = 1, a = tone(x, 0, w, f0 / sr);
    const a2 = 2 * f0 < 1800 ? tone(x, 0, w, 2 * f0 / sr) : null;
    if (a2 && a.m < 0.2 * a2.m) { h = 2; a = a2; }
    const fh = h * f0, b = tone(x, D, w, fh / sr);
    if (!a.m || !b.m) return null;
    let dp = Math.atan2(b.im, b.re) - Math.atan2(a.im, a.re) - 2 * Math.PI * fh * D / sr;
    dp -= 2 * Math.PI * Math.round(dp / (2 * Math.PI));
    const f = (fh + dp * sr / (2 * Math.PI * D)) / h;
    return Math.abs(cents(f, f0)) < 25 && M ? f : null;
  }

  /* In-place radix-2 FFT. */
  function fft(re, im) {
    const n = re.length;
    for (let i = 1, j = 0; i < n; i++) {
      let bit = n >> 1;
      for (; j & bit; bit >>= 1) j ^= bit;
      j |= bit;
      if (i < j) {
        let t = re[i]; re[i] = re[j]; re[j] = t;
        t = im[i]; im[i] = im[j]; im[j] = t;
      }
    }
    for (let len = 2; len <= n; len <<= 1) {
      const ang = -2 * Math.PI / len, wr = Math.cos(ang), wi = Math.sin(ang), half = len >> 1;
      for (let i = 0; i < n; i += len) {
        let cr = 1, ci = 0;
        for (let k = 0; k < half; k++) {
          const u = i + k, v = u + half;
          const tr = re[v] * cr - im[v] * ci, ti = re[v] * ci + im[v] * cr;
          re[v] = re[u] - tr; im[v] = im[u] - ti;
          re[u] += tr; im[u] += ti;
          const c = cr * wr - ci * wi; ci = cr * wi + ci * wr; cr = c;
        }
      }
    }
  }

  /* One windowed spectrum, then each string is read from the partials of it
     that no lower string shares. Strings with no free partial (B and high E
     in standard tuning) are read next to the shared harmonic and flagged
     approximate. */
  function analyzeStrum(x, sr, targets) {
    // Harmonic ownership must follow pitch even for re-entrant tunings.
    const order = targets.map((_, i) => i).sort((a,b) => targets[a] - targets[b]);
    const sorted = order.map(i => targets[i]);
    const result = spectrum(x, sr, sorted);
    const res = targets.map(() => null);
    order.forEach((i,j) => {
      if (sorted[j] !== sorted[j-1] && sorted[j] !== sorted[j+1]) res[i] = result.res[j];
    });
    return { res, isStrum: result.isStrum && res.filter(Boolean).length >= 3 };
  }

  function spectrum(x, sr, targets) {
    const L = x.length;
    let N = 1;
    while (N < L * 2.5) N <<= 1;
    const re = new Float64Array(N), im = new Float64Array(N);
    for (let i = 0; i < L; i++) re[i] = x[i] * (0.5 - 0.5 * Math.cos(2 * Math.PI * i / (L - 1)));
    fft(re, im);
    const hz = sr / N, top = Math.min(N >> 1, Math.ceil(1600 / hz));
    const mag = new Float64Array(top + 2);
    let max = 0;
    for (let i = 0; i < mag.length; i++) {
      mag[i] = Math.hypot(re[i], im[i]);
      if (i * hz > 55 && mag[i] > max) max = mag[i];
    }
    if (!max) return { res: targets.map(() => null), isStrum: false };
    const peaks = (f, width = 80) => {
      const out = [];
      const lo = Math.max(1, Math.floor(f * Math.pow(2, -width / 1200) / hz));
      const hi = Math.min(mag.length - 2, Math.ceil(f * Math.pow(2, width / 1200) / hz));
      for (let i = lo; i <= hi; i++) {
        if (mag[i] > max * 0.05 && mag[i] > mag[i - 1] && mag[i] >= mag[i + 1]) {
          const a = Math.log(mag[i - 1] + 1e-12), b = Math.log(mag[i]), c = Math.log(mag[i + 1] + 1e-12);
          const den = a - 2 * b + c;
          out.push({ f: (i + (den ? 0.5 * (a - c) / den : 0)) * hz, m: mag[i] });
        }
      }
      return out.sort((p, q) => q.m - p.m);
    };
    const res = [];
    let clean = 0;
    targets.forEach((t, i) => {
      const clash = h => targets.slice(0, i).some(u => {
        for (let k = 1; k <= 8; k++) if (Math.abs(cents(h * t, k * u)) < 90) return true;
        return false;
      });
      // A higher open string may lie exactly at the lower string's second partial.
      const free = [1, 2].filter(h => !clash(h) &&
        !targets.slice(i + 1).some(u => Math.abs(cents(h * t, u)) < 90));
      if (free.length) {
        let s = 0, w = 0;
        free.forEach(h => { const p = peaks(h * t)[0]; if (p) { s += p.f / h * p.m; w += p.m; } });
        if (w) { clean++; res[i] = { f: s / w, approx: false }; } else res[i] = null;
      } else {
        const others = [];
        res.forEach(r => { if (r) for (let k = 2; k <= 8; k++) others.push(k * r.f); });
        const ps = peaks(t), own = ps.filter(p => others.every(o => Math.abs(o - p.f) > 1.8)), p = own[0] || ps[0];
        res[i] = p ? { f: p.f, approx: !own[0] || others.some(o => Math.abs(o - p.f) < 4) } : null;
      }
    });
    return { res, isStrum: clean >= 3 };
  }

  /* Second-order low-pass (RBJ cookbook), returns a per-sample function. */
  function lowpass(fc, sr) {
    const w = 2 * Math.PI * fc / sr, al = Math.sin(w) / Math.SQRT2, cw = Math.cos(w), a0 = 1 + al;
    const b0 = (1 - cw) / 2 / a0, b1 = (1 - cw) / a0, b2 = b0, a1 = -2 * cw / a0, a2 = (1 - al) / a0;
    let x1 = 0, x2 = 0, y1 = 0, y2 = 0;
    return x => {
      const y = b0 * x + b1 * x1 + b2 * x2 - a1 * y1 - a2 * y2;
      x2 = x1; x1 = x; y2 = y1; y1 = y;
      return y;
    };
  }

  // Compare a short Hann-windowed spectrum against the preceding sound.
  // The phase change in overlapping windows gives a pitch for each partial.
  // A single strong harmonic cannot select a string, nor can a chord with
  // several similarly strong new fundamentals.
  class HarmonicProbe {
    constructor(sr) {
      this.sr = sr;
      this.d = Math.round(sr * .015);
      this.back = Math.round(sr * .16);
      this.w = Float32Array.from({ length: Math.round(sr * .098) },
        (_, i) => .5 - .5 * Math.cos(2 * Math.PI * i / (Math.round(sr * .098) - 1)));
      this.x = new Float32Array(this.w.length + this.d + this.back);
    }

    read(ring, pos, targets, rms, gate, ringing) {
      const {sr, w, x, d, back} = this;
      const scale = 4 / w.length;
      const min = Math.max(.12 * rms, gate * .65);
      for (let i=0; i<x.length; i++) x[i] = ring[(pos + ring.length - x.length + i) % ring.length];
      const candidates = [];
      const rising = [];
      for (const target of targets) {
        const parts = [];
        for (let h=1; h<=5 && h*target<1800; h++) {
          const fr = target*h/sr;
          const b = tone(x, back+d, w, fr);
          if (b.m * scale < min) continue;
          const old = tone(x, 0, w, fr);
          if (b.m < 1.6 * old.m) continue;
          // Several new fundamentals at once indicate a strum. A second
          // string may also be an overtone of a newly plucked low E.
          if (h === 1 && b.m*scale > .19*rms) rising.push(target);
          const a = tone(x, back, w, fr);
          if (a.m < .6*b.m || a.m > 1.5*b.m) continue;
          let cycles = (Math.atan2(b.im,b.re)-Math.atan2(a.im,a.re))/(2*Math.PI) - fr*d;
          cycles -= Math.round(cycles);
          const f = target + cycles * sr / (d*h);
          if (Math.abs(cents(f,target)) > 75) continue;
          parts.push({f, h, m:(b.m - old.m) * scale});
        }
        if (parts.length < 2) continue;
        const group = parts.map(p => parts.filter(q => Math.abs(cents(q.f,p.f)) < 12))
          .sort((a,b) => b.length-a.length)[0];
        if (group.length < 2 || group[0].h > 2 || !group.some(p => p.h%2)) continue;
        const score = group.reduce((v,p) => v+p.m,0);
        if (score < (ringing ? .68 : 1.15)*rms) continue;
        candidates.push({score, f:group.reduce((v,p) => v+p.f*p.m,0)/score});
      }
      const independent = rising.filter(f => !rising.some(g => g < f &&
        Math.abs(cents(f, g*Math.round(f/g))) < 65));
      if (independent.length >= (ringing ? 3 : 2)) return null;
      candidates.sort((a,b) => b.score-a.score);
      if (!candidates.length || (candidates[1] && candidates[1].score > .38*candidates[0].score)) return null;
      return candidates[0].f;
    }
  }

  /* Streaming analyser: feed it microphone blocks, get events back.
     level  {rms}               every hop (~21 ms)
     pitch  {f, ap}             a clean single note
     strum  {res:[{f,approx}]}  several strings at once */
  class Analyser {
    constructor(sampleRate) {
      this.step = Math.max(1, Math.round(sampleRate / 48000));
      this.sr = sampleRate / this.step;
      this.mid = new Float32Array(8192);
      this.midPos = 0;
      this.acc = 0; this.accN = 0;
      this.dec = Math.max(1, Math.round(this.sr / 12000));
      this.loSr = this.sr / this.dec;
      this.lo = new Float32Array(Math.round(this.loSr));
      this.loPos = 0; this.decN = 0;
      const a = lowpass(2000, this.sr), b = lowpass(2000, this.sr);
      this.lp = v => b(a(v));
      this.n = 0;
      this.hop = 1024; this.sinceHop = 0; this.hops = 0;
      this.noise = 0.001; this.env = 0; this.onset = -1e9;
      this.targets = []; this.minPitch = FMIN;
      this.window = new Float32Array(4096);
      this.refineBuffer = new Float32Array(5120);
      this.coarse = new Float32Array(Math.floor(4096 / this.dec));
      this.probe = new HarmonicProbe(this.loSr);
      this.lastMixed = this.lastClean = this.lastStrum = -Infinity;
      this.silent = true;
      this.win = new Float32Array(4096);
      for (let i = 0; i < 4096; i++) this.win[i] = 0.5 - 0.5 * Math.cos(2 * Math.PI * i / 4095);
    }

    setTargets(freqs) {
      this.targets = freqs.slice();
      this.minPitch = Math.min(FMIN, ...freqs.map(f => f * .88));
    }

    push(data) {
      const out = [];
      for (let i = 0; i < data.length; i++) {
        this.acc += data[i];
        if (++this.accN < this.step) continue;
        const v = this.acc / this.step;
        this.acc = 0; this.accN = 0;
        /* both paths read the low-passed signal: guitar fundamentals sit
           below 2 kHz, most microphone and room noise does not */
        const y = this.lp(v);
        this.mid[this.midPos] = y;
        this.midPos = (this.midPos + 1) & 8191;
        if (++this.decN >= this.dec) {
          this.decN = 0;
          this.lo[this.loPos] = y;
          this.loPos = (this.loPos + 1) % this.lo.length;
        }
        this.n++;
        if (++this.sinceHop >= this.hop) {
          this.sinceHop = 0;
          for (const e of this.analyse()) out.push(e);
        }
      }
      return out;
    }

    analyse() {
      const N = 4096, x = this.window, s0 = this.midPos - N;
      for (let i = 0; i < N; i++) x[i] = this.mid[(s0 + i) & 8191];
      let e = 0, es = 0;
      for (let i = 0; i < N; i++) { e += x[i] * x[i]; if (i >= N - 1024) es += x[i] * x[i]; }
      const rms = Math.sqrt(e / N), srms = Math.sqrt(es / 1024);
      const t = this.n / this.sr;
      this.hops++;

      /* noise floor: falls quickly to quiet levels, creeps up slowly */
      this.noise = rms < this.noise ? this.noise + (rms - this.noise) * (1 - Math.sqrt(.7)) : this.noise * Math.sqrt(1.01);
      this.noise = Math.max(this.noise, 2e-5);
      const gate = Math.max(MIN_LEVEL, this.noise * 6);
      const attack = srms > gate && (this.silent || (t - this.onset > .10 && srms > this.env * 1.65));
      if (attack) this.onset = t;
      this.silent = rms < gate && srms < gate;
      this.env = srms;

      const events = [{ type: 'level', rms, gate, attack, t }];
      if (rms < gate || srms < gate * .6 || t - this.onset < ATTACK) return events;

      // Use the existing low-pass, decimated ring for the period search only.
      // Keep the 4096-sample full-rate buffer for phase and harmonic checks.
      const dec = this.dec, len = Math.floor(N / dec), coarse = this.coarse;
      for (let i = 0; i < len; ++i) coarse[i] = this.lo[(this.loPos + this.lo.length - len + i) % this.lo.length];
      const p = yin(coarse, this.loSr, this.minPitch);
      // More tolerant only close to the selected tuning. This is a preview, not confirmation.
      const close = p && this.targets.some(f => Math.abs(cents(p.f, f)) < 55);
      if (p && (p.ap < AP_MAX || (close && p.ap < .105))) {
        /* subharmonic check: a real low note has odd partials; when only the
           even ones are there (decaying tail over mains hum) YIN read an
           octave low */
        if (p.f < 200) {
          const w = this.win, k = q => tone(x, 0, w, q * p.f / this.sr).m;
          if ((p.f > 62 || this.minPitch < FMIN ? k(1) : 0) + k(3) + k(5) < 0.1 * (k(2) + k(4))) p.f *= 2;
        }
        const D = 1024, y = this.refineBuffer, s2 = this.midPos - N - D;
        for (let i = 0; i < N + D; i++) y[i] = this.mid[(s2 + i) & 8191];
        // Reject isolated mains hum, including notes near the low Drop C limit.
        if (Math.min(Math.abs(p.f-50), Math.abs(p.f-60)) < .65 &&
            tone(x,0,this.win,2*p.f/this.sr).m < .08*tone(x,0,this.win,p.f/this.sr).m) return events;
        const f = refine(y, this.sr, p.f, this.win, D);
        this.lastClean = t;
        events.push({ type: 'pitch', f: f || p.f, ap: p.ap, t });
        return events;
      }
      // A new pluck may sit on top of a long decaying note. Only use
      // growing, phase-coherent partials, never the old note's energy.
      const fresh = t-this.lastStrum > .30 && t - this.onset >= .10 && this.probe.read(this.lo, this.loPos, this.targets, rms, gate, t-this.lastClean < 1.1);
      if (fresh) {
        this.lastMixed = t;
        events.push({ type: 'pitch', f: fresh, ap: .04, mixed: true, t });
        return events;
      }
      if (this.hops % 5 || this.targets.length < 3 || t - this.lastMixed < .37) return events;
      const L = this.lo.length;
      const avail = Math.min(L, Math.floor((t - this.onset - 0.06) * this.loSr));
      if (avail < STRUM_MIN * this.loSr) return events;
      const seg = new Float32Array(avail), s1 = this.loPos - avail + L;
      for (let i = 0; i < avail; i++) seg[i] = this.lo[(s1 + i) % L];
      const r = analyzeStrum(seg, this.loSr, this.targets);
      if (r.isStrum) {
        this.lastStrum = t;
        events.push({ type: 'strum', res: r.res, t });
      }
      return events;
    }
  }

  root.TunerDSP = { cents, yin, refine, fft, analyzeStrum, Analyser, AP_MAX };
})(typeof self !== 'undefined' ? self : globalThis);
