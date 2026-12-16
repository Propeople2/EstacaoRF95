import {decodeRs41,rs41AirHeader,rs41AirLength} from './rs41.js';

export const rs41AudioRate=48000;
const symbolSamples=10;
const sync=rs41AirHeader.reduce(([high,low],byte)=>{
  for(let bit=0;bit<8;bit++){
    high=(high<<1)|(low>>>31);
    low=(low<<1)|(byte>>>bit&1);
  }
  return [high,low];
},[0,0]);

function countBits(bits){
  bits-=(bits>>>1)&0x55555555;
  bits=(bits&0x33333333)+((bits>>>2)&0x33333333);
  return ((((bits+(bits>>>4))&0x0f0f0f0f)*0x01010101)>>>24);
}

function level(samples,index){
  return ((samples[index-1]??samples[index])+samples[index]+(samples[index+1]??samples[index]))/3;
}

function sampleCandidate(samples,hit,threshold,fecEnabled){
  const packet=new Uint8Array(518);
  packet.set(rs41AirHeader);
  let sample=hit.sample+64*symbolSamples,period=symbolSamples;
  let previous=level(samples,Math.round(sample-period))>threshold;
  let length=packet.length;
  for(let index=64;index<length*8;index++){
    const center=Math.round(sample);
    if(center>=samples.length-1)return {truncated:true};
    const high=level(samples,center)>threshold;
    if(previous!==high){
      const edge=sample-period/2;
      for(let i=Math.round(edge)-3;i<=Math.round(edge)+2;i++){
        const start=level(samples,i)-threshold,end=level(samples,i+1)-threshold;
        if((start>0)===previous&&(end>0)===high){
          const error=i-start/(end-start)-edge;
          sample+=.4*error;
          period=Math.max(9.97,Math.min(10.03,period+.007*error));
          break;
        }
      }
    }
    packet[index>>3]|=Number(high!==hit.inverted)<<(index&7);
    if(index===56*8+7){
      length=rs41AirLength(packet[56],fecEnabled);
      if(!length)return null;
    }
    previous=high;
    sample+=period;
  }
  return {packet:packet.subarray(0,length),period};
}

export function inspectRs41Audio(samples,fecEnabled=false){
  if(samples.length<320*8*symbolSamples)throw new Error('Selecione ao menos 534 ms de áudio de discriminador RS41.');
  const frames=[],telemetry=[];
  const stride=rs41AudioRate,lookahead=1200;
  let badBlocks=0,rejected=0,truncated=0,protectedBlocks=0,candidates=0,correctedBytes=0,unverifiedFec=0;
  for(let start=0;start<samples.length;start+=stride){
    const end=Math.min(samples.length,start+stride+lookahead),values=[];
    for(let index=start;index<end;index+=29)values.push(samples[index]);
    values.sort((a,b)=>a-b);
    const low=values[Math.floor(values.length*.1)],high=values[Math.floor(values.length*.9)];
    if(!(high-low>.001))continue;
    const threshold=(high+low)/2,hits=[];
    for(let phase=0;phase<symbolSamples;phase++){
      let a=0,b=0;
      for(let i=start+phase;i<end;i+=symbolSamples){
        a=a<<1|b>>>31;
        b=b<<1|Number(level(samples,i)>threshold);
        if(i<start+phase+63*symbolSamples)continue;
        const errors=countBits(a^sync[0])+countBits(b^sync[1]);
        if(errors>4&&errors<60)continue;
        const sample=i-63*symbolSamples;
        if(sample>=start+stride||frames.some(frame=>Math.abs(frame.sample-sample)<symbolSamples))continue;
        let eye=0;
        for(let j=0;j<64;j++)eye+=Math.abs(level(samples,sample+j*symbolSamples)-threshold);
        hits.push({sample,syncErrors:Math.min(errors,64-errors),inverted:errors>=60,eye:eye/(64*(high-low))});
      }
    }
    hits.sort((a,b)=>a.syncErrors-b.syncErrors||b.eye-a.eye);
    const failures=[];
    for(const hit of hits){
      if(frames.some(frame=>Math.abs(frame.sample-hit.sample)<symbolSamples))continue;
      const capture=sampleCandidate(samples,hit,threshold,fecEnabled);
      if(capture?.truncated){failures.push({...hit,truncated:true});continue;}
      const decoded=capture&&decodeRs41(capture.packet,fecEnabled);
      if(!decoded?.frames.length){failures.push({...hit,badBlocks:decoded?.badBlocks??0});continue;}
      const frame=decoded.frames[0],{sample,inverted,syncErrors,eye}=hit;
      frames.push({...frame,offset:null,sample,audioSeconds:sample/rs41AudioRate,
        inverted,syncErrors,eye,symbolRate:rs41AudioRate/capture.period});
      telemetry.push(...decoded.telemetry);
      badBlocks+=decoded.badBlocks;
      protectedBlocks+=decoded.protectedBlocks;
      correctedBytes+=decoded.correctedBytes;
      unverifiedFec+=decoded.unverifiedFec;
    }
    const failedSamples=[];
    for(const failure of failures){
      if(frames.some(frame=>Math.abs(frame.sample-failure.sample)<symbolSamples)||
        failedSamples.some(sample=>Math.abs(sample-failure.sample)<symbolSamples))continue;
      failedSamples.push(failure.sample);
      if(failure.truncated)truncated++;
      else rejected++;
      badBlocks+=failure.badBlocks??0;
    }
    candidates+=failedSamples.length;
  }
  frames.sort((a,b)=>a.sample-b.sample);
  return {frames,telemetry,badBlocks,rejected,truncated,protectedBlocks,correctedBytes,unverifiedFec,fecEnabled,partial:false,
    candidates:candidates+frames.length,format:'wav',duration:samples.length/rs41AudioRate};
}
