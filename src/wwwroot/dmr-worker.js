import {dmrAudioRate,inspectDmrAudio,inspectDmrBinary} from './dmr.js';
import {readAudioPcm} from './sstv.js';
import {fmDiscriminatorAudio} from './fm-baseband.js';

self.onmessage=({data})=>{
  try{
    let result;
    if(data.selection){
      const {rate,frequency,firstSample,samples,offsetHz}=data.selection;
      const iq=new Int8Array(data.buffer);
      const center=Math.round(frequency*1e6)-offsetHz;
      const {audio,delaySeconds}=fmDiscriminatorAudio({iq,rate,center},offsetHz,dmrAudioRate);
      result=inspectDmrAudio(audio,data.invert);
      Object.assign(result,{format:'iq',selection:data.selection,duration:samples/rate,rows:result.rows.map(row=>{
        const offsetSeconds=row.offsetSeconds+delaySeconds;
        return {...row,offsetSeconds,sourceSample:firstSample+Math.round(offsetSeconds*rate)};
      })});
    }else{
      result=data.audio?inspectDmrAudio(readAudioPcm(data.buffer,60,dmrAudioRate).samples,data.invert):
        inspectDmrBinary(new Uint8Array(data.buffer),data.invert);
    }
    self.postMessage({result});
  }catch(error){self.postMessage({error:error.message});}
};
