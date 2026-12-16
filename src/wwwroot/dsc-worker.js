import {inspectDscAudio,inspectDscBits,readDscBitText,readDscPacked} from './dsc.js';
import {readAudioPcm} from './sstv.js';
import {fmDiscriminatorAudio} from './fm-baseband.js';

self.onmessage=({data})=>{
  try {
    const {audio,buffer,text,selection}=data;
    let result;
    if(selection){
      const {rate,center,offsetHz,firstSample}=selection;
      const baseband=fmDiscriminatorAudio({iq:new Int8Array(buffer),rate,center},offsetHz,24000);
      result=inspectDscAudio({samples:baseband.audio,rate:24000},audio);
      result.selection=selection;
      for(const frame of result.frames){
        frame.seconds+=baseband.delaySeconds;
        frame.sourceSample=firstSample+Math.round(frame.seconds*rate);
      }
    }else{
      result=audio?inspectDscAudio(readAudioPcm(buffer,60,24000),audio):
        inspectDscBits(text!=null?readDscBitText(text):readDscPacked(new Uint8Array(buffer)));
    }
    self.postMessage({result});
  }catch(error){self.postMessage({error:error.message});}
};
