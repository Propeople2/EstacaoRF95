import {decodeAudio} from './aprs.js';
import {decodeRttyAudio} from './digital.js';

self.addEventListener('message',({data})=>{
  try{
    const {mode,pcm,options}=data;
    const result=mode==='APRS'?decodeAudio(pcm.samples,pcm.rate,options):decodeRttyAudio(pcm,options);
    self.postMessage({result});
  }catch(error){
    self.postMessage({error:error.message});
  }
});
