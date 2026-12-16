import {correctOrbitalDoppler} from './orbit-correction.js';

self.onmessage=({data})=>{
  try{
    const result=correctOrbitalDoppler({...data.capture,iq:new Int8Array(data.capture.iq)},data.options);
    self.postMessage({result},[result.iq.buffer]);
  }catch(error){self.postMessage({error:error.message});}
};
