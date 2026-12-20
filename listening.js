/* Target-independent polyphonic analysis for listening and ear training.
   The 96-note grid labels continuous estimates, it never snaps their pitch. */
(function(root) {
  'use strict';
  const {PeakBank,cents} = root.TunerDSP;

  function voices(peaks, a4) {
    // Limit weak peaks to ones with independent harmonic support. Process
    // low to high so a partial cannot vote for both a note and its octave.
    const candidates=peaks.filter(p=>p.m>=.075 && p.f>=29 && p.f<=8500)
      .sort((a,b)=>a.f-b.f);
    const notes=[];
    for (const p of candidates) {
      const midi=Math.round(69+12*Math.log2(p.f/a4));
      if (midi<24 || midi>119) continue;
      const parts=[];
      for(let h=2;h<=6;h++) {
        const part=peaks.find(q=>Math.abs(cents(q.f,p.f*h))<17);
        if (part) parts.push({...part,h});
      }
      if (!parts.length && (p.m<.22 || Math.min(Math.abs(p.f-50),Math.abs(p.f-60))<.65)) continue;
      if (p.m<.13 && parts.length<2) continue;
      const belongs=notes.some(n=>{
        const h=Math.round(p.f/n.f);
        return h>=1 && Math.abs(cents(p.f,h*n.f))<Math.min(42,14+h*2);
      });
      if (belongs) continue;
      const score=p.m+parts.reduce((s,q)=>s+.42*q.m/q.h,0);
      notes.push({midi,f:p.f,score});
    }
    return notes.sort((a,b)=>b.score-a.score).slice(0,8);
  }

  class Listener {
    constructor(sr,a4=440){
      this.step=Math.max(1,Math.round(sr/48000));
      this.sr=sr/this.step;
      this.a4=a4;
      this.ring=new Float32Array(Math.round(this.sr*.22));
      this.bank=new PeakBank(32768,this.sr);
      this.pos=this.n=this.acc=this.k=this.power=0;
      this.hop=Math.round(.04*this.sr);
      this.prev=[];
      this.active=0;
    }
    push(samples) {
      const events=[];
      for(const sample of samples){
        this.acc+=sample;
        if(++this.k<this.step)continue;
        const x=this.acc/this.k;
        this.acc=this.k=0;
        this.power+=x*x;
        this.ring[this.pos]=x;
        this.pos=(this.pos+1)%this.ring.length;
        if(++this.n%this.hop)continue;
        const rms=Math.sqrt(this.power/this.hop), t=this.n/this.sr;
        this.power=0;
        const attack=rms>.001 && !this.active;
        events.push({type:'level',rms,t,attack,gate:.001});
        if(rms<.001){this.prev=[];this.active=0;continue;}
        this.active+=this.hop;
        if(this.active<2*this.hop)continue;
        const len=Math.min(this.active,this.ring.length);
        const peaks=this.bank.read(this.ring,this.pos,len,9000);
        // Wideband noise has many nearly equal maxima.
        const current=peaks.filter(p=>p.m>.45).length>18 ? [] : voices(peaks,this.a4);
        const notes=[];
        for(const v of current){
          const prior=this.prev.find(p=>Math.abs(cents(p.f,v.f))<22);
          if(!prior)continue;
          const f=.7*v.f+.3*prior.f;
          const midi=Math.round(69+12*Math.log2(f/this.a4));
          if(notes.some(n=>n.midi===midi)) continue;
          notes.push({midi,f,c:cents(f,this.a4*2**((midi-69)/12))});
        }
        this.prev=current;
        events.push({type:'notes',t,notes});
      }
      return events;
    }
  }
  root.Listening={Listener,voices};
})(typeof self!=='undefined'?self:globalThis);
