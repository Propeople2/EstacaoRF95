import {decodeRs41,parseRs41Hex} from './rs41.js';
import {inspectRs41Audio,rs41AudioRate} from './rs41-audio.js';
import {readAudioPcm} from './sstv.js';
import {fmDiscriminatorAudio} from './fm-baseband.js';
import {addRs41Weather} from './rs41-weather.js';

self.onmessage=({data})=>{
  try{
    const selection=data.selection;
    let result;
    if(selection){
      const {rate,frequency,offsetHz,firstSample,samples}=selection;
      const {audio,delaySeconds}=fmDiscriminatorAudio({iq:new Int8Array(data.buffer),rate,
        center:Math.round(frequency*1e6)-offsetHz},offsetHz,rs41AudioRate);
      result=inspectRs41Audio(audio,data.fec);
      result.frames=result.frames.map(frame=>{
        const seconds=frame.audioSeconds+delaySeconds;
        return {...frame,audioSeconds:seconds,sourceSample:firstSample+Math.round(seconds*rate)};
      });
      Object.assign(result,{format:'iq',selection,duration:samples/rate});
    }else if(data.audio)result=inspectRs41Audio(readAudioPcm(data.buffer,90,rs41AudioRate).samples,data.fec);
    else result=decodeRs41(data.text===null?new Uint8Array(data.buffer):parseRs41Hex(data.text),data.fec);
    self.postMessage({result:addRs41Weather(result)});
  }catch(error){
    self.postMessage({error:error.message});
  }
};
