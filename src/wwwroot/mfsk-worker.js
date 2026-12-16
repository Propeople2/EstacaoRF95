import {decodeMfskWave} from './mfsk16.js';
import {demodulate,wav} from './signal.js';

self.onmessage=({data:{buffer,options,iq}})=>{
  try{
    const input=iq?wav(demodulate({iq:new Int8Array(buffer),rate:iq.rate},iq.mode,
      {offsetHz:iq.offsetHz,bandwidth:7900,channelWidth:10000})):buffer;
    self.postMessage({result:decodeMfskWave(input,options)});
  }
  catch(error){self.postMessage({error:error.message});}
};
