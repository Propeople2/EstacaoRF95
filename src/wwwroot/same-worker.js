import {openAudioPcm,audioPcmRange} from './sstv.js';
import {demodulate,wav} from './signal.js';

self.onmessage=({data:{buffer,start,duration,right,iq}})=>{
  try{
    const wave=iq?wav(demodulate({iq:new Int8Array(buffer),rate:iq.rate},'FM',
      {offsetHz:iq.offsetHz,bandwidth:5000,channelWidth:18000})):buffer;
    const pcm=openAudioPcm(wave,Infinity,2,{allowUnsigned8:true});
    if(right&&pcm.channels<2)throw new Error('Este WAV possui apenas o canal esquerdo.');
    const first=iq?0:Math.round(start*pcm.rate),last=Math.min(pcm.frames,first+Math.round(duration*pcm.rate),first+8_000_000);
    if(last-first<pcm.rate*.25)throw new Error('Selecione pelo menos 250 ms dentro do WAV.');
    const selected={rate:pcm.rate,sample:index=>pcm.sample(index,right?1:0)};
    const {samples}=audioPcmRange(selected,pcm.rate,first,last);
    const audio=wav({audio:samples,sampleRate:pcm.rate}).slice(44);
    self.postMessage({audio,rate:pcm.rate,first,frames:samples.length},[audio]);
  }catch(error){self.postMessage({error:error.message});}
};
