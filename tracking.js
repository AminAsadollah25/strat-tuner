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
      this.index = i;
      this.last = t;
      this.history.push({c, t, ap:e.ap, mixed:e.mixed});
      if (this.history.length > 5) this.history.shift();
      const recent = this.history.slice(-3);
      if (recent.length < 2) return null;
      const values = recent.map(r => r.c);
      const spread = Math.max(...values)-Math.min(...values);
      const mixed = recent.some(r => r.mixed);
      const precise = recent.length === 3 && spread < (mixed ? 9 : 14) &&
        (recent.filter(r => r.ap < .05).length >= 2 || (this.history.length >= 4 && spread < 6));
      const value = median(values);
      if (!precise || mixed || Math.abs(value) > IN_TUNE || Math.abs(c) > 4 || spread > 5) {
        this.since = null;
      } else if (this.since === null) this.since = t;
      const progress = this.since === null ? 0 : Math.min(1, (t-this.since)/LOCK_SECONDS);
      return {i, c:value, precise, mixed, progress};
    }
  }

  // Never borrow a missing string from an old strum, even for one frame.
  function strum(res, previous, targets, now) {
    return targets.map((f,i) => {
      const r = res[i];
      if (!r) return null;
      const recent = [r.f];
      for (const frame of previous) {
        if (!frame[i] || Math.abs(cents(frame[i].f, r.f)) > 12) break;
        recent.push(frame[i].f);
      }
      return {c:cents(median(recent), f), approx:r.approx || recent.length < 2, at:now};
    });
  }
  root.Tuning = {Tracker, strum, IN_TUNE};
})(typeof self !== 'undefined' ? self : globalThis);
