import {readFuncubeIq} from './ao40.js';
import {readFuncubeWave} from './funcube-wave.js';
self.onmessage=async ({data})=>{
  try{
    const result=data.wave?readFuncubeWave(data.wave,data.carrierHz,data.profile):
      readFuncubeIq(data.iq,data.rate,data.offsetHz,false,1200,data.profile);
    if(data.wave){
      const hash=await crypto.subtle.digest('SHA-256',data.wave);
      result.sha256=Array.from(new Uint8Array(hash),byte=>byte.toString(16).padStart(2,'0')).join('');
    }
    self.postMessage({result});
  }
  catch(error){self.postMessage({error:error.message});}
};
