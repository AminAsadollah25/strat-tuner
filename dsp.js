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
  const ATTACK = 0.045;      // s skipped after a pluck: the attack runs sharp
  const STRUM_MIN = 0.245;    // s of signal needed after the onset to read a strum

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
        // A higher partial often resolves two fundamentals which occupy
        // the same FFT lobe. Require agreement across distinct orders and
        // discard peaks explained by other open strings.
        const evidence=[];
        for (let h=1;h<=5 && h*t<1580;h++) {
          if (targets.slice(i+1).some(u=>Math.abs(cents(h*t,u))<85)) continue;
          for(const q of peaks(h*t,60)){
            const shared=res.some(r=>{
              if(!r)return false;
              const k=Math.round(q.f/r.f);
              return k>0 && Math.abs(q.f-k*r.f)<Math.max(1.7, q.f*.003);
            });
            if(!shared)evidence.push({h,f:q.f/h,m:q.m});
          }
        }
        let best=null, weight=0;
        for(const candidate of evidence){
          const group=evidence.filter(q=>Math.abs(cents(q.f,candidate.f))<6);
          if(new Set(group.map(q=>q.h)).size<2 || !group.some(q=>q.h<=2)) continue;
          const total=group.reduce((v,q)=>v+q.m,0);
          if(total>weight){
            best=group.reduce((v,q)=>v+q.f*q.m,0)/total;
            weight=total;
          }
        }
        if(best) res[i]={f:best,approx:others.some(o=>Math.abs(o-best)<4)};
        else res[i]=p ? {f:p.f,approx:!own[0] || others.some(o=>Math.abs(o-p.f)<4)} : null;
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
    constructor(sr, span=.098) {
      this.sr = sr;
      this.d = Math.round(sr * span*.153);
      this.back = Math.round(sr * .16);
      this.w = Float32Array.from({ length: Math.round(sr * span) },
        (_, i) => .5 - .5 * Math.cos(2 * Math.PI * i / (Math.round(sr * span) - 1)));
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

  // Spectral evidence independent of the instrument. Retain the strongest
  // peaks and interpolate off-bin frequencies on the log-magnitude curve.
  class PeakBank {
    constructor(size, sr) {
      this.sr = sr;
      this.re = new Float64Array(size);
      this.im = new Float64Array(size);
      this.mag = new Float64Array(size/2+1);
    }
    read(ring, pos, len, limit) {
      const {re,im,mag,sr} = this, hz = sr/re.length;
      re.fill(0); im.fill(0);
      for (let j=0; j<len; j++) {
        const w = .5-.5*Math.cos(2*Math.PI*j/(len-1));
        re[j] = ring[(pos+ring.length-len+j)%ring.length]*w;
      }
      fft(re,im);
      let max=0;
      const end = Math.min(mag.length-1,Math.floor(limit/hz));
      for(let j=0;j<=end;j++){
        mag[j]=Math.hypot(re[j],im[j]);
        if(j*hz>30) max=Math.max(max,mag[j]);
      }
      const peaks=[];
      for(let j=Math.ceil(27/hz);j<end;j++){
        if(mag[j]<=max*.048 || mag[j]<=mag[j-1] || mag[j]<mag[j+1]) continue;
        const a=Math.log(mag[j-1]+1e-12), b=Math.log(mag[j]), c=Math.log(mag[j+1]+1e-12);
        const delta=.5*(a-c)/(a-2*b+c);
        peaks.push({f:(j+delta)*hz, m:mag[j]/max, amp:4*mag[j]/len});
      }
      return peaks.sort((a,b)=>b.m-a.m).slice(0,40);
    }
  }

  // A body resonance may mask the fundamental. Fit harmonics to the
  // measured peaks, with the tuning used only to bound the search.
  function recover(peaks, targets) {
    const fits=[];
    for(const target of targets) {
      const parts=[];
      for(let h=1;h<=6;h++){
        const p=peaks.find(p=>Math.abs(cents(p.f,h*target))<64 && p.m>.09);
        if(p)parts.push({h,f:p.f/h,m:p.m});
      }
      if(parts.length<2)continue;
      let best=null;
      for(const seed of parts) {
        const group=parts.filter(p=>Math.abs(cents(p.f,seed.f))<(p.h===1?25:16));
        if(group.length<2 || group[0].h>2 || !group.some(p=>p.h%2) ||
            (group.length===2 && group[0].h!==1 && group[1].h!==3))continue;
        let sum=0, weight=0, power=0;
        for(const p of group){
          const w=p.m*Math.min(3,p.h);
          sum+=p.f*w; weight+=w; power+=p.m;
        }
        const score=power*Math.sqrt(group.length);
        if(!best || score>best.score) best={f:sum/weight,score,group};
      }
      if(best && best.score>1.05 && (best.group.length>=3 ||
          best.group[1].m>.34 && best.group[0].m>.25)) fits.push(best);
    }
    fits.sort((a,b)=>b.score-a.score);
    const top=fits[0];
    if(!top || !top.group.some(p=>p.h>1 && p.m>.29) || (fits[1] && fits[1].score>top.score*.62)) return null;
    const competing=peaks.filter(p=>p.m>.33 && !top.group.some(g=>Math.abs(cents(g.f*g.h,p.f))<5));
    if(competing.length>2 || (competing.length && top.group.length<3 && top.score<1.6))return null;
    // A fretted note and its octave can masquerade as two partials of a
    // lower open string. Require energy outside that series.
    const lead=peaks[0].f;
    if (!targets.some(q=>Math.abs(cents(lead,q))<90)) {
      const h=Math.round(lead/top.f);
      if (h>=2 && Math.abs(cents(lead,h*top.f))<26 &&
          peaks.some(p=>p.m>.18 && Math.abs(cents(p.f,2*lead))<17) &&
          !top.group.some(p=>p.h%h && p.m>.28)) return null;
    }
    return top.f;
  }

  // Several harmonics can identify a string even when its fundamental
  // is masked. These estimates never feed the tuning hold.
  const gcd = (a,b) => b ? gcd(b,a%b) : a;
  function harmonicFamily(peaks, targets) {
    const nearTarget = f => targets.some(t => Math.abs(cents(f,t)) < 90);
    if (!peaks.length || !nearTarget(peaks[0].f)) return null;
    const fits = [];
    targets.forEach((target,i) => {
      const parts = [];
      for (const {f,m,amp} of peaks) {
        const h = Math.round(f/target);
        if (h>=1 && h<=10 && Math.abs(cents(f/h,target))<65) parts.push({f:f/h,h,m,amp});
      }
      let best = null;
      for (const seed of parts) {
        const group = [];
        for (const p of parts) {
          if (Math.abs(cents(p.f,seed.f))>(p.h<=2 ? 15 : 9) || group.some(q=>q.h===p.h)) continue;
          group.push(p);
        }
        // Multiples of a common order are also explained by a higher note.
        if (group.length<2 || group.reduce((v,p)=>gcd(v,p.h),0)!==1) continue;
        if (group.length===2 && (!group.some(p=>p.h===1 && p.m>=.15) ||
            !group.some(p=>p.h===2 && p.m>=.28))) continue;
        const total = group.reduce((v,p)=>v+p.m,0);
        const root = group.find(p=>p.h===1);
        if (root && total < 1.5*root.m) continue;
        if (group.length>=4 ? total<.36 : total<.50 || !group.some(p=>p.m>=.22)) continue;
        if (group.length<5 && !group.some(p=>p.h<=3)) continue;
        const score = group.length**1.5*Math.sqrt(total);
        if (best && best.score>=score) continue;
        let sum=0, weight=0;
        for (const p of group) {
          const w = Math.sqrt(p.m)*Math.min(p.h,4);
          sum+=p.f*w;
          weight+=w;
        }
        best = {i,f:sum/weight,score,group};
      }
      if (best) fits.push(best);
    });
    const [a,b] = fits.sort((x,y)=>y.score-x.score);
    if (!a || (b && b.score>.68*a.score) || !a.group.some(p=>p.h>=2 && p.h<=4)) return null;
    // A loud 3rd/6th pair can be a separate fretted note one twelfth up.
    if (!a.group.some(p=>p.h===1) && a.group.filter(p=>p.h%3===0).reduce((s,p)=>s+p.m,0) >
        2*a.group.filter(p=>p.h%3!==0).reduce((s,p)=>s+p.m,0)) return null;
    const h = Math.round(peaks[0].f/a.f);
    if (h>=3 && Math.abs(cents(peaks[0].f,h*a.f))<50) return null;
    // Veto a louder off-target note with its own coherent series.
    if (peaks.some(p=>p.m>=.65 && !nearTarget(p.f) &&
        ![2,3,4,5].some(k=>Math.abs(cents(p.f,k*a.f))<16) &&
        [2,3].some(k=>peaks.some(q=>q.m>=.35 && Math.abs(cents(q.f,k*p.f))<14)))) return null;
    return a;
  }

  class PluckHistory {
    constructor() {
      this.start = -Infinity;
      this.before = [];
      this.recent = [];
      this.suggested = false;
      this.strum = false;
      this.early = null;
    }

    begin(t, before) {
      this.start = t;
      this.before = before;
      this.recent.length = 0;
      this.suggested = this.strum = false;
      this.early = null;
    }

    // Compare absolute amplitudes, even when the strongest peak has changed.
    growing(f, amplitude) {
      return !this.before.some(p=>Math.abs(cents(p.f,f))<38 && p.amp*1.45>amplitude);
    }

    suggest(peaks, targets, t) {
      const a = harmonicFamily(peaks,targets), recent = this.recent;
      const prev = recent[recent.length-1];
      if (!a || a.group.filter(p=>this.growing(p.f*p.h,p.amp)).length<2) {
        recent.length=0;
        return null;
      }
      if (prev && (prev.i!==a.i || t-prev.t>.023 || Math.abs(cents(prev.f,a.f))>10)) recent.length=0;
      const f = a.group.map(p=>p.f);
      const upper = [3,4,5].every(h=>a.group.some(p=>p.h===h)) &&
        a.group.length>=4 && a.group.every(p=>p.h>=3) &&
        cents(Math.max(...f),Math.min(...f))<5;
      recent.push({i:a.i,f:a.f,t,upper});
      if (recent.length>4) recent.shift();
      if (recent.length<4 || t-this.start<.15) return null;
      const hz=recent.slice(1).map(p=>p.f);
      if (cents(Math.max(...hz),Math.min(...hz))>12) return null;
      this.suggested=true;
      if (recent.every(r=>r.upper) && cents(Math.max(...hz),Math.min(...hz))<3) {
        return {type:'pitch',f:hz.sort((x,y)=>x-y)[1],mixed:true,upper:true,ap:.08,t};
      }
      return {type:'candidate',i:a.i,t};
    }

    // Require energy that rose after the attack on at least three strings.
    // Shared upper partials cannot supply the entire case for a chord.
    multiple(peaks, res) {
      let rising=0, supported=0;
      for (const r of res) {
        if (!r || r.approx) continue;
        const parts = peaks.filter(p=>{
          const h=Math.round(p.f/r.f);
          if (h<1 || h>5 || Math.abs(cents(p.f,h*r.f))>32 || !this.growing(p.f,p.amp)) return false;
          return !res.some(q=>q && q.f<r.f && Math.abs(cents(p.f,q.f*Math.round(p.f/q.f)))<18);
        });
        if (!parts.some(p=>p.f<2.1*r.f) && parts.length<2) continue;
        rising++;
        if (parts.length>=2) supported++;
      }
      return rising>=3 && supported>=(this.suggested ? 3 : 2);
    }
  }

  /* Streaming analyser: feed it microphone blocks, get events back.
     level  {rms}               every hop (~16 ms)
     candidate {i}             name only, no tuning offset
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
      this.hop = 768; this.sinceHop = 0; this.hops = 0;
      this.noise = 0.001; this.env = 0; this.onset = -1e9;
      this.pluck = new PluckHistory();
      this.targets = []; this.minPitch = FMIN;
      this.fastWin = Float32Array.from({ length: 2560 }, (_,i) => .5 - .5*Math.cos(2*Math.PI*i/2559));
      this.window = new Float32Array(4096);
      this.refineBuffer = new Float32Array(6144);
      this.coarse = new Float32Array(Math.floor(4096 / this.dec));
      this.bank = new PeakBank(8192,this.loSr);
      this.probe = new HarmonicProbe(this.loSr);
      this.shortProbe = new HarmonicProbe(this.loSr,.065);
      this.lastMixed = this.lastClean = this.lastStrum = -Infinity;
      this.silent = true;
      this.win = new Float32Array(4096);
      for (let i = 0; i < 4096; i++) this.win[i] = 0.5 - 0.5 * Math.cos(2 * Math.PI * i / 4095);
    }

    setTargets(freqs) {
      this.targets = freqs.slice();
      this.pluck = new PluckHistory();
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
      // Short first pass for an isolated attack, full aperture once settled.
      const t = this.n / this.sr;
      const fast = t-this.onset < .098 && this.minPitch >= 45;
      const N = fast ? this.fastWin.length : 4096, win = fast ? this.fastWin : this.win;
      const x = this.window, s0 = this.midPos - N;
      for (let i = 0; i < N; i++) x[i] = this.mid[(s0 + i) & 8191];
      let e = 0, es = 0;
      for (let i = 0; i < N; i++) { e += x[i] * x[i]; if (i >= N - this.hop) es += x[i] * x[i]; }
      const rms = Math.sqrt(e / N), srms = Math.sqrt(es / this.hop);
      this.hops++;

      /* noise floor: falls quickly to quiet levels, creeps up slowly */
      this.noise = rms < this.noise ? this.noise + (rms - this.noise) * (1 - Math.sqrt(.7)) : this.noise * 1.0037;
      this.noise = Math.max(this.noise, 2e-5);
      const gate = Math.max(MIN_LEVEL, this.noise * 6);
      const attack = srms > gate && (this.silent || (t - this.onset > .10 && srms > this.env * 1.65));
      const pluck = this.pluck;
      if (attack) {
        // A second level peak from the same attack still breaks the hold.
        // Keep the initial spectrum across a short swell. The candidate
        // history restarts independently if the pitch changes.
        if (this.silent || t-pluck.start>.21) {
          const start = t-this.hop/this.sr;
          const pos = this.loPos-Math.ceil(this.hop/this.dec);
          pluck.begin(start, this.silent ? [] : this.bank.read(this.lo,pos,Math.round(.14*this.loSr),1800));
        }
        this.onset = t;
      }
      this.silent = rms < gate && srms < gate;
      this.env = Math.max(srms,this.env*.70);

      const events = [{ type: 'level', rms, gate, attack, t }];
      if (rms < gate || srms < gate * .6) return events;
      const elapsed=t-pluck.start;
      if (!pluck.suggested && elapsed>=.096 && elapsed<=.38 && t-this.lastStrum>.30 &&
          this.targets.length && t-this.lastClean>.045) {
        const len=Math.round(this.loSr*Math.min(.158,elapsed));
        const hint=pluck.suggest(this.bank.read(this.lo,this.loPos,len,1800),this.targets,t);
        if (hint) {
          events.push(hint);
          if (hint.upper) return events;
        }
      }
      if (t - this.onset < ATTACK) return events;
      if (this.targets.length>=3 && !pluck.early && elapsed>=.29 && elapsed<.95 && t-this.lastClean>.07) {
        const pos=this.loPos-Math.round((elapsed-.29)*this.loSr);
        pluck.early=this.bank.read(this.lo,pos,Math.round(.29*this.loSr),1800);
      }

      // Use the existing low-pass, decimated ring for the period search only.
      // Keep the 4096-sample full-rate buffer for phase and harmonic checks.
      const dec = this.dec, len = Math.floor(N / dec), coarse = this.coarse;
      for (let i = 0; i < len; ++i) coarse[i] = this.lo[(this.loPos + this.lo.length - len + i) % this.lo.length];
      const p = yin(coarse.subarray(0, len), this.loSr, this.minPitch);
      // More tolerant only close to the selected tuning. This is a preview, not confirmation.
      const close = p && this.targets.some(f => Math.abs(cents(p.f, f)) < 55);
      if (p && (p.ap < AP_MAX || (close && p.ap < .08))) {
        /* subharmonic check: a real low note has odd partials; when only the
           even ones are there (decaying tail over mains hum) YIN read an
           octave low */
        if (p.f < 250) {
          const w = win, k = q => tone(x, 0, w, q * p.f / this.sr).m;
          const root=k(1), second=k(2), odd=k(3)+k(5), fourth=k(4);
          if (p.f>65 && fourth>rms*N*.18 && root+second+odd<.48*fourth) p.f*=4;
          else if ((p.f>62 || this.minPitch<FMIN ? root : 0)+odd < .1*(second+fourth)) p.f*=2;
        }
        const D = p.f < 60 ? Math.min(2048, Math.round(this.sr/p.f)) : this.hop, y = this.refineBuffer, s2 = this.midPos - N - D;
        for (let i = 0; i < N + D; i++) y[i] = this.mid[(s2 + i) & 8191];
        // Reject isolated mains hum, including notes near the low Drop C limit.
        if (Math.min(Math.abs(p.f-50), Math.abs(p.f-60)) < .65 &&
            tone(x,0,win,2*p.f/this.sr).m < .08*tone(x,0,win,p.f/this.sr).m) return events;
        let f = refine(y, this.sr, p.f, win, D);
        // Room and body resonances can pull the fundamental off pitch.
        // Require independent upper partials to agree before blending.
        if (f && f < 450 && p.ap > .002) {
          const estimates=[];
          for (let h=2;h<=4;h++) {
            if (tone(x,0,win,h*f/this.sr).m < .045*rms*N) continue;
            const candidate=refine(y,this.sr,h*f,win,D);
            if(candidate) estimates.push(candidate/h);
          }
          if(estimates.length>=2){
            estimates.sort((a,b)=>a-b);
            const center=estimates[1];
            const near=estimates.filter(q=>Math.abs(cents(q,center))<12);
            if(near.length>=2)f=(f+near.reduce((v,q)=>v+q,0)*2)/(1+near.length*2);
          }
        }
        // A periodic tail can momentarily double the estimated period.
        // Without another pluck, require odd partials for this octave jump.
        const hz = f || p.f;
        if (this.lastClean>this.onset && t-this.lastClean<.10 &&
            Math.abs(cents(hz*2,this.cleanHz))<30 &&
            tone(x,0,win,hz/this.sr).m + tone(x,0,win,3*hz/this.sr).m <
            .25*(tone(x,0,win,2*hz/this.sr).m + tone(x,0,win,4*hz/this.sr).m)) return events;
        this.cleanHz = hz;
        this.lastClean = t;
        events.push({ type: 'pitch', f: f || p.f, ap: p.ap, phase: !!f, t });
        return events;
      }
      // A new pluck may sit on top of a long decaying note. Only use
      // growing, phase-coherent partials, never the old note's energy.
      let fresh = t-this.lastStrum > .30 && t - this.onset >= .085 && this.probe.read(this.lo, this.loPos, this.targets, rms, gate, t-this.lastClean < 1.1);
      if (!fresh && t-this.lastClean<1.1 && t-this.lastStrum>.30 && t-this.onset>=.065) {
        fresh=this.shortProbe.read(this.lo,this.loPos,this.targets,rms,gate,true);
      }
      if (fresh) {
        this.lastMixed = t;
        events.push({ type: 'pitch', f: fresh, ap: .04, mixed: true, t });
        return events;
      }
      const age=t-this.onset;
      if(age>=.115 && age<.30 && t-this.lastStrum>.30 && this.targets.length){
        const len=Math.round(this.loSr*Math.min(.175,age));
        const f=recover(this.bank.read(this.lo,this.loPos,len,1800), this.targets);
        if(f) {
          const last=pluck.recent[pluck.recent.length-1];
          const corroborated=!!(pluck.suggested && last && t-last.t<.04 && Math.abs(cents(f,last.f))<4);
          events.push({corroborated,type:'pitch',f,ap:.08,mixed:true,t});
          return events;
        }
      }
      if (this.hops % 4 || this.targets.length < 3 || t - this.lastMixed < .37) return events;
      const L = this.lo.length;
      const avail = Math.min(L, Math.floor((t - this.onset - 0.06) * this.loSr));
      if (avail < STRUM_MIN * this.loSr) return events;
      const seg = new Float32Array(avail), s1 = this.loPos - avail + L;
      for (let i = 0; i < avail; i++) seg[i] = this.lo[(s1 + i) % L];
      const r = analyzeStrum(seg, this.loSr, this.targets);
      if (r.isStrum && !pluck.strum) {
        const len=Math.min(avail, Math.round(.255*this.loSr));
        // Check the onset interval as well as the current spectrum.
        // Energy from successive isolated notes must not accumulate.
        pluck.strum=pluck.early && pluck.multiple(pluck.early,r.res) &&
          pluck.multiple(this.bank.read(this.lo,this.loPos,len,1800),r.res);
      }
      if (r.isStrum && pluck.strum) {
        this.lastStrum = t;
        events.push({ type: 'strum', res: r.res, t });
      }
      return events;
    }
  }

  root.TunerDSP = { PeakBank, cents, yin, refine, fft, analyzeStrum, Analyser, AP_MAX };
})(typeof self !== 'undefined' ? self : globalThis);
