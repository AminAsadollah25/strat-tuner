/* Shared by the UI and regression tests. All durations use microphone time,
   so missing frames and main-thread delays cannot finish a tuning hold. */
(function(root) {
  'use strict';
  const cents = (f, ref) => 1200 * Math.log2(f / ref);
  const IN_TUNE = 3, LOCK_SECONDS = .36;
  const median = a => {
    const s = a.slice().sort((x,y) => x-y), mid = s.length >> 1;
    return s.length % 2 ? s[mid] : (s[mid-1]+s[mid])/2;
  };

  class Tracker {
    constructor() { this.reset(); }
    reset() {
      this.history = [];
      this.shown = null;
      this.since = null;
      this.index = null;
      this.last = -Infinity;
    }

    pitch(e, targets, locked = null) {
      const t = e.t;
      const distances = targets.map((f,i) => ({i, c:cents(e.f, f)}));
      distances.sort((a,b) => Math.abs(a.c)-Math.abs(b.c));
      const match = locked === null ? distances[0] : distances.find(r => r.i === locked);
      // Do not fold a ringing E4 onto E2, even when E2 is manually locked.
      if (!match || !Number.isFinite(match.c) || Math.abs(match.c) > (locked === null ? 150 : 235)) {
        this.reset();
        return null;
      }
      if (locked === null && distances.length > 1 &&
          Math.abs(distances[1].c)-Math.abs(match.c) < 14) {
        this.reset();
        return {ambiguous:true};
      }
      const {i,c} = match;
      const hist = this.history;
      if (i !== this.index || t-this.last > .065 || t <= this.last ||
          (hist.length && Math.abs(c-hist[hist.length-1].c) > 35)) this.reset();
      if (this.index===null) this.start=t;
      this.index = i;
      this.last = t;
      this.history.push({c, t, ap:e.ap, phase:e.phase, mixed:e.mixed});
      if (this.history.length > 5) this.history.shift();
      const recent = this.history.slice(-3);
      if (recent.length < 2 && !e.upper) return null;
      const values = recent.map(r => r.c);
      const spread = Math.max(...values)-Math.min(...values);
      const mixed = recent.some(r => r.mixed);
      const quick = recent.length === 2 && !mixed && spread < 3 &&
        recent.every(r => r.phase && r.ap < .025);
      // The upper-only path has already verified four consecutive spectra.
      // Other mixed readings need four frames, or three with a second fit.
      const supported = !!e.corroborated && spread<5 && recent.every(r=>r.mixed);
      const value = e.upper ? c : median(values);
      const prior = this.history[this.history.length-4];
      const settled = prior && Math.abs(prior.c-value)<12;
      const stable = recent.length === 3 && (!mixed || settled || supported) &&
        spread < (mixed ? 9 : 14) &&
        (recent.filter(r => r.ap < .05).length >= 2 || supported || (this.history.length >= 4 && spread < 6));
      const precise = !!(e.upper && e.mixed) || quick || stable;
      // The display can damp sub-cent jitter, the lock always uses the raw values.
      if (this.shown===null || t-this.start<.065 || !precise || Math.abs(value-this.shown)>4) this.shown=value;
      else this.shown += (value-this.shown) * (Math.abs(value-this.shown)>1.5 ? .68 : .32);
      if (!precise || mixed || Math.abs(value) > IN_TUNE || Math.abs(c) > 4 || spread > 5) {
        this.since = null;
      } else if (this.since === null) this.since = t;
      const progress = this.since === null ? 0 : Math.min(1, (t-this.since)/LOCK_SECONDS);
      return {i, c:value, shown:this.shown, precise, mixed, progress};
    }
  }

  // Never borrow a missing string from an old strum, even for one frame.
  function strum(res, previous, targets, now) {
    return targets.map((f,i) => {
      const r = res[i];
      if (!r) return null;
      // A low string can supply the entire "reading" of a silent upper
      // string. Only show a tentative offset after three independent frames.
      const independent = frame => {
        const f0=frame[i].f, offset=cents(f0,f);
        if (Math.abs(offset)<=6) return false;
        return frame.every((lower,j)=>{
          if (!lower || targets[j]>=f) return true;
          const h=Math.round(f0/lower.f);
          return h<2 || Math.abs(cents(f0,h*lower.f))>=5;
        });
      };
      if (r.approx) {
        if (previous.length<2 || !independent(res) ||
            previous.slice(0,2).some(frame=>!frame[i] || !independent(frame) ||
              Math.abs(cents(r.f,frame[i].f))>=5)) return null;
      }
      const recent = [r.f];
      for (const frame of previous) {
        if (!frame[i] || !!frame[i].approx !== !!r.approx || Math.abs(cents(frame[i].f, r.f)) > 12) break;
        recent.push(frame[i].f);
      }
      return {c:cents(median(recent), f), approx:r.approx || recent.length < 2, at:now};
    });
  }
  root.Tuning = {Tracker, strum, IN_TUNE};
})(typeof self !== 'undefined' ? self : globalThis);
