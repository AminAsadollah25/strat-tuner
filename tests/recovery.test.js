'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
require('../dsp.js');
require('../tracking.js');
const {Analyser,cents} = TunerDSP;
const {freq} = require('./synth.js');
const targets = [40,45,50,55,59,64].map(m=>freq(m));

// The production tap must deliver one complete analysis hop with no
// duplication, even at twice the normal input rate.
for (const sampleRate of [44100,48000,88200,96000]) {
  let Capture;
  const file = require.resolve('../capture-worklet.js');
  vm.runInNewContext(fs.readFileSync(file,'utf8'), {
    sampleRate, AudioWorkletProcessor:class {},
    registerProcessor(name,C) { assert.equal(name,'capture'); Capture=C; }
  });
  const a = new Analyser(sampleRate), tap = new Capture();
  let n=0;
  tap.port = {postMessage(block) {
    assert.equal(block.length,a.hop*a.step);
    for (const v of block) assert.equal(v,n++);
    assert.equal(a.push(block).filter(e=>e.type==='level').length,1);
  }};
  const size=3*a.hop*a.step;
  for (let i=0;i<size;i+=128) tap.process([[Float32Array.from({length:128},(_,j)=>i+j)]]);
  assert.equal(n,size);
}

const sr=48000;
function listen(parts, options={}) {
  const y=Float32Array.from({length:sr*.85},(_,i)=>{
    const t=i/sr-.25;
    if (t<0) return 0;
    const gain=options.bump && t<.125 ? .32 : 1;
    return parts.reduce((s,[f,v])=>s+v*.085*gain*Math.sin(2*Math.PI*f*t),0);
  });
  const a=new Analyser(sr);
  a.setTargets(options.targets||targets);
  return a.push(y);
}

// A body resonance can be louder than either of the first two partials.
// A third weak line alone must not replace the suggestion with a strum.
const masked=[[110,1],[82,.25],[164,.45],[147,.15]];
for (const bump of [false,true]) {
  const events=listen(masked,{bump});
  const hints=events.filter(e=>e.type==='candidate');
  assert.equal(hints.length,1);
  assert.equal(hints[0].i,0);
  assert.ok(!('f' in hints[0]) && !('cents' in hints[0]));
  assert.ok(!events.some(e=>e.type==='strum'));
  if (bump) assert.ok(events.filter(e=>e.attack).length>=2);
}
assert.ok(!listen(masked,{targets:[...targets,targets[0]]}).some(e=>e.type==='candidate'));

// No fundamental or second partial. The stable higher series supports a
// tentative value only. A single prominent overtone is insufficient.
const upper=listen([[196,1],[441,.45],[588,.25],[735,.18],[1029,.14],[1176,.11]]);
const pitch=upper.find(e=>e.upper);
assert.ok(pitch && pitch.mixed && Math.abs(cents(pitch.f,147))<1);
const result=new Tuning.Tracker().pitch(pitch,targets);
assert.ok(result.i===2 && result.precise && result.mixed && !result.progress);
assert.ok(!listen([[196,1],[441,.45]]).some(e=>e.type==='candidate'||e.upper));
// A sharp attack followed by mixed frames must settle before a number.
const changing=new Tuning.Tracker();
const frame=(i,c)=>changing.pitch({t:i*.016, f:targets[3]*2**(c/1200),ap:.035,mixed:i>=2},targets);
frame(0,77);
frame(1,60);
frame(2,61);
assert.ok(!frame(3,62).precise);
assert.ok(frame(4,61).precise);
console.log('Audio packet timing, masked notes, double attacks, unisons and upper partials passed');
