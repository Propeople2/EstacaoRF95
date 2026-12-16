import {fftSpectrum} from './signal.js';
import {planPanorama} from './panorama-stops.js';

export function toneGrid(toneHz,windowHz,limits,lists){
  if(!Number.isSafeInteger(toneHz)||toneHz<1e6||toneHz>6e9||
     !Number.isSafeInteger(windowHz)||windowHz<1e6||windowHz>20e6)
    throw Error('Informe o tom de referência em MHz e confira a taxa do HackRF.');
  const center=Math.round(toneHz/1000)*1000;
  const delta=Math.round(windowHz/10000)*1000;
  const plan={...lists,windowHz,startHz:center-3*delta,endHz:center+3*delta,stepHz:2*delta};
  if(plan.startHz<limits[0]*1e6||plan.endHz>limits[1]*1e6||plan.startHz>5999e6||plan.endHz<2e6)
    throw Error('A grade do tom ultrapassa a faixa de sintonia. Escolha outra referência ou taxa.');
  const stops=planPanorama(plan);
  if(stops.some(s=>s.blocked))throw Error('Uma exclusão atinge a grade do tom. Nenhum campo foi alterado.');
  if(stops.length!==4)throw Error('Há favoritos adicionais na faixa. Confira a lista antes de preparar a grade.');
  return plan;
}

export function pairPlan(channels,plutoLimits,seconds,margin){
  if(!Number.isInteger(seconds)||seconds<1||seconds>86400||![0,10,20].includes(margin)||
    channels.length!==2||channels.some(c=>!Number.isSafeInteger(c.center)||!Number.isSafeInteger(c.width)||
    c.center<1e6||c.center>10e9||c.width<1||c.width>1e9))throw Error('Confira frequências, larguras, reserva e duração.');
  const radios=[{name:'HackRF One',range:[1,6000],rates:[8,10,16,20]},
    {name:'Pluto',range:plutoLimits,rates:[2.4,3.2,4]}];
  function windowFor(r,ids){
    const lo=Math.min(...ids.map(i=>channels[i].center-channels[i].width/2));
    const hi=Math.max(...ids.map(i=>channels[i].center+channels[i].width/2));
    const mid=Math.round((lo+hi)/2);
    if(!r.range.every(Number.isFinite)||lo<r.range[0]*1e6||hi>r.range[1]*1e6)return {reason:'Fora da faixa do perfil'};
    const rate=r.rates.map(v=>v*1e6).find(v=>2*Math.max(mid-lo,hi-mid)<=v*(100-margin)/100);
    if(!rate)return {reason:'Excede a janela reservada'};
    return {name:r.name,channels:ids.map(i=>i?'B':'A'),centerHz:mid,rate,bytes:rate*seconds*2};
  }
  const choices=radios.map(r=>[[0],[1],[0,1]].map(ids=>windowFor(r,ids)));
  const routes=[[choices[0][2]],[choices[1][2]],[choices[0][0],choices[1][1]],[choices[1][0],choices[0][1]]]
    .filter(route=>route.every(c=>!c.reason)).map(windows=>({windows,bytes:windows.reduce((n,w)=>n+w.bytes,0)}))
    .sort((a,b)=>a.bytes-b.bytes);
  return {channels,seconds,margin,radios,choices,routes,format:'ci8',planningOnly:true};
}

export function settingKey(plan,legacy=false){
  const p=plan?.hackRfRequested;
  if(plan?.source!=='live'||!(/^[0-9a-f]{32}$/i.test(p?.serial??''))||
    ![p.lna,p.vga,plan.windowHz,plan.startHz,plan.endHz,plan.stepHz].every(Number.isSafeInteger))return null;
  if(!legacy&&(!Number.isSafeInteger(plan.retuneReferenceHz)||plan.retuneReferenceHz<1e6||plan.retuneReferenceHz>6e9))return null;
  const fields=[p.serial.toLowerCase(),p.lna,p.vga,plan.windowHz,
    plan.startHz,plan.endHz,plan.stepHz,plan.favorites,plan.exclusions];
  if(legacy)return 'rf95:retune:1:'+JSON.stringify(fields);
  return 'rf95:retune:2:'+JSON.stringify([...fields,plan.retuneReferenceHz]);
}
export function settlingAdvice(plan,rows,choices){
  if(!settingKey(plan)||!plan.retuneReferenceHz||rows.length<4)return null;
  const passes=[1,2].map(pass=>rows.filter(r=>r.pass===pass&&!r.blocked));
  const expected=planPanorama(plan).filter(s=>!s.blocked);
  if(expected.length!==passes[0].length||expected.some((s,i)=>s.hz!==passes[0][i].hz))return null;
  if(passes[0].length<2||passes[0].length!==passes[1].length||
     passes[0].some((r,i)=>r.hz!==passes[1][i].hz))return null;
  const times=[];
  for(const row of passes.flat()){
    const t=row.metrics?.retune;
    if(row.error||!['discard-short','discard-covers-reference'].includes(t?.state)||
       !Number.isFinite(t.stableFromMs)||t.stableFromMs<0||t.referenceHz!==plan.retuneReferenceHz)return null;
    times.push(t.stableFromMs);
  }
  const worst=Math.max(...times),ms=choices.find(v=>v>=worst);
  return ms==null?null:{ms,worst,stops:times.length,toneHz:plan.retuneReferenceHz};
}
export function grid(rate,station,limits){
  if(!Number.isInteger(rate)||rate<1000000||!Number.isSafeInteger(station))throw Error('Confira taxa e frequência.');
  const points=[];
  for(let i=-9;i<=9;i++)if(i){
    const offset=Math.round(rate*i/20),hz=station-offset;
    if(hz<limits[0]*1e6||hz>limits[1]*1e6)throw Error('A grade ultrapassa os limites do receptor.');
    points.push({i,hz,offset});
  }
  return [...points.map(p=>({...p,pass:1})),...points.reverse().map(p=>({...p,pass:2}))];
}
export function channelPower({iq,rate,frequency},station,width,discardMs){
  const n=4096,first=Math.ceil(rate*discardMs/1000),last=iq.length/2-n;
  const k=Math.round((station-frequency*1e6)*n/rate+n/2),half=Math.floor(width*n/(2*rate));
  if(!Number.isInteger(last)||last-first<15*n||half<2||k-half<0||k+half>=n||
     Math.abs(k-n/2)<=half+2)throw Error('Janela insuficiente ou sobreposta ao centro.');
  let signal=0,background=0;
  for(let j=0;j<16;j++){
    const pos=first+Math.round((last-first)*j/15);
    const segment=iq.subarray(pos*2,(pos+n)*2);
    if(segment.includes(-128)||segment.includes(127))return {reason:'Saturação'};
    const bins=fftSpectrum(iq,n,pos,true);
    for(let i=k-half;i<=k+half;i++)signal+=bins[i];
    background+=bins.slice().sort((a,b)=>a-b)[n/2]*(2*half+1)/Math.LN2;
  }
  if(!signal||signal<background*10)return {reason:'Sinal insuficiente'};
  return {db:10*Math.log10(signal/(16*n*n*.375)),widthHz:(2*half+1)*rate/n};
}
// Fixed input, retuned receiver. The result includes changes in tuner gain.
export function singleTonePower({iq,rate,frequency},station,discardMs){
  const n=8192,first=Math.ceil(rate*discardMs/1000),last=iq.length/2-n;
  const binHz=rate/n,target=n/2+(station-frequency*1e6)/binHz,k=Math.round(target);
  if(!Number.isSafeInteger(first)||first<0||!Number.isInteger(last)||last-first<15*n||
     !Number.isFinite(target)||k<6||k>=n-6||Math.abs(k-n/2)<8)
    throw Error('Intervalo insuficiente ou tom fora da faixa útil.');
  const levels=[],offsets=[];
  for(let j=0;j<16;j++){
    const pos=first+Math.round((last-first)*j/15);
    const segment=iq.subarray(2*pos,2*(pos+n));
    if(segment.includes(-128)||segment.includes(127))return {reason:'Saturação'};
    const bins=fftSpectrum(iq,n,pos,true,'hann');
    let total=0,peak=k,signal=0,weighted=0;
    for(let i=0;i<n;i++){
      total+=bins[i];
      if(bins[i]>bins[peak])peak=i;
      if(Math.abs(i-k)<=4){signal+=bins[i];weighted+=bins[i]*(i-target);}
    }
    if(!signal||signal<.9*total||Math.abs(peak-target)>1.5)return {reason:'Tom ausente ou interferência'};
    const residual=weighted/signal;
    if(Math.abs(residual)>1)return {reason:'Desvio superior a um bin'};
    const db=10*Math.log10(signal/(n*(n-1)*.375));
    if(db< -45)return {reason:'Tom abaixo de −45 dBFS'};
    levels.push(db);offsets.push(residual*binHz);
  }
  const spreadDb=Math.max(...levels)-Math.min(...levels);
  if(spreadDb>1.5)return {reason:'Nível instável',spreadDb};
  if(Math.max(...offsets)-Math.min(...offsets)>binHz*.25)return {reason:'Frequência instável'};
  return {db:levels.reduce((a,b)=>a+b)/16,spreadDb,binHz,windows:16,
    residualHz:offsets.reduce((a,b)=>a+b)/16};
}
export function compareGrid(rows){
  const points=[];
  for(let i=-9;i<=9;i++)if(i){
    const a=rows.find(r=>r.i===i&&r.pass===1),b=rows.find(r=>r.i===i&&r.pass===2);
    const reason=a?.reason||b?.reason||(!Number.isFinite(a?.db)||!Number.isFinite(b?.db)?'Incompleto':
      Math.abs(a.db-b.db)>1.5?'Variação acima de 1,5 dB':null);
    points.push({i,offset:a?.offset??b?.offset,reason,db:reason?null:(a.db+b.db)/2});
  }
  const left=points[8].db,right=points[9].db;
  if(left===null||right===null||Math.abs(left-right)>3)return {points,spanHz:null};
  const reference=(left+right)/2;
  for(const p of points)if(p.db!==null)p.delta=p.db-reference;
  function edge(j,step){
    while(points[j+step]?.delta>=-3)j+=step;
    return points[j].offset;
  }
  return {points,spanHz:edge(9,1)-edge(8,-1),reference};
}
