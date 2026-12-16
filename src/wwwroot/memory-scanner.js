import {fftSpectrum} from './signal.js';

export function scanOrder(banks,limits){
  return banks.map((entry,index)=>entry&&{...entry,index})
    .filter(entry=>entry&&!entry.locked&&entry.frequency>=limits[0]&&entry.frequency<=limits[1])
    .sort((a,b)=>Number(Boolean(b.priority))-Number(Boolean(a.priority))||a.index-b.index);
}

export function scanCenter(frequency,limits,width){
  const offset=(width/2+25000)/1e6;
  const shifted=frequency+offset<=limits[1]?frequency+offset:frequency-offset;
  return Math.round(shifted*1e6)/1e6;
}

export function channelPeak(capture,tuned,width){
  const {iq,rate,frequency}=capture;
  const available=iq.length/2;
  if(available<1024)return null;
  const desired=Math.min(65_536,Math.max(1024,2**Math.ceil(Math.log2(4*rate/width))));
  const size=Math.min(desired,2**Math.floor(Math.log2(available)));
  const step=rate/size;
  const center=(tuned-frequency)*1e6;
  const first=Math.max(0,Math.ceil(size/2+(center-width/2)/step));
  const last=Math.min(size-1,Math.floor(size/2+(center+width/2)/step));
  if(first>last)return null;
  // Measure a steady part of the short capture, away from its start.
  const levels=fftSpectrum(iq,size,Math.floor((available-size)/2));
  let peak=first;
  for(let index=first+1;index<=last;index++)if(levels[index]>levels[peak])peak=index;
  return {level:levels[peak],frequency:frequency+(peak-size/2)*step/1e6,binHz:step};
}

export function nearbySignal(frames,capture,tuned,width,direction,limits){
  const spacing=Math.max(3*capture.rate/(frames[0]?.length||1),width*.68);
  return signalPeaks70(frames,capture,width,limits).filter(({hz})=>(hz-tuned)*direction>=spacing)
    .sort((a,b)=>(a.hz-b.hz)*direction)[0]??null;
}
export function signalPeaks70(frames,{frequency,rate},width,limits){
  const size=frames[0]?.length;
  if(frames.length<3||!size)return [];
  const binHz=rate/size,dc=size/2;
  const toHz=index=>Math.round(frequency*1e6+(index-dc)*binHz);
  const radius=Math.min(24,Math.floor(width/3/binHz));
  // Average power over the central portion of a broad channel after rejecting transient bins.
  const power=Array.from({length:size},(_,index)=>{
    if(Math.abs(index-dc)<=2)return 0;
    const levels=frames.map(frame=>frame[index]).sort((a,b)=>a-b);
    return 10**(levels[Math.floor(levels.length/2)]/10);
  });
  const prefix=new Float64Array(size+1);
  power.forEach((value,index)=>{prefix[index+1]=prefix[index]+value;});
  const levels=power.map((_,index)=>{
    const first=Math.max(index-radius,0),last=Math.min(index+radius+1,size);
    return 10*Math.log10(Math.max(1e-12,(prefix[last]-prefix[first])/(last-first)));
  });
  const floor=levels.slice(Math.ceil(size*.05),Math.floor(size*.95)).sort((a,b)=>a-b);
  const threshold=Math.max(-94,floor[Math.floor(floor.length/2)]+14);
  const candidates=[];
  for(let index=1;index<size-1;index++){
    const level=levels[index];
    if(Math.abs(index-dc)<=2||level<threshold||
      level<=levels[index-1]||level<levels[index+1])continue;
    const first=Math.max(index-radius,0),last=Math.min(index+radius+1,size);
    let weighted=0;
    for(let cursor=first;cursor<last;cursor++)weighted+=cursor*power[cursor];
    const hz=toHz(weighted/(prefix[last]-prefix[first]));
    if(hz>=limits[0]&&hz<=limits[1])candidates.push({hz,level});
  }
  const separated=[],spacing=Math.max(binHz*3,width*.68);
  candidates.sort((a,b)=>b.level-a.level);
  for(const peak of candidates){
    if(separated.every(other=>Math.abs(peak.hz-other.hz)>=spacing))separated.push(peak);
  }
  return separated;
}
