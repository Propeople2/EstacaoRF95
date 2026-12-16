import {readAudioPcm} from './sstv.js';
import {decodeSelcal} from './selcal.js';
import {demodulate,wav} from './signal.js';

self.onmessage=({data})=>{
  try{
    const {selection}=data;
    let wave=data.buffer;
    if(selection){
      const iq=new Int8Array(data.buffer);
      const audio=demodulate({iq,rate:selection.rate},selection.mode,
        {offsetHz:selection.offsetHz,bandwidth:6000,channelWidth:12000});
      audio.audio=audio.audio.subarray(0,audio.sampleRate*120);
      wave=wav(audio);
    }
    const pcm=readAudioPcm(wave,120,8000);
    self.postMessage({result:decodeSelcal(pcm,data.extended)});
  }catch(error){self.postMessage({error:error.message});}
};
