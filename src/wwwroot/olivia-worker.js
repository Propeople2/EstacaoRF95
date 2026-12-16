import {decodeOlivia,decodeOliviaWave} from './olivia.js';
import {demodulate,wav} from './signal.js';

self.onmessage=({data:{buffer,options,pcm,iq}})=>{
  try{
    const audio=iq?wav(demodulate({iq:new Int8Array(buffer),rate:iq.rate},iq.sideband,
      {offsetHz:iq.offsetHz,bandwidth:7900,channelWidth:10000})):buffer;
    const result=pcm?decodeOlivia(new Float32Array(audio),options):decodeOliviaWave(audio,options);
    self.postMessage({result});
  }catch(error){self.postMessage({error:error.message});}
};
