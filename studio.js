'use strict';

const exercises = [
  ['دو ماژور · C', [60,64,67]], ['لا مینور · Am',[57,60,64]],
  ['سل ماژور · G',[55,59,62]], ['ر ماژور · D',[62,66,69]],
  ['می مینور · Em',[52,55,59]], ['فا ماژور · F',[53,57,60]],
  ['ر مینور · Dm',[62,65,69]], ['لا ماژور · A',[57,61,64]]
];
let captured=[], lastHeard=null, practiceNotes=[], ensemble=[], lastVoices=-Infinity;
let lastAttack=-Infinity;

function nameOf(m) { return NAMES[m%12]+(Math.floor(m/12)-1); }
function nearest(f) { return Math.round(69+12*Math.log2(f/state.a4)); }
function included(i) { return state.group==='all' || state.tuning.groups?.[i]===state.group; }
function activeIndices() { return state.tuning.notes.map((_,i)=>i).filter(included); }

function drawVoices(notes) {
  const practice=state.tool==='practice';
  const display=practice ? practiceNotes : notes.map(n=>n.midi).sort((a,b)=>a-b);
  const tags=display.map(m=>{
    const row=document.createElement('div'), label=document.createElement('span');
    const n=notes.find(x=>x.midi===m);
    row.textContent=nameOf(m);
    label.textContent=n ? fmtCents(n.c)+'¢' : '—';
    if(n) row.className=!practice?'heard':Math.abs(n.c)<=IN_TUNE?'hit':'off';
    row.append(label);
    return row;
  });
  const box=$('#voices');
  const key=tags.map(e=>e.className+e.textContent).join(',');
  if(box.dataset.key!==key){box.dataset.key=key;box.replaceChildren(...tags);}
  const extra=practice ? notes.filter(n=>!display.includes(n.midi)).map(n=>nameOf(n.midi)) : [];
  const msg=practice ? (extra.length ? 'نت اضافه · '+extra.join('  ') : notes.length===display.length?'اعداد، اختلاف با هدف بر حسب سنت هستن':'خط تیره یعنی هنوز نت رو تشخیص ندادم') :
    (!notes.length ? 'یک نت یا آکورد بزن' : 'اعداد، اختلاف با نزدیک‌ترین نت بر حسب سنت هستن');
  if($('#feedback').textContent!==msg) $('#feedback').textContent=msg;
}

function listenFrame(e,now){
  if(!e.notes.length)return;
  lastVoices=now;
  ensemble=e.notes;
  lastHeard=ensemble[0].midi;
  $('#capture').disabled=false;
  drawVoices(ensemble);
  Object.assign(view,{mode:'listen',string:null,at:now,progress:0});
}

function clearVoices(){
  ensemble=[];
  lastVoices=-Infinity;
  $('#capture').disabled=true;
  if(state.tool!=='tune')drawVoices([]);
}

function studioDisplay(live){
  const n=ensemble[0], practice=state.tool==='practice';
  if(!n)return null;
  if(!practice)return {note:noteHTML(n.midi),heard:n.f.toFixed(2)+' Hz',
    centsTxt:fmtCents(n.c)+'¢',hint:ensemble.length>1 ? fa(ensemble.length)+' نت شنیده شد' : 'نزدیک‌ترین نت'};
  const heard=ensemble.filter(v=>practiceNotes.includes(v.midi));
  const ok=heard.filter(v=>Math.abs(v.c)<=IN_TUNE).length;
  const complete=ok===practiceNotes.length && ensemble.length===ok;
  return {note:ok+'<small>/'+practiceNotes.length+'</small>',heard:'',
    centsTxt:fa(heard.length)+' نت هدف شنیده شد',
    hint:complete?'همهٔ نت‌ها درستن':heard.length<practiceNotes.length?'نت‌های باقی‌مونده رو هم بزن':
      ensemble.length>heard.length?'نت‌های اضافه رو بررسی کن':'نت‌های نارنجی رو تنظیم کن',
    tune:complete && live?'ok':''};
}

function updateExercise(){
  const choice=$('#exercise').value;
  practiceNotes=choice==='instrument' ? [...new Set(activeIndices().map(i=>state.tuning.notes[i]))] :
    choice==='capture' ? [...captured] : [...exercises[Number(choice)][1]];
  store.set('exercise',choice);
  clearVoices();
}

function switchTool(mode){
  if(referenceUntil)stopReference();
  setGuided(false);
  state.tool=mode;
  app.dataset.tool=mode;
  const tuning=mode==='tune';
  $('#guide').hidden=!tuning;
  $('.head').hidden=!tuning;
  $('#studio').hidden=tuning;
  $('#capture').hidden=mode!=='free';
  $('#exercise').hidden=mode!=='practice';
  $('#bankTitle').textContent=mode==='free'?'نت‌های شنیده‌شده':'نت‌های هدف';
  $('#tone').setAttribute('aria-label',mode==='free'?'پخش نت مرجع لا':'صدای مرجع');
  for(const b of $('#modes').children)b.setAttribute('aria-pressed',String(b.dataset.tool===mode));
  resetAnalysis();
  cache.clear();
  hideToast();
  if(tuning)window.dispatchEvent(new Event('resize'));
}

function initStudio(){
  const menu=$('#exercise');
  exercises.forEach(([name],i)=>menu.add(new Option(name,String(i))));
  menu.add(new Option('ساز انتخابی','instrument'));
  const saved=store.get('captured',[]);
  if(Array.isArray(saved) && saved.length>0 && saved.length<=8 &&
     saved.every(m=>Number.isInteger(m)&&m>=24&&m<=119)){
    captured=[...new Set(saved)];
    menu.add(new Option('نت‌های من','capture'));
  }
  menu.value=store.get('exercise','0');
  if(menu.selectedIndex<0)menu.selectedIndex=0;
  updateExercise();
  menu.onchange=()=>{if(referenceUntil)stopReference();updateExercise();resetAnalysis();};
  for(const b of $('#modes').children)b.onclick=()=>switchTool(b.dataset.tool);
  $('#capture').onclick=()=>{
    if(!ensemble.length)return;
    captured=ensemble.map(n=>n.midi).sort((a,b)=>a-b);
    store.set('captured',captured);
    if(!menu.querySelector('[value=capture]'))menu.add(new Option('نت‌های من','capture'));
    menu.value='capture';
    updateExercise();
    switchTool('practice');
  };
  for(const b of $('#groups').children)b.onclick=()=>{
    state.group=b.dataset.group;
    resetTuning();syncInstrument();
  };
}

// Optional, in-memory test log. Never collect samples, device IDs or labels.
const testLog=[];
let measuring=false;
function logMeasurement(e) {
  if(e.type==='level' && !e.attack) return;
  const entry={session, ms:Math.round(e.t*1000), type:e.attack?'attack':e.type, mode:state.tool,
    rate:ctx.sampleRate,a4:state.a4,locked:state.locked};
  if(e.attack)entry.targets=state.tool==='practice'?practiceNotes:state.tool==='tune'?state.tuning.notes:[];
  if(e.type==='candidate'){
    entry.string=state.done.length-e.i;
    entry.target=state.tuning.notes[e.i];
    entry.displayed=view.mode==='preview' && view.suggested && view.string===e.i;
  }
  if(e.type==='pitch'){
    entry.hz=+e.f.toFixed(3);
    entry.mixed=!!e.mixed;
    entry.display=view.mode;
    if(view.mode==='pitch'||view.mode==='preview'){
      entry.target=state.tuning.notes[view.string];
      entry.string=state.done.length-view.string;
      if(view.mode==='pitch')entry.cents=+view.cents.toFixed(2);
      entry.confirmed=view.progress>=1;
    }
  }
  if(e.type==='strum')entry.readings=readings.map(r=>r?{cents:+r.c.toFixed(2),approx:r.approx}:null);
  if(e.type==='notes')entry.notes=e.notes;
  testLog.push(entry);
  if(testLog.length>6000)testLog.splice(0,500);
  if(testLog.length===1)$('#download').disabled=false;
}
function initTestLog(){
  $('#measure').checked=false;
  $('#measure').onchange=e=>{
    measuring=e.target.checked;
    $('#testActions').hidden=!measuring;
    testLog.length=0;
    $('#download').disabled=true;
  };
  $('#download').onclick=()=>{
    const file=new Blob([JSON.stringify({version:APP_VERSION,events:testLog})],{type:'application/json'});
    const url=URL.createObjectURL(file),link=document.createElement('a');
    link.download='tuner-v'+APP_VERSION+'-test.json';
    link.href=url;
    link.click();
    setTimeout(()=>URL.revokeObjectURL(url),30000);
  };
}
