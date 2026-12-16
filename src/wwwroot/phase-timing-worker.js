import {analyzePhaseTiming} from './phase-timing.js';

self.onmessage=({data})=>{
  try {self.postMessage({result:analyzePhaseTiming(data.input,data.maximumBaud)});}
  catch(error){self.postMessage({error:error.message});}
};
