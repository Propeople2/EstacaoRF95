export const scopeSpans=[5,10,20,50,100];
export const scopeTriggers=['free','rising','falling'];
export const scopeGains=[1,2,4];
export const scopeChannels=['left','right','mean'];

export function scopeWindow({length,rate,sample},settings){
  const {spanMs,trigger,threshold,gain=1}=settings;
  const width=Math.max(2,Math.round(rate*spanMs/1000));
  if(length<width)return {samples:[],spanMs,triggered:false,phase:'insufficient'};
  const latest=length-width;
  let first=latest;
  let crossing=null;
  if(trigger!=='free'){
    const lead=Math.round(width/4),earliest=Math.max(lead,latest+lead-width);
    for(let index=latest+lead;index>=earliest&&index>=1;index--){
      const a=sample(index-1),b=sample(index);
      const hit=trigger==='rising'?a<threshold&&b>=threshold:a>threshold&&b<=threshold;
      if(hit&&Math.abs(b-a)>.00025){
        first=index-lead;
        crossing=lead/(width-1);
        break;
      }
    }
  }
  const points=Math.min(360,width);
  const samples=Array.from({length:points},(_,index)=>sample(first+Math.round(index*(width-1)/(points-1))));
  return {samples,spanMs,gain,threshold:trigger==='free'?null:threshold,crossing,triggered:crossing!==null,
    phase:trigger==='free'?'free':crossing===null?'waiting':'triggered'};
}

export function scopeInput(audio,endSeconds,{channel,volume}){
  const {sampleRate:rate}=audio;
  const samples=audio.audio,right=audio.right;
  const length=Math.max(0,Math.min(samples.length,Math.floor(endSeconds*rate)));
  const sample=channel==='right'&&right?index=>right[index]*volume:channel==='mean'&&right?
    index=>(samples[index]+right[index])*volume/2:index=>samples[index]*volume;
  return {length,rate,sample};
}

export function scopeLiveInput(blocks,clock,settings){
  const index=blocks.findIndex(block=>clock>=block.start&&clock<block.end);
  if(index<0)return null;
  const current=blocks[index],present=scopeInput(current.audio,clock-current.start,settings);
  const needed=Math.round(present.rate*.22);
  const segments=[present];
  let length=present.length,start=current.start;
  for(let i=index-1;i>=0&&length<needed;i--){
    const previous=blocks[i];
    if(previous.audio.sampleRate!==present.rate||Math.abs(previous.end-start)*present.rate>1.1)break;
    const ready=scopeInput(previous.audio,Infinity,settings);
    if(!ready.length)break;
    segments.unshift(ready);
    length+=ready.length;
    start=previous.start;
  }
  const sample=offset=>{
    for(const segment of segments){
      if(offset<segment.length)return segment.sample(offset);
      offset-=segment.length;
    }
    return 0;
  };
  return {length,rate:present.rate,sample};
}
import {fftSpectrum} from './signal.js';

export function audioFft(source){
  if(!source||source.length<256)return null;
  const size=2**Math.floor(Math.log2(Math.min(2048,source.length)));
  const iq=new Float64Array(size*2);
  for(let i=0;i<size;i++)iq[i*2]=128*source.sample(source.length-size+i);
  const levels=fftSpectrum(iq,size).slice(size/2);
  const correction=20*Math.log10(2*size/(size-1));
  let peak=0;
  for(let i=0;i<levels.length;i++){
    levels[i]=Math.max(-120,levels[i]+(i===0?correction-20*Math.log10(2):correction));
    if(i>0&&(!peak||levels[i]>levels[peak]))peak=i;
  }
  const binHz=source.rate/size;
  return {levels,binHz,peakHz:levels[peak]>-100?peak*binHz:null};
}
