'use strict';
const assert = require('node:assert/strict');
require('../dsp.js');
require('../tracking.js');
const {Tracker,strum} = globalThis.Tuning;
const {Analyser,cents} = globalThis.TunerDSP;
const {freq,pluck,reseed,noise,mix} = require('./synth.js');
const standard = [40,45,50,55,59,64].map(m => freq(m));

function listen(sr, signal, targets) {
  const dsp = new Analyser(sr), tracker = new Tracker(), frames = [], poly = [];
  dsp.setTargets(targets);
  for (const e of dsp.push(signal)) {
    if (e.attack || e.type === 'strum' || e.rms < e.gate) tracker.reset();
    if (e.type === 'strum') poly.push(e);
    if (e.type !== 'pitch') continue;
    const r = tracker.pitch(e,targets);
    if (r && !r.ambiguous) frames.push({...r,t:e.t});
  }
  return {frames,poly};
}

// A short attack must yield an actual note and a reliable reading before it ends.
let total=0;
for (const sr of [44100,48000,96000]) {
  for (let i=0; i<6; i++) for (const delta of [-27,0,17]) {
    const t0 = .31+i*.005;
    reseed(91+i);
    const y = noise(pluck(standard[i]*2**(delta/1200),sr,t0+.29,{t0}),.002);
    const {frames,poly} = listen(sr,y,standard);
    const exact = frames.find(r => r.precise);
    assert.ok(exact && frames[0].i === i && exact.i === i, 'missing or wrong first note');
    assert.ok(frames[0].t-t0 < .18 && exact.t-t0 < .22, 'slow attack');
    assert.ok(Math.abs(exact.c-delta)<3 && !poly.length, 'inaccurate or false strum');
    total++;
  }
}
console.log(total,'short attacks passed');

// Closely spaced notes with long decays, in non-sequential order.
const sr=48000;
const order=[0,3,1,5,2,4,0,2,1,4,3,5,1,2,0,3,5,4,2,0,5,3,4,1];
const dt=.35, signal=new Float32Array(Math.round((.5+order.length*dt)*sr));
reseed(122);
order.forEach((s,j) => {
  const y=pluck(standard[s],sr,1.5,{amp:.18}), pos=Math.round((.5+j*dt)*sr);
  for (let i=0; i<y.length && i+pos<signal.length; i++) signal[pos+i]+=y[i];
});
const rapid=listen(sr,noise(signal,.002),standard);
const hits=order.filter((s,j) => {
  const start=.5+j*dt;
  return rapid.frames.some(r => r.precise && r.t>=start && r.t<start+dt && r.i===s && Math.abs(r.c)<10);
}).length;
assert.ok(hits>=20 && !rapid.poly.length, 'misses over a ringing string');
console.log(hits,'of 24 overlapping notes within 10 cents');

// Neither separate plucks nor tentative readings can earn a completion.
const tr=new Tracker();
const pitch=(t,extra={})=>tr.pitch({t,ap:.001,f:standard[0],...extra},standard);
for(const base of [0,2,3]) for(let i=0;i<10;i++) assert.ok(!(pitch(base+i*.02)?.progress>=1));
for(let i=0;i<50;i++) assert.ok(!(pitch(4+i*.02,{mixed:true})?.progress>=1));
for(let i=0;i<30;i++) pitch(6+i*.02);
assert.equal(pitch(6.6).progress,1);
assert.equal(tr.pitch({t:7,ap:0,f:standard[5]},standard,0),null);
assert.equal(tr.pitch({t:8,ap:0,f:110},[110,110]).ambiguous,true);
assert.equal(tr.pitch({t:8.1,ap:0,f:110},[110,110],1),null);
assert.equal(tr.pitch({t:8.12,ap:0,f:110},[110,110],1).i,1);
for(const f of [50,60]) {
  const hum=Float32Array.from({length:sr},(_,i)=>.1*Math.sin(2*Math.PI*f*i/sr));
  assert.equal(listen(sr,hum,standard).frames.length,0);
}
const full=standard.map(f=>({f,approx:false}));
const part=full.map((r,i)=>i<3?r:null);
const counts=r=>r.filter(v=>v&&!v.approx&&Math.abs(v.c)<=3).length;
assert.equal(counts(strum(part,[full],standard,0)),3);
assert.equal(counts(strum(full,[],standard,0)),0);
assert.equal(counts(strum(full.map((r,i)=>({...r,approx:i>=4})),[full],standard,0)),4);

for(const targets of [standard,[38,45,50,55,59,64].map(m=>freq(m)),[55,48,52,57].map(m=>freq(m))]){
  reseed(61);
  const x = new Float32Array(sr*2);
  targets.forEach((f,i)=>mix(x,pluck(f,sr,2,{t0:.27+i*.015,amp:.17})));
  const {poly,frames}=listen(sr,x,targets);
  assert.ok(poly.length>=3, 'missing strum');
  assert.ok(!frames.some(r=>r.progress===1),'strum confirmed as single');
  const r=poly[Math.floor(poly.length/2)];
  assert.ok(r.res.every((v,i)=>v && Math.abs(cents(v.f,targets[i]))<6),'wrong string order');
}
for(const m of [28,33,36,49,60,74,83]) {
  const f=freq(m);
  const {frames}=listen(sr,pluck(f,sr,1.2,{t0:.2}),[f]);
  assert.ok(frames.some(r=>r.progress>=1),'custom note '+m);
}
console.log('Hold, lock, ambiguity, hum, ordering, strums and range passed');
