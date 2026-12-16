import {decodeSelcal} from './selcal.js';

const audioRate=8000;
export function readSelcalChannel(previous,{first,end,segment,frequencyHz,rate,mode,iq}){
  if(rate<16000)throw Error('SELCAL requer um canal AM centrado de pelo menos 16 kS/s.');
  const contiguous=previous?.end===first&&previous.segment===segment&&previous.frequencyHz===frequencyHz&&previous.rate===rate;
  const state=contiguous?previous:{rate,frequencyHz,segment,origin:first,phase:0,sum:0,count:0,total:0,
    tail:new Float32Array(),last:-Infinity};
  const missingBefore=previous?Math.max(0,first-previous.end):0;
  const values=new Float32Array(state.tail.length+Math.floor((state.phase+iq.length/2*audioRate)/rate));
  values.set(state.tail);
  let at=state.tail.length;
  for(let i=0;i<iq.length;i+=2){
    state.sum+=Math.hypot(iq[i],iq[i+1])/128;state.count++;state.phase+=audioRate;
    if(state.phase>=rate){
      values[at++]=state.sum/state.count;
      state.sum=state.count=0;state.phase-=rate;
    }
  }
  const base=state.total-state.tail.length,frames=[];
  if(values.length>=audioRate*1.55){
    // The detector expects zero-centred audio. The AM envelope carries a DC carrier.
    const samples=values.slice();
    const mean=samples.reduce((a,b)=>a+b,0)/samples.length;
    for(let i=0;i<samples.length;i++)samples[i]-=mean;
    for(const call of decodeSelcal({samples,rate:audioRate}).calls){
      if(call.start<.10||call.end>samples.length/audioRate-.10)continue;
      const absolute=seconds=>state.origin+Math.round((base/audioRate+seconds)*rate);
      const firstSample=absolute(call.start),endSampleExclusive=absolute(call.end);
      if(firstSample<state.last+rate*.05)continue;
      state.last=firstSample;
      frames.push({code:call.code,extended:call.extended,gap:call.gap,firstSample,endSampleExclusive,label:'SELCAL '+call.code});
    }
  }
  state.total+=at-state.tail.length;state.tail=values.slice(-4*audioRate);state.end=end;
  return {state,result:{mode,first,end,segment,missingBefore,accepted:frames.length,frames,text:frames.map(f=>f.label).join(' · ')}};
}
