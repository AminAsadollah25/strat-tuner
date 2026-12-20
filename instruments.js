'use strict';

/* Alternate string layout, kept in the player's chosen physical order. */
function buildStringBank(svg, notes) {
  const columns = notes.length <= 6 ? notes.length : Math.ceil(notes.length / 2);
  const width = Math.max(220, columns*60), rows = Math.ceil(notes.length / columns);
  svg.dataset.type = 'bank';
  svg.setAttribute('viewBox', '0 0 '+width+' '+(rows*84));
  svg.innerHTML = notes.map((m,i) => {
    const row = Math.floor(i/columns), count = Math.min(columns,notes.length-row*columns);
    const x = width/2 + (i%columns-(count-1)/2)*60, y = row*84+42;
    return `<g transform="translate(${x} ${y})">
      <path class="hs-string" d="M0 -39V39" stroke-width="${Math.max(1,4-(m-28)/15)}"/>
      <g class="key" tabindex="0" role="button" data-i="${i}" aria-label="سیم ${fa(notes.length-i)}، ${NAMES[m%12]}">
        <rect class="key-hit" x="-29" y="-39" width="58" height="78"/>
        <rect class="key-chip" x="-25" y="-27" width="50" height="54" rx="12"/>
        <text class="key-note" y="-7">${NAMES[m%12]}<tspan dy="4">${Math.floor(m/12)-1}</tspan></text>
        <text class="key-val" y="12"></text>
        <g class="key-check"><circle cx="21" cy="-23" r="7"/><path d="M17 -23l2.5 2.5 5-5"/></g>
      </g></g>`;
  }).join('');
  return {keys:[...svg.querySelectorAll('.key')],strings:[...svg.querySelectorAll('.hs-string')]};
}

function syncInstrument() {
  const groups=Array.isArray(state.tuning.groups)?state.tuning.groups:[];
  $('#groupRow').hidden=!groups.some(Boolean);
  for(const b of $('#groups').children){
    b.disabled=b.dataset.group!=='all' && !groups.includes(b.dataset.group);
    b.setAttribute('aria-pressed',String(state.group===b.dataset.group));
  }
  $('#edit').hidden = !state.tuning.id.startsWith('custom-');
  $('#headRow').hidden = state.tuning.notes.length !== 6;
}

function initBuilder() {
  const dialog = $('#builder'), strip = $('#draftStrings'), name = $('#instrumentName');
  const label = m => NAMES[m % 12]+(Math.floor(m/12)-1);
  let draft, groups, heard, index, editing, drag, deleting;
  function showError(text) {
    $('#buildError').textContent = text;
    $('#buildError').hidden = !text;
  }
  function render() {
    deleting = false;
    $('#deleteInstrument').textContent = 'حذف';
    const m = draft[index];
    $('#register').value=groups[index];
    $('#useHeard').hidden=!(heard>=28 && heard<=83);
    if(!$('#useHeard').hidden)$('#useHeard').textContent='استفاده از '+label(heard);
    $('#count').textContent = fa(draft.length);
    $('#selectedString').textContent = 'سیم '+fa(draft.length-index);
    $('#pitchInfo').textContent = label(m)+' · '+freq(m).toFixed(2)+' Hz';
    $('#addString').disabled = draft.length >= 12;
    $('#removeString').disabled = draft.length <= 1;
    $('#left').disabled = index === 0;
    $('#right').disabled = index === draft.length-1;
    strip.replaceChildren();
    draft.forEach((v,i) => {
      const b = document.createElement('button');
      b.type = 'button';
      b.dataset.pos = i;
      b.setAttribute('aria-pressed',String(i===index));
      b.innerHTML = '<small>'+fa(draft.length-i)+(groups[i]==='low'?' بم':groups[i]==='high'?' زیر':'')+'</small>'+label(v);
      b.onclick = () => { index=i; render(); strip.children[index].focus({preventScroll:true}); };
      strip.append(b);
    });
    for (const b of dialog.querySelectorAll('[data-step]')) {
      const next = m + Number(b.dataset.step);
      b.disabled = next < 28 || next > 83;
    }
    for (const b of $('#palette').children) {
      b.setAttribute('aria-pressed',String(Number(b.dataset.note)===m%12));
      b.disabled = m-m%12+Number(b.dataset.note) < 28;
    }
  }

  function open(edit) {
    editing = edit ? state.tuning : null;
    draft = [...state.tuning.notes];
    groups = draft.map((_,i)=>['high','low'].includes(state.tuning.groups?.[i])?state.tuning.groups[i]:'');
    heard=lastHeard;
    index = 0;
    name.value = edit ? editing.name : '';
    $('#deleteInstrument').hidden = !edit;
    showError('');
    render();
    dialog.showModal();
  }
  function move(from,to) {
    if (to < 0 || to >= draft.length) return;
    groups.splice(to,0,groups.splice(from,1)[0]);
    draft.splice(to,0,draft.splice(from,1)[0]);
    index=to;
    render();
  }
  function hit(e) {
    return document.elementFromPoint(e.clientX,e.clientY)?.closest('[data-pos]');
  }
  strip.onpointerdown = e => {
    const b = hit(e);
    if (!b || !e.isPrimary || e.button !== 0) return;
    drag = {pos:Number(b.dataset.pos),x:e.clientX,y:e.clientY,button:b};
    b.setPointerCapture(e.pointerId);
  };
  strip.onpointermove = e => {
    if (!drag || !e.isPrimary) return;
    const dx=e.clientX-drag.x, dy=e.clientY-drag.y;
    if (Math.hypot(dx,dy)<6 && !drag.moving) return;
    drag.moving=true;
    drag.button.classList.add('dragging');
    drag.button.style.transform = 'translate('+dx+'px,'+dy+'px)';
    const target=hit(e);
    for(const b of strip.children) b.classList.toggle('drop',b===target);
  };
  strip.onpointercancel = () => { drag=null; render(); };
  strip.onpointerup = e => {
    if (!drag || !e.isPrimary) return;
    const target = hit(e);
    if (drag.moving) move(drag.pos,target ? Number(target.dataset.pos) : drag.pos);
    drag=null;
  };
  $('#left').onclick = () => move(index,index-1);
  $('#right').onclick = () => move(index,index+1);
  $('#removeString').onclick = () => {
    if (draft.length <= 1) return;
    draft.splice(index,1);groups.splice(index,1);
    index=Math.min(index,draft.length-1);
    render();
  };
  $('#addString').onclick = () => {
    if (draft.length >= 12) return;
    groups.push('');
    draft.push(Math.min(83,draft[draft.length-1]+5));
    index=draft.length-1;
    render();
  };
  NAMES.forEach((n,i) => {
    const b = document.createElement('button');
    b.type='button';
    b.textContent=n;
    b.dataset.note=i;
    b.onclick=() => { draft[index]=draft[index]-draft[index]%12+i; render(); };
    $('#palette').append(b);
  });
  for (const b of dialog.querySelectorAll('[data-step]')) {
    b.onclick = () => { draft[index]+=Number(b.dataset.step); render(); };
  }
  $('#register').onchange=e=>{ groups[index]=e.target.value; render(); };
  $('#useHeard').onclick=()=>{ if(heard>=28 && heard<=83) { draft[index]=heard; render(); } };
  function save(remove) {
    const sets = TUNINGS.filter(t => t.id.startsWith('custom-') && t !== editing);
    const choice = remove ? TUNINGS[0] : {
      id: editing ? editing.id : 'custom-'+Date.now(),
      name: name.value.trim(), notes:[...draft],groups:[...groups]
    };
    if (!remove) sets.push(choice);
    try {
      localStorage.setItem('tuner.instruments',JSON.stringify(sets));
    } catch { showError('ذخیره‌سازی در این مرورگر در دسترس نیست.'); return; }
    if (editing) TUNINGS.splice(TUNINGS.indexOf(editing),1);
    if (!remove) TUNINGS.push(choice);
    state.tuning=choice;
    state.group='all';
    store.set('tuning',choice.id);
    dialog.close();
    $('#sheet').close();
    resetTuning();
  }
  $('#instrumentForm').onsubmit = e => {
    e.preventDefault();
    if (!name.value.trim()) { showError('اسم ساز رو وارد کن.'); name.focus(); return; }
    save(false);
  };
  $('#deleteInstrument').onclick = () => {
    if (deleting) save(true);
    else { deleting=true; $('#deleteInstrument').textContent='تأیید حذف'; }
  };
  $('#cancelBuild').onclick = () => dialog.close();
  $('#create').onclick = () => open(false);
  $('#edit').onclick = () => open(true);
  $('#learn').onclick = () => $('#help').showModal();
}
