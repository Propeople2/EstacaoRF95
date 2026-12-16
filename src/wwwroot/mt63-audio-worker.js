import {openAudioPcm,audioPcmRange} from './sstv.js';
import {demodulate,wav} from './signal.js';
self.onmessage=({data:{buffer,selection}})=>{
  try{
    const audio=selection?wav(demodulate({iq:new Int8Array(buffer),rate:selection.rate},selection.sideband,
      {offsetHz:selection.offsetHz,channelWidth:10000,bandwidth:7000})):buffer;
    const pcm=openAudioPcm(audio,180,2,{allowUnsigned8:true});
    const {samples}=audioPcmRange(pcm,8000,0,pcm.frames);
    const raw=new Int16Array(samples.length);
    for(let i=0;i<raw.length;i++)raw[i]=Math.round(Math.min(1,Math.max(-1,samples[i]))*32767);
    self.postMessage({raw},[raw.buffer]);
  }catch(error){self.postMessage({error:error.message});}
};
