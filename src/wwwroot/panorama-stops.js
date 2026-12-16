import {fftSpectrum} from './signal.js';

const maxStops = 32;
const maxFft = 4096;

export function planPanorama({startHz, endHz, stepHz, windowHz, favorites, exclusions}) {
  if (startHz < 1e6 || endHz > 6e9 || endHz <= startHz || stepHz < 1000 || ![startHz,endHz,stepHz,windowHz].every(Number.isSafeInteger))
    throw Error('Informe início e fim entre 1 MHz e 6 GHz e passo de pelo menos 1 kHz.');
  // Count unique in-band centers. A favorite only changes priority on the grid.
  const priority=new Set(favorites.filter(hz=>hz>=startHz&&hz<=endHz));
  const centers=new Set(priority);
  function add(hz){
    centers.add(hz);
    if(centers.size>maxStops)
      throw Error('A rodada aceita até 32 paradas. Aumente o passo ou diminua a faixa.');
  }
  for(let hz=startHz;hz<endHz;hz+=stepHz)add(hz);
  add(endHz);
  return [...centers].map(hz=>{
    const blocked = exclusions.some(([lo,hi])=>hz + windowHz / 2 > lo && hz - windowHz / 2 < hi);
    return {hz,favorite:priority.has(hz),blocked};
  });
}

export function trimPanoramaRetune(iq,rate,dwellMs,settlingMs){
  const receivedPairs=iq.length/2;
  const expectedPairs=Math.floor(rate*dwellMs/1000);
  const settlingPairs=Math.floor(rate*settlingMs/1000);
  if(receivedPairs!==expectedPairs||settlingPairs<0||receivedPairs-settlingPairs<256)
    throw Error('Captura após troca de frequência incompleta: '+receivedPairs+' de '+expectedPairs+' pares I/Q.');
  return {iq:iq.subarray(2*settlingPairs),receivedPairs,settlingPairs};
}

function observeRetuneReference(iq,rate,centerHz,referenceHz,settlingPairs){
  const offsetHz=referenceHz-centerHz,blockPairs=Math.round(rate*.002);
  const blockMs=1000*blockPairs/rate,toleranceDb=1.5,toleranceHz=25;
  const result={referenceHz,offsetHz,blockMs,toleranceDb,toleranceHz,configuredDiscardMs:1000*settlingPairs/rate,
    stableFromMs:null,tailDbfs:null,tailOffsetFromReferenceHz:null};
  if(Math.abs(offsetHz)<3000||Math.abs(offsetHz)>rate*.4)return {...result,state:'outside-reference-band'};
  const blocks=[];
  const angle=-2*Math.PI*offsetHz/rate,c=Math.cos(angle),s=Math.sin(angle);
  for(let first=0;first+blockPairs<=iq.length/2;first+=blockPairs){
    let loI=1,loQ=0,re=0,im=0,power=0,clipped=false,headRe=0,headIm=0;
    const end=2*(first+blockPairs);
    const midpoint=2*(first+Math.floor(blockPairs/2));
    for(let i=2*first;i<end;i+=2){
      if(i===midpoint){headRe=re;headIm=im;}
      const x=iq[i],y=iq[i+1];
      re+=x*loI-y*loQ;im+=x*loQ+y*loI;
      power+=x*x+y*y;
      clipped||=(x===127||x===-128||y===127||y===-128);
      const previousI=loI;
      loI=loI*c-loQ*s;loQ=previousI*s+loQ*c;
    }
    const tonePower=(re*re+im*im)/(blockPairs*blockPairs);
    const dbfs=10*Math.log10(tonePower/(128*128));
    // The centers of the two coherent half-block estimates are half a block apart.
    const tailRe=re-headRe,tailIm=im-headIm;
    const delta=Math.atan2(headRe*tailIm-headIm*tailRe,headRe*tailRe+headIm*tailIm);
    const residualHz=delta*rate/(Math.PI*blockPairs);
    blocks.push({dbfs,residualHz,usable:!clipped&&dbfs>=-45&&tonePower>=.5*power/blockPairs});
  }
  const tail=blocks.slice(-3);
  if(tail.length<3||tail.some(block=>!block.usable))return {...result,state:'no-stable-reference'};
  const tailLevels=tail.map(block=>block.dbfs).sort((a,b)=>a-b);
  if(tailLevels[2]-tailLevels[0]>toleranceDb)return {...result,state:'no-stable-reference'};
  const tailFrequencies=tail.map(block=>block.residualHz).sort((a,b)=>a-b);
  const tailFrequencySpanHz=tailFrequencies[2]-tailFrequencies[0];
  if(tailFrequencySpanHz>toleranceHz)return {...result,tailFrequencySpanHz,state:'no-stable-reference',reason:'frequency-drift'};
  const tailDbfs=tailLevels[1],tailOffsetFromReferenceHz=tailFrequencies[1];
  let firstStable=blocks.length-3;
  while(firstStable>0){
    const before=blocks[firstStable-1];
    if(!before.usable||Math.abs(before.dbfs-tailDbfs)>toleranceDb||
      Math.abs(before.residualHz-tailOffsetFromReferenceHz)>toleranceHz)break;
    firstStable--;
  }
  const stablePairs=firstStable*blockPairs;
  return {...result,tailDbfs,tailOffsetFromReferenceHz,tailFrequencySpanHz,stableFromMs:1000*stablePairs/rate,
    state:settlingPairs<stablePairs?'discard-short':'discard-covers-reference'};
}

export function measurePanorama({iq, rate, frequency, receivedPairs=iq.length/2, settlingPairs=0, originalIq},
  {startHz, endHz, marginDb, retuneReferenceHz}) {
  const pairs = iq.length / 2;
  const size = Math.min(maxFft, 2 ** Math.floor(Math.log2(Math.min(pairs, Math.max(256, rate / 2000)))));
  if(!Number.isInteger(pairs)||pairs<256||!Number.isFinite(rate)||rate<=0)
    throw Error('A parada retornou I/Q insuficiente ou incompleto.');
  const centerHz = Math.round(frequency * 1e6);
  const binHz = rate / size;
  const first = Math.max(Math.ceil(size * .08),Math.ceil(size/2+(startHz-centerHz)/binHz));
  const limit = Math.min(Math.floor(size * .92),Math.floor(size/2+(endHz-centerHz)/binHz)+1);
  const possible = Math.floor(pairs / size);
  const windows = Math.min(128,possible);
  let strongest = null, detected = 0, floorSum = 0;
  for(let i=0;i<windows;i++){
    const block=windows===1?0:Math.round(i*(possible-1)/(windows-1));
    const spectrum=fftSpectrum(iq,size,block*size);
    const background=spectrum.slice(Math.ceil(size*.08),Math.floor(size*.92)).sort((a,b)=>a-b);
    const floor=background[Math.floor(background.length/2)];
    floorSum+=floor;
    let max=null;
    for(let bin=first;bin<limit;bin++){
      if(Math.abs(bin-size/2)<2||spectrum[bin]<=-119)continue;
      if(!max||spectrum[bin]>max.dbfs)max={hz:Math.round(centerHz+(bin-size/2)*binHz),dbfs:spectrum[bin]};
    }
    if(!max||max.dbfs-floor<marginDb)continue;
    detected++;
    const candidate={...max,noiseDbfs:floor,marginDb:max.dbfs-floor,atMs:1000*(settlingPairs+block*size)/rate};
    if(!strongest||candidate.marginDb>strongest.marginDb)strongest=candidate;
  }
  const retune=originalIq&&retuneReferenceHz!=null?
    observeRetuneReference(originalIq,rate,centerHz,retuneReferenceHz,settlingPairs):null;
  return {centerHz, rate, binHz, windows, detected, occupancy:detected/windows,
    receivedPairs,settlingPairs,analyzedPairs:pairs,settlingMs:1000*settlingPairs/rate,
    ...(retune?{retune}:{}),
    measuredMs:1000*pairs/rate, evaluatedMs:1000*windows*size/rate, noiseDbfs:floorSum/windows,
    coverage:limit>first?{lowHz:Math.round(centerHz+(first-size/2)*binHz),highHz:Math.round(centerHz+(limit-1-size/2)*binHz)}:null,
    strongest};
}
