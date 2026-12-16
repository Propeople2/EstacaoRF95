import {learnNoise} from './noise-profile.js';

const key='rf95.noise124',profiles=new Map();
let timer,dirty=false,volatile=false;
try{
  const rows=JSON.parse(localStorage.getItem(key)||'[]');
  for(const row of rows.slice(-24)){
    if(typeof row.id==='string'&&Array.isArray(row.events)&&Array.isArray(row.profile?.bins)&&
       Array.isArray(row.profile.ignored)&&typeof row.label==='string')profiles.set(row.id,row);
  }
}catch{volatile=true;}

function flush(){
  clearTimeout(timer);timer=0;
  if(!dirty)return;
  try{
    if(!profiles.size)localStorage.removeItem(key);
    else{
      const rows=[...profiles.values()];
      let size=0;
      for(let i=rows.length-1;i>=0;i--){
        size+=JSON.stringify(rows[i]).length;
        if(size>1500000&&i<rows.length-1){rows.splice(0,i+1);break;}
      }
      localStorage.setItem(key,JSON.stringify(rows));
      volatile=rows.length<profiles.size;
    }
    dirty=false;
    if(!profiles.size)volatile=false;
  }catch{volatile=true;}
}
function schedule(){
  dirty=true;
  if(!timer)timer=setTimeout(flush,12000);
}
window.addEventListener('pagehide',flush);
document.addEventListener('visibilitychange',()=>{if(document.hidden)flush();});

export function observe124(scanKey,values,measurement,now=Date.now()){
  if(!scanKey||!values.length||values.length>8192)return;
  const [mode,start,end,antenna,options]=JSON.parse(scanKey);
  const name={demo:'SIM',pluto:'Pluto',live:'HackRF'}[mode];
  if(!name||!(end>start))return;
  const hour=new Date(now).getHours(),n=values.length;
  const id=JSON.stringify([scanKey,n,hour]);
  const label=[name,options.serial,antenna,start+'–'+end+' MHz',hour+'h',
    options.lna!=null?'IF '+options.lna+' / BB '+options.vga:options.gainMode,options.gainDb,options.resolution||options.sampleRate,n+' bins'].filter(v=>v!=null&&v!=='').join(' · ');
  const row=profiles.get(id)||{id,label,profile:{ignored:[]},events:[]};
  const data=measurement?.covered?.length===n?Array.from(values,(x,i)=>measurement.covered[i]?x:null):values;
  if(now-row.updated>300000||now<row.updated){
    // Keep learned levels but do not count two isolated visits as consecutive.
    row.profile.bins=row.profile.bins.map(c=>c?.s?c.b:c);
  }
  const events=learnNoise(row.profile,data,now);
  row.updated=now;
  profiles.delete(id);profiles.set(id,row);
  if(profiles.size>24)profiles.delete(profiles.keys().next().value);
  // Merge contiguous bins. A broadband jump is one event, not thousands of carriers.
  for(let i=0;i<events.length;){
    const first=events[i].bin;
    let peak=events[i++];
    while(i<events.length&&events[i].bin===events[i-1].bin+1){
      if(events[i].level>peak.level)peak=events[i];
      i++;
    }
    const {bin,level,baseline}=peak,width=events[i-1].bin-first+1;
    const center=measurement?.centersHz?.[bin];
    const mhz=Number.isFinite(center)?center/1e6:start+(bin+.5)*(end-start)/n;
    const low=start+(end-start)*first/n,high=start+(end-start)*(first+width)/n;
    row.events.unshift({time:now,bin,width,low,high,mhz,level,baseline,note:''});
  }
  row.events.length=Math.min(80,row.events.length);
  schedule();
  const badge=document.querySelector('#intents115 [data-value="noise124"]');
  if(badge)badge.textContent=badge.textContent.replace(/ · [0-9]+$/,'')+(row.events.length?' · '+row.events.length:'');
}

export function explorer124(t){
  if(document.getElementById('noise124'))return;
  const dialog=document.createElement('dialog');
  dialog.id='noise124';
  dialog.setAttribute('aria-labelledby','noiseTitle124');
  const opener=document.activeElement;
  document.body.append(dialog);
  const el=(parent,tag,text)=>{
    const child=document.createElement(tag);
    child.textContent=text??'';parent.append(child);return child;
  };
  const key=(parent,label,action)=>{
    const b=el(parent,'button',label);b.type='button';b.onclick=action;return b;
  };
  function change(){schedule();flush();
    const badge=document.querySelector('#intents115 [data-value="noise124"]');
    if(badge)badge.textContent=badge.textContent.replace(/ · [0-9]+$/,'');
  }
  function draw(id,target='refresh',eventTarget=null){
    const scroll=dialog.scrollTop;
    dialog.replaceChildren();
    const header=el(dialog,'header');
    el(header,'span',t('Ruído e novidades','Noise and changes')).id='noiseTitle124';
    key(header,t('Fechar','Close'),()=>dialog.close());
    el(dialog,'p',t('A varredura aprende por faixa, receptor e hora local. Após 5 leituras por ponto, uma alta de 9 dB em duas passagens gera um registro. SIM indica simulação.',
      'Sweeps learn by band, receiver and local hour. After 5 readings per bin, a 9 dB rise on two passes creates an entry. SIM means simulation.'));
    const rows=[...profiles.values()].reverse();
    const row=profiles.get(id)||rows[0];
    const refresh=key(dialog,t('Atualizar','Refresh'),()=>draw(row?.id));
    let focus=refresh;
    function restore(){
      if(!dialog.open)return;
      dialog.scrollTop=scroll;
      focus.focus({preventScroll:true});
      focus.scrollIntoView({block:'nearest',inline:'nearest'});
    }
    if(volatile)el(dialog,'p',t('Parte do histórico pode ficar apenas na memória.','Some history may be in memory only.'));
    if(!row){el(dialog,'p',t('Inicie uma varredura para aprender o piso de ruído.','Start a sweep to learn the noise floor.'));return restore();}
    const select=el(dialog,'select');
    select.setAttribute('aria-label',t('Perfil de ruído','Noise profile'));
    rows.forEach(r=>{const o=el(select,'option',r.label+' · '+r.events.length);o.value=r.id;});
    select.value=row.id;select.onchange=()=>draw(select.value,'select');
    if(target!=='refresh')focus=select;
    const p=row.profile;
    el(dialog,'h3',t('Piso ','Floor ')+(Number.isFinite(p.floor)?p.floor.toFixed(1)+' dB rel.':'—')+' · '+p.count+t(' passagens',' sweeps')+' · '+new Date(row.updated).toLocaleString());
    const remove=all=>{
      if(!confirm(all?t('Apagar todos os perfis, notas e registros de ruído?','Delete all noise profiles, notes and entries?'):t('Apagar este perfil, notas e registros?','Delete this profile, notes and entries?')))return;
      if(all)profiles.clear();else profiles.delete(row.id);
      change();draw(undefined,'select');
    };
    key(dialog,t('Reaprender perfil','Reset profile'),()=>remove(false));
    key(dialog,t('Limpar tudo','Clear all'),()=>remove(true));
    if(p.ignored.length)key(dialog,t('Reativar pontos','Unmute bins')+' ('+p.ignored.length+')',()=>{p.ignored=[];change();draw(row.id,'select');});
    el(dialog,'p',t('Até 24 perfis e 80 registros por perfil neste navegador. Atualize para ver novas passagens.','Up to 24 profiles and 80 entries each in this browser. Refresh to see new sweeps.'));
    if(!row.events.length)el(dialog,'p',t('Sem novidades registradas.','No changes recorded.'));
    for(const [index,event] of row.events.entries()){
      const line=el(dialog,'section');
      const band=event.width>1&&Number.isFinite(event.low)?event.low.toFixed(4)+'–'+event.high.toFixed(4):Number(event.mhz).toFixed(6);
      const label=el(line,'b',band+' MHz · +'+(event.level-event.baseline).toFixed(1)+' dB · '+event.width+' bins · '+new Date(event.time).toLocaleString());
      label.id='noiseEntry124-'+index;
      const note=el(line,'input');note.maxLength=80;note.value=event.note;
      note.placeholder=t('Identificação ou correção','Identification or correction');note.setAttribute('aria-label',note.placeholder);
      note.oninput=()=>{event.note=note.value.trim();schedule();};
      note.onchange=change;
      const ignored=p.ignored.includes(event.bin);
      const mute=key(line,ignored?t('Reativar','Unmute'):t('Ignorar pico ±1 bin','Mute peak ±1 bin'),()=>{
        if(ignored)p.ignored=p.ignored.filter(b=>b!==event.bin);else p.ignored.push(event.bin);
        change();draw(row.id,'mute',event);
      });
      const del=key(line,t('Excluir','Delete'),()=>{
        const i=row.events.indexOf(event);
        const neighbor=row.events[i+1]??row.events[i-1];
        row.events=row.events.filter(e=>e!==event);
        change();draw(row.id,'note',neighbor);
      });
      for(const control of [note,mute,del])control.setAttribute('aria-describedby',label.id);
      if(event===eventTarget)focus=target==='mute'?mute:note;
    }
    restore();
  }
  dialog.onclose=()=>{
    dialog.remove();
    if(!opener?.isConnected&&document.activeElement===document.body)
      document.querySelector('#intents115 [data-value="noise124"]')?.focus();
  };
  draw();dialog.showModal();
}
