import {rfMetrics} from './measurements.js';
import {estimateEnvelopeBaud} from './inspection.js';

function median(values) {
  values.sort((a,b)=>a-b);
  const middle=values.length>>1;
  return values.length%2?values[middle]:(values[middle-1]+values[middle])/2;
}

export function buildBaseline(frames,key,created=new Date().toISOString()) {
  const counts=[], medianLevels=[], deviations=[];
  for(let i=0;i<(frames[0]?.length??0);i++){
    const values=frames.map(row=>row[i]).filter(Number.isFinite);
    counts.push(values.length);
    if(values.length<3){
      medianLevels.push(null);
      deviations.push(null);
      continue;
    }
    const level=median(values);
    medianLevels.push(level);
    deviations.push(median(values.map(value=>Math.abs(value-level))));
  }
  return {key,created,passes:frames.length,counts,median:medianLevels,mad:deviations};
}

export function compareBaseline(trace,reference,start,end,margin) {
  const width=(end-start)/trace.length;
  const candidates=[];
  let cluster=null, unseen=0;
  function close() {
    if(!cluster)return;
    candidates.push({...cluster,frequency:start+width*(cluster.peak+.5),
      from:start+width*cluster.first,to:start+width*(cluster.last+1)});
    cluster=null;
  }
  for(let bin=0;bin<trace.length;bin++){
    const measured=trace[bin], base=reference.median[bin], deviation=reference.mad[bin];
    if(!Number.isFinite(measured)||!Number.isFinite(base)||!Number.isFinite(deviation)){
      unseen++;close();continue;
    }
    const delta=measured-base;
    const threshold=Math.max(margin,3*deviation);
    if(delta<threshold){close();continue;}
    if(!cluster)cluster={first:bin,last:bin,peak:bin,delta,measured,base,threshold,visits:reference.counts[bin]};
    else{
      cluster.last=bin;
      if(delta>cluster.delta)Object.assign(cluster,{peak:bin,delta,measured,base,threshold,visits:reference.counts[bin]});
    }
  }
  close();
  return {candidates:candidates.sort((a,b)=>b.delta-a.delta),seen:trace.length-unseen};
}

export function describeSignal(capture,position,size){
  const rf=rfMetrics(capture,position,size),occupied=Number.isFinite(rf.occupiedHz)&&Number.isFinite(rf.rmsDb);
  const peakHz=occupied?Math.round(capture.frequency*1e6+rf.offsetHz):null;
  const iq=capture.iq.subarray(2*rf.firstSample,2*(rf.firstSample+rf.samples));
  const timing=occupied?estimateEnvelopeBaud({iq,rate:capture.rate},0,rf.samples):null;
  if(timing)timing.firstSample+=rf.firstSample;
  return {
    spectrum:{peakHz,occupiedHz:rf.occupiedHz,deltaDb:occupied?rf.peak-rf.floor:null,
      binHz:rf.binHz,firstSample:rf.firstSample,sampleCount:rf.samples},
    timing,
    hypothesis:timing?'OOK':'unknown'
  };
}

export function identifyDiscoveryWindow({state,error,trials,validations,features}){
  const engines=[...new Set(trials.map(trial=>trial.protocol))];
  const rejected=trials.reduce((sum,trial)=>sum+(trial.rejected??0),0);
  const conflicts=[];
  for(const [index,a] of validations.entries()){
    for(const b of validations.slice(index+1)){
      if(a.protocol===b.protocol||Math.abs(a.frequencyHz-b.frequencyHz)>125000)continue;
      for(const left of a.ranges){
        const right=b.ranges.find(range=>Math.min(left.endSampleExclusive,range.endSampleExclusive)-
          Math.max(left.firstSample,range.firstSample)>=.8*Math.min(left.endSampleExclusive-left.firstSample,
            range.endSampleExclusive-range.firstSample));
        if(right){
          conflicts.push({protocols:[a.protocol,b.protocol],frequencyHz:[a.frequencyHz,b.frequencyHz],
            firstSample:Math.max(left.firstSample,right.firstSample),
            endSampleExclusive:Math.min(left.endSampleExclusive,right.endSampleExclusive)});
          break;
        }
      }
    }
  }
  const protocols=[...new Set(validations.map(item=>item.protocol))];
  if(state==='running')return {status:'Em análise',reason:'Testando leitores compatíveis no mesmo recorte.',engines,conflicts,protocols};
  if(conflicts.length)return {status:'Possível',reason:'Conflito: leitores atribuíram protocolos diferentes ao mesmo trecho e à mesma região de frequência.',
    engines,conflicts,protocols};
  if(protocols.length)return {status:'Confirmado',reason:'Há quadros do recorte cuja estrutura e integridade foram verificadas.',
    engines,conflicts,protocols};
  if(rejected||features.hypothesis!=='unknown')
    return {status:'Possível',reason:rejected?rejected+' quadro(s) candidato(s) falharam na verificação de integridade.':
      'O I/Q sugere uma modulação, sem evidência de protocolo.',engines,conflicts,protocols};
  return {status:'Não identificado',reason:error||(engines.length?'Nenhum quadro válido foi encontrado no recorte.':
    'Nenhum leitor compatível com a janela de frequência e a taxa.'),engines,conflicts,protocols};
}

export function groupSweepEvents(passes,reference,start,end,margin,gapSeconds){
  const events=[],hours=new Map();
  let active=[],lastTime=null;
  for(const {trace,utc} of passes){
    const time=Date.parse(utc);
    if(!Number.isFinite(time))continue;
    const {candidates,seen}=compareBaseline(trace,reference,start,end,margin);
    if(lastTime===null||time<lastTime||time-lastTime>gapSeconds*1000)active=[];
    lastTime=time;
    const hour=utc.slice(0,13)+':00:00Z';
    const totals=hours.get(hour)??{utc:hour,passes:0,compared:0,withSignal:0};
    totals.passes++;
    if(seen)totals.compared++;
    if(candidates.length)totals.withSignal++;
    hours.set(hour,totals);
    const matched=new Set();
    const next=[];
    for(const hit of candidates){
      let best=null,overlap=0;
      for(const old of active){
        if(matched.has(old.event))continue;
        const common=Math.min(hit.last,old.last)-Math.max(hit.first,old.first)+1;
        if(common>overlap){overlap=common;best=old.event;}
      }
      if(best){
        matched.add(best);
        best.endUtc=utc;
        best.passes++;
        best.from=Math.min(best.from,hit.from);
        best.to=Math.max(best.to,hit.to);
        if(hit.delta>best.delta){best.delta=hit.delta;best.frequency=hit.frequency;}
      }else{
        best={startUtc:utc,endUtc:utc,passes:1,from:hit.from,to:hit.to,frequency:hit.frequency,delta:hit.delta};
        events.push(best);
      }
      next.push({first:hit.first,last:hit.last,event:best});
    }
    active=next;
  }
  return {events:events.sort((a,b)=>b.endUtc.localeCompare(a.endUtc)||b.delta-a.delta),hours:[...hours.values()]};
}
