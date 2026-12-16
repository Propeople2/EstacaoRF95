import {openAudioPcm,audioPcmRange} from './sstv.js';
import {demodulate,wav} from './signal.js';

let source=null;

self.onmessage=({data:{buffer,start,seconds,iq,index=0,count=1}})=>{
  try{
    if(buffer){
      const wave=iq?wav(demodulate({iq:new Int8Array(buffer),rate:iq.rate},iq.sideband,
        {offsetHz:iq.offsetHz,bandwidth:10500,channelWidth:11000})):buffer;
      const pcm=openAudioPcm(wave,Infinity,2,{allowUnsigned8:true});
      const first=iq?0:Math.round(start*pcm.rate);
      const length=seconds*pcm.rate;
      if(first+count*length>pcm.frames)throw new Error(count===1
        ?'O arquivo precisa conter uma janela JS8 completa a partir do início escolhido.'
        :'O WAV precisa conter todas as '+count+' janelas JS8 completas a partir do início escolhido.');
      source={pcm,first,length,count};
    }
    if(!source||index<0||index>=source.count)throw new Error('A janela JS8 solicitada está fora do lote.');
    const {pcm,length}=source;
    const first=source.first+length*index,last=first+length;
    const {samples}=audioPcmRange(pcm,12000,first,last);
    const audio=wav({audio:samples,sampleRate:12000}).slice(44);
    self.postMessage({audio,first,index,rate:pcm.rate},[audio]);
  }catch(error){self.postMessage({error:error.message});}
};
