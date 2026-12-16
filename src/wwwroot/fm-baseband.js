import {createDemodulator} from './signal.js';
import {offlineFmInputLimit,runDsp} from './dsp-studio.js';

export function fmDiscriminatorAudio({iq,rate,center},offsetHz,outputRate){
  const blocks=[{type:'center',value:offsetHz}];
  let channelRate=rate;
  while(channelRate>120000){
    const factor=[16,10,8,5,4,3,2].find(value=>channelRate%value===0&&channelRate/value>=32000);
    if(!factor)break;
    blocks.push({type:'decimate',value:factor});
    channelRate/=factor;
  }
  if(channelRate*.008<=6000)blocks.push({type:'lowpass',value:6000});
  const channel=runDsp({iq,rate,center},{format:'estacao-rf95-dsp',version:1,blocks},offlineFmInputLimit);
  const stride=Math.max(1,Math.floor(channel.rate/48000));
  const intermediateRate=channel.rate/stride;
  const values=new Float32Array(Math.floor(channel.iq.length/2/stride));
  let samples=0;
  const detector=createDemodulator(channel.rate,'FM',{channelWidth:14000,multiplexSink:value=>{
    if(samples<values.length)values[samples++]=value;
  }});
  detector.process(channel.iq);
  const ratio=intermediateRate/outputRate;
  const audio=new Float32Array(Math.floor(samples/ratio));
  for(let frame=0;frame<audio.length;frame++){
    const start=frame*ratio,end=(frame+1)*ratio;
    let value=0;
    for(let i=Math.floor(start);i<end&&i<samples;i++){
      value+=Math.max(0,Math.min(end,i+1)-Math.max(start,i))*values[i];
    }
    audio[frame]=value/ratio;
  }
  return {audio,delaySeconds:channel.offset/rate};
}
