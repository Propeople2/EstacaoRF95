import {inspectOfdmPrefix} from './ofdm-prefix.js';

self.onmessage=({data})=>{
  try {self.postMessage({result:inspectOfdmPrefix(data.input,data.useful,data.guard)});}
  catch(error){self.postMessage({error:error.message});}
};
