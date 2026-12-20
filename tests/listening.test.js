'use strict';
const assert=require('node:assert/strict');
require('../dsp.js');
require('../tracking.js');
require('../listening.js');
const {Listener}=globalThis.Listening;
const {freq,pluck,noise,mix,reseed}=require('./synth.js');

function listen(x,sr,a4=440){
  const analyzer=new Listener(sr,a4), output=[];
  for(let i=0;i<x.length;i+=1024) {
    output.push(...analyzer.push(x.subarray(i,i+1024)).filter(e=>e.notes?.length));
  }
  return output;
}
for(const sr of [44100,48000,96000]){
  const a4=442;
  for(const midi of [24,36,40,43,57,60,69,75,83,96,108,119]){
    const f=freq(midi,a4)*2**(-13/1200);
    const x=Float32Array.from({length:sr*.45},(_,i)=>.15*Math.sin(2*Math.PI*f*i/sr));
    const r=listen(x,sr,a4).at(-1)?.notes;
    assert.equal(r?.length,1,'unexpected voice count at '+midi);
    assert.equal(r[0].midi,midi);
    assert.ok(Math.abs(r[0].c+13)<2);
  }
  for(const chord of [[40],[60,64,67],[57,60,64],[62,66,69],[55,59,62],[62,65,69],[60,61]]){
    reseed(195+chord[0]);
    const x=new Float32Array(sr*.6);
    chord.forEach((m,i)=>mix(x,pluck(freq(m)*2**((i-1)*.01),sr,.6,{amp:.18,t0:.10+.012*i})));
    const r=listen(noise(x,.001),sr).at(-1).notes;
    assert.deepEqual(r.map(q=>q.midi).sort((a,b)=>a-b),chord);
    r.forEach(q=>assert.ok(Math.abs(q.c-12*(chord.indexOf(q.midi)-1))<2));
  }
  assert.equal(listen(new Float32Array(sr),sr).length,0);
  assert.equal(listen(noise(new Float32Array(sr),.008),sr).length,0);
}
console.log('Chromatic range, A4 calibration, chords, adjacent notes, silence and noise passed');

const sr=48000, targets=[40,45,50,55,59,64].map(m=>freq(m));
for(const order of [[0,1,2,3],[3,2,1,0],[3,2,0],[0,1,2,3,4,5]]){
  reseed(640);
  const x=new Float32Array(sr*1.35);
  order.forEach((i,j)=>mix(x,pluck(targets[i],sr,1.35,{amp:.17,t0:.25+j*.015,B:i<3?.00012:.00004})));
  const analyzer=new TunerDSP.Analyser(sr);
  analyzer.setTargets(targets);
  const history=[];
  const events=analyzer.push(noise(x,.0015)).filter(e=>e.type==='strum');
  assert.ok(events.length && events[0].t-.25<.43,'late strum');
  let good=0;
  for(const e of events){
    const displayed=Tuning.strum(e.res,history,targets,e.t*1000);
    history.unshift(e.res);
    if(history.length>3)history.pop();
    displayed.forEach((r,i)=>{
      if(!order.includes(i))assert.equal(r,null,'absent string '+i);
    });
    good=Math.max(good,displayed.filter(r=>r&&!r.approx&&Math.abs(r.c)<3).length);
  }
  assert.ok(good>=3);
}
console.log('Early strums and suppressed readings for silent treble strings passed');

// A short residual harmonic after another note cannot trigger a reading.
const tracker=new Tuning.Tracker();
for(let j=0;j<4;j++) {
  const match=tracker.pitch({f:targets[2],ap:.04,mixed:true,t:j*.016},targets);
  assert.equal(!!match?.precise,j===3);
  assert.ok(!match?.progress);
}
