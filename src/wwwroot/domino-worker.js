import {readThor} from './thor.js';
import {readDomino} from './dominoex.js';
import {demodulate,wav} from './signal.js';
self.onmessage=({data:{buffer,options,channel}})=>{
  try{
    const audio=channel?wav(demodulate({iq:new Int8Array(buffer),rate:channel.rate},channel.sideband,
      {offsetHz:channel.offsetHz,channelWidth:10000,bandwidth:7900})):buffer;
    self.postMessage({result:(options.family==='THOR'?readThor:readDomino)(audio,options)});
  }catch(error){self.postMessage({error:error.message});}
};
