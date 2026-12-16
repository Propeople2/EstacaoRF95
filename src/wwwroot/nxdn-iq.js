import {fmDiscriminatorAudio} from './fm-baseband.js';
import {readNxdnFrames,assembleNxdnSacch} from './nxdn-sacch.js';

export const nxdnAudioRate=24000;
const levels=[-1,-3,1,3];
const sync=Array.from({length:10},(_,i)=>levels[(0xcdf59>>(18-2*i))&3]);
const mean=sync.reduce((a,b)=>a+b,0)/sync.length;
const energy=sync.reduce((a,b)=>a+(b-mean)**2,0);

export function readNxdnIq(input,offsetHz,baud){
  if(![2400,4800].includes(baud)||input.rate<32000||Math.abs(offsetHz)+7000>input.rate*.45)
    throw Error('Confira a taxa de símbolos NXDN e a margem de 7 kHz na captura.');
  const {audio,delaySeconds}=fmDiscriminatorAudio(input,offsetHz,nxdnAudioRate);
  const result=readNxdnAudio(audio,baud);
  const timed=row=>{
    const seconds=row.seconds+delaySeconds;
    return {...row,seconds,sampleOffset:Math.round(seconds*input.rate)};
  };
  return {...result,rows:result.rows.map(timed),facch:result.facch.map(timed),
    messages:result.messages.map(row=>({...timed(row),lastFrameSeconds:row.lastFrameSeconds+delaySeconds,
      lastFrameSampleOffset:Math.round((row.lastFrameSeconds+delaySeconds)*input.rate)}))};
}

export function readNxdnAudio(audio,baud){
  if(![2400,4800].includes(baud))throw Error('Taxa de símbolos NXDN incompatível.');
  const stride=nxdnAudioRate/baud,rows=[],facch=[],rejected={sync:0,lich:0,unsupported:0,crc:0};
  let truncated=0,frames=0;
  for(let at=0;at+9*stride<audio.length;at++){
    let sum=0,square=0,cross=0;
    for(let n=0;n<sync.length;n++){
      const x=audio[at+n*stride];
      sum+=x;square+=x*x;cross+=x*(sync[n]-mean);
    }
    const gain=cross/energy,dc=sum/sync.length-gain*mean;
    if(Math.abs(gain)<.008||square-sum*sum/sync.length-gain*cross>.20*sync.length*gain*gain)continue;
    if(at+191*stride>=audio.length){truncated++;break;}
    let decoded,reason='sync';
    for(let phase=0;phase<stride&&at+phase+191*stride<audio.length;phase++){
      const bytes=new Uint8Array(48);
      for(let n=0;n<192;n++){
        const x=(audio[at+phase+n*stride]-dc)/gain;
        const symbol=x < -2?1:x < 0?0:x < 2?2:3;
        bytes[n>>2]|=symbol<<(6-2*(n%4));
      }
      decoded=readNxdnFrames(bytes);
      if(!decoded.rows.length&&!decoded.facch.length){
        if(decoded.rejected.crc)reason='crc';
        else if(reason!=='crc'&&decoded.rejected.unsupported)reason='unsupported';
        else if(reason==='sync'&&decoded.rejected.lich)reason='lich';
        continue;
      }
      const seconds=Math.max(0,(at+phase-(stride-1)/2)/nxdnAudioRate);
      for(const {offset,...fields} of decoded.rows)rows.push({...fields,seconds,inverted:gain<0});
      for(const {offset,...fields} of decoded.facch)facch.push({...fields,seconds,inverted:gain<0});
      if(decoded.rejected.crc)rejected.crc++;
      at+=phase+191*stride;
      break;
    }
    frames++;
    if(!decoded.rows.length&&!decoded.facch.length){rejected[reason]++;at+=stride-1;}
  }
  return {baud,frames,rows,facch,messages:assembleNxdnSacch(rows,baud),rejected,truncated};
}
