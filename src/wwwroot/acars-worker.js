import {decodeAcarsWave} from './acars.js';
import {demodulate,wav} from './signal.js';

self.onmessage=({data})=>{
  try{
    const {buffer,iq}=data;
    const audio=iq?wav(demodulate({iq:new Int8Array(buffer),rate:iq.rate},'AM',
      {offsetHz:iq.offsetHz,bandwidth:14000,channelWidth:18000})):buffer;
    self.postMessage({result:decodeAcarsWave(audio)});
  }
  catch(error){self.postMessage({error:error.message});}
};
