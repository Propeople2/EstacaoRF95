// These controls invoke the existing instrument in the parent document.
function detachedControls(doc,root,id,host){
  const definitions={
    analysisSpectrum:{
      selects:[['analysis-size','FFT'],['analysis-windowId','Janela'],['analysis-detector','Detector'],['analysis-windows','Blocos'],['analysis-units','Escala']],
      buttons:[['A','analyzer-marker','a'],['B','analyzer-marker','b'],['Medir seleção','analyzer-measure'],['Marcar pico','analyzer-peak'],['Zerar A/B','analyzer-clear']],
      reading:'#analysisMarkers'
    },
    radioSpec:{
      buttons:[['Marcador A','radio-marker','a'],['Marcador B','radio-marker','b'],['Limpar marcadores','radio-marker-clear'],
        ['Janela','radio-axis-mode','window'],['Centro','radio-axis-mode','center'],['Fixar','radio-axis-mode','fix']],
      reading:'#radioMarkerReadout'
    },
    radioFall:{
      buttons:[['Inspecionar cascata','radio-fall-inspect'],['Linha mais nova','radio-fall-step','-1'],['Linha mais antiga','radio-fall-step','1']],
      reading:'#radioFallCursorReadout'
    }
  };
  const config=definitions[id];
  if(!config)return ()=>{};
  const refreshers=[];
  const available=()=>root.querySelector('#'+id);
  for(const [key,label] of config.selects??[]){
    const wrapper=doc.createElement('label'),select=doc.createElement('select');
    select.setAttribute('aria-label',label);wrapper.textContent=label+' ';wrapper.append(select);host.append(wrapper);
    const origin=()=>available()&&root.querySelector('#'+key);
    select.onchange=()=>{const field=origin();if(!field||field.disabled)return;field.value=select.value;field.dispatchEvent(new Event('change',{bubbles:true}));};
    refreshers.push(()=>{
      const field=origin();select.disabled=!field||field.disabled;
      if(!field)return;
      if(!select.options.length)for(const opt of field.options){const o=doc.createElement('option');o.value=opt.value;o.text=opt.text;select.add(o);}
      if(select.value!==field.value)select.value=field.value;
    });
  }
  for(const [label,action,value] of config.buttons){
    const b=doc.createElement('button');b.textContent=label;host.append(b);
    const origin=()=>available()&&root.querySelector('[data-action="'+action+'"]'+(value!==undefined?'[data-value="'+value+'"]':''));
    b.onclick=()=>{const control=origin();if(control&&!control.disabled)control.click();};
    refreshers.push(()=>{
      const control=origin();b.disabled=!control||control.disabled;
      const pressed=control?.getAttribute('aria-pressed');
      if(pressed!=null){b.setAttribute('aria-pressed',pressed);b.style.fontWeight=pressed==='true'?'bold':'normal';}
    });
  }
  const out=doc.createElement('output');out.style.cssText='display:block;white-space:pre-line;font:14px monospace';
  host.append(out);
  refreshers.push(()=>{const text=available()?root.querySelector(config.reading)?.innerText??'':'';if(out.textContent!==text)out.textContent=text;});
  return ()=>refreshers.forEach(f=>f());
}
export function fitPanelBounds(bounds,screens,home){
  if(!Array.isArray(bounds)||bounds.length!==4||!bounds.every(Number.isSafeInteger))return null;
  const [x,y,w,h]=bounds;
  if(w<200||h<150||w>16384||h>16384)return null;
  const area=screens.find(s=>{
    const left=s.availLeft??0,top=s.availTop??0;
    return x+w/2>=left&&x+w/2<left+s.availWidth&&y+h/2>=top&&y+h/2<top+s.availHeight;
  })??home;
  const left=area.availLeft??0,top=area.availTop??0;
  const width=Math.min(w,area.availWidth),height=Math.min(h,area.availHeight);
  return {width,height,left:Math.max(left,Math.min(x,left+area.availWidth-width)),top:Math.max(top,Math.min(y,top+area.availHeight-height))};
}
const panelSizes={'800x480':[800,480],'800x600':[800,600]};

export function panelDesk(root,page,api,report){
  function moveRowFocus(event){
    if(event.altKey||event.ctrlKey||event.metaKey||event.shiftKey)return;
    const button=event.target.closest('.row-open');
    if(!button)return;
    const rows=[...button.closest('table').querySelectorAll('tr[data-hit] .row-open:not(:disabled)')];
    const i=rows.indexOf(button);
    const target={Home:0,End:rows.length-1,ArrowUp:Math.max(0,i-1),ArrowDown:Math.min(rows.length-1,i+1)}[event.key];
    if(i<0||target===undefined)return;
    event.preventDefault();
    rows[target].focus();
  }
  root.addEventListener('keydown',moveRowFocus);
  const placements=new Map(),homes=new WeakMap();
  const bounds=new Map();
  let project=null;
  const layout=()=>project?.placements??placements;
  const geometry=()=>project?.bounds??bounds;
  let displays=null;
  let current=[],selectedKey='',size='saved',popup=null,windowKey='',busy=false,ready=false;
  const trigger=document.getElementById('deskLayout');
  function inventory(){
    const rows=[];
    for(const panel of root.querySelectorAll('section.instrument,section.sheet,section.tower-bridge')){
      const bridge=panel.classList.contains('tower-bridge');
      const header=panel.querySelector(bridge?'.tower-badge b':':scope > header');if(!header)continue;
      const canvas=panel.querySelector(':scope > .screen > canvas[id]');
      const video=panel.querySelector('video[id]');
      const audio=panel.querySelector('audio[controls]');
      const title=header.firstChild?.textContent.trim();if(!title)continue;
      const rack=panel.parentElement,workspace=rack?.parentElement;
      const movable=rack?.classList.contains('rack')&&workspace?.classList.contains('workspace')&&workspace.children.length===2;
      if(!movable&&!canvas&&!video&&!audio&&!bridge)continue;
      let home=homes.get(panel);
      if(!home){
        const anchor=document.createComment('encaixe original');panel.before(anchor);
        const slug=title.normalize('NFD').replace(/[\u0300-\u036f]/g,'').replace(/[^a-zA-Z0-9]+/g,'-');
        home={anchor,key:page()+'-'+(canvas?.id||slug),workspace:movable?workspace:null};
        homes.set(panel,home);
      }
      const form=panel.classList.contains('sheet')&&!panel.querySelector('canvas,video,audio,iframe,dialog,input[type=file],input[type=password]');
      rows.push({panel,title,canvas,video,audio,bridge,form,...home});
    }
    const ids=new Set();return rows.filter(r=>!ids.has(r.key)&&ids.add(r.key));
  }
  function arrange(r){
    const where=layout().get(r.key);
    r.panel.classList.toggle('visor-destacado',!!(where==='window'&&popup&&!popup.closed&&windowKey===r.key));
    if((where==='left'||where==='right')&&r.workspace){
      const rack=r.workspace.children[where==='left'?0:1];if(r.panel.parentElement!==rack)rack.append(r.panel);
    }else if(r.anchor.parentNode&&r.panel.previousSibling!==r.anchor)r.anchor.after(r.panel);
  }
  const strip=document.createElement('div');
  strip.className='station-keys panel35';
  strip.setAttribute('role','group');
  strip.setAttribute('aria-label','Organizar painéis');
  document.getElementById('headerSource').before(strip);
  function addKey(label,title,handler){
    const key=document.createElement('button');
    key.type='button';key.textContent=label;key.title=title;key.setAttribute('aria-label',title);
    key.onclick=handler;strip.append(key);return key;
  }
  const previous=addKey('◀','Painel anterior',()=>stepPanel(-1));
  strip.append(trigger);
  const next=addKey('▶','Próximo painel',()=>stepPanel(1));
  for(const [id,label,title] of [['left','⇤','Encaixar à esquerda'],['right','⇥','Encaixar à direita'],['window','Destacar','Destacar visor'],['original','Origem','Recolocar na origem']]){
    const key=addKey(label,title,()=>change(selected(),id).catch(e=>report(e.message)));
    key.dataset.place=id;
  }
  for(const [id,label] of [['saved','Auto'],['800x480','800×480'],['800x600','800×600']]){
    const key=addKey(label,id==='saved'?'Usar tamanho guardado ou padrão':'Destacar em '+label,()=>{size=id;describe()});
    key.dataset.size=id;
  }
  function selected(){return current.find(r=>r.key===selectedKey);}
  function describe(){
    const r=selected(),where=layout().get(r?.key)??'original';
    const detached=where==='window'&&popup&&!popup.closed&&windowKey===r?.key;
    const names={original:'Encaixe original',left:'Coluna esquerda',right:'Coluna direita',window:detached?'Janela separada':'Use Destacar para reabrir'};
    const saved=geometry().get(r?.key);
    const title=r?r.title+' · '+names[where]+(saved?' · Guardado '+saved[2]+' × '+saved[3]:'')+' · Clique para localizar':'Nenhum painel disponível nesta aba';
    trigger.title=title;
    trigger.setAttribute('aria-label',title);
    trigger.textContent=r?(current.indexOf(r)+1)+'/'+current.length+'  '+r.title:'Painéis';
    trigger.disabled=!r;
    previous.disabled=next.disabled=busy||current.length<2;
    const canDetach=r&&(r.canvas||r.video||r.audio||r.bridge||r.form);
    for(const key of strip.querySelectorAll('[data-size]')){
      key.disabled=busy||!ready||!canDetach;
      key.setAttribute('aria-pressed',String(size===key.dataset.size));
    }
    for(const key of strip.querySelectorAll('[data-place]')){
      const id=key.dataset.place;
      key.disabled=busy||!ready||!r||(['left','right'].includes(id)&&!r.workspace)||(id==='window'&&!canDetach);
      key.setAttribute('aria-pressed',String(!!r&&where===id&&(id!=='window'||!!detached)));
    }
  }
  function refresh(){
    if(!selected())selectedKey=current[0]?.key??'';
    describe();
  }
  function locate(){
    const r=selected();if(!r)return;
    r.panel.scrollIntoView({block:'nearest',inline:'nearest'});
    if(!matchMedia('(prefers-reduced-motion: reduce)').matches)
      r.panel.animate([{outline:'3px solid #ffcb67',outlineOffset:'-3px'},{outline:'3px solid transparent',outlineOffset:'-3px'}],{duration:850});
    report(r.title+' · '+(current.indexOf(r)+1)+' de '+current.length,false);
  }
  function stepPanel(delta){
    if(!current.length)return;
    selectedKey=current[(current.indexOf(selected())+delta+current.length)%current.length].key;
    describe();locate();
  }
  trigger.onclick=locate;
  trigger.onkeydown=event=>{
    if(event.key!=='ArrowLeft'&&event.key!=='ArrowRight')return;
    event.preventDefault();event.stopPropagation();stepPanel(event.key==='ArrowRight'?1:-1);
  };
  root.addEventListener('click',event=>{
    if(event.target.closest('button,input,select,a'))return;
    const header=event.target.closest('header,.tower-badge');
    if(!header)return;
    const row=current.find(r=>r.panel===header.closest('section.instrument,section.sheet,section.tower-bridge'));
    if(row){selectedKey=row.key;describe()}
  });
  function apply(){current=inventory();current.forEach(arrange);refresh();}
  function closeWindow(){if(popup&&!popup.closed)popup.close();popup=null;windowKey='';}
  function windowStyles(doc){
    if(!doc.querySelector('base')){
      const base=doc.createElement('base');
      base.href=location.href;
      doc.head.prepend(base);
    }
    for(const name of ['style.css','station-95.css']){
      if(doc.querySelector('[data-rf95-desk="'+name+'"]'))continue;
      const href=new URL(name,location.href).href;
      const source=[...document.styleSheets].find(sheet=>sheet.href===href);
      const css=doc.createElement(source?'style':'link');
      css.dataset.rf95Desk=name;
      if(source)css.textContent=[...source.cssRules].map(rule=>rule.cssText).join('\n');
      else{css.rel='stylesheet';css.href=href;}
      doc.head.append(css);
    }
  }
  function windowPositionControl(w,r,host){
    const b=w.document.createElement('button');b.textContent='Guardar posição e tamanho';host.append(b);
    const size=w.document.createElement('output');
    size.setAttribute('aria-label','Tamanho útil da janela');
    host.append(' ',size);
    const readSize=()=>{size.textContent=w.innerWidth+' × '+w.innerHeight+' px';};
    w.onresize=readSize;readSize();
    b.onclick=async()=>{
      const rect=[w.screenX,w.screenY,w.innerWidth,w.innerHeight].map(Math.round);
      const [x,y,width,height]=rect;
      const target=geometry();
      b.disabled=true;
      try{
        if(!project)await api('panel-bounds/'+encodeURIComponent(r.key)+'?'+new URLSearchParams({x,y,width,height}),{method:'POST'});
        target.set(r.key,rect);b.textContent='Posição guardada · guardar novamente';}
      catch(error){report(error.message);b.textContent='Falha ao guardar · tentar novamente';}
      finally{b.disabled=false;}
    };
  }
  function openDeskWindow(w,r){
    const doc=w.document;
    const title=doc.createElement('strong'),host=doc.createElement('main'),back=doc.createElement('button');
    const actions=doc.createElement('footer');
    title.className='detached-title';title.textContent=r.title;
    actions.className='detached-controls';
    host.className='detached-desk';back.textContent='Recolocar na bancada';
    doc.body.className='station-detached';
    doc.body.replaceChildren(title,host,actions);
    actions.append(back);
    windowPositionControl(w,r,actions);
    const source=()=>current.find(x=>x.key===r.key)?.panel;
    let previous='',origin=null;
    function sync(){
      const panel=source();
      if(!panel){host.textContent='Abra a bancada de origem para usar estes instrumentos.';previous='';origin=null;return;}
      const selector='input,select,textarea,button';
      const controls=[...panel.querySelectorAll(selector)];
      if(origin!==panel||previous!==panel.innerHTML){
        const old=[...host.querySelectorAll(selector)],focused=old.indexOf(doc.activeElement);
        const identity=e=>e&&[e.tagName,e.id,e.dataset.action,e.dataset.value,e.type,e.closest('tr[data-hit]')?.dataset.hit,e.closest('tr[data-hit]')?.dataset.value].join('|');
        const key=identity(old[focused]);
        const clone=panel.cloneNode(true);clone.classList.remove('visor-destacado');
        host.replaceChildren(clone);previous=panel.innerHTML;origin=panel;
        const updated=[...host.querySelectorAll(selector)];
        const next=identity(updated[focused])===key?updated[focused]:updated.find(e=>identity(e)===key);
        if(next&&identity(next)===key&&!next.disabled)next.focus();
      }
      host.querySelectorAll(selector).forEach((field,index)=>{
        const real=controls[index];
        if(field.tagName==='BUTTON')return;
        if(field.type==='checkbox'||field.type==='radio')field.checked=real.checked;
        else if(field.value!==real.value)field.value=real.value;
      });
    }
    function realControl(field){
      const panel=source();
      if(!panel||panel!==origin||previous!==panel.innerHTML){sync();return null;}
      const selector='input,select,textarea,button';
      const index=[...host.querySelectorAll(selector)].indexOf(field);
      const real=panel.querySelectorAll(selector)[index];
      return real&&!real.disabled?real:null;
    }
    function relayField(e){
      const field=e.target,real=realControl(field);
      if(!real||!field.matches('select,input,textarea'))return;
      if(field.type==='checkbox'||field.type==='radio')real.checked=field.checked;
      else real.value=field.value;
      real.dispatchEvent(new Event(e.type,{bubbles:true}));
      sync();
    }
    host.oninput=relayField;
    host.onchange=relayField;
    host.onclick=e=>{
      const btn=e.target.closest('button')??e.target.closest('tr[data-hit]')?.querySelector('.row-open');if(!btn)return;
      const real=realControl(btn);
      if(real){real.click();sync();}
    };
    host.addEventListener('keydown',moveRowFocus);
    back.onclick=()=>change(r,'original').catch(e=>report(e.message));
    doc.onkeydown=e=>{if(e.key==='Escape'){e.preventDefault();back.click();}};
    const timer=setInterval(()=>{
      if(w.closed||popup!==w||windowKey!==r.key||!host.isConnected){clearInterval(timer);current.forEach(arrange);describe();return;}
      sync();
    },150);
    sync();w.focus();(host.querySelector('select:not(:disabled),button:not(:disabled)')??back).focus();
  }
  function openWindow(r){
    const saved=geometry().get(r.key),key=size;
    const preset=Object.hasOwn(panelSizes,key)?panelSizes[key]:null;
    const requested=preset?[...(saved?.slice(0,2)??[window.screenX,window.screenY]).map(Math.round),...preset]:
      saved??[Math.round(window.screenX),Math.round(window.screenY),820,500];
    const rect=fitPanelBounds(requested,displays?.screens??[window.screen],window.screen);
    const features=rect?Object.entries(rect).map(([k,v])=>k+'='+v).join(','):'width=820,height=500';
    const w=window.open('','rf95-panel','popup,'+features);
    if(!w)throw Error('O navegador bloqueou a janela do painel.');
    popup=w;windowKey=r.key;
    const d=w.document;d.title=r.title+' · Estação RF 95';d.body.replaceChildren();
    windowStyles(d);
    if(r.bridge||r.form){openDeskWindow(w,r);return;}
    d.body.className='station-detached detached-visor';
    const title=d.createElement('strong'),screen=d.createElement('canvas'),back=d.createElement('button');
    title.className='detached-title';title.textContent=r.title;
    screen.className='detached-screen';back.className='detached-back';back.textContent='Recolocar na bancada';
    const controls=d.createElement('div');controls.className='detached-controls';
    d.body.append(title,screen,controls,back);const ctx=screen.getContext('2d');
    const sync=detachedControls(d,root,r.canvas?.id,controls);
    const mediaType=r.video?'video':r.audio?'audio':null;
    const mediaLabel=r.video?'vídeo':'áudio';
    const originMedia=()=>current.find(p=>p.key===r.key)?.[mediaType];
    let play,seek,mute;
    if(mediaType){
      play=d.createElement('button');mute=d.createElement('button');seek=d.createElement('input');
      seek.type='range';seek.min='0';seek.step='0.1';seek.setAttribute('aria-label','Posição do '+mediaLabel+' em segundos');
      controls.append(play,seek,mute);
      play.onclick=async()=>{const v=originMedia();if(!v)return;if(v.paused){try{await v.play();}catch(error){report(error.message);}}else v.pause();};
      mute.onclick=()=>{const v=originMedia();if(v)v.muted=!v.muted;};
      seek.oninput=()=>{const v=originMedia();if(v&&Number.isFinite(v.duration))v.currentTime=Math.min(v.duration,Number(seek.value));};
      if(r.audio)screen.hidden=true;
    }
    windowPositionControl(w,r,controls);
    screen.onclick=e=>{
      if(r.canvas?.id!=='analysisSpectrum')return;
      const source=current.find(p=>p.key===r.key)?.canvas;if(!source)return;
      const rect=screen.getBoundingClientRect(),scale=Math.min(rect.width/screen.width,rect.height/screen.height);
      const u=(e.clientX-rect.left-(rect.width-screen.width*scale)/2)/(screen.width*scale);
      const v=(e.clientY-rect.top-(rect.height-screen.height*scale)/2)/(screen.height*scale);
      if(!(u>=0&&u<=1&&v>=0&&v<=1))return;
      const target=source.getBoundingClientRect();
      source.dispatchEvent(new MouseEvent('click',{bubbles:true,clientX:target.left+u*target.width,clientY:target.top+v*target.height}));
    };
    d.onkeydown=e=>{
      if(e.key==='Escape'){e.preventDefault();back.click();}
      if(r.canvas?.id==='analysisSpectrum'&&!e.altKey&&!e.ctrlKey&&!e.metaKey&&!['SELECT','INPUT'].includes(e.target.tagName)){
        const label={a:'A',b:'B',p:'Marcar pico'}[e.key.toLowerCase()];
        if(label){e.preventDefault();[...controls.querySelectorAll('button')].find(b=>b.textContent===label)?.click();}
      }
    };
    back.onclick=()=>change(r,'original').catch(e=>report(e.message));
    const draw=()=>{
      if(w.closed||popup!==w||windowKey!==r.key||!screen.isConnected){clearInterval(timer);current.forEach(arrange);describe();return;}
      sync();
      const source=mediaType?originMedia():current.find(p=>p.key===r.key)?.canvas;
      const width=r.video?source?.videoWidth:source?.width,height=r.video?source?.videoHeight:source?.height;
      if(mediaType){
        play.disabled=mute.disabled=!source||source.readyState<1;
        play.textContent=(source&&!source.paused?'Pausar ':'Reproduzir ')+mediaLabel;
        mute.textContent=source?.muted?'Ativar áudio':'Silenciar áudio';
        seek.disabled=!source||!Number.isFinite(source.duration)||!source.duration;
        if(!seek.disabled){seek.max=source.duration;seek.value=source.currentTime;}
        if(r.audio){title.textContent=r.title+' · '+(seek.disabled?'aguardando áudio':source.currentTime.toFixed(1)+' / '+source.duration.toFixed(1)+' s');return;}
      }
      if(!width||!height||!source.isConnected||(r.video&&source.readyState<2)){ctx.clearRect(0,0,screen.width,screen.height);title.textContent=r.title+' · aguardando origem';return;}
      title.textContent=r.title;
      if(screen.width!==width||screen.height!==height){screen.width=width;screen.height=height;}
      ctx.drawImage(source,0,0);
    };
    const timer=setInterval(draw,100);draw();w.focus();(controls.querySelector('select:not(:disabled),button:not(:disabled)')??back).focus();
  }
  async function change(r,where){
    if(busy||!r)return;
    if(where==='window')openWindow(r);
    const target=layout();
    busy=true;describe();
    try{
      if(!project)await api('panel-layout/'+encodeURIComponent(r.key)+'/'+where,{method:'POST'});
      if(where==='original')target.delete(r.key);else target.set(r.key,where);
      if(where!=='window'&&windowKey===r.key){closeWindow();window.focus();trigger.focus();}
      current.forEach(arrange);

    }catch(e){if(where==='window'&&windowKey===r.key)closeWindow();throw e;}
    finally{busy=false;describe();}
  }
  window.addEventListener('pagehide',closeWindow);
  async function load(){
    try{const [data,dimensions]=await Promise.all(['panel-layout','panel-bounds'].map(async route=>(await api(route)).json()));
      for(const [key,value] of Object.entries(data))placements.set(key,value);
      for(const [key,value] of Object.entries(dimensions))bounds.set(key,value);
      ready=true;apply();}
    catch(e){report('Layout dos painéis indisponível: '+e.message);}
    if(window.getScreenDetails){
      try{if((await navigator.permissions.query({name:'window-management'})).state==='granted')displays=await window.getScreenDetails();}catch{}
    }
  }
  function snapshot(){
    const dimensions=new Map(geometry());
    if(popup&&!popup.closed&&windowKey)
      dimensions.set(windowKey,[popup.screenX,popup.screenY,popup.innerWidth,popup.innerHeight].map(Math.round));
    return {placements:Object.fromEntries(layout()),bounds:Object.fromEntries(dimensions)};
  }
  function useProjectLayout(data){
    closeWindow();
    project=data?{placements:new Map(Object.entries(data.placements)),bounds:new Map(Object.entries(data.bounds))}:null;
    apply();
  }
  return {apply,load,snapshot,useProjectLayout};
}

