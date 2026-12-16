import {openAudioPcm,audioPcmRange} from './sstv.js';
import {demodulate,wav} from './signal.js';

self.onmessage=({data:{buffer,start,duration,iq}})=>{
  try{
    const wave=iq?wav(demodulate({iq:new Int8Array(buffer),rate:iq.rate},iq.sideband,
      {offsetHz:iq.offsetHz,bandwidth:9500,channelWidth:10000})):buffer;
    const pcm=openAudioPcm(wave,Infinity,2,{allowUnsigned8:true});
    const first=iq?0:Math.round(start*pcm.rate),last=Math.min(pcm.frames,first+Math.round(duration*pcm.rate));
    if(last-first<pcm.rate)throw new Error('Selecione ao menos um segundo dentro da gravação FreeDV.');
    const {samples}=audioPcmRange(pcm,8000,first,last);
    const audio=wav({audio:samples,sampleRate:8000}).slice(44);
    self.postMessage({audio,first,rate:pcm.rate},[audio]);
  }catch(error){self.postMessage({error:error.message});}
};
