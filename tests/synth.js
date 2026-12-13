/* Synthetic plucked strings for tests: decaying partials with string
   inharmonicity and a pluck-position comb, plus white noise. */
let seed = 1;
const rnd = () => { seed = (seed * 16807) % 2147483647; return seed / 2147483647; };
const reseed = s => { seed = s; };
function pluck(f0, sr, dur, { B = 0.00008, amp = 0.3, pos = 0.13, t0 = 0, fund = 1 } = {}) {
  const n = Math.round(sr * dur), y = new Float32Array(n);
  for (let h = 1; h <= 20; h++) {
    const fh = h * f0 * Math.sqrt(1 + B * h * h);
    if (fh > sr / 2.2) break;
    const a = amp * Math.abs(Math.sin(Math.PI * h * pos)) / h * (h === 1 ? fund : 1), dec = 1.2 + 0.6 * h, ph = rnd() * 6.283;
    for (let i = Math.round(t0 * sr); i < n; i++) {
      const t = i / sr - t0;
      y[i] += a * Math.exp(-dec * t) * Math.sin(2 * Math.PI * fh * t + ph);
    }
  }
  return y;
}
const mix = (a, b) => { for (let i = 0; i < a.length; i++) a[i] += b[i]; return a; };
const noise = (y, l) => { for (let i = 0; i < y.length; i++) y[i] += l * (rnd() * 2 - 1); return y; };
const freq = (m, a4 = 440) => a4 * Math.pow(2, (m - 69) / 12);
module.exports = { pluck, mix, noise, freq, reseed };
