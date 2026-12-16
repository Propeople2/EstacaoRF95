import {correctSampleClock} from './clock-correction.js';

self.addEventListener('message',({data:{iq,ppm}})=>{
  try{
    const result=correctSampleClock(iq,ppm);
    self.postMessage({result},[result.iq.buffer]);
  }catch(error){self.postMessage({error:error.message});}
});
