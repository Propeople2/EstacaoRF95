import {peaks} from './signal.js';

export const sweepRouteSourceNames={demo:'Simulada',pluto:'ADALM-Pluto',live:'HackRF'};

export function sweepRouteStep(step){
  const label=typeof step?.label==='string'?step.label.trim():'';
  const start=step?.start,end=step?.end,passes=step?.passes;
  if(!label||label.length>72||!Number.isInteger(start)||!Number.isInteger(end)||start<1||end>6000||end<=start||
    !Number.isInteger(passes)||passes<1||passes>8)throw new Error('Informe nome, faixa inteira de 1 a 6.000 MHz e 1 a 8 passagens.');
  return {label,start,end,passes,enabled:step.enabled!==false};
}

export function readSweepRoute(data){
  if(data?.format!=='rf95-roteiro-varredura'||data.version!==1||!Array.isArray(data.steps)||!data.steps.length||
    data.steps.length>12||!Number.isInteger(data.cycles)||data.cycles<1||data.cycles>12||
    !Number.isFinite(data.threshold)||data.threshold< -150||data.threshold>0)
    throw new Error('Use um roteiro RF 95 com até 12 faixas, 1 a 12 ciclos e limiar entre −150 e 0 dB.');
  return {steps:data.steps.map(sweepRouteStep),cycles:data.cycles,threshold:data.threshold};
}

export function validateSweepRoute(steps,source,limits){
  const configured=steps.map(sweepRouteStep);
  const enabled=configured.map((step,index)=>({...step,index})).filter(step=>step.enabled);
  if(!enabled.length)throw new Error('Habilite pelo menos uma faixa para iniciar.');
  if(source==='pluto'&&enabled.some(step=>step.start<limits[0]||step.end>limits[1]||step.end-step.start>24))
    throw new Error('Pluto: cada faixa deve ter até 24 MHz e estar dentro dos limites anunciados.');
  return enabled;
}

export function summarizeSweepRoute(step,measurement,threshold){
  const data=measurement.values;
  const hit=peaks(data,step.start,step.end,threshold,8,measurement);
  const observed=[];
  data.forEach(level=>{if(Number.isFinite(level))observed.push(level);});
  observed.sort((a,b)=>a-b);
  const covered=measurement.covered?.length===data.length?measurement.covered.filter(Boolean).length:observed.length;
  return {coverage:data.length?covered/data.length:0,bins:observed.length,
    median:observed[Math.floor(observed.length/2)]??null,maximum:observed.at(-1)??null,peaks:hit};
}

export function countSweepVisits(previous,measurement,threshold){
  const values=measurement.values,covered=measurement.covered;
  const grid=previous??{passes:0,observed:new Uint16Array(values.length),above:new Uint16Array(values.length)};
  if(grid.observed.length!==values.length)
    throw new Error('A grade panorâmica mudou durante o roteiro. As passagens concluídas foram preservadas.');
  for(let index=0;index<values.length;index++){
    const level=values[index];
    if(!Number.isFinite(level)||covered?.[index]===false)continue;
    grid.observed[index]++;
    if(level>=threshold)grid.above[index]++;
  }
  grid.passes++;
  return grid;
}

export function sweepRouteSession({session,rows,frames}){
  if(!session||!rows.length)throw new Error('Conclua pelo menos uma passagem do roteiro.');
  return {format:'rf95-sessao-varredura',version:1,plan:session.plan,
    source:session.source,options:session.options,antenna:session.antenna,rows,
    frames:[...frames].map(([index,{values,visits}])=>({index,values,passes:visits.passes,
      observed:[...visits.observed],above:[...visits.above]}))};
}

export function readSweepRouteSession(data){
  const invalid=()=>new Error('A sessão contém passagens ou contadores incompatíveis com o roteiro.');
  if(data?.format!=='rf95-sessao-varredura'||data.version!==1||!Object.hasOwn(sweepRouteSourceNames,data.source)||
    !Array.isArray(data.rows)||!data.rows.length||data.rows.length>1152||!Array.isArray(data.frames)||
    data.frames.length>12||typeof data.antenna!=='string'||data.antenna.length>160)throw invalid();
  const plan=readSweepRoute(data.plan);
  const {steps,cycles,threshold}=plan;
  const slots=steps.flatMap((step,index)=>step.enabled?Array.from({length:step.passes},(_,pass)=>({index,pass:pass+1})):[]);
  if(!slots.length||data.rows.length>cycles*slots.length)throw invalid();
  const counters=new Map(),finite=value=>value===null||(Number.isFinite(value)&&value>=-1000&&value<=200);
  const rows=data.rows.map((row,sequence)=>{
    const {index,pass}=slots[sequence%slots.length],step=steps[index],cycle=Math.floor(sequence/slots.length)+1;
    if(row?.stepIndex!==index||row.pass!==pass||row.cycle!==cycle||row.label!==step.label||row.start!==step.start||
      row.end!==step.end||typeof row.time!=='string'||!/(?:Z|[+-]\d{2}:\d{2})$/i.test(row.time)||!Number.isFinite(Date.parse(row.time))||
      !Number.isFinite(row.coverage)||row.coverage<0||row.coverage>1||!Number.isInteger(row.bins)||row.bins<0||row.bins>8192||
      !finite(row.median)||!finite(row.maximum)||!Array.isArray(row.peaks)||row.peaks.length>8)throw invalid();
    const peaks=row.peaks.map(peak=>{
      if(!Number.isFinite(peak?.frequency)||peak.frequency<step.start||peak.frequency>step.end||
        !Number.isFinite(peak.width)||peak.width<=0||!Number.isFinite(peak.level)||!finite(peak.level))throw invalid();
      return {frequency:peak.frequency,width:peak.width,level:peak.level,
        ...(Number.isFinite(peak.binWidth)&&peak.binWidth>0?{binWidth:peak.binWidth}:{})};
    });
    counters.set(index,(counters.get(index)??0)+1);
    return {stepIndex:index,cycle,pass,label:step.label,start:step.start,end:step.end,
      time:row.time,bins:row.bins,coverage:row.coverage,median:row.median,maximum:row.maximum,peaks};
  });
  if(data.frames.length!==counters.size)throw invalid();
  const frames=new Map();
  for(const frame of data.frames){
    const {index,values,passes,observed,above}=frame??{};
    if(!counters.has(index)||frames.has(index)||passes!==counters.get(index)||
      !Array.isArray(values)||!values.length||values.length>8192||!values.every(finite)||
      !Array.isArray(observed)||!Array.isArray(above)||observed.length!==values.length||above.length!==values.length||
      observed.some((count,i)=>!Number.isInteger(count)||count<0||count>passes||
        !Number.isInteger(above[i])||above[i]<0||above[i]>count))throw invalid();
    frames.set(index,{step:{...steps[index],index},values,visits:{passes,observed:Uint16Array.from(observed),above:Uint16Array.from(above)}});
  }
  const source=data.source;
  const options=Object.fromEntries(Object.entries(data.options??{}).filter(([key,value])=>
    ['resolution','sampleRate','lna','vga','gainDb'].includes(key)&&Number.isFinite(value)||
    key==='gainMode'&&['manual','slow_attack','fast_attack'].includes(value)));
  return {steps,cycles,threshold,rows,frames,focus:rows.at(-1).stepIndex,
    session:{source,name:sweepRouteSourceNames[source],threshold,options,antenna:data.antenna,
      plan:{format:'rf95-roteiro-varredura',version:1,...plan}}};
}
