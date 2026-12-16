// Axes describe the owning renderer. Display magnification never requests new samples.
const groups=[
  ['Frequência × nível', ['panorama','analysisSpectrum','radioSpec','pulseGateFft','benchSpectrum','channelSpectrum','rtlSpectrum','routeSpectrum','dopplerBefore','dopplerAfter']],
  ['Frequência × passagem de varredura', ['waterfall']],
  ['Frequência × linha do histórico RF', ['radioFall','rtlWater']],
  ['Tempo × amplitude', ['osc','benchWave','archiveWave','envelope','radioScope','pulseGateTime','compareWave']],
  ['Amplitude × número de amostras', ['iqHistogram']],
  ['Tempo × estado lógico', ['pulse']],
  ['Fase do símbolo × amplitude', ['eyePlot']],
  ['Componente I × componente Q', ['constellation','benchConst','phaseConstellation']]
];
const axes=new Map(groups.flatMap(([name,ids])=>ids.map(id=>[id,name])));
const nativeActions={panorama:'Sintonizar ponto',radioSpec:'Aplicar ponto no rádio',radioFall:'Aplicar ponto na cascata',analysisSpectrum:'Posicionar marcador'};
export function graphInspectButton(id){
  return axes.has(id)?'<button type="button" data-action="graph-inspect" data-value="'+id+'" aria-label="Explorar gráfico '+id+'">Explorar gráfico</button>':'';
}
export function inspectGraph(source){
  if(!source?.width||!axes.has(source.id))throw Error('Gráfico indisponível.');
  const modal=document.createElement('dialog');
  modal.className='station-dialog station-dialog-chart';
  modal.setAttribute('aria-label','Explorar gráfico');
  modal.innerHTML='<h2></h2><p class="axes"></p><canvas width="720" height="300" tabindex="0" aria-label="Vista ampliada do gráfico" style="display:block;width:100%;touch-action:none"></canvas><p>Arraste para mover a vista ampliada. As setas movem o cursor; Shift + setas movem a vista. Use + e − para ampliar e reduzir. Esc cancela.</p><div class="actions"></div><output aria-live="polite"></output>';
  modal.querySelector('h2').textContent=source.getAttribute('aria-label')||source.id;
  modal.querySelector('.axes').textContent=axes.get(source.id);
  const canvas=modal.querySelector('canvas'),ctx=canvas.getContext('2d'),out=modal.querySelector('output');
  const clamp=(x,a,b)=>Math.max(a,Math.min(b,x));
  let x=0,y=0,scale=1,cx=.5,cy=.5,drag=null;
  function draw(){
    if(!source.isConnected){modal.close();return;}
    const span=1/scale,w=canvas.width,h=canvas.height;
    ctx.clearRect(0,0,w,h);
    ctx.drawImage(source,x*source.width,y*source.height,span*source.width,span*source.height,0,0,w,h);
    ctx.strokeStyle='#ffdb50';ctx.beginPath();ctx.moveTo(w*cx-9,h*cy);ctx.lineTo(w*cx+9,h*cy);ctx.moveTo(w*cx,h*cy-9);ctx.lineTo(w*cx,h*cy+9);ctx.stroke();
    const reading=scale+'× · vista '+(x*100).toFixed(1)+'%, '+(y*100).toFixed(1)+'% · cursor no gráfico '+((x+cx*span)*100).toFixed(1)+'%, '+((y+cy*span)*100).toFixed(1)+'%';
    if(out.textContent!==reading)out.textContent=reading;
  }
  function pan(dx,dy){x=clamp(x+dx,0,1-1/scale);y=clamp(y+dy,0,1-1/scale);draw();}
  function zoom(by){
    const old=1/scale;scale=clamp(scale*by,1,16);pan(cx*(old-1/scale),cy*(old-1/scale));
  }
  function apply(){
    if(!nativeActions[source.id]||!source.isConnected)return;
    const r=source.getBoundingClientRect(),px=r.left+r.width*(x+cx/scale),py=r.top+r.height*(y+cy/scale);
    modal.close();
    source.dispatchEvent(new MouseEvent('click',{bubbles:true,clientX:px,clientY:py}));
  }
  function button(name,fn){const b=document.createElement('button');b.textContent=name;b.onclick=fn;modal.querySelector('.actions').append(b);}
  button('Ampliar',()=>zoom(2));button('Reduzir',()=>zoom(.5));
  button('Vista inteira',()=>{x=y=0;cx=cy=.5;scale=1;draw();});
  if(nativeActions[source.id])button(nativeActions[source.id],apply);
  button('Fechar',()=>modal.close());
  function point(e){const r=canvas.getBoundingClientRect();return [clamp((e.clientX-r.left)/r.width,0,1),clamp((e.clientY-r.top)/r.height,0,1)];}
  canvas.onpointerdown=e=>{if(!e.isPrimary||e.button!==0)return;canvas.focus();const [u,v]=point(e);drag={u,v,x,y};canvas.setPointerCapture(e.pointerId);};
  canvas.onpointermove=e=>{if(!drag)return;const [u,v]=point(e);x=drag.x;y=drag.y;pan((drag.u-u)/scale,(drag.v-v)/scale);};
  canvas.onpointerup=e=>{if(!drag)return;const [u,v]=point(e);if(Math.hypot(drag.u-u,drag.v-v)<.01){cx=u;cy=v;}drag=null;draw();};
  canvas.onpointercancel=()=>{if(drag){x=drag.x;y=drag.y;drag=null;draw();}};
  canvas.onwheel=e=>{e.preventDefault();[cx,cy]=point(e);zoom(e.deltaY<0?2:.5);};
  canvas.onkeydown=e=>{
    const dir={ArrowLeft:[-1,0],ArrowRight:[1,0],ArrowUp:[0,-1],ArrowDown:[0,1]}[e.key];
    if(dir){e.preventDefault();if(e.shiftKey)pan(dir[0]/(8*scale),dir[1]/(8*scale));
      else{cx=clamp(cx+dir[0]/32,0,1);cy=clamp(cy+dir[1]/32,0,1);draw();}}
    else if(['+','=','-'].includes(e.key)){e.preventDefault();zoom(e.key==='-'?.5:2);}
    else if(e.key==='Enter'&&nativeActions[source.id]){e.preventDefault();apply();}
  };
  document.body.append(modal);modal.showModal();canvas.focus();draw();
  const timer=setInterval(draw,125);modal.addEventListener('close',()=>{clearInterval(timer);modal.remove();},{once:true});
}
