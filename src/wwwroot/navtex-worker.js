import {readSstvWave} from './sstv.js';
import {decodeNavtex} from './navtex.js';
import {demodulate,wav} from './signal.js';

self.addEventListener('message',({data})=>{
  try{
    const c=data.channel;
    const file=c?wav(demodulate({iq:new Int8Array(data.buffer),rate:c.rate},c.sideband,
      {offsetHz:c.offsetHz,bandwidth:9500,channelWidth:12000})):data.buffer;
    self.postMessage({result:decodeNavtex(readSstvWave(file,600),12000,data.center)});
  }catch(error){
    self.postMessage({error:error.message});
  }
});
