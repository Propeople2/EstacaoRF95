import {decodeG3ruh,decodeG3ruhIq} from './g3ruh.js';
import {openAudioPcm,readAudioPcm} from './sstv.js';

self.onmessage=({data})=>{
  try{
    const {buffer,iq,settings}=data;
    if(iq){
      self.postMessage({result:decodeG3ruhIq({iq:new Int8Array(buffer),rate:iq.rate},iq.offsetHz,settings)});
      return;
    }
    const format=openAudioPcm(buffer,60);
    if(format.rate<24000)throw new Error('Abra áudio de discriminador gravado a 24 kHz ou mais.');
    const pcm=readAudioPcm(buffer,60,48000);
    self.postMessage({result:decodeG3ruh(pcm.samples,pcm.rate,settings)});
  }catch(error){self.postMessage({error:error.message});}
};
