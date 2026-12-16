import {decodeP25Nid,maximumP25Frames,p25Sync} from './p25-nid.js';
import {readP25Tsdu,summarizeP25Tsdu} from './p25-tsdu.js';
import {readP25Hdu} from './p25-hdu.js';
import {readClearLdu} from './p25-voice.js';

export const p25AudioRate=24000;
const symbolSize=5, syncSize=p25Sync.length*symbolSize;
const headerSize=(p25Sync.length+1+32)*symbolSize;
const syncLevels=Array.from(p25Sync,value=>value===1?1:-1);
const positiveCount=syncLevels.filter(value=>value===1).length;
const negativeCount=syncLevels.length-positiveCount;
const syncTransitions=syncLevels.flatMap((value,index)=>
  index>0&&value!==syncLevels[index-1]?[{before:(index-1)*symbolSize,after:index*symbolSize,direction:value}]:[]);

function fitSync(samples,start){
  let up=0,down=0;
  for(let index=0;index<syncLevels.length;index++){
    const sample=samples[start+index*symbolSize];
    if(syncLevels[index]===1)up+=sample;
    else down+=sample;
  }
  up/=positiveCount;
  down/=negativeCount;
  const dc=(up+down)/2,outer=(up-down)/2;
  if(Math.abs(outer)<.00015)return null;
  let squared=0,errors=0;
  for(let index=0;index<syncLevels.length;index++){
    const sample=(samples[start+index*symbolSize]-dc)/outer,level=syncLevels[index];
    squared+=(sample-level)**2;
    if(sample*level<0)errors++;
  }
  const fitError=Math.sqrt(squared/syncLevels.length);
  return errors<=1&&fitError<.32?{dc,outer,fitError,errors}:null;
}

export function inspectP25Audio(audio){
  const samples=new Float32Array(audio.length);
  for(let index=1;index<audio.length-1;index++){
    samples[index]=(audio[index-1]+2*audio[index]+audio[index+1])/4;
  }
  const frames=[],units=[];
  let checked=0,rejected=0,truncated=0,lastCandidate=-symbolSize,best=null,complete=false;
  const finishCandidate=()=>{
    checked++;
    if(best){
      frames.push(best.frame);
      if([0,5,7,10].includes(best.frame.duid))units.push(best);
    }
    else if(complete)rejected++;
    else truncated++;
    best=null;
    complete=false;
  };
  for(let start=1;start+syncSize-symbolSize<samples.length;start++){
    let positive=0,negative=0;
    for(const {before,after,direction} of syncTransitions){
      const delta=(samples[start+after]-samples[start+before])*direction;
      if(delta>0)positive++;
      if(delta<0)negative++;
    }
    if(Math.max(positive,negative)<syncTransitions.length-2)continue;
    const fit=fitSync(samples,start);
    if(!fit)continue;
    if(start-lastCandidate>=symbolSize&&lastCandidate>=0){
      finishCandidate();
      if(frames.length>=maximumP25Frames)break;
    }
    lastCandidate=start;
    if(start+headerSize-symbolSize>=samples.length-1)continue;
    complete=true;
    let code=0n,status=null;
    for(let index=24;index<57;index++){
      const level=(samples[start+index*symbolSize]-fit.dc)/fit.outer;
      const dibit=(level<0?2:0)|(Math.abs(level)>=2/3?1:0);
      if(index===35){status=dibit;continue;}
      code=(code<<2n)|BigInt(dibit);
    }
    const header=decodeP25Nid(code);
    if(!header.valid)continue;
    const score=fit.fitError+fit.errors+header.corrections;
    if(!best||score<best.score){
      const sample=Math.max(0,start-Math.floor(symbolSize/2));
      best={score,start,fit,frame:{...header,audioSample:sample,seconds:sample/p25AudioRate,inverted:fit.outer<0,
        status,syncErrors:fit.errors,fitError:fit.fitError}};
    }
  }
  if(lastCandidate>=0&&frames.length<maximumP25Frames)finishCandidate();
  const control=units.flatMap(({start,fit,frame})=>{
    const next=frames[frames.indexOf(frame)+1];
    const limit=next?Math.min(samples.length-1,next.audioSample):samples.length-1;
    const dibit=symbol=>{
      const index=start+symbol*symbolSize;
      if(index>=limit)return null;
      const level=(samples[index]-fit.dc)/fit.outer;
      return (level<0?2:0)|(Math.abs(level)>=2/3?1:0);
    };
    if(frame.duid===0){frame.hdu=readP25Hdu(dibit);return [];}
    if(frame.duid===5||frame.duid===10){
      const prev=frames[frames.indexOf(frame)-1];
      if(prev)frame.voice=readClearLdu(dibit,frame,prev,(frame.audioSample-prev.audioSample)/symbolSize,.5);
      return [];
    }
    const payload=readP25Tsdu(dibit);
    return [{payload,frame,origin:symbol=>{
      const audioSample=frame.audioSample+symbol*symbolSize;
      return {audioSample,seconds:audioSample/p25AudioRate};
    }}];
  });
  return {seconds:audio.length/p25AudioRate,checked,rejected,truncated,frames,limited:frames.length>=maximumP25Frames,
    ...(control.length?{control:summarizeP25Tsdu(control)}:{})};
}
