import {demodulate,wav} from './signal.js';

self.onmessage=({data:{iq,rate,sideband,offsetHz}})=>{
  try{
    const audio=wav(demodulate({iq,rate},sideband,{offsetHz,channelWidth:10000,bandwidth:7900}));
    self.postMessage({audio},[audio]);
  }catch(error){self.postMessage({error:error.message});}
};
