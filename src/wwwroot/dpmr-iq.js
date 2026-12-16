import {fmDiscriminatorAudio} from './fm-baseband.js';
import {readDpmr,readDpmrBoundary} from './dpmr.js';

const baud=2400,audioRate=24000,stride=audioRate/baud;
const levels=[-1,-3,1,3];
const profiles=[
  ['header',[0x57,0xff,0x5f,0x75,0xd5,0x77],156],
  ['end',[0x7d,0xdf,0xf5],48],
  ['traffic',[0x5f,0xf7,0x7d],384]
].map(([kind,sequence,length])=>{
  const sync=sequence.flatMap(byte=>[6,4,2,0].map(shift=>levels[(byte>>shift)&3]));
  const mean=sync.reduce((sum,value)=>sum+value,0)/sync.length;
  const centered=sync.map(value=>value-mean);
  return {kind,centered,mean,length,variance:centered.reduce((sum,value)=>sum+value*value,0)};
});

function candidate(audio,at,profile){
  const {kind,centered,mean,length,variance}=profile;
  if(at+(centered.length-1)*stride>=audio.length)return null;
  let sum=0,cross=0,square=0;
  for(let n=0;n<centered.length;n++){
    const value=audio[at+n*stride];
    sum+=value;cross+=value*centered[n];square+=value*value;
  }
  const gain=cross/variance,dc=sum/centered.length-mean*gain;
  if(Math.abs(gain)<.008||square-sum*sum/centered.length-gain*cross>.18*centered.length*gain*gain)return null;
  if(at+(length-1)*stride>=audio.length)return {truncated:true};
  let best=null;
  for(let phase=0;phase<stride&&at+phase+(length-1)*stride<audio.length;phase++){
    const bytes=new Uint8Array(length/4);
    let error=0;
    for(let n=0;n<length;n++){
      const x=(audio[at+phase+n*stride]-dc)/gain;
      const dibit=x< -2?1:x<0?0:x<2?2:3;
      bytes[n>>2]|=dibit<<(6-2*(n%4));
      error+=(x-levels[dibit])**2;
    }
    const result=kind==='traffic'?readDpmr(bytes):readDpmrBoundary(bytes,kind);
    const confidence=kind==='traffic'?result.rows.length:result?.copies??0;
    if(confidence&&(!best||confidence>best.confidence||confidence===best.confidence&&error<best.error))
      best={result,confidence,error,phase,inverted:gain<0};
  }
  return best;
}

export function readDpmrIq(input){
  const {rate,offsetHz}=input;
  if(!Number.isFinite(offsetHz)||rate<32000||Math.abs(offsetHz)+7000>rate*.45)
    throw Error('Confira a taxa e a margem de 7 kHz do canal dPMR.');
  const {audio,delaySeconds}=fmDiscriminatorAudio(input,offsetHz,audioRate);
  const rows=[],boundaries=[],rejected={sync:0,crc:0,hamming:0};
  let frames=0,truncated=0;
  for(let at=0;at+11*stride<audio.length;at++){
    for(const profile of profiles){
      const best=candidate(audio,at,profile);
      if(!best)continue;
      if(best.truncated){truncated++;continue;}
      const start=Math.max(0,(at+best.phase-(stride-1)/2)/audioRate+delaySeconds);
      if(profile.kind==='traffic'){
        for(const {frameOffset,offset,...row} of best.result.rows){
          const seconds=start+offset*4/baud;
          rows.push({...row,inverted:best.inverted,frameSampleOffset:Math.round(start*rate),seconds,sampleOffset:Math.round(seconds*rate)});
        }
        frames++;
        rejected.crc+=best.result.rejected.crc;rejected.hamming+=best.result.rejected.hamming;
      }else{
        boundaries.push({...best.result,inverted:best.inverted,seconds:start,sampleOffset:Math.round(start*rate)});
      }
      at+=best.phase+(profile.length-1)*stride;
      break;
    }
  }
  return {baud,frames,rows,boundaries,rejected,truncated};
}
