import {decodeMeteomodemAudio,meteomodemAudioRate} from './meteomodem.js';
import {readAudioPcm} from './sstv.js';
import {fmDiscriminatorAudio} from './fm-baseband.js';

self.onmessage=({data:{buffer,selection}})=>{
  try{
    if(!selection){
      const {samples}=readAudioPcm(buffer,90,meteomodemAudioRate);
      self.postMessage({result:{...decodeMeteomodemAudio(samples),format:'wav'}});
      return;
    }
    const {rate,offsetHz,frequencyHz,firstSample}=selection;
    const {audio,delaySeconds}=fmDiscriminatorAudio(
      {iq:new Int8Array(buffer),rate,center:frequencyHz},offsetHz,meteomodemAudioRate);
    const result=decodeMeteomodemAudio(audio);
    for(const frame of result.frames)
      frame.sourceSample=firstSample+Math.round((frame.sample/meteomodemAudioRate+delaySeconds)*rate);
    self.postMessage({result:{...result,format:'iq',selection}});
  }catch(error){self.postMessage({error:error.message});}
};
