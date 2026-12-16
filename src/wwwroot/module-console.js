const profiles={
  air:['Torre de controle','Altitudes ADS-B','ft','#a4ea82'],
  sat:['Console orbital','Elevação máxima das passagens','°','#f8cb70'],
  sea:['Central marítima','Velocidades AIS','kn','#7ee3da'],
  weather:['Posto meteorológico','Histograma de luminância','pixels','#99cdfa'],
  sensors:['Telemetria industrial','Temperaturas dos sensores','°C','#ffa566']
};
const examples={air:[2400,4800,9700,12200,18500],sat:[12,29,62,41],sea:[0,5.4,12.6,8.1],weather:[1,4,7,12,20,13,8,4,2],sensors:[-4,18.6,22.5,30.2]};
const panels=new Map();
let motion=true;
try{motion=localStorage.getItem('rf95-console-motion')!=='off';}catch{}
function setup(id){
  if(!panels.has(id))panels.set(id,{demo:false,hold:null,index:0,lastTick:0});
  return panels.get(id);
}
function sample(id,input){
  const local=setup(id);
  if(local.hold)return local.hold;
  if(local.demo){
    const values=examples[id],now=performance.now();
    if(motion&&!matchMedia('(prefers-reduced-motion: reduce)').matches&&now-local.lastTick>=1000){
      local.index=(local.index+1)%values.length;local.lastTick=now;
    }
    return {values,index:local.index,source:'Amostra sintética',mode:'Demonstração'};
  }
  const values=input.values.filter(Number.isFinite);
  const index=Number.isInteger(input.selected)?(Number.isFinite(input.values[input.selected])?
    input.values.slice(0,input.selected).filter(Number.isFinite).length:-1):undefined;
  return {values,index,source:input.source||'Nenhuma origem carregada',mode:values.length?(input.mode||'Leitura local'):'Sem dados'};
}
export function consoleHeading(id,firstKeys=''){
  if(!profiles[id])return '';
  const [title,label,unit,color]=profiles[id];
  return '<section class="module-face face-'+id+'" aria-label="'+title+'" style="--phosphor:'+color+'">'+
    '<div class="face-label"><strong>'+title+'</strong><span>'+label+' ('+unit+')</span><output class="face-mode"></output></div>'+
    '<svg class="face-chart" viewBox="0 0 240 54" role="img" aria-label="'+label+'"><g></g></svg>'+
    '<div class="face-reading"><output></output><small></small></div><div class="face-keys">'+firstKeys+
    '<button data-action="face-demo">Demonstração</button><button data-action="face-hold">Pausar visor</button>'+
    '<button data-action="face-motion">Animação</button></div></section>';
}
export function changeConsole(id,action,input){
  const s=setup(id);
  if(action==='demo'){s.demo=!s.demo;s.hold=null;s.index=0;s.lastTick=performance.now();}
  if(action==='hold')s.hold=s.hold?null:sample(id,input);
  if(action==='motion'){motion=!motion;try{localStorage.setItem('rf95-console-motion',motion?'on':'off');}catch{}}
}
function trace(id,values,index){
  if(!values.length)return '';
  if(id==='sat'&&index===-1)return '';
  if(id==='air'&&index>=0&&values.length>80){
    const from=Math.min(values.length-80,Math.max(0,index-40));
    values=values.slice(from,from+80);index-=from;
  }
  const length=Math.min(80,values.length),low=Math.min(0,...values.slice(-80)),high=Math.max(low+1,...values.slice(-80)),step=224/length;
  const points=values.slice(-length).map((v,i)=>[8+(i+.5)*step,47-40*(v-low)/(high-low)]);
  const marker=points[index];
  const cursor=marker?'<circle cx="'+marker[0]+'" cy="'+marker[1]+'" r="4" style="fill:none;stroke:white"/>':'';
  if(id==='sat'){
    const elevation=values[index??values.length-1],a=Math.max(0,Math.min(90,elevation))*Math.PI/180;
    return '<path d="M40 46h150 M90 46a40 40 0 0 0 -40 -40 M50 46L'+(50+58*Math.cos(a))+' '+(46-38*Math.sin(a))+'"/>'+
      '<text x="130" y="32">ELEVAÇÃO</text>';
  }
  if(id==='sea'){
    const speed=Math.max(0,values[index??values.length-1]),max=Math.max(20,Math.ceil(speed/10)*10),angle=Math.PI*(1-speed/max);
    return '<path d="M32 47a64 39 0 0 1 128 0 M96 47L'+(96+58*Math.cos(angle))+' '+(47-35*Math.sin(angle))+'"/>'+
      '<text x="26" y="52">0</text><text x="165" y="48">'+max+' kn</text>';
  }
  if(id==='sensors')return cursor+points.map(([x,y])=>'<path d="M'+x+' 47V'+y+'"/><circle cx="'+x+'" cy="'+y+'" r="2"/>').join('');
  if(id==='weather')return cursor+ points.map(([x,y])=>'<rect x="'+(x-step*.33)+'" y="'+y+'" width="'+step*.66+'" height="'+Math.max(1,48-y)+'"/>').join('');
  if(id==='air')return cursor+points.map(([x,y])=>'<path d="M'+(x-5)+' '+y+'h10m-5 -4v8"/>').join('');
  const line='<polyline points="'+points.map(p=>p.join(',')).join(' ')+'"/>';
  return cursor+line+points.map(([x,y])=>'<circle cx="'+x+'" cy="'+y+'" r="2.3"/>').join('');
}
export function refreshConsole(id,input){
  const el=document.querySelector('.module-face');if(!el||!profiles[id])return;
  const state=setup(id),data=sample(id,input),v=data.values,last=v[data.index??(v.length-1)];
  const label=state.hold?'Pausa · '+data.mode:data.mode;
  const writing=(selector,text)=>{const node=el.querySelector(selector);if(node.textContent!==text)node.textContent=text;};
  writing('.face-mode',label);writing('.face-reading small',data.source);
  writing('.face-reading output',Number.isFinite(last)?id==='weather'&&data.index===undefined?v.length+' classes':last.toLocaleString('pt-BR',{maximumFractionDigits:2})+' '+profiles[id][2]:'—');
  const chart=el.querySelector('.face-chart g'),markup=trace(id,v,data.index);
  if(chart.dataset.plot!==markup){chart.innerHTML=markup;chart.dataset.plot=markup;}
  el.dataset.run=String(motion&&!state.hold&&state.demo);
  for(const [action,on] of [['demo',state.demo],['hold',!!state.hold],['motion',motion]])el.querySelector('[data-action="face-'+action+'"]').setAttribute('aria-pressed',String(on));
  writing('[data-action="face-hold"]',state.hold?'Retomar visor':'Pausar visor');
}
