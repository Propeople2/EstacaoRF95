import {demodulate,receiverChannelFilter,wav} from './signal.js';
import {audioPcmRange} from './sstv.js';

export const weakSlotSeconds={FT4:7.5,FT8:15,'JS8 A':15,'JS8 B':10,'JS8 C':6,'JS8 E':30};
export function weakUsbWave(iq,rate,offsetHz,{bandwidth=8000,channelWidth=9000}={}){
  const options={offsetHz,bandwidth,channelWidth};
  const {audio}=demodulate({iq,rate},'USB',options);
  const {stride,intermediateRate}=receiverChannelFilter(rate,'USB',options);
  const audioRate=intermediateRate/Math.max(1,Math.floor(intermediateRate/48000));
  const source={rate:audioRate,sample:index=>audio[index]??0};
  const frames=Math.floor(iq.length/2*12000/rate);
  const {samples}=audioPcmRange(source,12000,0,iq.length/(2*stride),frames);
  return wav({audio:samples,sampleRate:12000});
}

export async function readWeakChannel(previous,data){
  const {first,end,rate,frequencyHz,segment,mode,iq,originFirst,originUtc,token}=data;
  const seconds=weakSlotSeconds[mode],period=seconds*rate,epoch=Date.parse(originUtc);
  const contiguous=previous?.end===first&&previous.segment===segment&&previous.mode===mode&&previous.rate===rate&&previous.frequencyHz===frequencyHz;
  let state=previous;
  if(!contiguous){
    // Work in relative sample indices to keep sub-second slot boundaries exact.
    const anchor=originFirst-Math.floor((epoch%(1000*seconds))*rate/1000);
    const next=anchor+Math.ceil((first-anchor)/period)*period;
    state={mode,rate,segment,frequencyHz,next,parts:[]};
  }
  const frames=[],windows=[];
  for(let pos=Math.max(first,state.next);pos<end;){
    const stop=Math.min(end,state.next+period);
    state.parts.push(iq.subarray((pos-first)*2,(stop-first)*2));
    pos=stop;
    if(stop!==state.next+period)break;
    const joined=new Int8Array(2*period);
    let i=0;for(const part of state.parts){joined.set(part,i);i+=part.length;}
    const js8=mode.startsWith('JS8 '),audio=weakUsbWave(joined,rate,0);
    const route=js8?'js8/'+mode.slice(4)+'?low=100&high=4800':'weak/'+mode;
    const response=await fetch('/api/decode/'+route,{method:'POST',headers:{'X-RF95-Token':token},body:js8?audio.slice(44):audio});
    if(!response.ok)throw Error(mode+' · '+((await response.json()).error??response.status));
    const decoded=await response.json(),rows=js8?decoded.frames:decoded;
    const window={firstSample:state.next,endSampleExclusive:stop,utc:new Date(epoch+(state.next-originFirst)*1000/rate).toISOString(),messages:rows.length};
    windows.push(window);frames.push(...rows.map(r=>({...r,...window})));
    state.next=stop;state.parts=[];
  }
  const missingBefore=previous?Math.max(0,first-previous.end):0;
  state.end=end;
  return {state,result:{first,end,mode,segment,frames,windows,missingBefore,accepted:frames.length,
    text:frames.map(f=>f.text).join(' · ')||(windows.length?'Janela sem mensagem':'Aguardando janela UTC completa')}};
}
